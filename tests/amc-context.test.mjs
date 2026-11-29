// AMC-1/2 测试：稳定快照、任务召回、预算、缓存、默认关闭。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.mjs'
import {
  buildAmcSnapshot, createAmcController, AMC_BUDGETS, AMC_VERSION,
  memoryRevisionOf, latestUserText, eligible,
} from '../core/amc-context.mjs'
import { openMemoryStore, userGate } from '../core/index.mjs'

const now = 1700000000000
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `amc-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)
const ctx = (extra = {}) => ({ visibleProjects: ['p1'], projectId: 'p1', global: false, ...extra })
const session = {
  id: 's1', header: { cwd: 'B:\\DSH\\Agent\\amc-demo' },
  deriveMessages: () => [{
    role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: '发布审计 锁文件' }],
  }],
}
const add = (store, input) => {
  const res = store.add({
    layer: 'M2', kind: 'Fact', projectId: 'p1', actor: 'user',
    createdAt: now - 5000, validAt: now - 5000, status: 'active',
    verification: 'Verified', approval: 'Approved', approvedBy: 'user',
    ...input,
  }, { gate: userGate() })
  assert.equal(res.ok, true, res.code)
  return res.entry
}

{
  const dir = tmp('context')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  const rule = add(store, { layer: 'M4', kind: 'Rule', content: '发布前必须跑发布审计。' })
  const fact = add(store, { layer: 'M2', kind: 'Fact', content: '翰林院写锁文件是 memory.json.lock。' })
  const entriesAll = store.all()
  const snap = buildAmcSnapshot({ entries: entriesAll, ctx: ctx(), query: '发布审计 锁文件', now })
  assert.match(snap.text, /发布前必须跑发布审计/)
  assert.match(snap.text, /memory.json.lock/)
  assert.equal(snap.text.includes('at='), false)
  assert.ok(snap.stable.tokens <= AMC_BUDGETS.p0)
  assert.ok(snap.tokens <= AMC_BUDGETS.total)
  assert.equal(snap.fingerprint, buildAmcSnapshot({ entries: entriesAll, ctx: ctx(), query: '发布审计 锁文件', now }).fingerprint)
  // 无关查询不凑 Top-K
  const none = buildAmcSnapshot({ entries: entriesAll, ctx: ctx(), query: '今天北京天气怎么样？', now })
  assert.equal(none.recall.count, 0)
  // 权限过滤
  const hidden = buildAmcSnapshot({ entries: entriesAll, ctx: ctx({ visibleProjects: [] }), query: '发布审计', now })
  assert.equal(hidden.recall.count, 0)
  assert.equal(hidden.stable.count, 0)
  // 过期/归档/未验证不进入
  const expired = { ...fact, id: 'expired-1', invalidAt: now - 1 }
  const archived = { ...fact, id: 'archived-1', status: 'archived', lifecycle: 'Archived' }
  const unverified = { ...fact, id: 'unverified-1', verification: 'Unverified', approval: 'Pending', approvedBy: null }
  const filtered = buildAmcSnapshot({ entries: [expired, archived, unverified], ctx: ctx(), query: '发布审计', now })
  assert.equal(filtered.stable.count, 0)
  assert.equal(filtered.recall.count, 0)
  store.close()
  pass('AMC-1/2-snapshot')
}

{
  const dir = tmp('controller')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, { layer: 'M4', kind: 'Rule', content: '发布前必须跑发布审计。' })
  add(store, { layer: 'M2', kind: 'Fact', content: '翰林院写锁文件是 memory.json.lock。' })
  const controller = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now, authorize: () => true })
  const a = controller.render({ agent: { session } })
  const b = controller.render({ agent: { session } })
  assert.equal(a, b)
  assert.ok(controller.stats().cacheHits >= 1)
  assert.equal(latestUserText(session), '发布审计 锁文件')
  controller.revoke('s1')
  assert.equal(controller.render({ agent: { session } }), '')
  store.close()
  pass('AMC-cache-revoke')
}

{
  const dir = tmp('budget')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, { layer: 'M4', kind: 'Rule', content: '发布前必须跑发布审计。' })
  const controller = createAmcController({ store, config: { enabled: true, projectId: 'p1', cumulativeBudget: 0 }, now: () => now, authorize: () => true })
  controller.render({ agent: { session } })
  assert.equal(controller.stats().budgetBlocked, 1)
  store.close()
  pass('AMC-budget')
}

{
  const dir = tmp('plugin')
  const dataDir = path.join(dir, 'data')
  const contexts = []
  const tools = new Map()
  const routes = new Map()
  const services = new Map()
  const effects = []
  const makeCtx = () => ({
    provide: (n, i) => services.set(n, i),
    get: (n) => services.get(n),
    effect: (fn) => { effects.push(fn); return () => {} },
    tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    systemPrompt: { context: (c) => { contexts.push(c); return () => {} }, section: () => () => {} },
    inject: (_deps, cb) => cb({
      systemPrompt: { context: (c) => { contexts.push(c); return () => {} }, section: () => () => {} },
      connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
      effect: (fn) => { effects.push(fn); return () => {} },
    }),
    connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
  })
  // 默认关闭
  let c = makeCtx()
  plugin.apply(c, { dataDir, projectRoots: [{ root: dir, projectId: 'p1' }] })
  assert.equal(contexts.length, 0)
  assert.equal(services.has('hanlinAmc'), false)
  assert.equal(tools.size, 3)
  // 启用
  c = makeCtx()
  plugin.apply(c, { dataDir: path.join(dir, 'data2'), projectRoots: [{ root: dir, projectId: 'p1' }], amc: { enabled: true, projectId: 'p1' } })
  assert.equal(contexts.length, 1)
  assert.equal(contexts[0].name, 'hanlin:amc-memory')
  assert.equal(typeof contexts[0].text, 'function')
  assert.equal(tools.size, 3)
  assert.equal(routes.size, 11)
  assert.ok(services.has('hanlinAmc'))
  assert.equal(services.get('hanlinAmc').version, AMC_VERSION)
  const text = contexts[0].text({ agent: { session } })
  assert.equal(typeof text, 'string')
  pass('AMC-plugin-default-off')
}

console.log(JSON.stringify({ test: 'amc-context', status: 'PASS' }))

