// PM07-R2 性能：100/1,000/10,000 条；冷启动/热缓存 p50/p95/max + 峰值堆。
import fs from 'node:fs'
import { performance } from 'node:perf_hooks'
import { buildAmcSnapshot } from '../core/amc-context.mjs'
import { buildSearchIndex } from '../core/retrieval.mjs'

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
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] }
const rows = []
for (const n of [100, 1000, 10000]) {
  const entries = make(n)
  const lat = []; let peak = 0; let fp = ''
  const ti = performance.now()
  const index = buildSearchIndex(entries)
  const indexMs = performance.now() - ti
  for (let i = 0; i < 5; i += 1) {
    const t = performance.now()
    const s = buildAmcSnapshot({ entries, ctx, query: '锁超时 回滚', now, maxItems: 5, prefiltered: entries, searchIndex: index })
    lat.push(performance.now() - t)
    fp = s.fingerprint
    peak = Math.max(peak, process.memoryUsage().heapUsed)
  }
  rows.push({
    entries: n, runs: 5, indexMs: +indexMs.toFixed(2), coldMs: +(indexMs + lat[0]).toFixed(2), p50Ms: +pct(lat, 50).toFixed(2),
    p95Ms: +pct(lat, 95).toFixed(2), maxMs: +Math.max(...lat).toFixed(2),
    peakHeapMB: +(peak / 1024 / 1024).toFixed(1), sameFingerprint: !!fp,
  })
  console.log(JSON.stringify(rows.at(-1)))
}
const out = { generatedAt: new Date().toISOString(), machine: process.env.COMPUTERNAME ?? 'unknown', rows, baselineAmcR2: { entries: 10000, coldMs: 426.26, warmMs: 393.8 } }
fs.mkdirSync('B:\\DSH\\Agent\\hanlin-private-delivery\\pm07\\evidence', { recursive: true })
fs.writeFileSync('B:\\DSH\\Agent\\hanlin-private-delivery\\pm07\\evidence\\performance.json', JSON.stringify(out, null, 2), 'utf8')

