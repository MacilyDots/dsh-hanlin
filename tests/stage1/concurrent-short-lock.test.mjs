import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openMemoryStore } from '../../core/memory-store.mjs'
import { userGate } from '../../core/policy.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const workerPath = path.join(here, 'helpers', 'store-worker.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-stage1-concurrency-'))
const file = path.join(root, 'memory.json')
const WORKERS = 2
const WRITES_PER_WORKER = 40
let observer
const children = []
try {
  observer = openMemoryStore({ file, gate: userGate({ projectId: 'project-alpha' }) })
  observer.all()
  observer.search({ q: 'cold-cache' })
  const starts = []
  for (let id = 1; id <= WORKERS; id += 1) {
    const child = fork(workerPath, [file, String(id), String(WRITES_PER_WORKER)], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    children.push(child)
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    starts.push(new Promise((resolve, reject) => {
      let report = null
      child.on('message', (message) => { if (message?.type === 'done') report = message.report })
      child.on('error', reject)
      child.on('exit', (code) => resolve({ code, report, stderr }))
    }))
  }
  await new Promise((resolve) => setTimeout(resolve, 80))
  for (const child of children) child.send({ type: 'start' })
  const results = await Promise.all(starts)
  for (const result of results) {
    assert.equal(result.code, 0, `${result.stderr}\n${JSON.stringify(result.report)}`)
    assert.ok(result.report, 'worker must return a report')
    assert.equal(result.report.lockMode, 'short')
    assert.equal(result.report.staleMisses, 0)
    assert.equal(result.report.writes, WRITES_PER_WORKER)
    assert.deepEqual(result.report.errors, [])
  }
  const all = observer.all()
  assert.equal(all.length, WORKERS * WRITES_PER_WORKER, 'zero lost writes')
  assert.equal(new Set(all.map((entry) => entry.id)).size, all.length)
  assert.equal(new Set(all.map((entry) => entry.title)).size, all.length)
  assert.equal(observer.search({ q: 'worker-2-record-39' }).some((entry) => entry.title === 'short-lock-2-39'), true, 'old observer cache must auto-reload')
  const epoch = observer.snapshot().epoch
  assert.ok(epoch > 0)
  assert.equal(fs.existsSync(`${file}.lock`), false, 'short transactions must leave no persistent lock')
  assert.equal(fs.readdirSync(root).some((name) => /\.tmp$/i.test(name)), false, 'no temp files remain')
  console.log(JSON.stringify({
    test: 'stage1-dual-process-short-lock', status: 'PASS', workers: WORKERS,
    writes: all.length, lostWrites: 0, staleCacheOverwrites: 0, lockHeldErrors: 0, orphanTmpErrors: 0,
    finalEpoch: epoch, residualLock: false,
  }, null, 2))
} finally {
  for (const child of children) { try { if (!child.killed) child.kill() } catch {} }
  try { observer?.close() } catch {}
  fs.rmSync(root, { recursive: true, force: true })
}
