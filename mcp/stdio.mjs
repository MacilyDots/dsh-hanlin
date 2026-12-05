import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { openReadonlyView, resolveCurrent, readOriginal } from '../core/readonly-core.mjs'

const configuredDir = process.env.HANLIN_DATA_DIR
const projectId = process.env.HANLIN_PROJECT_ID?.trim()
if (!configuredDir || !path.isAbsolute(configuredDir) || !projectId) {
  throw new Error('Set HANLIN_DATA_DIR to an absolute store directory and HANLIN_PROJECT_ID to one project ID')
}
const dataDir = fs.realpathSync(configuredDir)
if (!fs.statSync(dataDir).isDirectory()) throw new Error('HANLIN_DATA_DIR must be a directory')
const memoryFile = path.join(dataDir, 'memory.json')

const idSchema = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' }
const tools = [
  {
    name: 'hanlin_current',
    description: 'Read the current version and all version states of a source in the configured project.',
    inputSchema: { type: 'object', properties: { sourceId: idSchema }, required: ['sourceId'], additionalProperties: false },
  },
  {
    name: 'hanlin_evidence',
    description: 'Read the exact original for a source version in the configured project, including historical versions.',
    inputSchema: { type: 'object', properties: { sourceId: idSchema, version: idSchema }, required: ['sourceId', 'version'], additionalProperties: false },
  },
]

function callTool({ name, arguments: args } = {}) {
  const schema = tools.find((tool) => tool.name === name)?.inputSchema
  if (!schema || !args || typeof args !== 'object' || Array.isArray(args)
    || Object.keys(args).some((key) => !Object.hasOwn(schema.properties, key))
    || schema.required.some((key) => typeof args[key] !== 'string')) {
    return { ok: false, code: 'INVALID_ARGUMENTS' }
  }
  try {
    if (fs.realpathSync(memoryFile) !== memoryFile || !fs.lstatSync(memoryFile).isFile()) {
      return { ok: false, code: 'STORE_UNAVAILABLE' }
    }
    const snapshot = openReadonlyView(memoryFile)
    return name === 'hanlin_current'
      ? resolveCurrent(snapshot, projectId, args.sourceId)
      : readOriginal(snapshot, dataDir, projectId, args)
  } catch {
    return { ok: false, code: 'STORE_UNAVAILABLE' }
  }
}

const protocols = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let request
  try { request = JSON.parse(line) } catch {
    return send({ id: null, error: { code: -32700, message: 'Parse error' } })
  }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return send({ id: null, error: { code: -32600, message: 'Invalid request' } })
  }
  const { id, method, params } = request
  if (id === undefined) return
  if (typeof id !== 'string' && typeof id !== 'number') {
    return send({ id: null, error: { code: -32600, message: 'Invalid request ID' } })
  }
  const reply = (result) => send({ id, result })
  if (method === 'initialize') {
    const requested = params?.protocolVersion
    return reply({
      protocolVersion: protocols.includes(requested) ? requested : protocols[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'dsh-hanlin-readonly', version: '1.0.0' },
    })
  }
  if (method === 'ping') return reply({})
  if (method === 'tools/list') return reply({ tools })
  if (method === 'tools/call') {
    const value = callTool(params ?? {})
    return reply({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: !value.ok })
  }
  send({ id, error: { code: -32601, message: 'Method not found' } })
})
