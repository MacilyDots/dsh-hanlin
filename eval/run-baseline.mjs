// Deterministic retrieval baseline for the 30-question set.
// This does NOT call a model: it measures retrieval against the v0.1.0 core
// and a fixed "should search" policy. Model tool-call rate is not measured.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const coreDir = process.argv[2] ?? path.resolve('core')
const core = await import(pathToFileURL(path.join(coreDir, 'index.mjs')).href)
const { openMemoryStore, userGate, currentView, searchEntries } = core
const dataset = JSON.parse(fs.readFileSync(path.resolve('eval/questions.json'), 'utf8'))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-eval-'))
const gate = userGate({ source: 'hanlin-eval', confirmed: true })
const store = openMemoryStore({ file: path.join(tmp, 'memory.json'), gate })
const ids = new Map()

for (const m of dataset.memories) {
  const r = store.add({ layer: m.layer, kind: m.kind, content: m.content }, { gate })
  if (!r.ok) throw new Error(`fixture add failed: ${m.key} ${r.code ?? ''}`)
  ids.set(m.key, r.entry.id)
}
for (const key of dataset.archive_keys ?? []) {
  const r = store.archive(ids.get(key), { gate })
  if (!r.ok) throw new Error(`fixture archive failed: ${key} ${r.code ?? ''}`)
}

const active = currentView(store.all())
const rows = []
let answerable = 0
let recallSum = 0
let falsePositives = 0
let required = 0
for (const q of dataset.questions) {
  if (q.should_search) required += 1
  const results = searchEntries(active, { q: q.question, limit: 5 })
  const got = results.map((e) => e.id)
  const expected = new Set((q.expected ?? []).map((k) => ids.get(k)).filter(Boolean))
  const hit = got.filter((id) => expected.has(id)).length
  const falsePositive = got.filter((id) => !expected.has(id)).length
  falsePositives += falsePositive
  if (expected.size > 0) {
    answerable += 1
    recallSum += hit / expected.size
  }
  rows.push({
    id: q.id, category: q.category, should_search: q.should_search,
    question: q.question, expected: [...expected], got,
    recall: expected.size ? hit / expected.size : null,
    false_positive: falsePositive,
  })
}
store.close()

const result = {
  dataset: 'eval/questions.json',
  core: path.relative(process.cwd(), path.join(coreDir, 'index.mjs')).replaceAll('\\', '/'),
  questions: dataset.questions.length,
  answerable_questions: answerable,
  recall_at_5: answerable ? recallSum / answerable : null,
  false_positive_entries: falsePositives,
  required_retrieval_rate: required / dataset.questions.length,
  model_active_retrieval_rate: null,
  model_active_retrieval_note: 'not measured: deterministic baseline made zero model calls',
  model_calls: 0,
  model_tokens: 0,
  estimated_cost_usd: 0,
  retrieval_policy: 'fixed should_search labels; model tool invocation was not exercised',
  environment: {
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    cpu: os.cpus()[0]?.model ?? null,
    memory_gb: Math.round(os.totalmem() / 1024 / 1024 / 1024),
    data_scope: '20 synthetic, non-private memories; 30 questions; top-5',
  },
  rows,
}
fs.writeFileSync(path.resolve('eval/baseline-v0.1.0.json'), JSON.stringify(result, null, 2))
const summary = [
  '# Hanlin retrieval baseline',
  '',
  `- Dataset: ${result.questions} questions, ${result.answerable_questions} answerable, top-5`,
  `- Core: ${result.core}`,
  `- Recall@5: ${result.recall_at_5?.toFixed(3) ?? 'n/a'}`,
  `- False-positive entries: ${result.false_positive_entries}`,
  `- Required-retrieval rate (fixed policy): ${(result.required_retrieval_rate * 100).toFixed(1)}%`,
  `- Model calls / tokens / cost: 0 / 0 / $0 (deterministic baseline)`,
  '',
  '> Model tool-call rate is not measured here. The rate above is the fixed should_search policy, used only to keep the baseline reproducible.',
  '',
  '## Per-question',
  '',
  '| ID | Category | Recall | False positives | Got |',
  '|---|---|---:|---:|---|',
  ...rows.map((r) => `| ${r.id} | ${r.category} | ${r.recall === null ? 'n/a' : r.recall.toFixed(2)} | ${r.false_positive} | ${r.got.length} |`),
  '',
].join('\n')
fs.writeFileSync(path.resolve('eval/baseline-v0.1.0.md'), summary)
console.log(JSON.stringify({ ...result, rows: undefined }, null, 2))

