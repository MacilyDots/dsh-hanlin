// AMC-R2：跨会话延续、压缩后恢复、结构化事件采集、确定性候选归纳。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.mjs'
import {
  createAmcController, buildAmcSnapshot, continuityEligible,
} from '../core/amc-context.mjs'
import { createEventCollector } from '../core/amc-events.mjs'
import { induceCandidates, candidateSubmission } from '../core/amc-induction.mjs'
import { openMemoryStore, userGate } from '../core/index.mjs'

const now0 = 1700000000000
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `amc-r2-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)
const ctx = { visibleProjects: ['p1'], projectId: 'p1', global: false }
const session = (id = 's1', cwd = 'B:\\DSH\\Agent\\amc-demo') => ({
  id, header: { cwd },
  deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '发布审计 锁文件' }] }],
})
const add = (store, input) => {
  const r = store.add({
    layer: 'M2', kind: 'Fact', projectId: 'p1', actor: 'user',
    createdAt: now0 - 5000, validAt: now0 - 5000, status: 'active',
    verification: 'Verified', approval: 'Approved', approvedBy: 'user', ...input,
  }, { gate: userGate() })
  assert.equal(r.ok, true, r.code)
  const v = store.verify(r.entry.id, { gate: userGate() })
  assert.equal(v.ok, true, v.code)
  return v.entry
}

// WP-C：项目延续只允许项目级长期记忆，旧会话/过期/未验证不进入
{
  const dir = tmp('continuity')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, { layer: 'M4', kind: 'Rule', content: '项目约束：发布前跑审计。' })
  add(store, { layer: 'M3', kind: 'Decision', content: '已确认决策：先修 P0 再发布。' })
  add(store, { layer: 'M2', kind: 'Fact', content: '项目事实：锁文件是 memory.json.lock。' })
  add(store, { layer: 'M2', kind: 'Fact', content: '旧会话事实：不得跨会话注入。', sessionId: 'old-session' })
  add(store, { layer: 'M3', kind: 'Decision', content: '过期决策：不应注入。', invalidAt: now0 - 1 })
  const entries = store.all()
  const snap = buildAmcSnapshot({ entries, ctx, query: '发布审计', now: now0 })
  assert.match(snap.text, /项目约束/)
  assert.match(snap.text, /已确认决策/)
  assert.match(snap.text, /项目事实/)
  assert.equal(snap.text.includes('旧会话事实'), false)
  assert.equal(snap.text.includes('过期决策'), false)
  assert.equal(continuityEligible(entries.find((e) => e.sessionId === 'old-session'), ctx, now0), false)
  // 未验证候选不得制造快照抖动或预算重复扣减
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => true })
  const before = c.render({ agent: { session: session() } })
  const budget = c.budgetFor('s1')
  store.add({ layer: 'M2', kind: 'Fact', content: '未验证候选：不应改变快照。', projectId: 'p1', actor: 'user' }, { gate: userGate() })
  const after = c.render({ agent: { session: session() } })
  assert.equal(after, before)
  assert.deepEqual(c.budgetFor('s1'), budget)
  store.close()
  pass('R2-WP-C-continuity')
}

// WP-B：compaction 后清缓存、重新装配、预算不重复扣
{
  const dir = tmp('compaction')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, { layer: 'M4', kind: 'Rule', content: '发布前必须跑发布审计。' })
  const c = createAmcController({
    store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => true,
  })
  const before = c.render({ agent: { session: session() } })
  const budget1 = c.budgetFor('s1')
  assert.ok(before.length > 0)
  assert.ok(c.stats().cacheSizes.hit > 0)
  const r = c.onCompaction('s1', 'compaction/end')
  assert.equal(r.ok, true)
  assert.deepEqual(c.stats().cacheSizes, { retrieval: 0, hit: 0, text: 0 })
  const after = c.render({ agent: { session: session() } })
  assert.equal(after, before)
  assert.deepEqual(c.budgetFor('s1'), budget1)
  assert.equal(c.stats().compactions.s1, 1)
  store.close()
  pass('R2-WP-B-compaction-recovery')
}

// WP-D：结构化事件采集，不落正文，幂等，有界
{
  const dir = tmp('events')
  const file = path.join(dir, 'events.jsonl')
  const c = createEventCollector({ file, now: () => now0, maxEvents: 10 })
  const e1 = { seq: 1, type: 'tool/result', tool: { name: 'pwsh' }, status: 'completed', exitCode: 0, result: { text: 'SECRET-RAW-OUTPUT' } }
  assert.equal(c.observe({ id: 's1' }, e1).ok, true)
  assert.equal(c.observe({ id: 's1' }, e1).duplicate, true)
  assert.equal(c.list().length, 1)
  assert.equal(fs.readFileSync(file, 'utf8').includes('SECRET-RAW-OUTPUT'), false)
  c.observe({ id: 's1' }, { seq: 2, type: 'tool/error', tool: { name: 'pwsh' }, status: 'failed', error: { code: 'E_FAIL' }, result: { text: 'SECRET-2' } })
  assert.equal(c.list().length, 2)
  assert.equal(c.stats().events, 2)
  const c2 = createEventCollector({ file, now: () => now0 })
  assert.equal(c2.observe({ id: 's1' }, e1).duplicate, true)
  const boundedFile = path.join(dir, 'bounded.jsonl')
  const c3 = createEventCollector({ file: boundedFile, now: () => now0, maxEvents: 2 })
  for (const seq of [1, 2, 3]) c3.observe({ id: 's1' }, { seq, type: 'compaction/end' })
  assert.equal(c3.list().length, 2)
  c.close(); c2.close(); c3.close()
  pass('R2-WP-D-events')
}

// WP-E：候选默认非可信、语义分离、不自动晋级 M4、不自动提交
{
  const events = [
    { schema: 'amc-event-v1', id: 'e1', sessionId: 's1', seq: 1, type: 'tool/result', tool: 'pwsh', status: 'completed', exitCode: 0, resultDigest: 'a' },
    { schema: 'amc-event-v1', id: 'e2', sessionId: 's1', seq: 2, type: 'tool/error', tool: 'pwsh', status: 'failed', errorCode: 'E_FAIL', resultDigest: 'b' },
  ]
  const candidates = induceCandidates(events, { now: () => now0 })
  assert.equal(candidates.length, 2)
  assert.equal(candidates[0].kind, 'Fact')
  assert.equal(candidates[1].kind, 'Hypothesis')
  for (const c of candidates) {
    assert.equal(c.layer, 'M1')
    assert.equal(c.status, 'candidate')
    assert.equal(c.lifecycle, 'Draft')
    assert.equal(c.verification, 'Unverified')
    assert.equal(c.approval, 'Pending')
    assert.equal(c.reviewRequired, true)
    assert.notEqual(c.layer, 'M4')
  }
  const sub = candidateSubmission(candidates[0])
  assert.equal(sub.requiresHumanReview, true)
  assert.equal(sub.submission.layer, 'M1')
  pass('R2-WP-E-induction')
}

// 插件：capture/induction 默认关闭；启用后只注册 session/event，不新增工具/路由
{
  const dir = tmp('plugin')
  const dataDir = path.join(dir, 'data')
  const handlers = new Map()
  const tools = new Map()
  const routes = new Map()
  const services = new Map()
  const effects = []
  const makeCtx = () => ({
    provide: (n, i) => services.set(n, i),
    get: (n) => services.get(n),
    on: (name, fn) => { handlers.set(name, fn); return () => handlers.delete(name) },
    effect: (fn) => { effects.push(fn); return () => {} },
    tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    inject: (_deps, cb) => cb({
      systemPrompt: { context: () => () => {}, section: () => () => {} },
      connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
      effect: (fn) => { effects.push(fn); return () => {} },
    }),
  })
  plugin.apply(makeCtx(), { dataDir, projectRoots: [{ root: dir, projectId: 'p1' }], amc: { enabled: true, capture: { enabled: true }, induction: { enabled: true } } })
  assert.equal(typeof handlers.get('session/event'), 'function')
  assert.equal(tools.size, 3)
  assert.equal(routes.size, 11)
  handlers.get('session/event')({ id: 's1' }, { seq: 1, type: 'tool/result', tool: { name: 'pwsh' }, status: 'completed', exitCode: 0, result: { text: 'SECRET' } })
  assert.equal(services.get('hanlinAmc').events().length, 1)
  assert.equal(services.get('hanlinAmc').candidates().length, 1)
  assert.equal(services.get('hanlinAmc').candidates()[0].layer, 'M1')
  for (const fn of effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  pass('R2-plugin-capture-induction')
}

console.log(JSON.stringify({ test: 'amc-r2', status: 'PASS' }))
