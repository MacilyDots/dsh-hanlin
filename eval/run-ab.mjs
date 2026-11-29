// Fixed query labels, synthetic corpus and CPU-only measurements.
import fs from 'node:fs'
import { performance } from 'node:perf_hooks'
import { searchEntries, searchEntriesLegacy } from '../core/memory-model.mjs'
import { buildSearchIndex, searchWithIndex } from '../core/retrieval.mjs'

const fixed = JSON.parse(fs.readFileSync(new URL('./questions.json', import.meta.url), 'utf8'))
const archived = new Set(fixed.archive_keys)
const examples = [
  ['path', 'src/locks/writer.mjs', '写入者的实现位于 src/locks/writer.mjs。'],
  ['command', 'node tools/manage.mjs --data-dir', 'node tools/manage.mjs --data-dir 用于离线维护。'],
  ['error', 'WRITER_EPOCH_LOST', '写入者失效时报告 WRITER_EPOCH_LOST。'],
  ['identifier', 'compileHanlinRules', 'compileHanlinRules 生成律令快照。'],
  ['long', '跨项目归档代价 REGISTRY_BACKLOG_814', `跨项目归档代价用 REGISTRY_BACKLOG_814 衡量。${'批次大小取决于磁盘容量。'.repeat(80)}`],
]
const entry = (id, content, i) => ({ id, content, title: content.slice(0, 18), status: 'active', verified: 'verified', updatedAt: i })
const base = fixed.memories.filter((x) => !archived.has(x.key)).map((x, i) => entry(x.key, x.content, i))
const queries = fixed.questions.map((x) => ({ id: x.id, category: x.category, q: x.question, expected: x.expected }))
for (const [id, q, content] of examples) {
  base.push(entry(id, content, base.length))
  queries.push({ id, category: 'technical', q, expected: [id] })
}
const similar = [
  '锁路径测试写入 src/locks/writer.mjs.bak 文件。',
  'node tools/manage.mjs --data-directory 由旧版本使用。',
  'WRITER_EPOCH_LOST_RECOVERED 表示写入者已恢复。',
  'compileHanlinRulesV2 供沙盒记录预览调用。',
  '跨项目归档后检查 REGISTRY_BACKLOG_815 的清理状态。',
]
for (const [i, content] of similar.entries()) base.push(entry(`near-${i}`, content, base.length))
const subjects = ['任务队列', '审批流水', '联机预览', '诊断缓存', '审计日志', '故障回放', '状态快照', '模块迁移', '规则版本', '归档明细', '上下文索引']
const settings = ['权限筛选', '时间顺序', '目录映射', '异步队列', '磁盘限流', '请求超时', '缓存刷新', '日志采样', '容量限制', '语义类型', '维护流程']
const doc = (i) => {
  const topic = subjects[i % subjects.length]
  const setting = settings[Math.floor(i / subjects.length) % settings.length]
  return entry(`noise-${i}`, `${topic}的${setting}由项目实例 UNIT_${i} 管理。${i % 100 === 0 ? '现场检查以运行日志中的时间戳为准。'.repeat(25) : ''}`, 100 + i)
}
const K = 5
const p95 = (values) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]
const fixedOnly = base.slice(0, fixed.memories.length - archived.size)
const runs = []
for (const n of [fixedOnly.length, 100, 1000, 10000]) {
  const isFixed = n === fixedOnly.length
  const docs = isFixed ? fixedOnly : base.concat(Array.from({ length: n - base.length }, (_, i) => doc(i)))
  const probe = isFixed ? queries.slice(0, fixed.questions.length) : queries
  const start = performance.now()
  const index = buildSearchIndex(docs)
  const buildMs = performance.now() - start
  for (const [engine, search] of [
    ['lexical-v1', (q) => searchEntriesLegacy(docs, { q, limit: K })],
    ['bm25-v2', (q) => searchWithIndex(index, { q, limit: K })],
  ]) {
    const hotMs = []
    const coldMs = []
    const rows = probe.map(({ id, q, expected, category }) => {
      let t = performance.now()
      const results = search(q).map((e) => e.id)
      hotMs.push(performance.now() - t)
      if (engine === 'bm25-v2') {
        t = performance.now()
        searchWithIndex(buildSearchIndex(docs), { q, limit: K })
        coldMs.push(performance.now() - t)
      }
      const rank = results.findIndex((x) => expected.includes(x)) + 1
      return { id, q, category, expected, results, hits: results.filter((x) => expected.includes(x)).length, rr: rank ? 1 / rank : 0, falsePositives: results.filter((x) => !expected.includes(x)) }
    })
    const answerable = rows.filter((r) => r.expected.length)
    const mean = (set, f) => set.reduce((total, r) => total + f(r), 0) / set.length
    runs.push({ n, engine, queries: rows.length, recall: mean(answerable, (r) => r.hits / r.expected.length), precision: mean(rows, (r) => r.hits / K), mrr: mean(answerable, (r) => r.rr), falsePositives: rows.reduce((sum, r) => sum + r.falsePositives.length, 0), p95Ms: p95(hotMs), coldP95Ms: coldMs.length ? p95(coldMs) : null, buildMs: engine === 'bm25-v2' ? buildMs : null, rows })
  }
}
const report = { node: process.version, platform: process.platform, modelCalls: 0, modelTokens: 0, costUsd: 0, k: K, runs }
const output = new URL('./reports/', import.meta.url)
fs.mkdirSync(output, { recursive: true })
fs.writeFileSync(new URL('retrieval-ab.json', output), `${JSON.stringify(report, null, 2)}\n`)
const header = '| 条目 | 引擎 | R@5 | P@5 | MRR | 误召回 | 查询 p95 ms | 含建索引 p95 ms |'
const table = runs.map((r) => `| ${r.n} | ${r.engine} | ${r.recall.toFixed(3)} | ${r.precision.toFixed(3)} | ${r.mrr.toFixed(3)} | ${r.falsePositives} | ${r.p95Ms.toFixed(2)} | ${r.coldP95Ms?.toFixed(2) ?? '—'} |`)
const misses = runs.at(-1).rows.filter((r) => r.falsePositives.length || r.hits < r.expected.length).map((r) => `- ${r.id} \\| ${r.q} \\| 预期 ${r.expected.join(', ') || '空'} \\| 返回 ${r.results.join(', ') || '空'}`)
fs.writeFileSync(new URL('retrieval-ab.md', output), ['# 检索 A/B', '', `Node ${report.node}，${report.platform}。运行 \`node eval/run-ab.mjs\`，模型调用与费用均为 0。`, '', '原题集 30 题保留无答案项，规模试验追加 5 个技术查询和近似干扰项。Recall 与 MRR 对有答案题取宏平均，Precision 对全部题按固定分母 5 取宏平均。逐题标签及命中见同目录 JSON。规模按可见语料计，10,000 条用于压力测试。', '', header, '|---:|---|---:|---:|---:|---:|---:|---:|', ...table, '', '## 10,000 条 BM25 误召回及漏召回', '', ...misses, ''].join('\n'))
console.log([header, ...table].join('\n'))
