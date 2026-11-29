// PM08：生命周期服务鉴权、项目身份透传、敏感过滤正负样本。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.mjs'
import { isSensitiveText, openMemoryStore, openExperienceStore, userGate, normalizeEntry } from '../core/index.mjs'

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `hanlin-pm08-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)

function makeCtx() {
  const contexts = []; const services = new Map(); const tools = new Map(); const routes = new Map(); const effects = []; const handlers = new Map()
  return {
    contexts, services, tools, routes, effects, handlers,
    provide: (n, i) => services.set(n, i),
    get: (n) => services.get(n),
    on: (n, fn) => { handlers.set(n, fn); return () => handlers.delete(n) },
    effect: (fn) => { effects.push(fn); return () => {} },
    tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    inject: (_deps, cb) => cb({
      systemPrompt: { context: (c) => { contexts.push(c); return () => {} }, section: () => () => {} },
      connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
      effect: (fn) => { effects.push(fn); return () => {} },
    }),
  }
}

// 生命周期服务鉴权
{
  const dir = tmp('auth')
  const p1 = path.join(dir, 'p1'); const p2 = path.join(dir, 'p2')
  fs.mkdirSync(p1); fs.mkdirSync(p2)
  const ctx = makeCtx()
  plugin.apply(ctx, {
    dataDir: path.join(dir, 'data'),
    projectRoots: [{ root: p1, projectId: 'p1' }, { root: p2, projectId: 'p2' }],
    vpe: { enabled: true }, amc: { enabled: true },
  })
  const svc = ctx.services.get('hanlin'); const vpe = ctx.services.get('hanlinVpe')
  const trusted1 = { actor: 'user', confirmed: true, sessionId: 's1', cwd: p1 }
  const m = svc.submitCandidate(trusted1, { content: 'PM08 鉴权测试项目记忆。', layer: 'M2', kind: 'Fact' })
  assert.equal(m.ok, true)
  assert.equal(svc.verify(trusted1, m.entry.id).ok, true)
  const ex = vpe.addExperience(trusted1, { entryId: m.entry.id, payload: { advice: 'PM08 经验' } })
  assert.equal(ex.ok, true, ex.code)
  const id = ex.row.id
  const state = () => vpe.search(trusted1, { q: 'PM08' }).entries.length

  // 未认证 / 伪造身份 / 缺会话 / 跨项目 / 伪造 projectId
  const exploding = new Proxy({}, { get() { throw new Error('auth backend down') } })
  assert.equal(vpe.lifecycle(exploding, { operation: 'revoke', id }).code, 'UNAUTHORIZED')
  assert.equal(svc.verify(exploding, m.entry.id).code, 'UNAUTHORIZED')
  assert.equal(vpe.lifecycle({}, { operation: 'revoke', id }).code, 'UNAUTHORIZED')
  assert.equal(vpe.lifecycle({ actor: 'user', confirmed: true }, { operation: 'revoke', id }).code, 'UNAUTHORIZED')
  assert.equal(vpe.lifecycle({ actor: 'model', confirmed: true, sessionId: 's1', cwd: p1 }, { operation: 'revoke', id }).code, 'UNAUTHORIZED')
  assert.equal(vpe.lifecycle({ actor: 'user', confirmed: true, sessionId: 's1', cwd: p2 }, { operation: 'revoke', id }).code, 'SCOPE_DENIED')
  assert.equal(vpe.lifecycle({ actor: 'user', confirmed: true, sessionId: 's1', cwd: p1, projectId: 'p2' }, { operation: 'revoke', id }).code, 'UNAUTHORIZED')
  // 撤权会话
  svc.revoke('s-revoked')
  assert.equal(vpe.lifecycle({ actor: 'user', confirmed: true, sessionId: 's-revoked', cwd: p1 }, { operation: 'revoke', id }).code, 'UNAUTHORIZED')
  // 未授权失败不得改变状态
  assert.equal(vpe.search(trusted1, { q: 'PM08' }).entries.length, 1)
  // 合法 revoke
  assert.equal(vpe.lifecycle(trusted1, { operation: 'revoke', id, reason: 'test' }).ok, true)
  assert.equal(vpe.search(trusted1, { q: 'PM08' }).entries.length, 0)

  // 合法 revalidate（先恢复 active）与 supersede
  assert.equal(vpe.lifecycle(trusted1, { operation: 'revalidate', id }).ok, true)
  assert.equal(vpe.search(trusted1, { q: 'PM08' }).entries.length, 1)
  const sup = vpe.lifecycle(trusted1, { operation: 'supersede', id, entryId: m.entry.id, payload: { advice: 'PM08 新经验' } })
  assert.equal(sup.ok, true)
  assert.equal(vpe.search(trusted1, { q: 'PM08' }).entries.length, 1)

  // 记忆写操作鉴权
  assert.equal(svc.verify({ actor: 'user', confirmed: true }, m.entry.id).code, 'UNAUTHORIZED')
  assert.equal(svc.setLock({ actor: 'user', confirmed: true }, m.entry.id, true).code, 'UNAUTHORIZED')
  assert.equal(svc.verify({ actor: 'user', confirmed: true, sessionId: 's-revoked', cwd: p1 }, m.entry.id).code, 'UNAUTHORIZED')
  // 公开 VPE 写操作同样 fail-closed
  assert.equal(vpe.addExperience({ actor: 'user', confirmed: true }, { entryId: m.entry.id }).code, 'UNAUTHORIZED')
  assert.equal(vpe.addExperience({ actor: 'user', confirmed: true, sessionId: 's1', cwd: p2 }, { entryId: m.entry.id }).code, 'SCOPE_DENIED')
  assert.equal(vpe.snapshot({ actor: 'user', confirmed: true }, { snapshotDir: path.join(dir, 'snap') }).code, 'UNAUTHORIZED')

  for (const fn of ctx.effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  pass('PM08-01-lifecycle-auth')
}

// 项目身份透传：显式 projectId + 空 cwd；伪造 projectId 不扩大
{
  const dir = tmp('project')
  const p1 = path.join(dir, 'p1'); const p2 = path.join(dir, 'p2')
  fs.mkdirSync(p1); fs.mkdirSync(p2)
  const dataDir = path.join(dir, 'data'); fs.mkdirSync(dataDir)
  const seed = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate: userGate() })
  const now = Date.now()
  const added = seed.add({ layer: 'M2', kind: 'Fact', content: 'PM08-PROJECT-MARKER 项目记忆。', projectId: 'p1', actor: 'user', createdAt: now - 5000, validAt: now - 5000 }, { gate: userGate() })
  assert.equal(added.ok, true)
  assert.equal(seed.verify(added.entry.id, { gate: userGate() }).ok, true)
  seed.close()
  const ctx = makeCtx()
  plugin.apply(ctx, {
    dataDir,
    projectRoots: [{ root: p1, projectId: 'p1' }, { root: p2, projectId: 'p2' }],
    vpe: { enabled: true }, amc: { enabled: true, projectId: 'p1' },
  })
  const svc = ctx.services.get('hanlin'); const vpe = ctx.services.get('hanlinVpe'); const amcSvc = ctx.services.get('hanlinAmc')
  const t1 = { actor: 'user', confirmed: true, sessionId: 's-empty', cwd: p1 }
  const m = { entry: { id: added.entry.id } }
  const ex = vpe.addExperience(t1, { entryId: m.entry.id, payload: { advice: 'PM08-PROJECT-EXPERIENCE 项目经验。' } })
  assert.equal(ex.ok, true)
  const sessionEmpty = { id: 's-empty', header: { cwd: '' }, deriveMessages: () => [] }
  const text = amcSvc.renderForSession(sessionEmpty)
  assert.match(text, /PM08-PROJECT-MARKER/)
  assert.match(text, /PM08-PROJECT-EXPERIENCE/)
  // 公开 search：伪造 projectId 与 cwd 不一致必须拒绝；空 cwd 必须拒绝
  assert.equal(vpe.search({ actor: 'user', confirmed: true, sessionId: 's-empty', cwd: p1, projectId: 'p2' }, { q: 'PM08' }).code, 'UNAUTHORIZED')
  assert.equal(vpe.search({ actor: 'user', confirmed: true, sessionId: 's-empty', cwd: '' }, { q: 'PM08' }).code, 'UNAUTHORIZED')
  assert.equal(vpe.search({ actor: 'user', confirmed: true, sessionId: 's-empty', cwd: p2 }, { q: 'PM08' }).entries.length, 0)
  for (const fn of ctx.effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  pass('PM08-02-project-passthrough')
}

// 敏感过滤正负样本
{
  const positive = [
    'Token 预算 512，缓存统计命中率 80%，安全规则 M4。',
    'token budget and cache hit ratio are normal',
    'security rule: deny by default',
    '普通技术记忆：锁超时 30s。',
  ]
  const negative = [
    'DEEPSEEK_API_KEY=sk-abcdefghijklmnop123456',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature',
    'password=hunter2',
    'token=abcdefghijklmnop123456',
    '-----BEGIN PRIVATE KEY-----',
    'AKIAABCDEFGHIJKLMNOP',
    'ghp_abcdefghijklmnopqrstuvwxyz123456',
    '密码: abcdef',
  ]
  for (const s of positive) assert.equal(isSensitiveText(s), false, s)
  for (const s of negative) assert.equal(isSensitiveText(s), true, s)
  pass('PM08-03-sensitive-samples')
}

console.log(JSON.stringify({ test: 'pm08-security', status: 'PASS' }))


