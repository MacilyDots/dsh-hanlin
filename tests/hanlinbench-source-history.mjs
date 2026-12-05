import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { importMemo } from '../core/import-memo.mjs'
import { openMemoryStore } from '../core/memory-store.mjs'
import { readOriginal } from '../core/readonly-core.mjs'
import { userGate } from '../core/policy.mjs'

const { projectId, sourceId, versions, negativeControl } = JSON.parse(
  fs.readFileSync(new URL('../eval/hanlinbench-cases.json', import.meta.url), 'utf8'),
).cases[0]
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlinbench-'))
const file = path.join(dataDir, 'memory.json')
const gate = userGate({ source: 'hanlinbench' })
const store = openMemoryStore({ file, gate })
const bridge = fileURLToPath(new URL('../mcp/stdio.mjs', import.meta.url))
const child = spawn(process.execPath, [bridge], {
  env: { ...process.env, HANLIN_DATA_DIR: dataDir, HANLIN_PROJECT_ID: projectId },
  stdio: ['pipe', 'pipe', 'inherit'],
})
const exited = once(child, 'exit')
const lines = readline.createInterface({ input: child.stdout })
let id = 0

async function rpc(method, params) {
  const reply = once(lines, 'line', { signal: AbortSignal.timeout(10_000) })
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`)
  const [line] = await reply
  const message = JSON.parse(line)
  assert.equal(message.id, id)
  assert.equal(message.error, undefined)
  return message.result
}

async function tool(name, args) {
  const result = await rpc('tools/call', { name, arguments: args })
  const value = JSON.parse(result.content[0].text)
  assert.equal(result.isError, !value.ok)
  return value
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const importVersion = (version, markdown = versions[version]) => importMemo(store, dataDir, projectId, { sourceId, version, markdown })
const current = () => tool('hanlin_current', { sourceId })
const evidence = (version) => tool('hanlin_evidence', { sourceId, version })
function checkOriginal(result, entry, status, expectedHash) {
  assert.equal(result.ok, true)
  assert.equal(result.id, entry.id)
  assert.equal(result.status, status)
  assert.equal(sha256(result.markdown), expectedHash, 'original bytes must match the expected SHA-256')
  assert.equal(result.source.note, expectedHash)
}

try {
  const v1 = importVersion('v1')
  assert.equal(v1.status, 'candidate')
  assert.equal(store.verify(v1.id, { gate }).ok, true)
  assert.equal(importVersion('v1').id, v1.id)
  assert.equal(importVersion('v1', versions.v2).code, 'SOURCE_VERSION_CONFLICT')

  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'hanlinbench', version: '1' } })
  assert.equal(init.protocolVersion, '2025-11-25')
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  assert.deepEqual((await rpc('tools/list', {})).tools.map((item) => item.name), ['hanlin_current', 'hanlin_evidence'])
  assert.equal((await current()).current.id, v1.id)
  checkOriginal(await evidence('v1'), v1, 'active', sha256(versions.v1))

  const v2 = importVersion('v2')
  assert.equal(v2.status, 'candidate')
  assert.equal(store.verify(v2.id, { gate }).code, 'USE_SUPERSEDE')
  assert.equal((await current()).current.id, v1.id)
  const replaced = store.supersede(v1.id, {}, { gate, reason: 'synthetic replacement', candidateId: v2.id })
  assert.equal(replaced.ok, true)
  assert.equal(replaced.entry.id, v2.id)

  const committed = fs.readFileSync(file)
  const resolved = await current()
  assert.equal(resolved.current.version, 'v2')
  assert.equal(resolved.current.id, v2.id)
  assert.deepEqual(resolved.versions.map(({ version, status }) => [version, status]), [['v1', 'superseded'], ['v2', 'active']])
  const newOriginal = await evidence('v2')
  const oldOriginal = await evidence('v1')
  checkOriginal(newOriginal, v2, 'active', sha256(versions.v2))
  checkOriginal(oldOriginal, v1, 'superseded', sha256(versions.v1))
  assert.throws(() => checkOriginal(newOriginal, v2, 'active', negativeControl.expectedSha256), /original bytes must match/)
  assert.equal(readOriginal(store, dataDir, 'outside-project', { sourceId, version: 'v1' }).code, 'NOT_FOUND')
  assert.equal((await tool('hanlin_evidence', { sourceId, version: 'v1', file: 'outside.md' })).code, 'INVALID_ARGUMENTS')
  assert.equal((await tool('hanlin_current', { sourceId, projectId: 'other' })).code, 'INVALID_ARGUMENTS')
  assert.equal((await tool('hanlin_write', {})).code, 'INVALID_ARGUMENTS')
  assert.deepEqual(fs.readFileSync(file), committed)

  const oldFile = path.join(dataDir, 'imported-memos', sha256(projectId), `${sha256(versions.v1)}.md`)
  fs.appendFileSync(oldFile, 'tampered')
  assert.equal((await evidence('v1')).code, 'SOURCE_HASH_MISMATCH')
  console.log('PASS HanlinBench source-version lineage; wrong-source-hash control failed as expected')
} finally {
  child.stdin.end()
  child.kill()
  await exited
  lines.close()
  store.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
}
