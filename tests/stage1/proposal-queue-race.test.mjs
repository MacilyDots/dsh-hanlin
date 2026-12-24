import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openMemoryStore } from '../../core/memory-store.mjs'
import { userGate } from '../../core/policy.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const workerPath = path.join(here, 'helpers', 'proposal-worker.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-stage1-proposal-race-'))
const queueDir = path.join(root, 'memory-proposals')
const file = path.join(root, 'hanlin-data', 'memory.json')
fs.mkdirSync(queueDir, { recursive: true })
fs.mkdirSync(path.dirname(file), { recursive: true })
const PROPOSALS = 24
for (let i = 0; i < PROPOSALS; i += 1) {
  const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  fs.writeFileSync(path.join(queueDir, `prop-${id}.json`), JSON.stringify({
    schema_version: 1, proposal_id: `prop-${id}`, status: 'queued', agent_name: 'codex',
    project_id: 'project-dsh', layer: 'M2', kind: 'Fact', title: `队列竞态提案 ${i}`,
    content: `外部提案唯一内容 proposal-race-${i}`,
    source: { kind: 'manual', projectId: 'project-dsh', ref: `external-agent/codex/${i}` },
  }))
}
const children = []
let store
try {
  const runs = []
  for (let id = 1; id <= 2; id += 1) {
    const child = fork(workerPath, [file, queueDir, String(id)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    children.push(child)
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    runs.push(new Promise((resolve, reject) => {
      let message = null
      child.on('message', (value) => { if (value?.type === 'done') message = value })
      child.on('error', reject)
      child.on('exit', (code) => resolve({ code, message, stderr }))
    }))
  }
  await new Promise((resolve) => setTimeout(resolve, 80))
  for (const child of children) child.send({ type: 'start' })
  const results = await Promise.all(runs)
  for (const result of results) {
    assert.equal(result.code, 0, `${result.stderr} ${JSON.stringify(result.message)}`)
    assert.equal(result.message?.error, undefined, JSON.stringify(result.message))
    assert.ok(result.message?.report)
  }
  const reports = results.map((result) => result.message.report)
  assert.equal(reports.reduce((sum, report) => sum + report.scanned, 0), PROPOSALS)
  assert.equal(reports.reduce((sum, report) => sum + report.ingested, 0), PROPOSALS)
  assert.equal(reports.reduce((sum, report) => sum + report.duplicates, 0), 0)
  assert.equal(reports.reduce((sum, report) => sum + report.held, 0), 0)
  assert.ok(reports.some((report) => report.locked === true) || reports.some((report) => report.scanned === 0), 'one contender must yield without error')
  store = openMemoryStore({ file, gate: userGate({ source: 'proposal-race-verifier' }) })
  const rows = store.all()
  assert.equal(rows.length, PROPOSALS, 'each proposal is ingested exactly once')
  assert.equal(rows.every((row) => row.status === 'candidate' && row.approval === 'Pending' && row.verification === 'Unverified' && row.approvedBy === null), true)
  assert.equal(new Set(rows.map((row) => row.title)).size, PROPOSALS)
  assert.equal(fs.readdirSync(queueDir).filter((name) => /^prop-.*\.json$/i.test(name)).length, 0)
  assert.equal(fs.readdirSync(path.join(queueDir, 'ingested')).filter((name) => /^prop-.*\.json$/i.test(name)).length, PROPOSALS)
  assert.equal(fs.existsSync(path.join(queueDir, 'proposal-inbox.json.lock')), false)
  assert.equal(fs.existsSync(`${file}.lock`), false)
  console.log(JSON.stringify({
    test: 'stage1-proposal-queue-race', status: 'PASS', contenders: 2, proposals: PROPOSALS,
    ingested: PROPOSALS, duplicates: 0, held: 0, enoentErrors: 0, pendingOnly: true,
    reports: reports.map((report) => ({ scanned: report.scanned, ingested: report.ingested, locked: report.locked === true })),
  }, null, 2))
} finally {
  for (const child of children) { try { if (!child.killed) child.kill() } catch {} }
  try { store?.close() } catch {}
  fs.rmSync(root, { recursive: true, force: true })
}
