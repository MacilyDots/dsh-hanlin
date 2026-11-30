// M5：hanlin-snapshot-manifest-v1 一致性快照与恢复。
// 恢复必须先完成全部解析/结构/契约校验，再落盘；部分失败不得返回成功。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { validateEntry } from './memory-model.mjs'
import {
  SNAPSHOT_SCHEMA, EXPERIENCE_SCHEMA, EXPERIENCE_VERSION,
  vpeFail, canonicalize, sha256Hex, sha256Bytes,
} from './vpe-common.mjs'

const requireInt = (v, name) => {
  if (!Number.isSafeInteger(v)) throw vpeFail('INVALID_MANIFEST', `${name} 必须是整数`)
  return v
}
const RECOVERY_FILE = 'vpe-recovery.json'
const TRIAL_STATES = ['retrieved', 'trial_applied', 'outcome_recorded', 'verified', 'invalid']
const RECEIPT_GRADES = ['G3-O', 'G3-M', 'G3-A']
const RECEIPT_RESULTS = ['pass', 'fail', 'unknown']

export function buildManifest(files, { createdAt, storeEpoch }) {
  requireInt(createdAt, 'createdAt')
  if (!Number.isSafeInteger(storeEpoch) || storeEpoch < 0) throw vpeFail('INVALID_MANIFEST', 'storeEpoch 必须是非负整数')
  const rows = files.map((f) => ({ path: String(f.path), bytes: Number(f.bytes), sha256: String(f.sha256) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const body = { schema: SNAPSHOT_SCHEMA, createdAt, storeEpoch, files: rows }
  return { ...body, manifestHash: sha256Hex(canonicalize(body)) }
}

export function manifestBody(m) {
  return { schema: m?.schema, createdAt: m?.createdAt, storeEpoch: m?.storeEpoch, files: m?.files }
}

export function verifyManifest(manifest, readFile) {
  if (!manifest || manifest.schema !== SNAPSHOT_SCHEMA) return { ok: false, code: 'INVALID_SCHEMA' }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) return { ok: false, code: 'INVALID_MANIFEST' }
  if (sha256Hex(canonicalize(manifestBody(manifest))) !== manifest.manifestHash) return { ok: false, code: 'MANIFEST_HASH_MISMATCH' }
  for (const f of manifest.files) {
    let buf
    try { buf = readFile(f.path) } catch { return { ok: false, code: 'BACKUP_FILE_MISSING', path: f.path } }
    if (buf.length !== f.bytes) return { ok: false, code: 'BACKUP_SIZE_MISMATCH', path: f.path }
    if (sha256Bytes(buf) !== f.sha256) return { ok: false, code: 'BACKUP_HASH_MISMATCH', path: f.path }
  }
  return { ok: true }
}

export function validateMemorySnapshot(data) {
  if (!data || data.version !== 1 || !Array.isArray(data.entries)) throw vpeFail('RESTORE_INVALID_MEMORY', 'memory.json 结构非法')
  const ids = new Set()
  for (const e of data.entries) {
    validateEntry(e)
    if (ids.has(e.id)) throw vpeFail('RESTORE_INVALID_MEMORY', 'memory.json 存在重复 id')
    ids.add(e.id)
  }
  if (data.audit !== undefined && !Array.isArray(data.audit)) throw vpeFail('RESTORE_INVALID_MEMORY', 'memory.json audit 非法')
  return true
}

export function validateExperienceSnapshot(data) {
  if (!data || data.schema !== EXPERIENCE_SCHEMA || data.version !== EXPERIENCE_VERSION || !Array.isArray(data.rows)) {
    throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'experience.json schema/版本/rows 非法')
  }
  if (data.audit !== undefined && !Array.isArray(data.audit)) throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'experience.json audit 非法')
  const ids = new Set()
  for (const row of data.rows) {
    if (!row || typeof row.id !== 'string' || !row.id) throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'experience 行缺 id')
    if (ids.has(row.id)) throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'experience 行 id 重复')
    ids.add(row.id)
    if (!['experience', 'trial', 'receipt'].includes(row.type)) throw vpeFail('RESTORE_INVALID_EXPERIENCE', '未知行类型')
    if (row.type === 'experience') {
      const b = row.binding
      if (!b || typeof b.entryId !== 'string' || typeof b.revision !== 'string' || typeof b.contentHash !== 'string') {
        throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'experience 绑定字段非法')
      }
    }
    if (row.type === 'trial') {
      if (!TRIAL_STATES.includes(row.state) || typeof row.taskId !== 'string' || typeof row.runId !== 'string'
        || typeof row.experienceId !== 'string' || !row.experienceVersion) {
        throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'trial 行契约非法')
      }
    }
    if (row.type === 'receipt') {
      if (typeof row.claimId !== 'string' || typeof row.taskId !== 'string' || typeof row.executionId !== 'string'
        || typeof row.environment !== 'string' || !RECEIPT_GRADES.includes(row.grade)
        || !RECEIPT_RESULTS.includes(row.result)) {
        throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'receipt 行契约非法')
      }
      if (typeof row.artifactHash !== 'string' || !/^[0-9a-f]{64}$/i.test(row.artifactHash)) {
        throw vpeFail('RESTORE_INVALID_EXPERIENCE', 'receipt 证据哈希非法')
      }
    }
  }
  return true
}

// ---------- 恢复状态标记 ----------
export function recoveryStatePath(targetDir) { return path.join(targetDir, RECOVERY_FILE) }

export function readRecoveryState({ targetDir, fsImpl = fs } = {}) {
  let raw
  try { raw = fsImpl.readFileSync(recoveryStatePath(targetDir), 'utf8') } catch (e) {
    if (e?.code === 'ENOENT') return { state: 'none', vpeAvailable: true }
    return { state: 'corrupt', vpeAvailable: false, reason: 'RECOVERY_STATE_UNREADABLE' }
  }
  let parsed
  try { parsed = JSON.parse(raw) } catch { return { state: 'corrupt', vpeAvailable: false, reason: 'RECOVERY_STATE_CORRUPT' } }
  const state = ['in-progress', 'failed', 'complete'].includes(parsed?.state) ? parsed.state : 'corrupt'
  const vpeAvailable = state === 'complete' ? parsed.vpeAvailable !== false : state === 'none'
  return { ...parsed, state, vpeAvailable }
}

function writeRecoveryState({ targetDir, state, detail = {}, fsImpl = fs }) {
  const payload = { schema: 'vpe-recovery-v1', state, at: Date.now(), ...detail }
  const target = recoveryStatePath(targetDir)
  const tmp = `${target}.${crypto.randomUUID()}.tmp`
  fsImpl.mkdirSync(path.dirname(target), { recursive: true })
  fsImpl.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  fsImpl.renameSync(tmp, target)
  return payload
}

function atomicWrite(file, text, fsImpl) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  fsImpl.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  fsImpl.renameSync(tmp, file)
}

/** 一致性快照：先复制字节，再按复制结果生成清单。写者静默由调用方持锁保证。 */
export function createSnapshot({ sourceDir, snapshotDir, files, createdAt, storeEpoch, fsImpl = fs }) {
  fsImpl.mkdirSync(snapshotDir, { recursive: true })
  const rows = []
  for (const name of files) {
    const src = path.join(sourceDir, name)
    const buf = fsImpl.readFileSync(src)
    fsImpl.writeFileSync(path.join(snapshotDir, name), buf)
    rows.push({ path: name, bytes: buf.length, sha256: sha256Bytes(buf) })
  }
  const manifest = buildManifest(rows, { createdAt, storeEpoch })
  fsImpl.writeFileSync(path.join(snapshotDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return { ok: true, snapshotDir, manifest }
}

export function loadManifest({ snapshotDir, fsImpl = fs }) {
  let raw
  try { raw = fsImpl.readFileSync(path.join(snapshotDir, 'manifest.json'), 'utf8') } catch {
    return { ok: false, code: 'MANIFEST_MISSING' }
  }
  let manifest
  try { manifest = JSON.parse(raw) } catch { return { ok: false, code: 'MANIFEST_CORRUPT' } }
  const check = verifyManifest(manifest, (name) => fsImpl.readFileSync(path.join(snapshotDir, name)))
  return check.ok ? { ok: true, manifest } : check
}

/**
 * 恢复：先完成清单 + 全部文件解析/契约校验，再写前快照、写恢复标记、落盘。
 * 任何一步失败都 fail-closed，保留标记与写前快照，不自动清除。
 */
export function restoreSnapshot({
  snapshotDir, targetDir, memoryStore, experienceStore, gate, maintenanceAuth, fsImpl = fs,
}) {
  const loaded = loadManifest({ snapshotDir, fsImpl })
  if (!loaded.ok) return { ...loaded, vpeAvailable: false }

  // 1) 读取并完整校验，未通过前不写任何目标文件。
  let memoryRaw
  try { memoryRaw = fsImpl.readFileSync(path.join(snapshotDir, 'memory.json'), 'utf8') } catch {
    return { ok: false, code: 'BACKUP_FILE_MISSING', path: 'memory.json', vpeAvailable: false }
  }
  let experienceRaw = null
  try { experienceRaw = fsImpl.readFileSync(path.join(snapshotDir, 'experience.json'), 'utf8') } catch { experienceRaw = null }

  let memoryData
  try { memoryData = JSON.parse(memoryRaw) } catch { return { ok: false, code: 'RESTORE_PARSE_FAILED', path: 'memory.json', vpeAvailable: false } }
  try { validateMemorySnapshot(memoryData) } catch (e) { return { ok: false, code: e.code ?? 'RESTORE_INVALID_MEMORY', vpeAvailable: false } }

  let experienceData = null
  if (experienceRaw !== null) {
    try { experienceData = JSON.parse(experienceRaw) } catch {
      return { ok: false, code: 'RESTORE_PARSE_FAILED', path: 'experience.json', vpeAvailable: false }
    }
    try { validateExperienceSnapshot(experienceData) } catch (e) {
      return { ok: false, code: e.code ?? 'RESTORE_INVALID_EXPERIENCE', vpeAvailable: false }
    }
  }

  const existing = readRecoveryState({ targetDir, fsImpl })
  if (existing.state === 'in-progress' || existing.state === 'failed' || existing.state === 'corrupt') {
    return { ok: false, code: 'RECOVERY_BLOCKED', recoveryState: existing, vpeAvailable: false }
  }

  // 2) 写前快照（尽力保留当前目标数据，供人工回滚）。
  const beforeDir = path.join(targetDir, 'vpe-recovery', `before-${Date.now()}`)
  let preRestoreDir = null
  try {
    const present = ['memory.json', 'experience.json'].filter((n) => {
      try { fsImpl.readFileSync(path.join(targetDir, n)); return true } catch { return false }
    })
    if (present.length) {
      createSnapshot({ sourceDir: targetDir, snapshotDir: beforeDir, files: present, createdAt: Date.now(), storeEpoch: 0, fsImpl })
      preRestoreDir = beforeDir
    }
  } catch (e) {
    writeRecoveryState({ targetDir, state: 'failed', detail: { code: 'PRE_RESTORE_SNAPSHOT_FAILED', message: String(e?.message ?? e) }, fsImpl })
    return { ok: false, code: 'PRE_RESTORE_SNAPSHOT_FAILED', vpeAvailable: false }
  }

  writeRecoveryState({
    targetDir, state: 'in-progress',
    detail: { manifestHash: loaded.manifest.manifestHash, snapshotDir, preRestoreDir, startedAt: Date.now() },
    fsImpl,
  })

  const assertGate = () => {
    if (gate && typeof gate.decide === 'function') {
      const d = gate.decide('restore', { snapshot: true })
      if (!d?.ok) throw vpeFail(d?.code ?? 'RESTORE_DENIED', '恢复过程中权限被撤销')
    }
  }

  try {
    assertGate()
    if (memoryStore) {
      const res = memoryStore.replaceSnapshot(memoryData, { gate, maintenanceAuth })
      if (!res?.ok) throw vpeFail(res?.code ?? 'RESTORE_MEMORY_FAILED', 'memory.json 恢复失败')
    } else {
      atomicWrite(path.join(targetDir, 'memory.json'), memoryRaw, fsImpl)
    }

    assertGate()
    if (experienceData && experienceStore) {
      const res = experienceStore.replaceRows(experienceData.rows, { gate, maintenanceAuth })
      if (!res?.ok) throw vpeFail(res?.code ?? 'RESTORE_EXPERIENCE_FAILED', 'experience.json 恢复失败')
    } else if (experienceData && !experienceStore) {
      atomicWrite(path.join(targetDir, 'experience.json'), experienceRaw, fsImpl)
    }

    const experienceMissing = experienceData === null
    writeRecoveryState({
      targetDir, state: 'complete',
      detail: {
        manifestHash: loaded.manifest.manifestHash, snapshotDir, preRestoreDir,
        completedAt: Date.now(), experienceMissing, vpeAvailable: !experienceMissing,
      },
      fsImpl,
    })
    return {
      ok: true, restoredMemory: true, experienceMissing,
      vpeAvailable: !experienceMissing, recoveryState: { state: 'complete' }, preRestoreDir,
    }
  } catch (e) {
    const failed = writeRecoveryState({
      targetDir, state: 'failed',
      detail: { manifestHash: loaded.manifest.manifestHash, snapshotDir, preRestoreDir, code: e?.code ?? 'RESTORE_FAILED', message: String(e?.message ?? e) },
      fsImpl,
    })
    return { ok: false, code: e?.code ?? 'RESTORE_FAILED', recoveryState: failed, vpeAvailable: false }
  }
}
