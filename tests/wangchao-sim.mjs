// WP07-B：模拟王朝调用方（首辅 / 都察院 / 任期）对接 Bridge Contract v1。
// 全部身份来自"宿主"持有的 token→grant 表，请求自报的角色、任期、权限一律不采信。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openMemoryStore } from '../core/memory-store.mjs'
import { userGate } from '../core/policy.mjs'
import { createBridge, BRIDGE_CONTRACT_VERSION, getCapabilities } from '../core/bridge.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-wc-'))
const file = path.join(dir, 'memory.json')
const owner = userGate({ confirmed: true, projectId: 'project-alpha' })
// Legacy single-writer simulation: keep one persistent writer epoch.
const store = openMemoryStore({ file, gate: owner, lockMode: 'exclusive' })
const epoch = () => store.writerInfo().epoch

/** 宿主侧：token 绑定身份与任期。模型无法伪造，因为它拿不到这张表。 */
function makeHost() {
  const grants = new Map()
  const host = {
    issue(token, grant) { grants.set(token, grant); return token },
    update(token, patch) { grants.set(token, { ...grants.get(token), ...patch }) },
    revoke(token) { grants.delete(token) },
    async resolveTrustedContext({ hostContext }) {
      const grant = grants.get(hostContext)
      if (!grant) return { ok: false, code: 'UNAUTHORIZED', message: '未知调用方' }
      return { ok: true, ...grant }
    },
  }
  return host
}

const host = makeHost()
const bridge = createBridge({ store, resolveTrustedContext: host.resolveTrustedContext })
const req = (payload = {}) => ({ contractVersion: BRIDGE_CONTRACT_VERSION, ...payload })
const chiefGrant = {
  identity: 'agent', active: true, sessionId: 'session-chief-1', termId: 'term-7',
  termEpoch: 7, writerEpoch: epoch(), visibleProjects: ['project-alpha'], global: false,
  projectId: 'project-alpha', canSubmitCandidate: true,
  allowedCapabilities: ['search', 'getEntry', 'getRuleSnapshot', 'getChangesSince', 'submitCandidate'],
}
host.issue('chief-token-1', chiefGrant)
host.issue('censor-token-1', { ...chiefGrant, sessionId: 'session-censor-1', canSubmitCandidate: false, visibleProjects: ['project-alpha'], allowedCapabilities: ['search', 'getEntry', 'getRuleSnapshot', 'getChangesSince'] })
host.issue('isolated-token', { ...chiefGrant, sessionId: 'session-isolated-1', canSubmitCandidate: false, visibleProjects: [], allowedCapabilities: ['search', 'getEntry', 'getRuleSnapshot', 'getChangesSince'] })
host.issue('user-token-1', { ...chiefGrant, identity: 'user', sessionId: 'session-user-1', canSubmitCandidate: true, allowedCapabilities: [...getCapabilities().capabilities] })

try {
  // 0. 能力发现：显式版本协商 + 能力/限制/错误码，不靠版本字符串猜能力。
  const caps = bridge.getCapabilities()
  assert.equal(caps.contractVersion, 1)
  assert.deepEqual([...caps.capabilities].sort(), ['getCapabilities', 'getChangesSince', 'getEntry', 'getRuleSnapshot', 'search', 'submitCandidate'])
  assert.ok(caps.limits.searchLimitMax > 0 && caps.errorCodes.includes('VERSION_MISMATCH'))
  const hs = bridge.handshake({ versions: [1], capabilities: ['search', 'verify', 'autoVerify'] })
  assert.equal(hs.ok, true)
  assert.deepEqual(hs.capabilities, ['search'])
  assert.deepEqual(hs.unsupported.sort(), ['autoVerify', 'verify'])
  assert.equal(bridge.handshake({ versions: [2] }).ok, false)

  // 1. 种子数据（用户侧写入并确认）。
  const seed = store.add({ layer: 'M2', kind: 'Fact', content: 'dsh-hanlin 的数据目录位于 profile 下的 hanlin-data。', projectId: 'project-alpha' }, { gate: owner })
  assert.equal(store.verify(seed.entry.id, { gate: owner }).ok, true)
  const other = store.add({ layer: 'M2', kind: 'Fact', content: '其他项目的私密事实不应被首辅看到。', projectId: 'project-other' }, { gate: owner })
  assert.equal(store.verify(other.entry.id, { gate: owner }).ok, true)
  store.add({ layer: 'M4', kind: 'Rule', content: '生成任何报告前必须先跑发布审计。', projectId: 'project-alpha' }, { gate: owner })
  const ruleId = store.all().find((e) => e.layer === 'M4').id
  assert.equal(store.verify(ruleId, { gate: owner }).ok, true)

  // 2. 正常检索：只返回授权项目内条目。
  const found = await bridge.search(req({ q: 'hanlin-data' }), 'chief-token-1')
  assert.equal(found.ok, true)
  assert.ok(found.entries.every((e) => e.projectId === 'project-alpha'))
  assert.ok(!found.entries.some((e) => e.id === other.entry.id), '跨项目条目不得出现在结果里')
  const probe = await bridge.search(req({ q: '其他项目的私密事实' }), 'chief-token-1')
  assert.ok(probe.entries.every((e) => e.projectId === 'project-alpha'), '结果集必须全部落在授权项目内')
  assert.ok(!probe.entries.some((e) => e.id === other.entry.id), '跨项目不可见')

  // 3. 越权读取：范围外条目按不存在处理，不泄漏存在性。
  assert.equal((await bridge.getEntry(req({ id: other.entry.id }), 'chief-token-1')).error.code, 'NOT_FOUND')

  // 4a. 越权字段：请求自报 project/actor/verified/locked 必须被拒，不能"改写成合法值"偷偷通过。
  const escalated = await bridge.submitCandidate(req({
    entry: {
      layer: 'M2', kind: 'Fact', content: '首辅观察：候选必须经人审才生效。',
      actor: 'user', approval: 'Approved', verification: 'Verified', status: 'active', locked: true,
      scope: 'global', projectId: 'project-other',
    },
  }), 'chief-token-1')
  assert.equal(escalated.ok, false)
  assert.ok(['SCOPE_DENIED', 'SOURCE_MISMATCH'].includes(escalated.error.code), escalated.error.code)

  // 4b. 合法提交：只带内容与层/类型，项目范围与来源都由可信 grant 决定。
  const submitted = await bridge.submitCandidate(req({
    entry: { layer: 'M2', kind: 'Fact', content: '首辅观察：候选必须经人审才生效。' },
  }), 'chief-token-1')
  assert.equal(submitted.ok, true)
  const stored = store.all().find((e) => e.id === submitted.entry.id)
  assert.equal(stored.status, 'candidate', '提交后必须是候选')
  assert.equal(stored.verification, 'Unverified')
  assert.equal(stored.locked, false)
  assert.equal(stored.approvedBy, null)
  assert.equal(stored.projectId, 'project-alpha', '项目范围取自可信 grant')
  assert.equal(stored.scope, 'project')

  // 5. 不得自动晋升：Bridge 不暴露 verify/setLock/supersede/archive/reject/restore。
  for (const method of ['verify', 'setLock', 'supersede', 'archive', 'reject', 'restore', 'approve', 'autoVerify']) {
    assert.equal(typeof bridge[method], 'undefined', `Bridge 不得暴露 ${method}`)
  }
  // 重复提交同一内容：幂等返回既有条目，不产生第二条候选。
  const before = store.all().length
  const again = await bridge.submitCandidate(req({ entry: { layer: 'M2', kind: 'Fact', content: 'dsh-hanlin 的数据目录位于 profile 下的 hanlin-data。' } }), 'chief-token-1')
  assert.equal(again.ok, true)
  assert.equal(again.duplicate, true)
  assert.equal(again.dedupe, 'EXACT_ACTIVE')
  assert.equal(store.all().length, before, '幂等重复不得新建条目')

  // 6. 都察院：允许诊断性读取，但不得提交候选，也不得看到范围外条目。
  const censor = await bridge.submitCandidate(req({ entry: { layer: 'M2', kind: 'Fact', content: '都察院不应能提交记忆。' } }), 'censor-token-1')
  assert.equal(censor.error.code, 'CAPABILITY_DENIED')
  const censorRead = await bridge.search(req({ q: 'hanlin-data' }), 'censor-token-1')
  assert.equal(censorRead.ok, true, '诊断读取应放行')
  assert.ok(!censorRead.entries.some((e) => e.id === other.entry.id), '诊断读取仍受项目范围约束')
  const isolated = await bridge.search(req({ q: 'hanlin-data' }), 'isolated-token')
  assert.equal(isolated.ok, true)
  assert.equal(isolated.entries.length, 0, '未授予任何项目时看不到条目')

  // 7. M4 律令快照：只有 active + Verified 的 Rule，按 id 稳定排序并带 revision。
  const rules = await bridge.getRuleSnapshot(req(), 'chief-token-1')
  assert.equal(rules.ok, true)
  assert.equal(rules.entries.length, 1)
  assert.equal(rules.entries[0].id, ruleId)
  assert.ok(rules.entries[0].revision)
  assert.equal((await bridge.getRuleSnapshot(req(), 'censor-token-1')).entries.length, 1)

  // 8. 变更流：首次全量 + token，之后只返回变化的条目。
  const snapshot1 = await bridge.getChangesSince(req(), 'chief-token-1')
  assert.equal(snapshot1.ok, true)
  assert.equal(snapshot1.full, true)
  store.verify(stored.id, { gate: owner })
  const delta = await bridge.getChangesSince(req({ token: snapshot1.token }), 'chief-token-1')
  assert.equal(delta.full, false)
  assert.deepEqual(delta.entries.map((e) => e.id), [stored.id])
  assert.equal((await bridge.getChangesSince(req({ token: snapshot1.token }), 'user-token-1')).error.code, 'STALE_TOKEN', 'token 绑定调用方范围')

  // 9. 任期切换：旧 termEpoch 的请求必须被拒（迟到提交、换届）。
  host.update('chief-token-1', { termId: 'term-8', termEpoch: 8, writerEpoch: epoch() })
  assert.equal((await bridge.search(req({ q: 'hanlin-data', termEpoch: 7 }), 'chief-token-1')).error.code, 'STALE_TERM_EPOCH')
  assert.equal((await bridge.submitCandidate(req({ termEpoch: 7, entry: { layer: 'M2', kind: 'Claim', content: '旧任期的迟到提交。' } }), 'chief-token-1')).error.code, 'STALE_TERM_EPOCH')
  host.update('chief-token-1', { ended: true, active: false })
  assert.equal((await bridge.submitCandidate(req({ entry: { layer: 'M2', kind: 'Claim', content: '任期结束后不得提交。' } }), 'chief-token-1')).error.code, 'TERM_ENDED')

  // 10. 撤权与未知调用方。
  host.revoke('user-token-1')
  assert.equal((await bridge.search(req({}), 'user-token-1')).error.code, 'UNAUTHORIZED')
  assert.equal((await bridge.search(req({}), 'forged-token')).error.code, 'UNAUTHORIZED')

  // 11. 契约版本不一致必须明确拒绝，不隐式降级。
  assert.equal((await bridge.search({ contractVersion: 2, q: 'x' }, 'chief-token-1')).error.code, 'VERSION_MISMATCH')

  // 12. 并发写入：同一文件第二个 store 必须被拒。
  assert.equal(store.search({ q: 'hanlin-data' }).length > 0, true, '并发场景前先确认检索可用')
  assert.throws(() => openMemoryStore({ file, gate: owner, lockMode: 'exclusive' }), (e) => e.code === 'LOCK_HELD')

  // 13. 崩溃恢复：残留临时文件时 fail-closed，不猜状态。
  store.close()
  fs.writeFileSync(`${file}.deadbeef.tmp`, '{"half":true}')
  assert.throws(() => openMemoryStore({ file, gate: owner, lockMode: 'exclusive' }), /ORPHAN_TMP|不可确认/)
  fs.rmSync(`${file}.deadbeef.tmp`, { force: true })
  const reopened = openMemoryStore({ file, gate: owner, lockMode: 'exclusive' })
  assert.equal(reopened.all().length > 0, true, '清理残留后数据完好')
  reopened.close()

  console.log(JSON.stringify({
    test: 'wangchao-bridge-sim', status: 'PASS',
    capabilitiesDiscovered: true, crossProjectDenied: true, candidateOnly: true,
    noAutoVerifySurface: true, idempotentDuplicate: true, censorReadOnly: true,
    ruleSnapshot: true, changeStream: true, staleTermRejected: true, termEndedRejected: true,
    revokedAndForgedRejected: true, versionMismatch: true, concurrentWriterDenied: true,
    orphanTmpFailClosed: true,
  }, null, 2))
} finally {
  try { store.close() } catch {}
}
