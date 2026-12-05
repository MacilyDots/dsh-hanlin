import { createHash } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { writeFileAtomicSync } from './atomic-write.mjs'
import { memoryFail } from './memory-model.mjs'
import { systemGate } from './policy.mjs'

const prefix = 'hanlin-memo:'
const validId = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

export const isImportedMemo = (entry) => entry?.source?.kind === 'project_fact'
  && entry.source.ref?.startsWith(prefix) && Boolean(entry.source.versionId)

export function memoSourceQuery(sourceId, version, { allVersions = false } = {}) {
  if (!validId(sourceId) || (!validId(version) && !(allVersions && version === null))) return {
    ok: false, code: 'INVALID_SOURCE',
    message: '来源 ID 和版本须为 1–64 位小写字母、数字、下划线或连字符',
  }
  return { ok: true, ref: `${prefix}${sourceId}`, version }
}

// ponytail: scan the bounded memory store for a source version.
export function matchesMemo(entry, projectId, { ref, version }) {
  return isImportedMemo(entry) && entry.projectId === projectId
    && entry.source.ref === ref && (version === null || entry.source.versionId === version)
}

export function sameMemo(a, b) {
  return isImportedMemo(a) && isImportedMemo(b) && a.projectId === b.projectId && a.source.ref === b.source.ref
}

// ponytail: exact scan of Hanlin's bounded store. Each document contains one annotated fact.
function sourceFile(dataDir, projectId, source) {
  if (!/^[0-9a-f]{64}$/.test(source.note)) throw memoryFail('SOURCE_UNAVAILABLE', '原文指纹无效')
  return path.join(dataDir, 'imported-memos', sha256(projectId), `${source.note}.md`)
}

export function importMemo(store, dataDir, projectId, { sourceId, version, markdown } = {}) {
  const query = memoSourceQuery(sourceId, version)
  if (!query.ok) return query
  const { ref } = query
  if (typeof markdown !== 'string' || !markdown.isWellFormed() || Buffer.byteLength(markdown) > 65536) {
    return { ok: false, code: 'INVALID_MARKDOWN' }
  }
  const lines = markdown.split(/\r\n|\n|\r/u)
  const matches = Array.from(lines.entries()).filter(([, line]) => line.startsWith('> 工作事实：'))
  if (!/^\uFEFF?# \S/u.test(lines[0]) || matches.length !== 1) return { ok: false, code: 'ONE_MARKED_FACT_REQUIRED' }
  const [[index, text]] = matches
  const content = text.slice('> 工作事实：'.length).trim()
  if (!content || content.length > 2000) return { ok: false, code: 'INVALID_FACT_LENGTH' }
  const note = sha256(markdown)
  const file = sourceFile(dataDir, projectId, { note })
  const existing = store.all().find((entry) => matchesMemo(entry, projectId, query))
  if (existing && (existing.source.note !== note || existing.content !== content)) {
    return { ok: false, code: 'SOURCE_VERSION_CONFLICT' }
  }
  const bytes = Buffer.from(markdown)
  const writeSource = () => {
    try {
      return fs.readFileSync(file).equals(bytes) ? { ok: true } : { ok: false, code: 'SOURCE_HASH_MISMATCH' }
    } catch (error) {
      if (error.code !== 'ENOENT') return { ok: false, code: 'SOURCE_UNAVAILABLE' }
    }
    writeFileAtomicSync(file, bytes, { mode: 0o600, fsync: true })
    return { ok: true }
  }
  if (existing) {
    const result = writeSource()
    return result.ok ? { ok: true, duplicate: true, id: existing.id, status: existing.status, source: existing.source } : result
  }
  const source = { kind: 'project_fact', projectId, ref, versionId: version, seq: index + 1, note }
  const result = store.add({ layer: 'M2', kind: 'Fact', title: sourceId, content }, {
    gate: systemGate({ source: 'dsh-hanlin-memo-import', projectId }), trustedSource: source, writeMemoSource: writeSource,
  })
  if (!result.ok) return result
  if (result.entry.source.ref !== ref || result.entry.source.versionId !== version || result.entry.source.note !== note) {
    return { ok: false, code: 'DUPLICATE_CONTENT_OTHER_SOURCE', relatedIds: [result.entry.id] }
  }
  return { ok: true, duplicate: false, id: result.entry.id, status: result.entry.status, source }
}

export function expandMemo(store, dataDir, projectId, { sourceId, version }) {
  const query = memoSourceQuery(sourceId, version)
  if (!query.ok) return query
  const entry = store.all().find((row) => matchesMemo(row, projectId, query))
  if (!entry) return { ok: false, code: 'NOT_FOUND' }
  let bytes
  try {
    const root = fs.realpathSync(dataDir)
    const projectDir = path.join(root, 'imported-memos', sha256(projectId))
    const file = sourceFile(root, projectId, entry.source)
    const realProjectDir = fs.realpathSync(projectDir)
    const realFile = fs.realpathSync(file)
    const projectRel = path.relative(root, realProjectDir)
    const fileRel = path.relative(realProjectDir, realFile)
    if (projectRel !== path.join('imported-memos', sha256(projectId))
      || fileRel !== `${entry.source.note}.md`
      || fs.lstatSync(file).isSymbolicLink()) return { ok: false, code: 'SOURCE_UNAVAILABLE' }
    bytes = fs.readFileSync(realFile)
  } catch {
    return { ok: false, code: 'SOURCE_UNAVAILABLE' }
  }
  if (sha256(bytes) !== entry.source.note) return { ok: false, code: 'SOURCE_HASH_MISMATCH' }
  return { ok: true, id: entry.id, status: entry.status, source: entry.source, markdown: bytes.toString('utf8') }
}
