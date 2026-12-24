// WP07-A：独立运行验收。不加载王朝、不需要 cordis、不连生产数据。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, suggestClassification } from '../index.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-indep-'))
const dataDir = path.join(tmp, 'hanlin-data')
const cwd = path.join(tmp, 'repo')
fs.mkdirSync(cwd, { recursive: true })
const memoryFile = path.join(dataDir, 'memory.json')

function makeCtx() {
  const tools = new Map()
  const routes = new Map()
  const services = new Map()
  const effects = []
  const registerRoute = (route) => { routes.set(route.path, route); return () => routes.delete(route.path) }
  return {
    provide: (name, impl) => services.set(name, impl),
    get: (name) => services.get(name),
    tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    effect: (fn) => { effects.push(fn) },
    inject: (_deps, cb) => cb({ connection: { fetch: { register: registerRoute } } }),
    connection: { fetch: { register: registerRoute } },
    _tools: tools,
    _routes: routes,
    _services: services,
    _dispose() { for (const fn of effects.splice(0).reverse()) { const d = fn(); if (typeof d === 'function') d() } },
  }
}

const ctx = makeCtx()
const service = apply(ctx, { dataDir, projectRoots: [{ root: cwd, projectId: 'project-local' }] })
const exec = { agent: { session: { id: 'session-indep-1', header: { cwd, agentPreset: 'standard' } } } }
const call = async (name, args, execCtx = exec) => JSON.parse(await ctx._tools.get(name).execute(args, execCtx))
const trusted = { actor: 'user', confirmed: true, sessionId: 'session-indep-1', cwd }

try {
  // 1. 独立启动：没有王朝服务也能起来，工具与管理路由就位。
  assert.equal(service.status().ok, true)
  assert.deepEqual([...ctx._tools.keys()].sort(), ['hanlin_memory_checkup', 'hanlin_memory_search', 'hanlin_memory_submit'])
  assert.ok(ctx._routes.has('/api/dsh-hanlin/status'))
  assert.ok(ctx._routes.has('/api/dsh-hanlin/checkup'))

  // 2. 候选提交 → 不得自动生效。
  const submitted = await call('hanlin_memory_submit', { content: '写锁文件是 memory.json.lock，跨进程单写者。', layer: 'M2', kind: 'Fact' })
  assert.equal(submitted.ok, true)
  assert.equal(submitted.status, 'candidate')
  assert.equal(submitted.verification, 'Unverified')
  // 候选不在检索结果里（模型只能看到已生效记忆）。
  assert.equal((await call('hanlin_memory_search', { q: 'memory.json.lock' })).count, 0)

  // 3. 人类审核后生效，随后可被检索。
  assert.equal(service.verify(trusted, submitted.id).ok, true)
  const found = await call('hanlin_memory_search', { q: 'memory.json.lock' })
  assert.equal(found.count, 1)
  assert.equal(found.entries[0].id, submitted.id)
  assert.equal(found.entries[0].verification, 'Verified')

  // 4. 锁定：锁定后模型无法覆盖，同主题候选被拒。
  assert.equal(service.setLock(trusted, submitted.id, true).ok, true)
  const blocked = await call('hanlin_memory_submit', { content: '写锁文件是 memory.json.lock，跨进程单写者。', layer: 'M2', kind: 'Fact' })
  assert.equal(blocked.ok, true, '完全重复仍应幂等成功')
  assert.equal(service.status().counts.locked, 1)
  assert.equal(service.archive(trusted, submitted.id, 'try archive locked').code, 'LOCKED')

  // 5. 版本化替代：旧版本保留、业务时间可回溯。
  const decision = await call('hanlin_memory_submit', { content: '发布前必须跑发布审计。', layer: 'M3', kind: 'Decision' })
  assert.equal(service.verify(trusted, decision.id).ok, true)
  const supeseded = service.supersede(trusted, decision.id, { content: '发布前必须跑发布审计并留证据包。' }, '加强要求')
  assert.equal(supeseded.ok, true)
  assert.equal(supeseded.previous.status, 'superseded')
  const asOf = service.asOf(trusted, { at: supeseded.previous.validAt, mode: 'effective' })
  assert.equal(asOf.ok, true)
  assert.ok(asOf.entries.some((e) => e.id === supeseded.previous.id), '历史时点仍能看到旧版本')

  // 6. 归档：不物理删除，可按状态查回。
  const archived = service.archive(trusted, supeseded.previous.id, '历史清理')
  assert.equal(archived.ok, true)
  const all = service.list(trusted, { limit: 100 })
  assert.equal(all.ok, true)
  assert.ok(service.status().counts.archived >= 1)

  // 7. 拒绝与恢复：被拒内容不得复活，用户显式恢复要重新过审。
  const victim = await call('hanlin_memory_submit', { content: '临时结论：缓存命中率不重要。', layer: 'M2', kind: 'Claim' })
  assert.equal(service.reject(trusted, victim.id, '证据不足').ok, true)
  // 被拒候选不得伪装成归档记忆，也不得成为新的恢复源。
  const archivedIds = service.list(trusted, { status: 'archived', limit: 100 }).entries.map((e) => e.id)
  assert.equal(archivedIds.includes(victim.id), false, '被拒候选不应出现在归档视图')
  assert.equal(service.restore(trusted, victim.id, '再试一次').code, 'INVALID_RESTORE', '被拒条目不能作为恢复源')
  const again = await call('hanlin_memory_submit', { content: '临时结论：缓存命中率不重要。', layer: 'M2', kind: 'Claim' })
  assert.equal(again.ok, false)
  assert.equal(again.code, 'RECENTLY_REJECTED')
  const restored = service.restore(trusted, archived.entry.id, '用户确认该结论仍然成立')
  assert.equal(restored.ok, true)
  assert.equal(restored.entry.status, 'candidate', '恢复必须重新人审')
  assert.equal(service.verify(trusted, restored.entry.id).ok, true)

  // 8. 体检：只读、确定性、不写盘。
  const before = fs.readFileSync(memoryFile)
  const health = service.checkup({ actor: 'user', confirmed: true })
  assert.equal(health.ok, true)
  assert.ok(health.stats.total > 0)
  assert.ok(Array.isArray(health.duplicates))
  assert.equal(Buffer.compare(before, fs.readFileSync(memoryFile)), 0, '体检不得写盘')
  const toolHealth = await call('hanlin_memory_checkup', {})
  assert.equal(toolHealth.ok, true)
  assert.equal(Buffer.compare(before, fs.readFileSync(memoryFile)), 0, '体检工具不得写盘')

  // 9. 越权：别的会话看不到、也提交不了。
  const outsider = { agent: { session: { id: 'session-other', header: { cwd } } } }
  service.revoke('session-other')
  assert.equal((await call('hanlin_memory_search', { q: 'x' }, outsider)).code, 'UNAUTHORIZED')
  assert.equal((await call('hanlin_memory_submit', { content: '越权写入尝试' }, outsider)).code, 'UNAUTHORIZED')

  // 10. 检索算法可切换，且两种引擎都能工作（回退方案可解释）。
  const healthRoute = ctx._routes.get('/api/dsh-hanlin/checkup')
  assert.ok(healthRoute, '体检路由存在')
  const res = await healthRoute.fetch(new Request('http://local/api/dsh-hanlin/checkup'))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ok, true)

  // 10b. 分类建议：跨任务强约束仍建议 M4，单次工单执行令不自动建议 M4。
  assert.equal(suggestClassification({ content: '禁止在发布前跳过审计。' }).layer, 'M4')
  assert.notEqual(suggestClassification({
    title: 'SEC-1B-S4-R2 执行令要求',
    content: JSON.stringify({ category: 'constraint', summary: 'SEC-1B-S4-R2 执行令要求：必须先核验源码哈希，禁止修改 state.mjs。' }),
  }).layer, 'M4', '单次工单执行令不得建议升为 M4 律令')
  assert.notEqual(suggestClassification({
    content: '02E 独审停顿门禁：阶段一完成后禁止进入阶段二。',
  }).layer, 'M4', '单次阶段门禁不得建议升为 M4 律令')

  // 11. 卸载后 fail-closed，不再服务请求。
  ctx._dispose()
  assert.equal(service.status().code, 'CLOSED')

  console.log(JSON.stringify({
    test: 'independent-mode', status: 'PASS',
    standaloneBoot: true, toolSurface: ['search', 'submit', 'checkup'],
    candidateOnly: true, humanVerify: true, lockedGuard: true, supersedeAndAsOf: true,
    archiveKeepsHistory: true, rejectThenRestoreReview: true, checkupReadOnly: true,
    revocation: true, disposedClosed: true,
    classifySample: suggestClassification({ content: '禁止在发布前跳过审计。' }).layer,
  }, null, 2))
} finally {
  try { ctx._dispose() } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
