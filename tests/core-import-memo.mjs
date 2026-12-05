// Core source tracing: import a synthetic memo, human-verify it, then replace it
// with the next version and read both originals. The test exercises the shared
// core directly; the DSH HTTP and MCP adapters are covered separately.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.slice(1)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-core-'))
const dataDir = path.join(tmp, 'data')
const projectId = 'bench-core'
const sourceId = 'wk-1'
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex')

const { openMemoryStore } = await import(pathToFileURL(path.join(root, 'core/memory-store.mjs')).href)
const { importMemo, expandMemo, memoSourceQuery } = await import(pathToFileURL(path.join(root, 'core/import-memo.mjs')).href)
const { resolveCurrent } = await import(pathToFileURL(path.join(root, 'core/readonly-core.mjs')).href)
const { userGate } = await import(pathToFileURL(path.join(root, 'core/policy.mjs')).href)

const v1 = '# WK-1\n\n> 工作事实：WK-1 的合成流程采用 v1 口径。\n尾标 V1\n'
const v2 = '# WK-1\n\n> 工作事实：WK-1 的合成流程采用 v2 复核口径。\n尾标 V2\n'

fs.mkdirSync(dataDir, { recursive: true })
const store = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate: userGate({ source: 'bench-core' }) })
try {
  const first = importMemo(store, dataDir, projectId, { sourceId, version: 'v1', markdown: v1 })
  assert.equal(first.ok, true)
  assert.equal(first.status, 'candidate')
  assert.equal(store.verify(first.id, { reason: 'human verify v1' }).ok, true)

  const duplicate = importMemo(store, dataDir, projectId, { sourceId, version: 'v1', markdown: v1 })
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.id, first.id)

  const second = importMemo(store, dataDir, projectId, { sourceId, version: 'v2', markdown: v2 })
  assert.equal(second.ok, true)
  assert.equal(second.status, 'candidate')

  const readView = () => ({ all: () => store.all() })
  assert.equal(resolveCurrent(readView(), projectId, sourceId).current.version, 'v1')
  assert.equal(expandMemo(store, dataDir, projectId, { sourceId, version: 'v1' }).markdown, v1)
  assert.equal(expandMemo(store, dataDir, projectId, { sourceId, version: 'v2' }).markdown, v2)

  const replaced = store.supersede(first.id, {}, { gate: userGate({ source: 'bench-core' }), reason: 'synthetic v2 replacement', candidateId: second.id })
  assert.equal(replaced.ok, true)
  assert.equal(replaced.entry.id, second.id)
  assert.equal(replaced.entry.status, 'active')

  const current = resolveCurrent(readView(), projectId, sourceId)
  assert.equal(current.current.version, 'v2')
  assert.equal(current.current.id, second.id)
  assert.deepEqual(current.versions.map((version) => version.version).sort(), ['v1', 'v2'])

  const oldRead = expandMemo(store, dataDir, projectId, { sourceId, version: 'v1' })
  assert.equal(oldRead.id, first.id)
  assert.equal(oldRead.status, 'superseded')
  assert.equal(oldRead.markdown, v1)
  assert.equal(sha(oldRead.markdown), sha(v1))

  // Negative controls: an imported memo cannot be superseded without an explicit
  // candidate, and the stored copy must fail closed if its bytes are altered.
  const noCandidate = store.supersede(first.id, {}, { gate: userGate({ source: 'bench-core' }), reason: 'no candidate' })
  assert.equal(noCandidate.code, 'IMPORT_NEW_VERSION_REQUIRED')

  const sourceFile = path.join(dataDir, 'imported-memos', sha(projectId), `${sha(v1)}.md`)
  fs.writeFileSync(sourceFile, Buffer.concat([fs.readFileSync(sourceFile), Buffer.from('tampered')]))
  const tampered = expandMemo(store, dataDir, projectId, { sourceId, version: 'v1' })
  assert.equal(tampered.code, 'SOURCE_HASH_MISMATCH')

  const badSource = memoSourceQuery('Bad Source!', 'v1')
  assert.equal(badSource.code, 'INVALID_SOURCE')
} finally {
  store.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(JSON.stringify({ test: 'core-import-memo', status: 'PASS', checks: 18 }, null, 2))
