// VPE WP02/03 定向测试：真实模块、临时目录、零模型调用。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  openMemoryStore, userGate, createWriteGate, normalizeEntry, currentView, searchEntriesLegacy,
  openExperienceStore, evaluateG1, evaluateG2,
  filterBeforeRanking, recheckBeforeReturn, rankWithG4,
  recordRetrieval, transitionTrial, invalidateTrial,
  submitReceipt, readReceipt, recoverReceipt, adjudicate, aggregateTask,
  createSnapshot, loadManifest, verifyManifest, restoreSnapshot, buildManifest,
  bindingOf, canonicalize, sha256Bytes, SNAPSHOT_SCHEMA, EXPERIENCE_SCHEMA,
} from '../core/index.mjs'

const now = 1700000000000
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `vpe-${name}-`))
const pass = (name) => console.log(`PASS ${name}`)
const trust = (extra = {}) => ({
  actor: 'user', confirmed: true, sessionId: 's-vpe', seq: 1,
  visibleProjects: ['p1'], projectId: 'p1', global: false, ...extra,
})
const modelTrust = () => ({ ...trust(), actor: 'model', confirmed: false })
const tickets = new Set()
const maintenanceVerifier = (auth, operation) => {
  if (!auth || auth.scope !== 'vpe-test' || !tickets.has(auth.id)) return { ok: false, code: 'INVALID_MAINTENANCE' }
  if (!['restore', 'import'].includes(operation)) return { ok: false, code: 'OPERATION_DENIED' }
  if (!Number.isSafeInteger(auth.at) || Date.now() - auth.at > 60_000) return { ok: false, code: 'MAINTENANCE_EXPIRED' }
  return { ok: true }
}
const ticket = () => { const t = { id: crypto.randomUUID(), at: Date.now(), scope: 'vpe-test' }; tickets.add(t.id); return t }
const maint = () => createWriteGate({ actor: 'user', confirmed: true, maintenance: true, source: 'vpe-test' })
const openMem = (file) => openMemoryStore({ file, gate: userGate(), maintenanceVerifier })
const openExp = (file) => openExperienceStore({ file, gate: userGate(), maintenanceVerifier })
const mkEntry = (store, patch = {}) => {
  const res = store.add({
    layer: 'M2', kind: 'Fact', content: 'VPE 测试条目：经验只从经验侧绑定记忆。',
    projectId: 'p1', actor: 'user', createdAt: now - 5000, validAt: now - 5000,
    source: { kind: 'project_fact', projectId: 'p1', ref: 'vpe' }, ...patch,
  })
  assert.equal(res.ok, true)
  return res.entry
}

// ---------- M1 经验存储 ----------
{
  const dir = tmp('exp')
  const memFile = path.join(dir, 'memory.json')
  const expFile = path.join(dir, 'experience.json')
  const mem = openMem(memFile)
  const entry = mkEntry(mem)
  const exp = openExp(expFile)
  const added = exp.addExperience({ entry, payload: { note: '经验正文' } })
  assert.equal(added.ok, true)
  assert.equal(added.row.binding.entryId, entry.id)
  assert.equal(added.row.binding.revision, bindingOf(entry).revision)

  assert.equal(exp.resolveExperience(entry, trust()).applicable, true)
  assert.equal(exp.resolveExperience(entry, trust({ visibleProjects: [] })).reason, 'SCOPE_DENIED')
  assert.equal(exp.resolveExperience(entry, modelTrust()).reason, 'UNAUTHORIZED')
  assert.equal(exp.resolveExperience({ ...entry, content: '被改' }, trust()).reason, 'BINDING_STALE')
  assert.equal(exp.resolveExperience(entry, trust({ global: true })).applicable, true)
  assert.equal(entry.experienceRef, undefined)
  assert.equal(JSON.stringify(mem.all()[0]).includes('experienceRef'), false)
  // 不静默重绑
  exp.invalidate(added.row.id, '测试失效')
  assert.equal(exp.resolveExperience(entry, trust()).reason, 'BINDING_MISSING')
  assert.ok(exp.auditLog().some((a) => a.action === 'experience-invalidate'))
  exp.close()

  // schema 不支持 → fail closed
  const bad = path.join(dir, 'bad.json')
  fs.writeFileSync(bad, JSON.stringify({ schema: 'unknown-v9', version: 9, rows: [] }), 'utf8')
  assert.throws(() => openExperienceStore({ file: bad, gate: userGate() }), (e) => e.code === 'UNSUPPORTED_SCHEMA')

  // 损坏 → fail closed
  const corrupt = path.join(dir, 'corrupt.json')
  fs.writeFileSync(corrupt, '{not json', 'utf8')
  assert.throws(() => openExperienceStore({ file: corrupt, gate: userGate() }), (e) => e.code === 'CORRUPT')

  // 升级降级往返：memory.json 由旧核心可读
  const memRaw = JSON.parse(fs.readFileSync(memFile, 'utf8'))
  assert.equal(memRaw.version, 1)
  mem.close()
  pass('M1-experience-store')
}

// ---------- M2 门禁 ----------
{
  const dir = tmp('gates')
  const mem = openMem(path.join(dir, 'memory.json'))
  const entry = mkEntry(mem)
  const exp = openExp(path.join(dir, 'experience.json'))
  exp.addExperience({ entry, payload: { note: 'gate' } })
  const validator = { validatorId: 'vpe-test', validatorVersion: '1.0.0', validatorConfigHash: 'a'.repeat(64), result: 'pass' }
  const expected = { validatorId: 'vpe-test', validatorVersion: '1.0.0', validatorConfigHash: 'a'.repeat(64) }

  assert.equal(evaluateG1({ entry, experienceStore: exp, ctx: trust() }).ok, true)
  assert.equal(evaluateG1({ entry, experienceStore: exp, ctx: trust({ visibleProjects: [] }) }).code, 'SCOPE_DENIED')
  assert.equal(evaluateG2({ entry, row: exp.rows('experience')[0], ctx: trust(), validator, expectedValidator: expected }).ok, true)
  assert.equal(evaluateG2({ entry, row: exp.rows('experience')[0], ctx: trust(), validator: { ...validator, validatorVersion: '1.0.1' }, expectedValidator: expected }).code, 'VALIDATOR_CHANGED')
  assert.equal(evaluateG2({ entry, row: exp.rows('experience')[0], ctx: trust(), validator: { ...validator, result: 'unknown' }, expectedValidator: expected }).code, 'UNKNOWN_RESULT')
  assert.equal(evaluateG2({ entry: { ...entry, validAt: now + 1000 }, row: exp.rows('experience')[0], ctx: trust(), validator, expectedValidator: expected, now }).code, 'NOT_EFFECTIVE')

  const other = mkEntry(mem, { projectId: 'p2', source: { kind: 'project_fact', projectId: 'p2', ref: 'p2' } })
  exp.addExperience({ entry: other, payload: { note: 'p2' } })
  const eligible = filterBeforeRanking([entry, other], { experienceStore: exp, ctx: trust(), validator, expectedValidator: expected })
  assert.deepEqual(eligible.map((e) => e.id), [entry.id])
  const ranked = rankWithG4({
    entries: [entry, other], query: { q: 'VPE 测试' }, search: searchEntriesLegacy, limit: 5,
    experienceStore: exp, ctx: trust(), validator, expectedValidator: expected,
  })
  assert.deepEqual(ranked.map((e) => e.id), [entry.id])
  // 权限收紧后返回前复查
  const afterTighten = recheckBeforeReturn(ranked, { experienceStore: exp, ctx: trust({ visibleProjects: [] }), validator, expectedValidator: expected })
  assert.equal(afterTighten.length, 0)
  // 试用隔离
  const trial = rankWithG4({
    entries: [entry], query: { q: 'VPE 测试' }, search: searchEntriesLegacy, limit: 5,
    experienceStore: exp, ctx: trust(), validator, expectedValidator: expected, mode: 'trial',
  })
  assert.equal(trial.length, 0)
  exp.close(); mem.close()
  pass('M2-gates')
}

// ---------- M3 试用状态机 ----------
{
  const dir = tmp('trial')
  const mem = openMem(path.join(dir, 'memory.json'))
  const entry = mkEntry(mem)
  const exp = openExp(path.join(dir, 'experience.json'))
  exp.addExperience({ entry, payload: {} })
  const claim = { claimId: 'tc1', taskId: 't1', executionId: 'run1', environment: 'isolated', conditions: ['offline'] }
  const r = recordRetrieval({ store: exp, entry, taskId: 't1', runId: 'run1', environment: 'isolated', claim, ctx: trust(), gate: userGate() })
  assert.equal(r.ok, true)
  const id = r.row.id
  assert.throws(() => transitionTrial({ store: exp, id, to: 'trial_applied', ctx: trust(), gate: userGate() }), (e) => e.code === 'TRIAL_NOT_AUTHORIZED')
  assert.equal(transitionTrial({ store: exp, id, to: 'trial_applied', ctx: trust({ trialAuthorized: true }), gate: userGate() }).ok, true)
  const v = { validatorId: 'vpe', validatorVersion: '1.0.0', validatorConfigHash: 'b'.repeat(64), result: 'pass' }
  assert.equal(submitReceipt({ store: exp, claim, input: { claimId: 'tc1', taskId: 't1', executionId: 'run1', environment: 'isolated', conditions: ['offline'], grade: 'G3-O', result: 'pass', artifactHash: 'c'.repeat(64), validator: v, independent: true }, ctx: trust(), gate: userGate() }).ok, true)
  assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'success', validator: v, ctx: trust(), gate: userGate() }).ok, true)
  assert.equal(transitionTrial({ store: exp, id, to: 'verified', validator: v, ctx: trust(), gate: userGate() }).ok, true)
  assert.equal(exp.getRow(id).experienceVerification, 'verified')
  assert.equal(invalidateTrial({ store: exp, id, reason: 'revoked', ctx: trust(), gate: userGate() }).ok, true)
  assert.equal(exp.getRow(id).state, 'invalid')
  exp.close(); mem.close()
  pass('M3-trial-state')
}

// ---------- M4 回执与裁决 ----------
{
  const dir = tmp('receipt')
  const exp = openExp(path.join(dir, 'experience.json'))
  const claim = { claimId: 'c1', taskId: 't1', executionId: 'e1', environment: 'isolated', conditions: ['offline'] }
  const v = { validatorId: 'vpe', validatorVersion: '1.0.0', validatorConfigHash: 'b'.repeat(64), result: 'pass' }
  const base = { claimId: 'c1', taskId: 't1', executionId: 'e1', environment: 'isolated', conditions: ['offline'], artifactHash: 'c'.repeat(64), validator: v, independent: true }
  const o = submitReceipt({ store: exp, claim, input: { ...base, grade: 'G3-O', result: 'pass' }, ctx: trust(), gate: userGate() })
  assert.equal(o.ok, true)
  assert.equal(o.verdict.verdict, 'verified')
  const dup = submitReceipt({ store: exp, claim, input: { ...base, grade: 'G3-O', result: 'pass' }, ctx: trust(), gate: userGate() })
  assert.equal(dup.duplicate, true)
  assert.equal(exp.rows('receipt').length, 1)

  const mNo = submitReceipt({ store: exp, claim: { ...claim, claimId: 'c2' }, input: { ...base, claimId: 'c2', grade: 'G3-M', result: 'pass', validator: null }, ctx: trust(), gate: userGate() })
  assert.equal(mNo.receipt.grade, 'G3-A')
  assert.equal(mNo.verdict.verdict, 'unverified')
  const mYes = submitReceipt({ store: exp, claim: { ...claim, claimId: 'c3' }, input: { ...base, claimId: 'c3', grade: 'G3-M', result: 'pass', validator: null }, ctx: trust({ hostAttestor: { id: 'user-1', at: Date.now() } }), gate: userGate() })
  assert.equal(mYes.receipt.grade, 'G3-M')
  assert.equal(mYes.verdict.verdict, 'manual-confirmed')

  const conflict = submitReceipt({ store: exp, claim: { ...claim, claimId: 'c4' }, input: { ...base, claimId: 'c4', artifactHash: 'd'.repeat(64), grade: 'G3-O', result: 'pass' }, ctx: trust(), gate: userGate() })
  const conflict2 = submitReceipt({ store: exp, claim: { ...claim, claimId: 'c4' }, input: { ...base, claimId: 'c4', artifactHash: 'e'.repeat(64), grade: 'G3-O', result: 'fail' }, ctx: trust(), gate: userGate() })
  assert.equal(conflict2.verdict.verdict, 'suspended')

  const agg = aggregateTask(['c1', 'c3'], [o.verdict, mYes.verdict])
  assert.equal(agg.verdict, 'task-not-verified')
  assert.equal(agg.scope, 'task')

  const rec = recoverReceipt({ store: exp, claim, input: { ...base, grade: 'G3-O', result: 'pass' }, ctx: trust() })
  assert.equal(rec.ok, true)
  assert.equal(readReceipt({ store: exp, id: rec.receipt.id, ctx: trust({ visibleProjects: [] }) }).code, 'SCOPE_DENIED')
  exp.close()
  pass('M4-receipts')
}

// ---------- M5 快照与恢复 ----------
{
  const dir = tmp('snap')
  const src = path.join(dir, 'data'); fs.mkdirSync(src)
  const mem = openMem(path.join(src, 'memory.json'))
  const entry = mkEntry(mem)
  const exp = openExp(path.join(src, 'experience.json'))
  exp.addExperience({ entry, payload: { note: 'snap' } })
  const snapDir = path.join(dir, 'snap1')
  const created = createSnapshot({ sourceDir: src, snapshotDir: snapDir, files: ['memory.json', 'experience.json'], createdAt: now, storeEpoch: 1 })
  assert.equal(created.ok, true)
  assert.equal(created.manifest.schema, SNAPSHOT_SCHEMA)
  assert.equal(loadManifest({ snapshotDir: snapDir }).ok, true)

  // B2 篡改
  const p = path.join(snapDir, 'memory.json')
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('VPE 测试', 'VPE 被改'), 'utf8')
  assert.equal(loadManifest({ snapshotDir: snapDir }).code, 'BACKUP_HASH_MISMATCH')
  // B1 清单哈希篡改
  const originalManifest = fs.readFileSync(path.join(snapDir, 'manifest.json'), 'utf8')
  const mf = JSON.parse(originalManifest)
  mf.manifestHash = '0'.repeat(64)
  fs.writeFileSync(path.join(snapDir, 'manifest.json'), JSON.stringify(mf), 'utf8')
  assert.equal(loadManifest({ snapshotDir: snapDir }).code, 'MANIFEST_HASH_MISMATCH')
  fs.writeFileSync(path.join(snapDir, 'manifest.json'), originalManifest, 'utf8')
  // B3 缺失（用干净快照，避免前面的篡改干扰）
  const snapB3 = path.join(dir, 'snapB3')
  createSnapshot({ sourceDir: src, snapshotDir: snapB3, files: ['memory.json', 'experience.json'], createdAt: now, storeEpoch: 1 })
  fs.unlinkSync(path.join(snapB3, 'experience.json'))
  assert.equal(loadManifest({ snapshotDir: snapB3 }).code, 'BACKUP_FILE_MISSING')

  // 重新造干净快照，测试恢复
  const snap2 = path.join(dir, 'snap2')
  createSnapshot({ sourceDir: src, snapshotDir: snap2, files: ['memory.json', 'experience.json'], createdAt: now, storeEpoch: 1 })
  const restored = restoreSnapshot({ snapshotDir: snap2, targetDir: src, memoryStore: mem, experienceStore: exp, gate: maint(), maintenanceAuth: ticket() })
  assert.equal(restored.ok, true)

  // B4 截断：造清单匹配的截断文件
  const snap3 = path.join(dir, 'snap3'); fs.mkdirSync(snap3)
  fs.writeFileSync(path.join(snap3, 'memory.json'), '{"version":1,"entries":[', 'utf8')
  const rows = [{ path: 'memory.json', bytes: fs.statSync(path.join(snap3, 'memory.json')).size, sha256: sha256Bytes(fs.readFileSync(path.join(snap3, 'memory.json'))) }]
  const man = buildManifest(rows, { createdAt: now, storeEpoch: 1 })
  fs.writeFileSync(path.join(snap3, 'manifest.json'), JSON.stringify(man), 'utf8')
  assert.equal(restoreSnapshot({ snapshotDir: snap3, targetDir: src, memoryStore: mem, experienceStore: exp, gate: maint(), maintenanceAuth: ticket() }).code, 'RESTORE_PARSE_FAILED')

  exp.close(); mem.close()
  pass('M5-snapshot')
}

console.log(JSON.stringify({ test: 'vpe-core', status: 'PASS' }))

