// Store 级性能：真实 openMemoryStore 路径（含语料索引缓存）在 100 / 1,000 / 5,000 条下的表现。
// 5,000 是 store 的 MAX_ENTRIES 上限；10,000 条只能绕过 store 直接压检索模块，见 run-ab.mjs。
// 灌入用一次性 importSnapshot（一次原子提交），避免把 5,000 次 fsync 计入查询耗时。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { openMemoryStore } from '../core/memory-store.mjs'
import { normalizeEntry, validateEntry } from '../core/memory-model.mjs'
import { maintenanceGate } from '../core/policy.mjs'

const SIZES = [100, 1000, 5000]
const pct = (v, p) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.ceil((p / 100) * v.length) - 1)]
const rows = []

const fixture = (n) => Array.from({ length: n }, (_, i) => {
  const at = 1_700_000_000_000 + i
  const e = normalizeEntry({
    layer: i % 11 === 0 ? 'M4' : 'M2',
    kind: i % 11 === 0 ? 'Rule' : 'Fact',
    content: `模块 module-${i % 40} 的第 ${i} 条记录：锁超时、回滚边界与审计留痕说明 ${i % 97}。`,
    projectId: 'p-perf', actor: 'user', verification: 'Verified', approval: 'Approved',
  }, at)
  Object.assign(e, {
    id: `mem-perf-${String(i).padStart(5, '0')}`, logicalId: `mem-perf-${String(i).padStart(5, '0')}`,
    status: 'active', lifecycle: 'Active', verified: 'verified', approvedBy: 'user',
    createdAt: at, updatedAt: at, validAt: at, version: 1,
  })
  validateEntry(e)
  return e
})

for (const n of SIZES) {
  for (const engine of ['lexical-v1', 'bm25-v2']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hanlin-perf-${n}-${engine}-`))
    const gate = maintenanceGate({})
    const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate, searchEngine: engine })
    try {
      const seedStart = performance.now()
      const loaded = store.replaceSnapshot({ version: 1, entries: fixture(n) }, { gate })
      if (!loaded.ok) throw new Error(`seed failed: ${loaded.code}`)
      const seedMs = performance.now() - seedStart

      // 冷：首次查询（bm25-v2 要建语料索引）；热：后续查询复用同一份索引。
      let t = performance.now()
      const cold = store.search({ q: '锁超时 回滚' })
      const coldMs = performance.now() - t
      const warm = []
      for (let i = 0; i < 20; i += 1) {
        t = performance.now()
        store.search({ q: `审计留痕 ${i}` })
        warm.push(performance.now() - t)
      }
      // 收窄过滤：bm25-v2 必须重建索引；lexical-v1 无索引可建。
      t = performance.now()
      store.search({ q: '锁超时', status: 'active' })
      const filteredMs = performance.now() - t

      rows.push({
        entries: n, engine, hits: cold.length, seedMs,
        coldMs, warmP50: pct(warm, 50), warmP95: pct(warm, 95), filteredMs,
      })
    } finally {
      store.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}

fs.mkdirSync(new URL('./reports/', import.meta.url), { recursive: true })
fs.writeFileSync(new URL('./reports/store-perf.json', import.meta.url),
  `${JSON.stringify({ node: process.version, platform: `${process.platform} ${process.arch}`, modelCalls: 0, runs: rows }, null, 2)}\n`)
console.log('| 条目 | 引擎 | 灌入 ms | 首次查询 ms | 热查询 p50 ms | 热查询 p95 ms | 收窄过滤 ms |')
console.log('|---:|---|---:|---:|---:|---:|---:|')
for (const r of rows) {
  console.log(`| ${r.entries} | ${r.engine} | ${r.seedMs.toFixed(0)} | ${r.coldMs.toFixed(1)} | ${r.warmP50.toFixed(2)} | ${r.warmP95.toFixed(2)} | ${r.filteredMs.toFixed(1)} |`)
}
