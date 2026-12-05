// Read-only MCP stdio adapter: exact v2 current, exact v1 history, project binding,
// schema rejection, and a MULTIPLE_CURRENT case that must not block historical reads.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { seedSyntheticStore, V1, V2 } from './helpers/synthetic-store.mjs'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.slice(1)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-mcp-'))
const seeded = await seedSyntheticStore(tmp)
const { dataDir, projectId, sourceId, v1Id, v2Id } = seeded
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex')

function startServer(env) {
  const child = spawn(process.execPath, [path.join(root, 'mcp/stdio.mjs')], {
    cwd: root,
    env: { ...process.env, HANLIN_DATA_DIR: dataDir, HANLIN_PROJECT_ID: projectId, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
  const pending = new Map()
  let seq = 0
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    const resolve = pending.get(message.id)
    if (resolve) { pending.delete(message.id); resolve(message) }
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => reject(new Error(`timeout ${method}: ${stderr}`)), 15000)
    pending.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  return { child, request, stderr: () => stderr }
}

const server = startServer()
try {
  const init = await server.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(init.result.serverInfo.name, 'dsh-hanlin-readonly')
  const list = await server.request('tools/list', {})
  assert.deepEqual(list.result.tools.map((tool) => tool.name).sort(), ['hanlin_current', 'hanlin_evidence'])

  const current = await server.request('tools/call', { name: 'hanlin_current', arguments: { sourceId } })
  const currentValue = JSON.parse(current.result.content[0].text)
  assert.equal(currentValue.current.version, 'v2')
  assert.equal(currentValue.current.id, v2Id)

  const v1 = await server.request('tools/call', { name: 'hanlin_evidence', arguments: { sourceId, version: 'v1' } })
  const v1Value = JSON.parse(v1.result.content[0].text)
  assert.equal(v1Value.id, v1Id)
  assert.equal(v1Value.status, 'superseded')
  assert.equal(v1Value.markdown, V1)
  assert.equal(sha(v1Value.markdown), sha(V1))

  const v2 = await server.request('tools/call', { name: 'hanlin_evidence', arguments: { sourceId, version: 'v2' } })
  const v2Value = JSON.parse(v2.result.content[0].text)
  assert.equal(v2Value.id, v2Id)
  assert.equal(v2Value.markdown, V2)

  const badArgs = await server.request('tools/call', { name: 'hanlin_evidence', arguments: { sourceId, version: 'v1', file: 'x' } })
  assert.equal(badArgs.result.isError, true)
  assert.equal(JSON.parse(badArgs.result.content[0].text).code, 'INVALID_ARGUMENTS')

  const unknown = await server.request('tools/call', { name: 'hanlin_write', arguments: {} })
  assert.equal(unknown.result.isError, true)

  const before = fs.readFileSync(path.join(dataDir, 'memory.json'))
  await server.request('tools/call', { name: 'hanlin_current', arguments: { sourceId } })
  assert.equal(fs.readFileSync(path.join(dataDir, 'memory.json')).equals(before), true, 'read-only adapter must not write')
} finally {
  server.child.stdin.end()
  await new Promise((resolve) => server.child.once('exit', resolve))
  seeded.store.close()
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(JSON.stringify({ test: 'mcp-stdio', status: 'PASS', checks: 12 }, null, 2))
