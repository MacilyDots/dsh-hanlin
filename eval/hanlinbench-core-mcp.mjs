// HanlinBench: source-version lineage, exact historical evidence, and one
// deliberately wrong expectation that must fail (negative control).
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.slice(1)), '..')
const cases = JSON.parse(fs.readFileSync(path.join(root, 'eval/hanlinbench-cases.json'), 'utf8')).cases
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex')
const reports = []

const { openMemoryStore } = await import(pathToFileURL(path.join(root, 'core/memory-store.mjs')).href)
const { importMemo, expandMemo } = await import(pathToFileURL(path.join(root, 'core/import-memo.mjs')).href)
const { resolveCurrent } = await import(pathToFileURL(path.join(root, 'core/readonly-core.mjs')).href)
const { userGate } = await import(pathToFileURL(path.join(root, 'core/policy.mjs')).href)

for (const item of cases) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlinbench-'))
  const dataDir = path.join(tmp, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const store = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate: userGate({ source: 'hanlinbench' }) })
  try {
    const v1 = importMemo(store, dataDir, item.projectId, { sourceId: item.sourceId, version: 'v1', markdown: item.versions.v1 })
    assert.equal(v1.ok, true)
    store.verify(v1.id, { reason: 'hanlinbench verify v1' })
    const v2 = importMemo(store, dataDir, item.projectId, { sourceId: item.sourceId, version: 'v2', markdown: item.versions.v2 })
    const result = store.supersede(v1.id, {}, { gate: userGate({ source: 'hanlinbench' }), reason: 'hanlinbench replacement', candidateId: v2.id })
    assert.equal(result.ok, true)
    const view = () => ({ all: () => store.all() })
    assert.equal(resolveCurrent(view(), item.projectId, item.sourceId).current.version, 'v2')
    assert.equal(expandMemo(store, dataDir, item.projectId, { sourceId: item.sourceId, version: 'v1' }).markdown, item.versions.v1)
    assert.equal(expandMemo(store, dataDir, item.projectId, { sourceId: item.sourceId, version: 'v2' }).markdown, item.versions.v2)
    assert.equal(sha(item.versions.v1), sha(expandMemo(store, dataDir, item.projectId, { sourceId: item.sourceId, version: 'v1' }).markdown))

    // Negative control: this expectation is intentionally false and must raise
    // AssertionError. If it does not, the benchmark assertions are not effective.
    let failedAsExpected = false
    try {
      assert.equal(sha(item.versions.v2), item.negativeControl.expectedSha256)
    } catch (error) {
      failedAsExpected = error instanceof assert.AssertionError
    }
    assert.equal(failedAsExpected, true, 'negative control must fail the assertion')

    reports.push({
      case: item.id,
      projectId: item.projectId,
      sourceId: item.sourceId,
      current: 'v2',
      v1Sha256: sha(item.versions.v1),
      v2Sha256: sha(item.versions.v2),
      negativeControl: { id: item.negativeControl.id, failedAsExpected },
      pass: true,
    })
  } finally {
    store.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

console.log(JSON.stringify({ suite: 'hanlinbench-core-mcp', cases: reports.length, results: reports }, null, 2))
