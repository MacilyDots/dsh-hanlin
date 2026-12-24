import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkMemory, STALE_POLICY_DEFAULTS } from '../core/memory-checkup.mjs'
import { openMemoryStore } from '../core/memory-store.mjs'
import { userGate } from '../core/policy.mjs'

const NOW = 2_000_000_000_000
const DAY = 86_400_000
const pid = 'proj-wp3'
const mk = (id, extra = {}) => ({
  id, layer: 'M2', kind: 'Fact', type: 'Fact', scope: 'project', projectId: pid,
  title: `主题 ${id}`, content: `内容 ${id}`, status: 'active', lifecycle: 'Active',
  verification: 'Verified', verified: 'verified', approval: 'Approved', approvedBy: 'user',
  actor: 'user', locked: false, source: { kind: 'project_fact', projectId: pid, ref: `fixture/${id}` },
  validAt: 100, invalidAt: null, archivedAt: null, createdAt: 100, expiredAt: null, updatedAt: NOW,
  ...extra,
})
const rows = [
  // 1) 超过 14 天未更新的 M1 进行态任务
  mk('task-old', { layer: 'M1', kind: 'Claim', type: 'Claim', title: '进行中任务', content: '旧任务', updatedAt: NOW - 15 * DAY }),
  mk('task-fresh', { layer: 'M1', kind: 'Claim', type: 'Claim', title: '新任务', content: '新任务', updatedAt: NOW - 13 * DAY }),
  mk('task-draft', { layer: 'M1', kind: 'Claim', type: 'Claim', title: '草稿任务', content: '草稿', status: 'candidate', lifecycle: 'Draft', updatedAt: NOW - 30 * DAY }),
  // 2) 同题冲突组中较旧的 Active 条目
  mk('conflict-old', { title: '同一主题', content: '旧结论', updatedAt: NOW - 10 * DAY }),
  mk('conflict-new', { title: '同一主题', content: '新结论', updatedAt: NOW - 1 * DAY }),
  // 3) 接近 / 到达系统过期或业务失效边界
  mk('exp-near', { title: '即将业务失效', content: '即将过期', invalidAt: NOW + 3 * DAY }),
  mk('exp-reached', { title: '系统已过期', content: '已过期', expiredAt: NOW - 1 * DAY }),
  mk('exp-far', { title: '远未到期', content: '远未到期', invalidAt: NOW + 30 * DAY }),
  mk('exp-candidate', { title: '候选过期', content: '候选', status: 'candidate', lifecycle: 'Draft', invalidAt: NOW - 1 * DAY }),
  // 撤权条目：isAllowed=false 时不得出现在任何建议中
  mk('hidden', { title: '隐藏条目', content: '隐藏', updatedAt: NOW - 30 * DAY, invalidAt: NOW - 1 * DAY }),
]
const before = JSON.stringify(rows)
const store = { all: () => rows }
const report = checkMemory(store, { now: NOW, isAllowed: (e) => e.id !== 'hidden' })

// 原有体检字段保持可用且准确
assert.equal(report.ok, true)
assert.equal(report.checkedAt, NOW)
assert.deepEqual(report.stalePolicy, { staleM1Days: 14, expiryWarnDays: 7 })
assert.equal(STALE_POLICY_DEFAULTS.staleM1Days, 14)
assert.equal(STALE_POLICY_DEFAULTS.expiryWarnDays, 7)

const byCode = (code) => report.staleCandidates.filter((c) => c.reasonCode === code)
// M1 陈旧任务：只命中 task-old，且只给建议不执行。
const m1 = byCode('M1_TASK_STALE')
assert.deepEqual(m1.map((c) => c.id), ['task-old'])
assert.equal(m1[0].recommendedAction, 'review')
assert.equal(m1[0].ageDays, 15)
assert.match(m1[0].message, /15 天未更新/)
assert.equal(m1[0].layer, 'M1')
// 冲突较旧 Active：只命中 conflict-old，指向较新的 conflict-new。
const conflict = byCode('CONFLICT_OLDER_ACTIVE')
assert.deepEqual(conflict.map((c) => c.id), ['conflict-old'])
assert.equal(conflict[0].recommendedAction, 'supersede')
assert.equal(conflict[0].newerId, 'conflict-new')
assert.match(conflict[0].message, /conflict-new/)
assert.equal(conflict.some((c) => c.id === 'conflict-new'), false, '较新的 Active 条目不应被建议退场')
// 到期边界：接近或到达都要提示；已到达标记 alreadyReached。
const expiry = byCode('EXPIRY_BOUNDARY')
const expNear = expiry.filter((c) => c.id === 'exp-near')
assert.equal(expNear.length, 1)
assert.equal(expNear[0].boundary, 'invalidAt')
assert.equal(expNear[0].boundaryAt, NOW + 3 * DAY)
assert.equal(expNear[0].alreadyReached, false)
assert.equal(expNear[0].daysLeft, 3)
assert.equal(expNear[0].recommendedAction, 'archive')
const expReached = expiry.filter((c) => c.id === 'exp-reached')
assert.equal(expReached.length, 1)
assert.equal(expReached[0].boundary, 'expiredAt')
assert.equal(expReached[0].alreadyReached, true)
assert.equal(expReached[0].recommendedAction, 'archive')
assert.equal(expiry.some((c) => c.id === 'exp-far'), false, '超过预警窗口的条目不应提示')
assert.equal(expiry.some((c) => c.id === 'task-draft' || c.id === 'exp-candidate'), false, 'candidate 不按 Active 退场规则误报')
assert.equal(report.staleCandidates.some((c) => c.id === 'hidden'), false, '撤权条目不得出现在退场建议中')
assert.equal(report.staleCandidates.some((c) => c.id === 'task-fresh'), false)

// 每条建议的字段契约
for (const c of report.staleCandidates) {
  assert.equal(typeof c.id, 'string')
  assert.equal(typeof c.reasonCode, 'string')
  assert.ok(['archive', 'supersede', 'review'].includes(c.recommendedAction))
  assert.equal(typeof c.message, 'string')
  assert.ok(c.message.length > 0)
  assert.ok(/[\u4e00-\u9fff]/.test(c.message), '说明必须是简明中文')
}

// 只读：store 条目未被改写，且输入顺序不影响输出（确定性排序）。
assert.equal(JSON.stringify(rows), before, 'checkup 不得修改任何条目')
const reversed = checkMemory({ all: () => [...rows].reverse() }, { now: NOW, isAllowed: (e) => e.id !== 'hidden' })
assert.deepEqual(reversed.staleCandidates, report.staleCandidates)
assert.deepEqual(reversed.stalePolicy, report.stalePolicy)

// 阈值可配置且严格校验
const strict = checkMemory(store, { now: NOW, isAllowed: (e) => e.id !== 'hidden', staleM1Days: 20, expiryWarnDays: 1 })
assert.equal(strict.staleCandidates.some((c) => c.reasonCode === 'M1_TASK_STALE'), false, '15 天 < 20 天阈值时不应报陈旧任务')
assert.equal(strict.staleCandidates.filter((c) => c.id === 'exp-near').length, 0, '3 天 > 1 天预警窗口时不应报到期')
assert.throws(() => checkMemory(store, { now: NOW, staleM1Days: -1 }), /staleM1Days/)
assert.throws(() => checkMemory(store, { now: NOW, expiryWarnDays: Number.NaN }), /expiryWarnDays/)

// isAllowed 抛错 / 返回非 true：条目被排除，不产生建议。
const denied = checkMemory(store, { now: NOW, isAllowed: () => { throw new Error('revoked') } })
assert.deepEqual(denied.staleCandidates, [])
assert.equal(denied.stats.total, 0)

// 文件后端只读：checkMemory 前后 memory.json 字节与 store 快照不变。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-wp3-checkup-'))
try {
  const file = path.join(dir, 'memory.json')
  const gate = userGate({ source: 'wp3-test' })
  const live = openMemoryStore({ file, gate })
  try {
    const added = live.add({ layer: 'M2', kind: 'Fact', title: '测试事实', content: '只读体检', projectId: pid }, { gate })
    assert.equal(added.ok, true)
    const fileBytes = fs.readFileSync(file)
    const snapshot = live.snapshot()
    const liveReport = checkMemory(live, { now: NOW, isAllowed: () => true })
    assert.equal(liveReport.ok, true)
    assert.ok(Array.isArray(liveReport.staleCandidates))
    assert.deepEqual(fs.readFileSync(file), fileBytes, 'checkMemory 不得写盘')
    assert.deepEqual(live.snapshot(), snapshot, 'checkMemory 不得改变 store 快照')
  } finally {
    live.close()
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(JSON.stringify({
  test: 'dreaming-wp3', status: 'PASS', staleCandidates: report.staleCandidates.length,
  reasonCodes: [...new Set(report.staleCandidates.map((c) => c.reasonCode))],
}))
