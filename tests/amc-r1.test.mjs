// AMC-1/2-R1 定向负向测试：统一授权、时间有效期、缓存清理、预算准确性。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.mjs'
import { createAmcController, buildAmcSnapshot, AMC_BUDGETS } from '../core/amc-context.mjs'
import { openMemoryStore, userGate } from '../core/index.mjs'

const now0 = 1700000000000
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `amc-r1-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)
const session = (id, text = '发布审计 锁文件') => ({
  id, header: { cwd: 'B:\\DSH\\Agent\\amc-demo' },
  deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }],
})
const add = (store, content, patch = {}) => {
  const r = store.add({
    layer: 'M2', kind: 'Fact', content, projectId: 'p1', actor: 'user',
    createdAt: now0 - 5000, validAt: now0 - 5000, status: 'active',
    verification: 'Verified', approval: 'Approved', approvedBy: 'user', ...patch,
  }, { gate: userGate() })
  assert.equal(r.ok, true, r.code)
  return r.entry
}
const ctx = (sessionId, extra = {}) => ({
  sessionId, session: session(sessionId), projectId: 'p1', visibleProjects: ['p1'], global: false, ...extra,
})

// 1. 已撤权会话：稳定 + 动态均不得注入
{
  const dir = tmp('revoked')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  add(store, '翰林院写锁文件是 memory.json.lock。')
  let allowed = false
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => allowed })
  assert.equal(c.render({ agent: { session: session('s1') } }), '')
  allowed = true
  const text = c.render({ agent: { session: session('s1') } })
  assert.match(text, /发布审计/)
  allowed = false
  assert.equal(c.render({ agent: { session: session('s1') } }), '')
  store.close()
  pass('R1-01-revoked-stable-and-dynamic')
}

// 2. 缓存命中后撤权
{
  const dir = tmp('cache-revoke')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  let allowed = true
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => allowed })
  assert.ok(c.render({ agent: { session: session('s1') } }).length > 0)
  allowed = false
  assert.equal(c.render({ agent: { session: session('s1') } }), '')
  store.close()
  pass('R1-01-cache-hit-then-revoke')
}

// 3. 检索与返回之间撤权：第二次授权检查必须生效
{
  const dir = tmp('mid-revoke')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  let calls = 0
  const c = createAmcController({
    store, config: { enabled: true, projectId: 'p1' }, now: () => now0,
    authorize: () => { calls += 1; return calls === 1 },
  })
  assert.equal(c.render({ agent: { session: session('s1') } }), '')
  assert.ok(calls >= 2)
  store.close()
  pass('R1-01-revoke-between-retrieve-and-return')
}

// 4. 授权异常 / 缺失上下文：fail-closed
{
  const dir = tmp('auth-error')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  const c = createAmcController({
    store, config: { enabled: true, projectId: 'p1' }, now: () => now0,
    authorize: () => { throw new Error('auth backend unavailable') },
  })
  assert.equal(c.render({ agent: { session: session('s1') } }), '')
  assert.ok(c.stats().authError >= 1)
  const noSession = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => true })
  assert.equal(noSession.render({ agent: { session: { id: null, header: {} } } }), '')
  store.close()
  pass('R1-01-auth-error-and-missing-context')
}

// 5. 稳定条目跨越 invalidAt：revision 不变也必须退出
{
  const dir = tmp('expiry-stable')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '安全授权规则：只允许只读。', { layer: 'M4', kind: 'Rule', invalidAt: now0 + 1000 })
  let clock = now0
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => clock, authorize: () => true })
  assert.match(c.render({ agent: { session: session('s1') } }), /安全授权规则/)
  clock = now0 + 2000
  const after = c.render({ agent: { session: session('s1') } })
  assert.equal(after.includes('安全授权规则'), false)
  store.close()
  pass('R1-02-stable-expiry')
}

// 6. 混合稳定 + 动态失效：两者都退出
{
  const dir = tmp('expiry-mixed')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '稳定规则：发布审计。', { layer: 'M4', kind: 'Rule', invalidAt: now0 + 1000 })
  add(store, '动态事实：写锁文件。', { invalidAt: now0 + 1000 })
  let clock = now0
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => clock, authorize: () => true })
  const before = c.render({ agent: { session: session('s1') } })
  assert.match(before, /稳定规则/)
  assert.match(before, /动态事实/)
  clock = now0 + 2000
  const after = c.render({ agent: { session: session('s1') } })
  assert.equal(after.includes('稳定规则'), false)
  assert.equal(after.includes('动态事实'), false)
  store.close()
  pass('R1-02-mixed-expiry')
}

// 7. clear(sessionId) 必须清 hitCache，且不清预算
{
  const dir = tmp('clear')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => true })
  c.render({ agent: { session: session('s1') } })
  const before = c.stats().cacheSizes
  assert.ok(before.hit > 0)
  const budget = c.budgetFor('s1')
  c.clear('s1')
  const after = c.stats().cacheSizes
  assert.equal(after.hit, 0)
  assert.equal(after.text, 0)
  assert.deepEqual(c.budgetFor('s1'), budget)
  store.close()
  pass('R1-03-clear-hitcache-budget-retained')
}

// 8. 会话隔离：clear s1 不影响 s2
{
  const dir = tmp('isolation')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => true })
  c.render({ agent: { session: session('s1') } })
  c.render({ agent: { session: session('s2') } })
  const both = c.stats().cacheSizes
  assert.ok(both.hit >= 2)
  c.clear('s1')
  assert.ok(c.stats().cacheSizes.hit >= 1)
  const budgetS2 = c.budgetFor('s2')
  c.clear()
  assert.deepEqual(c.stats().cacheSizes, { retrieval: 0, hit: 0, text: 0 })
  assert.deepEqual(c.budgetFor('s2'), budgetS2)
  store.close()
  pass('R1-03-session-isolation')
}

// 9. 同一文本不同 queryHash：不得重复扣预算
{
  const dir = tmp('same-text')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => true })
  const a = c.render({ agent: { session: session('s1', '无关查询甲') } })
  const b = c.render({ agent: { session: session('s1', '无关查询乙') } })
  assert.equal(a, b)
  assert.deepEqual(c.budgetFor('s1'), { tokens: c.budgetFor('s1').tokens, fingerprints: 1 })
  store.close()
  pass('R1-04-same-text-different-query')
}

// 10. 新文本正常消耗预算；预算耗尽后 clear 不能绕过
{
  const dir = tmp('budget')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  add(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now0, authorize: () => true })
  c.render({ agent: { session: session('s1', '无关查询') } })
  const t1 = c.budgetFor('s1').tokens
  add(store, '新增事实：锁文件需要备份。')
  const text2 = c.render({ agent: { session: session('s1', '锁文件 备份') } })
  assert.match(text2, /锁文件需要备份/)
  assert.ok(c.budgetFor('s1').tokens > t1)
  // 极小预算：新稳定文本放不下 → 返回空；clear 后仍不能绕过
  const tinyDir = tmp('tiny')
  const tinyStore = openMemoryStore({ file: path.join(tinyDir, 'memory.json'), gate: userGate() })
  add(tinyStore, '极小预算规则：只读。', { layer: 'M4', kind: 'Rule' })
  const tiny = createAmcController({ store: tinyStore, config: { enabled: true, projectId: 'p1', cumulativeBudget: 0 }, now: () => now0, authorize: () => true })
  assert.equal(tiny.render({ agent: { session: session('s1') } }), '')
  tiny.clear('s1')
  assert.equal(tiny.render({ agent: { session: session('s1') } }), '')
  assert.equal(tiny.budgetFor('s1').tokens, 0)
  tinyStore.close()
  store.close()
  pass('R1-04-budget-new-text-and-clear')
}

// 11. 重载：同一 ledgerKey 下重建控制器不得重置预算
{
  const dir = tmp('reload')
  const file = path.join(dir, 'memory.json')
  const store1 = openMemoryStore({ file, gate: userGate() })
  add(store1, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  const c1 = createAmcController({ store: store1, config: { enabled: true, projectId: 'p1', ledgerKey: dir }, now: () => now0, authorize: () => true })
  c1.render({ agent: { session: session('s1') } })
  const budget1 = c1.budgetFor('s1')
  assert.ok(budget1.tokens > 0)
  store1.close()
  const store2 = openMemoryStore({ file, gate: userGate() })
  const c2 = createAmcController({ store: store2, config: { enabled: true, projectId: 'p1', ledgerKey: dir }, now: () => now0, authorize: () => true })
  c2.render({ agent: { session: session('s1') } })
  assert.deepEqual(c2.budgetFor('s1'), budget1)
  c2.clear('s1')
  assert.deepEqual(c2.budgetFor('s1'), budget1)
  store2.close()
  pass('R1-03-reload-budget-retained')
}

// 12. 插件层：主插件 revokeSession / revocationFile / 默认关闭
{
  const dir = tmp('plugin-auth')
  const dataDir = path.join(dir, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const pre = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate: userGate() })
  add(pre, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  pre.close()

  const contexts = []
  const services = new Map()
  const tools = new Map()
  const routes = new Map()
  const effects = []
  const revocationFile = path.join(dir, 'revoke.flag')
  const makeCtx = () => ({
    provide: (n, i) => services.set(n, i),
    get: (n) => services.get(n),
    effect: (fn) => { effects.push(fn); return () => {} },
    tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    inject: (_deps, cb) => cb({
      systemPrompt: { context: (c) => { contexts.push(c); return () => {} }, section: () => () => {} },
      connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
      effect: (fn) => { effects.push(fn); return () => {} },
    }),
  })
  // 默认关闭
  plugin.apply(makeCtx(), { dataDir: path.join(dir, 'off'), projectRoots: [{ root: dir, projectId: 'p1' }] })
  assert.equal(contexts.length, 0)
  assert.equal(services.has('hanlinAmc'), false)

  // 启用
  plugin.apply(makeCtx(), {
    dataDir, projectRoots: [{ root: dir, projectId: 'p1' }],
    revocationFile, amc: { enabled: true },
  })
  const ctx = contexts[0]
  const s = { ...session('s1'), header: { cwd: dir } }
  const s2 = { ...session('s2'), header: { cwd: dir } }
  assert.ok(ctx.text({ agent: { session: s } }).length > 0)
  // 主插件 revokeSession
  services.get('hanlin').revoke('s1')
  assert.equal(ctx.text({ agent: { session: s } }), '')
  // revocationFile 运行时更新（s2 未在 revoked Set）
  fs.writeFileSync(revocationFile, 'revoked', 'utf8')
  assert.equal(ctx.text({ agent: { session: s2 } }), '')
  fs.rmSync(revocationFile, { force: true })
  assert.ok(ctx.text({ agent: { session: s2 } }).length > 0)
  for (const fn of effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  pass('R1-01-plugin-revoke-and-file')
}

console.log(JSON.stringify({ test: 'amc-r1', status: 'PASS' }))


