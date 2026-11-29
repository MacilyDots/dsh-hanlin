// PM-07 联合集成测试：配置矩阵、G1 统一召回、G2 事件候选、G3 预算、G4 不变量/敏感护栏。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../index.mjs'
import {
  createAmcController, isSensitiveText, openMemoryStore, userGate, normalizeEntry,
} from '../core/index.mjs'
import { induceCandidates } from '../core/amc-induction.mjs'

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `hanlin-int-${n}-`))
const pass = (n) => console.log(`PASS ${n}`)
const session = (id = 's1') => ({
  id, header: { cwd: 'B:\\DSH\\Agent\\integ-workspace' },
  deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '发布审计 锁文件' }] }],
})

function makeCtx() {
  const contexts = []; const services = new Map(); const toolsMap = new Map(); const routes = new Map(); const effects = []; const handlers = new Map()
  return {
    contexts, services, toolsMap, routes, effects, handlers,
    provide: (n, i) => services.set(n, i),
    get: (n) => services.get(n),
    on: (n, fn) => { handlers.set(n, fn); return () => handlers.delete(n) },
    effect: (fn) => { effects.push(fn); return () => {} },
    tools: { register: (tool) => { toolsMap.set(tool.name, tool); return () => toolsMap.delete(tool.name) } },
    inject: (_deps, cb) => cb({
      systemPrompt: { context: (c) => { contexts.push(c); return () => {} }, section: () => () => {} },
      connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
      effect: (fn) => { effects.push(fn); return () => {} },
    }),
  }
}

// 05 功能矩阵
{
  const combos = [
    { name: 'off/off', amc: false, vpe: false },
    { name: 'amc-only', amc: true, vpe: false },
    { name: 'vpe-only', amc: false, vpe: true },
    { name: 'both', amc: true, vpe: true },
  ]
  for (const c of combos) {
    const ctx = makeCtx()
    const dir = tmp(c.name.replace('/', '-'))
    plugin.apply(ctx, {
      dataDir: dir, projectRoots: [{ root: dir, projectId: 'p1' }],
      amc: { enabled: c.amc }, vpe: { enabled: c.vpe },
    })
    assert.equal(ctx.services.has('hanlinAmc'), c.amc, `${c.name} amc service`)
    assert.equal(ctx.services.has('hanlinVpe'), c.vpe, `${c.name} vpe service`)
    assert.equal(ctx.contexts.length, c.amc ? 1 : 0, `${c.name} prompt context`)
    assert.equal(ctx.toolsMap.size, 3, `${c.name} tools`)
    assert.equal(ctx.routes.size, 11, `${c.name} routes`)
    for (const fn of ctx.effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  }
  pass('INT-config-matrix')
}

// G1 统一召回 + G3 预算 + 敏感护栏
{
  const dir = tmp('g1')
  const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate: userGate() })
  const entry = normalizeEntry({
    layer: 'M4', kind: 'Rule', content: '普通规则：发布前跑审计。', projectId: 'p1',
    actor: 'user', createdAt: Date.now() - 5000, validAt: Date.now() - 5000,
  }, Date.now() - 5000)
  store.add({ ...entry, source: { kind: 'project_fact' } }, { gate: userGate() })
  const c = createAmcController({ store, config: { enabled: true, projectId: 'p1' }, now: () => Date.now(), authorize: () => true })
  c.setVpeRecall(() => [
    { id: 'vpe-e1', revision: 'abc', grade: 'G3-O', content: 'AMC-INTEG-EXPERIENCE：验证过的发布经验。' },
    { id: 'vpe-secret', revision: 'def', grade: 'G3-O', content: 'DEEPSEEK_API_KEY=sk-abcdefghijklmnop' },
  ])
  const text = c.render({ agent: { session: session() } })
  assert.match(text, /AMC-INTEG-EXPERIENCE/)
  assert.equal(text.includes('sk-abcdefghijklmnop'), false)
  assert.ok(c.stats().budget.s1.tokens <= 1512)
  assert.equal(isSensitiveText('api_key: abc'), true)
  assert.equal(isSensitiveText('普通规则'), false)
  // 同一经验文本、不同 queryHash：不重复扣预算
  const budget = c.budgetFor('s1')
  c.setVpeRecall(() => [{ id: 'vpe-e1', revision: 'abc', grade: 'G3-O', content: 'AMC-INTEG-EXPERIENCE：验证过的发布经验。' }])
  const s2 = session('s1'); s2.deriveMessages = () => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '另一个查询' }] }]
  const text2 = c.render({ agent: { session: s2 } })
  assert.notEqual(text.includes('sk-'), true)
  assert.ok(text2.includes('AMC-INTEG-EXPERIENCE'))
  assert.deepEqual(c.budgetFor('s1'), budget)
  // 超量经验受总预算裁剪
  c.setVpeRecall(() => Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, revision: 'a', grade: 'G3-O', content: `经验${i} `.repeat(40) })))
  const s3 = session('s3')
  const text3 = c.render({ agent: { session: s3 } })
  assert.ok(text3.length > 0)
  store.close()
  pass('INT-G1-G3-sensitive')
}

// G2 事件候选不得伪造 trial/receipt
{
  const c = induceCandidates([{ schema: 'amc-event-v1', id: 'e1', sessionId: 's1', seq: 1, type: 'tool/result', tool: 'pwsh', status: 'completed', exitCode: 0 }])
  assert.equal(c.length, 1)
  assert.equal(c[0].layer, 'M1')
  assert.equal(c[0].reviewRequired, true)
  assert.equal(c[0].trialId ?? null, null)
  assert.equal(c[0].receiptId ?? null, null)
  assert.equal(c[0].grade ?? null, null)
  pass('INT-G2-no-auto-trial')
}

// 安全退化契约可见性
{
  const ctx = makeCtx()
  const dir = tmp('contract')
  plugin.apply(ctx, { dataDir: dir, projectRoots: [{ root: dir, projectId: 'p1' }], amc: { enabled: true } })
  const status = ctx.services.get('hanlinAmc').status()
  assert.equal(status.revocationContract.stopNewInjection, true)
  assert.equal(status.revocationContract.declareOldInvalid, true)
  assert.equal(status.revocationContract.removeFromFutureRequests, false)
  for (const fn of ctx.effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  pass('INT-revocation-contract')
}

console.log(JSON.stringify({ test: 'integration', status: 'PASS' }))

