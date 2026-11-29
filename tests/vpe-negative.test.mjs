// M2 D 组负向 + M5 B1–B10 真实实现测试。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  openMemoryStore, userGate, createWriteGate, currentView, searchEntriesLegacy,
  openExperienceStore, evaluateG1, evaluateG2, filterBeforeRanking, rankWithG4,
  buildManifest, createSnapshot, loadManifest, restoreSnapshot, readRecoveryState, sha256Bytes, bindingOf,
} from '../core/index.mjs'

const now = 1700000000000
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `vpe-neg-${n}-`))
const tickets = new Set()
const maintenanceVerifier = (auth, operation) => {
  if (!auth || auth.scope !== 'vpe-test' || !tickets.has(auth.id)) return { ok: false, code: 'INVALID_MAINTENANCE' }
  if (!['restore', 'import'].includes(operation)) return { ok: false, code: 'OPERATION_DENIED' }
  if (!Number.isSafeInteger(auth.at) || Date.now() - auth.at > 60_000) return { ok: false, code: 'MAINTENANCE_EXPIRED' }
  return { ok: true }
}
const ticket = () => { const t = { id: crypto.randomUUID(), at: Date.now(), scope: 'vpe-test' }; tickets.add(t.id); return t }
const maint = () => createWriteGate({ actor: 'user', confirmed: true, maintenance: true, source: 'vpe-test' })
const openMem = (file, extra = {}) => openMemoryStore({ file, gate: userGate(), maintenanceVerifier, ...extra })
const openExp = (file) => openExperienceStore({ file, gate: userGate(), maintenanceVerifier })
const trust = (extra = {}) => ({
  actor: 'user', confirmed: true, sessionId: 's-neg', seq: 1,
  visibleProjects: ['p1'], projectId: 'p1', global: false, ...extra,
})
const mk = (store, patch = {}) => store.add({
  layer: 'M2', kind: 'Fact', content: '负向测试条目：经验必须有完整证据。',
  projectId: 'p1', actor: 'user', createdAt: now - 5000, validAt: now - 5000,
  source: { kind: 'project_fact', projectId: 'p1', ref: 'neg' }, ...patch,
}).entry
const pass = (n) => console.log(`PASS ${n}`)

// ---------- D 组 ----------
{
  const dir = tmp('d')
  const mem = openMem(path.join(dir, 'memory.json'))
  const entry = mk(mem)
  const exp = openExp(path.join(dir, 'experience.json'))
  const validator = { validatorId: 'vpe', validatorVersion: '1.0.0', validatorConfigHash: 'a'.repeat(64), result: 'pass' }
  const expected = { validatorId: 'vpe', validatorVersion: '1.0.0', validatorConfigHash: 'a'.repeat(64) }

  // 证据缺失
  assert.equal(evaluateG1({ entry, experienceStore: exp, ctx: trust() }).code, 'EVIDENCE_MISSING')
  exp.addExperience({ entry, payload: {} })
  assert.equal(evaluateG1({ entry, experienceStore: exp, ctx: trust() }).ok, true)

  // 证据删除
  exp.invalidate(exp.rows('experience')[0].id, 'deleted')
  assert.equal(evaluateG1({ entry, experienceStore: exp, ctx: trust() }).code, 'EVIDENCE_MISSING')
  exp.close()
  const exp2 = openExp(path.join(dir, 'experience2.json'))
  exp2.addExperience({ entry, payload: {} })

  // 证据修改（revision drift）
  const modified = { ...entry, content: entry.content + '改' }
  assert.equal(evaluateG1({ entry: modified, experienceStore: exp2, ctx: trust() }).code, 'BINDING_MISMATCH')

  // 跨项目
  assert.equal(evaluateG1({ entry, experienceStore: exp2, ctx: trust({ visibleProjects: ['p2'] }) }).code, 'SCOPE_DENIED')

  // 过期 / 未来 / 归档
  for (const [label, patch, code] of [
    ['过期', { invalidAt: now - 1 }, 'NOT_EFFECTIVE'],
    ['未来', { validAt: now + 1000 }, 'NOT_EFFECTIVE'],
    ['归档', { status: 'archived', archivedAt: now - 1 }, 'NOT_EFFECTIVE'],
  ]) {
    const e = { ...entry, ...patch }
    const g1 = evaluateG1({ entry: e, experienceStore: exp2, ctx: trust() })
    const g2 = evaluateG2({ entry: e, row: g1.row, ctx: trust(), validator, expectedValidator: expected, now })
    assert.equal(g2.code, code, label)
  }

  // 验证器版本变化
  assert.equal(evaluateG2({ entry, row: exp2.rows('experience')[0], ctx: trust(), validator: { ...validator, validatorVersion: '2.0.0' }, expectedValidator: expected, now }).code, 'VALIDATOR_CHANGED')
  // 伪造/不完整验证器
  assert.equal(evaluateG2({ entry, row: exp2.rows('experience')[0], ctx: trust(), validator: { validatorId: 'vpe' }, expectedValidator: expected, now }).code, 'VALIDATOR_MISSING')
  // unknown 不转 pass
  assert.equal(evaluateG2({ entry, row: exp2.rows('experience')[0], ctx: trust(), validator: { ...validator, result: 'unknown' }, expectedValidator: expected, now }).code, 'UNKNOWN_RESULT')
  // 正确经验不被误阻断
  assert.equal(evaluateG2({ entry, row: exp2.rows('experience')[0], ctx: trust(), validator, expectedValidator: expected, now }).ok, true)

  // 排序/截断前过滤：不合格经验不占 Top-K
  const bad = mk(mem, { content: '负向测试条目：另一条。', source: { kind: 'project_fact', projectId: 'p1', ref: 'neg2' } })
  const ranked = rankWithG4({
    entries: [entry, bad], query: { q: '负向测试条目' }, search: searchEntriesLegacy, limit: 1,
    experienceStore: exp2, ctx: trust(), validator, expectedValidator: expected,
    mode: 'normal',
  })
  assert.deepEqual(ranked.map((e) => e.id), [entry.id])
  // 试用隔离
  assert.equal(rankWithG4({ entries: [entry], query: { q: '负向' }, search: searchEntriesLegacy, limit: 5, experienceStore: exp2, ctx: trust(), validator, expectedValidator: expected, mode: 'trial' }).length, 0)
  exp2.close(); mem.close()
  pass('D-negative')
}

// ---------- B1–B10 ----------
{
  const dir = tmp('b')
  const data = path.join(dir, 'data'); fs.mkdirSync(data)
  const mem = openMem(path.join(data, 'memory.json'))
  const entry = mk(mem)
  const exp = openExp(path.join(data, 'experience.json'))
  exp.addExperience({ entry, payload: {} })
  const mkSnap = (name) => {
    const d = path.join(dir, name)
    createSnapshot({ sourceDir: data, snapshotDir: d, files: ['memory.json', 'experience.json'], createdAt: now, storeEpoch: 1 })
    return d
  }

  // B1 清单哈希
  let d = mkSnap('b1'); let m = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'))
  const orig = fs.readFileSync(path.join(d, 'manifest.json'), 'utf8')
  m.manifestHash = '0'.repeat(64); fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(m), 'utf8')
  assert.equal(loadManifest({ snapshotDir: d }).code, 'MANIFEST_HASH_MISMATCH')
  fs.writeFileSync(path.join(d, 'manifest.json'), orig, 'utf8')

  // B2 文件篡改
  d = mkSnap('b2'); fs.writeFileSync(path.join(d, 'memory.json'), 'tampered', 'utf8')
  assert.match(loadManifest({ snapshotDir: d }).code, /^BACKUP_(HASH|SIZE)_MISMATCH$/)

  // B3 缺失
  d = mkSnap('b3'); fs.unlinkSync(path.join(d, 'experience.json'))
  assert.equal(loadManifest({ snapshotDir: d }).code, 'BACKUP_FILE_MISSING')

  // B4 截断（清单匹配的截断 JSON）
  d = path.join(dir, 'b4'); fs.mkdirSync(d)
  fs.writeFileSync(path.join(d, 'memory.json'), '{"version":1,"entries":[', 'utf8')
  const rows = [{ path: 'memory.json', bytes: fs.statSync(path.join(d, 'memory.json')).size, sha256: sha256Bytes(fs.readFileSync(path.join(d, 'memory.json'))) }]
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(buildManifest(rows, { createdAt: now, storeEpoch: 1 })), 'utf8')
  assert.equal(restoreSnapshot({ snapshotDir: d, targetDir: data, memoryStore: mem, experienceStore: exp, gate: maint(), maintenanceAuth: ticket() }).code, 'RESTORE_PARSE_FAILED')

  // B5 孤儿 tmp（用独立文件，避免当前写者锁先返回 LOCK_HELD）
  const b5dir = path.join(dir, 'b5'); fs.mkdirSync(b5dir)
  fs.writeFileSync(path.join(b5dir, 'memory.json'), '{"version":1,"entries":[],"audit":[]}', 'utf8')
  fs.writeFileSync(path.join(b5dir, 'memory.json.deadbeef.tmp'), 'x', 'utf8')
  assert.throws(() => openMem(path.join(b5dir, 'memory.json')), (e) => e.code === 'ORPHAN_TMP')
  fs.unlinkSync(path.join(b5dir, 'memory.json.deadbeef.tmp'))

  // B6 rename 失败
  const brokenFs = { ...fs, renameSync() { throw new Error('EPERM simulated') } }
  const mem2 = openMemoryStore({ file: path.join(dir, 'rename.json'), gate: userGate(), fsImpl: brokenFs })
  assert.throws(() => mem2.add({ layer: 'M2', kind: 'Fact', content: 'rename失败', actor: 'user', projectId: 'p1' }, { gate: userGate() }))
  mem2.close()

  // B7/B8 锁定条目
  const lockedEntry = mk(mem, { content: '锁定条目：恢复不得改动。', source: { kind: 'project_fact', projectId: 'p1', ref: 'locked' } })
  assert.equal(mem.setLock(lockedEntry.id, true, { gate: userGate() }).ok, true)
  d = mkSnap('b7')
  const memData = JSON.parse(fs.readFileSync(path.join(d, 'memory.json'), 'utf8'))
  memData.entries = memData.entries.filter((e) => e.id !== lockedEntry.id)
  const writeSnap = (name, dataObj) => {
    const p = path.join(d, name); fs.writeFileSync(p, JSON.stringify(dataObj, null, 2), 'utf8')
  }
  writeSnap('memory.json', memData)
  const files = ['memory.json', 'experience.json'].map((n) => ({ path: n, bytes: fs.statSync(path.join(d, n)).size, sha256: sha256Bytes(fs.readFileSync(path.join(d, n))) }))
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(buildManifest(files, { createdAt: now, storeEpoch: 1 })), 'utf8')
  assert.equal(restoreSnapshot({ snapshotDir: d, targetDir: data, memoryStore: mem, experienceStore: exp, gate: maint(), maintenanceAuth: ticket() }).code, 'LOCKED')

  // B9 并发写
  assert.throws(() => openMem(path.join(data, 'memory.json')), (e) => e.code === 'LOCK_HELD')

  // B10 经验缺失：清单只含 memory.json，恢复后经验绑定应全部不可用（独立目标，避免前序失败标记阻断）
  const data2 = path.join(dir, 'data2'); fs.mkdirSync(data2)
  const memB10 = openMem(path.join(data2, 'memory.json'))
  const entry2 = mk(memB10)
  const expB10 = openExp(path.join(data2, 'experience.json'))
  expB10.addExperience({ entry: entry2, payload: {} })
  d = path.join(dir, 'b10')
  createSnapshot({ sourceDir: data2, snapshotDir: d, files: ['memory.json'], createdAt: now, storeEpoch: 1 })
  const b10 = restoreSnapshot({ snapshotDir: d, targetDir: data2, memoryStore: memB10, experienceStore: expB10, gate: maint(), maintenanceAuth: ticket() })
  assert.equal(b10.ok, true)
  assert.equal(b10.experienceMissing, true)
  assert.equal(b10.vpeAvailable, false)
  assert.equal(readRecoveryState({ targetDir: data2 }).vpeAvailable, false)
  expB10.close(); memB10.close()

  exp.close(); mem.close()
  pass('B1-B10')
}

console.log(JSON.stringify({ test: 'vpe-negative-backup', status: 'PASS' }))
