// External agent proposal inbox: ingests isolated pending proposals written by
// hanlin-service (propose_memory) into the live memory store through modelGate.
// Never auto-approves, never verifies, and never locks any entry.
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomicSync } from './atomic-write.mjs'
import { acquireWriterLock } from './file-lock.mjs'

const PROPOSAL_FILE_RE = /^prop-[a-f0-9-]+\.json$/i

export function resolveProposalQueueDir(config) {
  const explicit = typeof config?.proposalQueueDir === 'string' ? config.proposalQueueDir.trim() : ''
  if (explicit) return path.isAbsolute(explicit) ? path.resolve(explicit) : null
  const dataRoot = typeof config?.extractSync?.dataRoot === 'string' ? config.extractSync.dataRoot.trim() : ''
  if (dataRoot && path.isAbsolute(dataRoot)) return path.join(path.resolve(dataRoot), 'memory-proposals')
  return null
}

function moveWithMetadata(fsImpl, srcPath, destDir, fileName, record) {
  fsImpl.mkdirSync(destDir, { recursive: true })
  const destPath = path.join(destDir, fileName)
  writeFileAtomicSync(destPath, JSON.stringify(record, null, 2) + '\n', { fsImpl, mode: 0o600, fsync: true })
  try { fsImpl.unlinkSync(srcPath) } catch (e) { if (e?.code !== 'ENOENT') throw e }
  return destPath
}

function normalizeProposalSource(prop) {
  const src = prop?.source
  if (src && typeof src === 'object' && !Array.isArray(src)
    && ['session_ref', 'manual'].includes(src.kind)) {
    return src
  }
  const agent = typeof prop?.agent_name === 'string' && prop.agent_name.trim()
    ? prop.agent_name.trim().slice(0, 64)
    : 'external-agent'
  return {
    kind: 'manual',
    projectId: typeof prop?.project_id === 'string' ? prop.project_id.trim() : undefined,
    ref: `external-agent/${agent}`,
    note: `external_agent=${agent}; proposal_id=${String(prop?.proposal_id ?? '')}`.slice(0, 200),
  }
}

export function ingestProposalQueue({
  queueDir,
  store,
  modelGate,
  fallbackProjectId = null,
  fsImpl = fs,
  now = () => new Date().toISOString(),
} = {}) {
  const report = {
    queueDir: queueDir ?? null,
    scanned: 0,
    ingested: 0,
    duplicates: 0,
    held: 0,
    details: [],
  }
  if (!queueDir || typeof queueDir !== 'string' || !path.isAbsolute(queueDir)) return report
  let stat
  try {
    stat = fsImpl.lstatSync(queueDir)
  } catch {
    return report
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return report

  let names
  try {
    names = fsImpl.readdirSync(queueDir).filter((name) => PROPOSAL_FILE_RE.test(name)).sort()
  } catch {
    return report
  }
  if (!names.length) return report

  // DSH and the standalone reviewer can scan the same queue at once. A
  // non-blocking, short-lived queue lock lets one mover own the whole scan;
  // the other returns a clean no-op instead of racing add()+unlinkSync().
  let queueLock
  try {
    queueLock = acquireWriterLock({
      file: path.join(queueDir, 'proposal-inbox.json'), fsImpl, attempts: 0, intervalMs: 25,
    })
  } catch (e) {
    if (e?.code === 'LOCK_HELD') return { ...report, locked: true }
    throw e
  }
  try {

  const ingestedDir = path.join(queueDir, 'ingested')
  const heldDir = path.join(queueDir, 'held')

  for (const fileName of names) {
    const filePath = path.join(queueDir, fileName)
    let fileStat
    try {
      fileStat = fsImpl.lstatSync(filePath)
    } catch {
      continue
    }
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) continue
    report.scanned += 1

    let prop
    try {
      prop = JSON.parse(fsImpl.readFileSync(filePath, 'utf8'))
    } catch (e) {
      if (e?.code === 'ENOENT') continue
      report.held += 1
      report.details.push({ file: fileName, status: 'held', code: 'PARSE_ERROR' })
      continue
    }
    if (!prop || typeof prop !== 'object' || prop.schema_version !== 1 || prop.status !== 'queued') {
      continue
    }

    const projectId = (typeof prop.project_id === 'string' && prop.project_id.trim())
      || (typeof fallbackProjectId === 'string' && fallbackProjectId.trim())
      || null
    if (!projectId) {
      moveWithMetadata(fsImpl, filePath, heldDir, fileName, {
        ...prop, status: 'held', held_at: now(), held_code: 'PROJECT_UNRESOLVED',
      })
      report.held += 1
      report.details.push({ file: fileName, proposalId: prop.proposal_id, status: 'held', code: 'PROJECT_UNRESOLVED' })
      continue
    }

    const source = normalizeProposalSource(prop)
    const gate = modelGate({
      source: 'hanlin-service-proposal',
      projectId,
      sessionId: typeof source.sessionId === 'string' ? source.sessionId : null,
    })
    let added
    try {
      added = store.add(
        { layer: prop.layer, kind: prop.kind, title: prop.title, content: prop.content },
        { gate, trustedSource: source },
      )
    } catch (err) {
      added = { ok: false, code: err?.code ?? 'INVALID_PROPOSAL', message: String(err?.message ?? err) }
    }

    if (added?.ok) {
      const isDuplicate = added.duplicate === true
        || added.entry?.status !== 'candidate'
        || added.entry?.approval !== 'Pending'
      const resultStatus = isDuplicate ? 'duplicate' : 'Pending'
      moveWithMetadata(fsImpl, filePath, ingestedDir, fileName, {
        ...prop,
        status: 'ingested',
        ingested_at: now(),
        memory_id: added.entry?.id ?? null,
        result_status: resultStatus,
      })
      if (isDuplicate) report.duplicates += 1
      else report.ingested += 1
      report.details.push({
        file: fileName,
        proposalId: prop.proposal_id,
        status: resultStatus,
        memoryId: added.entry?.id ?? null,
      })
    } else {
      moveWithMetadata(fsImpl, filePath, heldDir, fileName, {
        ...prop,
        status: 'held',
        held_at: now(),
        held_code: added?.code ?? 'ADD_FAILED',
        held_reason: added?.message ?? null,
      })
      report.held += 1
      report.details.push({
        file: fileName,
        proposalId: prop.proposal_id,
        status: 'held',
        code: added?.code ?? 'ADD_FAILED',
      })
    }
  }
    return report
  } finally {
    try { queueLock.release() } catch {}
  }
}
