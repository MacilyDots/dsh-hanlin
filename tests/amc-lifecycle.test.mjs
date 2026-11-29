// AMC 生命周期/隔离/撤权测试：不验证真实宿主历史移除，只验证插件侧能力与边界。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.mjs'
import { createAmcController } from '../core/amc-context.mjs'
import { openMemoryStore, userGate } from '../core/index.mjs'

const now = 1700000000000
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `amc-life-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)
const mk = (store, content, patch = {}) => {
  const r = store.add({
    layer: 'M2', kind: 'Fact', content, projectId: 'p1', actor: 'user',
    createdAt: now - 5000, validAt: now - 5000, status: 'active',
    verification: 'Verified', approval: 'Approved', approvedBy: 'user', ...patch,
  }, { gate: userGate() })
  assert.equal(r.ok, true)
  return r.entry
}
const session = (id, text = '发布审计 锁文件') => ({
  id, header: { cwd: 'B:\\DSH\\Agent\\amc-demo' },
  deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }],
})

{
  const dir = tmp('session')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  mk(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  mk(store, '翰林院写锁文件是 memory.json.lock。')
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now, authorize: () => true })
  const s1 = session('s1'); const s2 = session('s2')
  const a1 = c.render({ agent: { session: s1 } })
  const a2 = c.render({ agent: { session: s1 } })
  const b1 = c.render({ agent: { session: s2 } })
  assert.equal(a1, a2)
  assert.equal(a1, b1)
  c.revoke('s1')
  assert.equal(c.render({ agent: { session: s1 } }), '')
  assert.ok(c.render({ agent: { session: s2 } }).length > 0, '多会话隔离：撤权 s1 不影响 s2')
  c.revoke('s2')
  assert.equal(c.render({ agent: { session: s2 } }), '')
  store.close()
  pass('AMC-multi-session-revoke')
}

{
  const dir = tmp('change')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  mk(store, '发布前必须跑发布审计。', { layer: 'M4', kind: 'Rule' })
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now, authorize: () => true })
  const before = c.render({ agent: { session: session('s1') } })
  mk(store, '新增事实：锁文件需要备份。')
  const after = c.render({ agent: { session: session('s1') } })
  assert.notEqual(before, after)
  assert.match(after, /锁文件需要备份/)
  store.close()
  pass('AMC-revision-change')
}

{
  const dir = tmp('empty')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => now, authorize: () => true })
  assert.equal(c.render({ agent: { session: session('s1') } }), '')
  store.close()
  pass('AMC-empty')
}

{
  const dir = tmp('plugin')
  const dataDir = path.join(dir, 'data')
  const contexts = []
  const tools = new Map()
  const routes = new Map()
  const services = new Map()
  const effects = []
  const ctx = {
    provide: (n, i) => services.set(n, i),
    get: (n) => services.get(n),
    effect: (fn) => { effects.push(fn); return () => {} },
    tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    inject: (_deps, cb) => cb({
      systemPrompt: { context: (c) => { contexts.push(c); return () => {} }, section: () => () => {} },
      connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
      effect: (fn) => { effects.push(fn); return () => {} },
    }),
    connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
  }
  plugin.apply(ctx, { dataDir, projectRoots: [{ root: dir, projectId: 'p1' }], amc: { enabled: true, projectId: 'p1' } })
  assert.equal(contexts.length, 1)
  const text = contexts[0].text({ agent: { session: session('s1') } })
  assert.equal(typeof text, 'string')
  const toolCount = tools.size
  const routeCount = routes.size
  assert.equal(toolCount, 3)
  assert.equal(routeCount, 11)
  // 卸载：provider 返回空
  for (const fn of effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  assert.equal(contexts[0].text({ agent: { session: session('s1') } }), '')
  pass('AMC-plugin-unload')
}

console.log(JSON.stringify({ test: 'amc-lifecycle', status: 'PASS' }))

