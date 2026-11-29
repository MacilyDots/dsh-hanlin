// M6：VPE 默认关闭、启用后受控服务、旧版兼容与成包集成。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as plugin from '../index.mjs'

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `vpe-int-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)

function makeCtx() {
  const tools = new Map()
  const routes = new Map()
  const services = new Map()
  const effects = []
  return {
    tools, routes, services, effects,
    ctx: {
      provide: (n, i) => services.set(n, i),
      get: (n) => services.get(n),
      tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
      effect: (fn) => { effects.push(fn) },
      inject: (_deps, cb) => cb({ connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } } }),
      connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
    },
  }
}

// 默认关闭：无 VPE 服务、无 experience.json、工具/路由不变。
{
  const dir = tmp('off')
  const dataDir = path.join(dir, 'data')
  const { ctx, services, tools, routes } = makeCtx()
  const service = plugin.apply(ctx, { dataDir, projectRoots: [{ root: dir, projectId: 'p1' }] })
  assert.equal(service.status().ok, true)
  assert.equal(services.has('hanlinVpe'), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'experience.json')), false)
  assert.deepEqual([...tools.keys()].sort(), ['hanlin_memory_checkup', 'hanlin_memory_search', 'hanlin_memory_submit'])
  assert.ok(routes.has('/api/dsh-hanlin/status'))
  pass('M6-default-off')
}

// 启用：只提供 hanlinVpe 服务，不新增工具/路由。
{
  const dir = tmp('on')
  const dataDir = path.join(dir, 'data')
  const { ctx, services, tools, routes, effects } = makeCtx()
  const trusted = { actor: 'user', confirmed: true, sessionId: 's1', cwd: dir }
  plugin.apply(ctx, { dataDir, projectRoots: [{ root: dir, projectId: 'p1' }], vpe: { enabled: true } })
  const vpe = services.get('hanlinVpe')
  assert.ok(vpe, '应提供 hanlinVpe')
  assert.equal(vpe.status().ok, true)
  assert.equal(tools.size, 3, '不得新增工具')
  assert.ok(routes.has('/api/dsh-hanlin/status'))
  const svc = services.get('hanlin')
  const candidate = svc.submitCandidate({ sessionId: 's1', cwd: dir }, { content: 'VPE 集成测试事实。', layer: 'M2', kind: 'Fact' })
  assert.equal(candidate.ok, true)
  assert.equal(svc.verify(trusted, candidate.entry.id).ok, true)
  const added = vpe.addExperience(trusted, { entryId: candidate.entry.id, payload: { note: '集成' } })
  assert.equal(added.ok, true)
  const search = vpe.search(trusted, { q: 'VPE 集成测试' })
  assert.equal(search.ok, true)
  assert.equal(search.entries.length, 1)
  const resolved = vpe.resolve(trusted, candidate.entry.id)
  assert.equal(resolved.ok, true)
  assert.equal(resolved.applicable, true)
  assert.equal(vpe.resolve(trusted, 'missing-entry').code, 'NOT_FOUND')
  const status = vpe.status()
  assert.equal(status.ok, true)
  assert.equal(status.available, true)
  assert.equal(status.recovery.state, 'none')
  const snap = vpe.snapshot(trusted, { snapshotDir: path.join(dir, 'snap') })
  assert.equal(snap.ok, true)
  assert.ok(fs.existsSync(path.join(dir, 'snap', 'manifest.json')))
  // 撤权后公开 resolve 必须拒绝
  svc.revoke('s1')
  assert.equal(vpe.resolve(trusted, candidate.entry.id).code, 'UNAUTHORIZED')
  // 关闭
  for (const fn of effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  pass('M6-enabled-service')
}

// 旧版兼容：VPE 启用写出的 memory.json 由 v0.1.1 核心读回。
{
  const dir = tmp('compat')
  const dataDir = path.join(dir, 'data')
  const { ctx, services, effects } = makeCtx()
  const trusted = { actor: 'user', confirmed: true, sessionId: 's2', cwd: dir }
  plugin.apply(ctx, { dataDir, projectRoots: [{ root: dir, projectId: 'p1' }], vpe: { enabled: true } })
  const svc = services.get('hanlin')
  const c = svc.submitCandidate({ sessionId: 's2', cwd: dir }, { content: '旧版兼容条目。', layer: 'M2', kind: 'Fact' })
  assert.equal(svc.verify(trusted, c.entry.id).ok, true)
  const vpe = services.get('hanlinVpe')
  assert.equal(vpe.addExperience(trusted, { entryId: c.entry.id }).ok, true)
  for (const fn of effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }

  const v011 = process.env.HANLIN_V011_SRC
  if (!v011) {
    console.log('SKIP M6-old-version-compat (set HANLIN_V011_SRC to v0.1.1 source)')
    console.log(JSON.stringify({ test: 'vpe-integration', status: 'PASS', skipped: ['old-version-compat'] }))
    process.exit(0)
  }
  const oldCore = await import(pathToFileURL(path.join(v011, 'core', 'index.mjs')).href)
  const oldStore = oldCore.openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate: oldCore.userGate({ confirmed: true }) })
  try {
    const rows = oldStore.all()
    assert.equal(rows.length, 1)
    for (const row of rows) oldCore.validateEntry(row)
    assert.equal(rows[0].experienceRef, undefined, 'memory.json 不应有 VPE 字段')
    assert.ok(oldCore.searchEntries(oldCore.currentView(rows), { q: '旧版兼容', limit: 5 }).length === 1)
  } finally { oldStore.close() }
  pass('M6-old-version-compat')
}

console.log(JSON.stringify({ test: 'vpe-integration', status: 'PASS' }))
