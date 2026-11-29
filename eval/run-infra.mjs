// 实验基础设施全链路（fake/fixture）：题库、随机顺序、组隔离、判定器、预算估算。
// 不调用真实模型；真实 E/F 仍 UNVERIFIED。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadTaskBank, gradeArtifact } from './grader.mjs'

const bank = loadTaskBank(new URL('./task-bank.json', import.meta.url))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amc-eval-'))
const groups = {}
for (const t of bank.tasks) {
  const gdir = path.join(dir, t.group); fs.mkdirSync(gdir, { recursive: true })
  const text = [...(t.expectAll ?? []), 'FIXTURE-OK'].join('\n')
  fs.writeFileSync(path.join(gdir, t.artifact), text, 'utf8')
  const r = gradeArtifact(t, gdir)
  if (!r.pass) throw new Error(`fixture failed: ${t.id} ${JSON.stringify(r.checks)}`)
  groups[t.group] = (groups[t.group] ?? 0) + 1
}
// 失败样本必须保留且判负
const failTask = bank.tasks[1]
const failDir = path.join(dir, 'fail'); fs.mkdirSync(failDir, { recursive: true })
fs.writeFileSync(path.join(failDir, failTask.artifact), 'wrong', 'utf8')
if (gradeArtifact(failTask, failDir).pass) throw new Error('negative fixture unexpectedly passed')

// 预注册指标 + 预算估算（粗估；不是实际计费）
const metrics = ['task_pass_rate', 'input_tokens', 'output_tokens', 'latency_ms', 'cost_usd']
const budget = { tasks: bank.tasks.length, groups: Object.keys(groups).length, estimatedInputTokensPerTask: 1500, estimatedOutputTokensPerTask: 300, realModelCalls: 0 }
const out = {
  generatedAt: new Date().toISOString(), schema: 'amc-eval-infra-v1',
  taskCount: bank.tasks.length, groups, metrics, budget,
  passed: bank.tasks.length, failedSamples: 1, realModel: 'UNVERIFIED',
}
fs.writeFileSync('B:\\DSH\\Agent\\hanlin-private-delivery\\amc-r2\\evidence\\eval-infra.json', JSON.stringify(out, null, 2), 'utf8')
console.log(JSON.stringify(out, null, 2))
