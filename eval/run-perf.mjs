// AMC 性能：100/1,000/10,000 条合成记忆的上下文编译与检索延迟。
import fs from 'node:fs'
import { performance } from 'node:perf_hooks'
import { buildAmcSnapshot } from '../core/amc-context.mjs'

const ctx = { visibleProjects: ['p1'], projectId: 'p1', global: false }
const now = 1700000000000
const make = (n) => Array.from({ length: n }, (_, i) => ({
  id: `mem-${String(i).padStart(5, '0')}`, logicalId: `mem-${String(i).padStart(5, '0')}`,
  layer: i % 10 === 0 ? 'M4' : 'M2', kind: i % 10 === 0 ? 'Rule' : 'Fact',
  title: `合成记忆 ${i}`, content: `模块 module-${i % 40} 的合成记忆 ${i}：锁超时、回滚边界与审计。`,
  scope: 'project', projectId: 'p1', status: 'active', lifecycle: 'Active',
  verification: 'Verified', approval: 'Approved', approvedBy: 'user', verified: 'verified',
  version: 1, createdAt: now - 5000, updatedAt: now - 5000, validAt: now - 5000, invalidAt: null,
}))
const rows = []
for (const n of [100, 1000, 10000]) {
  const entries = make(n)
  let t = performance.now()
  const cold = buildAmcSnapshot({ entries, ctx, query: '锁超时 回滚', now, maxItems: 5 })
  const coldMs = performance.now() - t
  t = performance.now()
  const warm = buildAmcSnapshot({ entries, ctx, query: '锁超时 回滚', now, maxItems: 5 })
  const warmMs = performance.now() - t
  rows.push({ entries: n, coldMs: +coldMs.toFixed(2), warmMs: +warmMs.toFixed(2), textBytes: Buffer.byteLength(cold.text, 'utf8'), tokens: cold.tokens, stable: cold.stable.count, recall: cold.recall.count, same: cold.fingerprint === warm.fingerprint })
  console.log(JSON.stringify(rows.at(-1)))
}
fs.mkdirSync('B:\\DSH\\Agent\\hanlin-private-delivery\\amc-r2\\evidence', { recursive: true })
fs.writeFileSync('B:\\DSH\\Agent\\hanlin-private-delivery\\amc-r2\\evidence\\performance.json', JSON.stringify({ generatedAt: new Date().toISOString(), rows }, null, 2), 'utf8')
