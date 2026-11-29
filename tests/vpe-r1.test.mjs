// VPE-R1 定向测试：A1 试用晋级、A2 快照恢复、A4 维护授权、A5 验证器语义、A6 回执恢复。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  openMemoryStore, userGate, createWriteGate, normalizeEntry,
  openExperienceStore, submitReceipt, recoverReceipt, readReceipt,
  recordRetrieval, transitionTrial, evaluateG2,
  buildManifest, createSnapshot, restoreSnapshot, readRecoveryState, sha256Bytes,
} from '../core/index.mjs'

const now = 1700000000000
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `vpe-r1-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)
const trust = (extra = {}) => ({
  actor: 'user', confirmed: true, sessionId: 's-r1', seq: 1,
  visibleProjects: ['p1'], projectId: 'p1', global: false, ...extra,
})
const tickets = new Set()
const verifier = (auth, operation) => {
  if (!auth || auth.scope !== 'vpe-test' || !tickets.has(auth.id)) return { ok: false, code: 'INVALID_MAINTENANCE' }
  if (!['restore', 'import'].includes(operation)) return { ok: false, code: 'OPERATION_DENIED' }
  if (!Number.isSafeInteger(auth.at) || Date.now() - auth.at > 60_000) return { ok: false, code: 'MAINTENANCE_EXPIRED' }
  return { ok: true }
}
const ticket = (at = Date.now()) => { const t = { id: crypto.randomUUID(), at, scope: 'vpe-test' }; tickets.add(t.id); return t }
const maintGate = () => createWriteGate({ actor: 'user', confirmed: true, maintenance: true, source: 'vpe-test' })
const openMem = (file) => openMemoryStore({ file, gate: userGate(), maintenanceVerifier: verifier })
const openExp = (file) => openExperienceStore({ file, gate: userGate(), maintenanceVerifier: verifier })
const mkEntry = (store, patch = {}) => store.add({
  layer: 'M2', kind: 'Fact', content: 'VPE-R1 测试条目。', projectId: 'p1', actor: 'user',
  createdAt: now - 5000, validAt: now - 5000,
  source: { kind: 'project_fact', projectId: 'p1', ref: 'r1' }, ...patch,
}).entry
const validator = (result = 'pass') => ({ validatorId: 'vpe', validatorVersion: '1.0.0', validatorConfigHash: 'a'.repeat(64), result })

// ---------- A1：试用晋级 ----------
{
  const make = () => {
    const dir = tmp('trial')
    const mem = openMem(path.join(dir, 'memory.json'))
    const entry = mkEntry(mem)
    const exp = openExp(path.join(dir, 'experience.json'))
    exp.addExperience({ entry, payload: {} })
    const claim = { claimId: 'cl1', taskId: 't1', executionId: 'run1', environment: 'isolated', conditions: ['offline'] }
    const r = recordRetrieval({ store: exp, entry, taskId: 't1', runId: 'run1', environment: 'isolated', claim, ctx: trust(), gate: userGate() })
    assert.equal(r.ok, true)
    const apply = () => transitionTrial({ store: exp, id: r.row.id, to: 'trial_applied', ctx: trust({ trialAuthorized: true }), gate: userGate() })
    assert.equal(apply().ok, true)
    return { dir, mem, exp, entry, claim, id: r.row.id }
  }
  const receipt = (ctx, exp, claim, { grade = 'G3-O', result = 'pass', hash = 'c', validator: v = validator() } = {}) => submitReceipt({
    store: exp, claim,
    input: { ...claim, grade, result, artifactHash: hash.repeat(64), validator: grade === 'G3-O' ? v : null, independent: true },
    ctx, gate: userGate(),
  })

  {
    const { mem, exp, claim, id } = make()
    assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'failure', ctx: trust(), gate: userGate() }).ok, true)
    assert.throws(() => transitionTrial({ store: exp, id, to: 'verified', ctx: trust(), gate: userGate() }), (e) => e.code === 'TASK_OUTCOME_NOT_SUCCESS')
    exp.close(); mem.close()
  }
  {
    const { mem, exp, claim, id } = make()
    assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'unknown', ctx: trust(), gate: userGate() }).ok, true)
    assert.throws(() => transitionTrial({ store: exp, id, to: 'verified', ctx: trust(), gate: userGate() }), (e) => e.code === 'TASK_OUTCOME_NOT_SUCCESS')
    exp.close(); mem.close()
  }
  {
    const { mem, exp, id } = make()
    assert.throws(() => transitionTrial({ store: exp, id, to: 'verified', ctx: trust(), gate: userGate() }), (e) => e.code === 'INVALID_TRANSITION')
    exp.close(); mem.close()
  }
  {
    const { mem, exp, claim, id } = make()
    receipt(trust(), exp, claim, { grade: 'G3-A' })
    assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'success', ctx: trust(), gate: userGate() }).ok, true)
    assert.throws(() => transitionTrial({ store: exp, id, to: 'verified', ctx: trust(), gate: userGate() }), (e) => e.code === 'OBJECTIVE_EVIDENCE_REQUIRED')
    exp.close(); mem.close()
  }
  {
    const { mem, exp, claim, id } = make()
    receipt(trust({ hostAttestor: { id: 'u1', at: Date.now() } }), exp, claim, { grade: 'G3-M' })
    assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'success', ctx: trust(), gate: userGate() }).ok, true)
    assert.throws(() => transitionTrial({ store: exp, id, to: 'verified', ctx: trust(), gate: userGate() }), (e) => e.code === 'OBJECTIVE_EVIDENCE_REQUIRED')
    exp.close(); mem.close()
  }
  {
    const { mem, exp, claim, id } = make()
    receipt(trust(), exp, claim, { grade: 'G3-O', result: 'pass', hash: 'c' })
    receipt(trust(), exp, claim, { grade: 'G3-O', result: 'fail', hash: 'd' })
    assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'success', ctx: trust(), gate: userGate() }).ok, true)
    assert.throws(() => transitionTrial({ store: exp, id, to: 'verified', ctx: trust(), gate: userGate() }), (e) => e.code === 'OBJECTIVE_CONFLICT')
    exp.close(); mem.close()
  }
  {
    const { mem, exp, claim, id } = make()
    receipt(trust(), exp, claim, { grade: 'G3-O', result: 'pass', validator: validator('pass') })
    assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'success', ctx: trust(), gate: userGate() }).ok, true)
    assert.throws(() => transitionTrial({ store: exp, id, to: 'verified', validator: validator('fail'), ctx: trust(), gate: userGate() }), (e) => e.code === 'VALIDATOR_FAILED')
    exp.close(); mem.close()
  }
  {
    const { mem, exp, claim, id } = make()
    receipt(trust(), exp, claim, { grade: 'G3-O', result: 'pass', validator: validator('pass') })
    assert.equal(transitionTrial({ store: exp, id, to: 'outcome_recorded', outcome: 'success', ctx: trust(), gate: userGate() }).ok, true)
    assert.equal(transitionTrial({ store: exp, id, to: 'verified', validator: validator('pass'), ctx: trust(), gate: userGate() }).ok, true)
    const row = exp.getRow(id)
    assert.equal(row.taskOutcome, 'success')
    assert.equal(row.experienceVerification, 'verified')
    exp.close(); mem.close()
  }
  pass('A1-trial-verified-gate')
}

// ---------- A5：验证器语义 ----------
{
  const dir = tmp('validator')
  const mem = openMem(path.join(dir, 'memory.json'))
  const entry = mkEntry(mem)
  const exp = openExp(path.join(dir, 'experience.json'))
  exp.addExperience({ entry, payload: {} })
  const row = exp.rows('experience')[0]
  const expected = { validatorId: 'vpe', validatorVersion: '1.0.0', validatorConfigHash: 'a'.repeat(64) }
  assert.equal(evaluateG2({ entry, row, ctx: trust(), validator: validator('fail'), expectedValidator: expected, now }).code, 'VALIDATOR_FAILED')
  assert.equal(evaluateG2({ entry, row, ctx: trust(), validator: validator('unknown'), expectedValidator: expected, now }).code, 'UNKNOWN_RESULT')
  assert.equal(evaluateG2({ entry, row, ctx: trust(), validator: validator('pass'), expectedValidator: expected, now }).ok, true)
  exp.close(); mem.close()
  pass('A5-validator-semantics')
}

// ---------- A4：维护授权 ----------
{
  const dir = tmp('maint')
  const mem = openMem(path.join(dir, 'memory.json'))
  const entry = mkEntry(mem)
  const snap = createSnapshot({ sourceDir: dir, snapshotDir: path.join(dir, 'snap'), files: ['memory.json'], createdAt: now, storeEpoch: 1 })
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'))
  assert.equal(mem.replaceSnapshot(data, { gate: userGate() }).code, 'MAINTENANCE_REQUIRED')
  assert.equal(mem.replaceSnapshot(data, { gate: maintGate(), maintenanceAuth: { maintenance: true } }).code, 'INVALID_MAINTENANCE')
  assert.equal(mem.replaceSnapshot(data, { maintenanceAuth: ticket() }).code, 'MAINTENANCE_GATE_REQUIRED')
  assert.equal(mem.replaceSnapshot(data, { gate: userGate(), maintenanceAuth: ticket() }).code, 'MAINTENANCE_REQUIRED')
  const t = ticket()
  assert.equal(mem.replaceSnapshot(data, { gate: maintGate(), maintenanceAuth: t }).ok, true)
  // 过期 / 撤销
  const old = ticket(Date.now() - 120000)
  assert.equal(mem.replaceSnapshot(data, { gate: maintGate(), maintenanceAuth: old }).code, 'MAINTENANCE_EXPIRED')
  const revoked = ticket(); tickets.delete(revoked.id)
  assert.equal(mem.replaceSnapshot(data, { gate: maintGate(), maintenanceAuth: revoked }).code, 'INVALID_MAINTENANCE')
  // 维护态实例 gate 不得把 maintenance 传播到普通操作，也不得绕过维护凭据
  const relaxed = openMemoryStore({ file: path.join(dir, 'relaxed.json'), gate: maintGate(), maintenanceVerifier: verifier })
  assert.equal(relaxed.add({ layer: 'M2', kind: 'Fact', content: '普通写入', projectId: 'p1', actor: 'user' }, { gate: userGate() }).ok, true)
  assert.equal(relaxed.replaceSnapshot({ version: 1, entries: relaxed.all() }, { gate: maintGate() }).code, 'MAINTENANCE_REQUIRED')
  relaxed.close()
  mem.close()
  pass('A4-maintenance-gate')
}

// ---------- A6：回执恢复 ----------
{
  const dir = tmp('receipt-recover')
  const exp = openExp(path.join(dir, 'experience.json'))
  const claim = { claimId: 'rc1', taskId: 't1', executionId: 'e1', environment: 'isolated', conditions: ['offline'] }
  const base = { ...claim, artifactHash: 'e'.repeat(64), independent: true }
  // G3-M 无 attestor → 降级 G3-A
  const submitted = submitReceipt({ store: exp, claim, input: { ...base, grade: 'G3-M', result: 'pass' }, ctx: trust(), gate: userGate() })
  assert.equal(submitted.receipt.grade, 'G3-A')
  const rec = recoverReceipt({ store: exp, claim, input: { ...base, grade: 'G3-M', result: 'pass' }, ctx: trust() })
  assert.equal(rec.ok, true)
  assert.equal(rec.grade, 'G3-A')
  // 不能升级：显式 id 也不改级
  const rec2 = recoverReceipt({ store: exp, claim, input: { ...base, grade: 'G3-M', result: 'pass' }, ctx: trust({ hostAttestor: { id: 'u1', at: Date.now() } }), receiptId: submitted.receiptId })
  assert.equal(rec2.grade, 'G3-A')
  // 原本有 attestor 的 G3-M：恢复时不因当前缺 attestor 而降级
  const claim2 = { ...claim, claimId: 'rc2' }
  const m = submitReceipt({ store: exp, claim: claim2, input: { ...claim2, artifactHash: 'f'.repeat(64), grade: 'G3-M', result: 'pass' }, ctx: trust({ hostAttestor: { id: 'u2', at: Date.now() } }), gate: userGate() })
  const rec3 = recoverReceipt({ store: exp, claim: claim2, input: { ...claim2, artifactHash: 'f'.repeat(64), grade: 'G3-M', result: 'pass' }, ctx: trust() })
  assert.equal(rec3.grade, 'G3-M')
  // 权限撤销
  assert.equal(recoverReceipt({ store: exp, claim, input: { ...base, grade: 'G3-M', result: 'pass' }, ctx: trust({ visibleProjects: [] }) }).code, 'SCOPE_DENIED')
  exp.close()
  pass('A6-receipt-recover')
}

// ---------- A2：快照恢复 ----------
{
  const dir = tmp('snapshot')
  const data = path.join(dir, 'data'); fs.mkdirSync(data)
  const mem = openMem(path.join(data, 'memory.json'))
  const entry = mkEntry(mem)
  const exp = openExp(path.join(data, 'experience.json'))
  exp.addExperience({ entry, payload: {} })
  const before = sha256Bytes(fs.readFileSync(path.join(data, 'memory.json')))

  // 损坏 experience 但清单哈希匹配 → 输入校验失败，原数据不变
  const snap = path.join(dir, 'bad-exp'); fs.mkdirSync(snap)
  fs.copyFileSync(path.join(data, 'memory.json'), path.join(snap, 'memory.json'))
  fs.writeFileSync(path.join(snap, 'experience.json'), '{broken', 'utf8')
  const rows = ['memory.json', 'experience.json'].map((n) => ({ path: n, bytes: fs.statSync(path.join(snap, n)).size, sha256: sha256Bytes(fs.readFileSync(path.join(snap, n))) }))
  fs.writeFileSync(path.join(snap, 'manifest.json'), JSON.stringify(buildManifest(rows, { createdAt: now, storeEpoch: 1 })), 'utf8')
  const badExp = restoreSnapshot({ snapshotDir: snap, targetDir: data, memoryStore: mem, experienceStore: exp, gate: maintGate(), maintenanceAuth: ticket() })
  assert.equal(badExp.ok, false)
  assert.equal(badExp.code, 'RESTORE_PARSE_FAILED')
  assert.equal(sha256Bytes(fs.readFileSync(path.join(data, 'memory.json'))), before)

  // 结构非法 experience
  const snap2 = path.join(dir, 'bad-struct'); fs.mkdirSync(snap2)
  fs.copyFileSync(path.join(data, 'memory.json'), path.join(snap2, 'memory.json'))
  fs.writeFileSync(path.join(snap2, 'experience.json'), JSON.stringify({ schema: 'wrong', version: 1, rows: [] }), 'utf8')
  const rows2 = ['memory.json', 'experience.json'].map((n) => ({ path: n, bytes: fs.statSync(path.join(snap2, n)).size, sha256: sha256Bytes(fs.readFileSync(path.join(snap2, n))) }))
  fs.writeFileSync(path.join(snap2, 'manifest.json'), JSON.stringify(buildManifest(rows2, { createdAt: now, storeEpoch: 1 })), 'utf8')
  assert.equal(restoreSnapshot({ snapshotDir: snap2, targetDir: data, memoryStore: mem, experienceStore: exp, gate: maintGate(), maintenanceAuth: ticket() }).code, 'RESTORE_INVALID_EXPERIENCE')

  // memory.json 损坏
  const snapMem = path.join(dir, 'bad-memory'); fs.mkdirSync(snapMem)
  fs.writeFileSync(path.join(snapMem, 'memory.json'), '{"version":1,"entries":[', 'utf8')
  const rowsMem = [{ path: 'memory.json', bytes: fs.statSync(path.join(snapMem, 'memory.json')).size, sha256: sha256Bytes(fs.readFileSync(path.join(snapMem, 'memory.json'))) }]
  fs.writeFileSync(path.join(snapMem, 'manifest.json'), JSON.stringify(buildManifest(rowsMem, { createdAt: now, storeEpoch: 1 })), 'utf8')
  assert.equal(restoreSnapshot({ snapshotDir: snapMem, targetDir: data, memoryStore: mem, experienceStore: exp, gate: maintGate(), maintenanceAuth: ticket() }).code, 'RESTORE_PARSE_FAILED')

  // 首次写入失败：memoryStore 假失败，experience 不得写
  const snapValid = path.join(dir, 'valid')
  createSnapshot({ sourceDir: data, snapshotDir: snapValid, files: ['memory.json', 'experience.json'], createdAt: now, storeEpoch: 1 })
  let expWrites = 0
  const fakeExp = { replaceRows: () => { expWrites += 1; return { ok: true } } }
  const firstFail = restoreSnapshot({
    snapshotDir: snapValid, targetDir: data,
    memoryStore: { replaceSnapshot: () => ({ ok: false, code: 'SIM_MEMORY_FAILED' }) },
    experienceStore: fakeExp, gate: maintGate(), maintenanceAuth: ticket(),
  })
  assert.equal(firstFail.ok, false)
  assert.equal(firstFail.code, 'SIM_MEMORY_FAILED')
  assert.equal(expWrites, 0)

  // 第二次写入失败：内存写成功、经验写失败，返回失败并关闭 VPE
  fs.rmSync(path.join(data, 'vpe-recovery.json'), { force: true })
  const secondFail = restoreSnapshot({
    snapshotDir: snapValid, targetDir: data,
    memoryStore: { replaceSnapshot: () => ({ ok: true }) },
    experienceStore: { replaceRows: () => ({ ok: false, code: 'SIM_EXP_FAILED' }) },
    gate: maintGate(), maintenanceAuth: ticket(),
  })
  assert.equal(secondFail.ok, false)
  assert.equal(secondFail.code, 'SIM_EXP_FAILED')
  assert.equal(secondFail.vpeAvailable, false)
  assert.equal(readRecoveryState({ targetDir: data }).state, 'failed')
  assert.equal(readRecoveryState({ targetDir: data }).vpeAvailable, false)

  // 进程退出（in-progress 标记）→ 重启识别并阻断
  const markerPath = path.join(data, 'vpe-recovery.json')
  fs.writeFileSync(markerPath, JSON.stringify({ schema: 'vpe-recovery-v1', state: 'in-progress', at: Date.now() }), 'utf8')
  assert.equal(readRecoveryState({ targetDir: data }).vpeAvailable, false)
  assert.equal(restoreSnapshot({ snapshotDir: snapValid, targetDir: data, memoryStore: mem, experienceStore: exp, gate: maintGate(), maintenanceAuth: ticket() }).code, 'RECOVERY_BLOCKED')

  // 恢复中权限撤销：第一次 assert 通过，第二次失败
  const data2 = path.join(dir, 'data2'); fs.mkdirSync(data2)
  const mem2 = openMem(path.join(data2, 'memory.json'))
  const entry2 = mkEntry(mem2)
  const exp2 = openExp(path.join(data2, 'experience.json'))
  exp2.addExperience({ entry: entry2, payload: {} })
  const good = path.join(dir, 'good'); createSnapshot({ sourceDir: data2, snapshotDir: good, files: ['memory.json', 'experience.json'], createdAt: now, storeEpoch: 1 })
  let calls = 0
  const revokeGate = { decide: () => { calls += 1; return calls === 1 ? { ok: true, actor: 'user', confirmed: true, maintenance: true } : { ok: false, code: 'REVOKED' } } }
  const revoked = restoreSnapshot({ snapshotDir: good, targetDir: data2, memoryStore: mem2, experienceStore: exp2, gate: revokeGate, maintenanceAuth: ticket() })
  assert.equal(revoked.ok, false)
  assert.equal(revoked.vpeAvailable, false)
  exp2.close(); mem2.close()

  exp.close(); mem.close()
  pass('A2-snapshot-recovery')
}

console.log(JSON.stringify({ test: 'vpe-r1', status: 'PASS' }))
