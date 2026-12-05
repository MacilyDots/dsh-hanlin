// Shared synthetic fixture for the Core/MCP tests.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.slice(1)), '..', '..')
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex')

export const V1 = '# WK-1\n\n> 工作事实：WK-1 的合成流程采用 v1 口径。\n尾标 V1\n'
export const V2 = '# WK-1\n\n> 工作事实：WK-1 的合成流程采用 v2 复核口径。\n尾标 V2\n'

export async function seedSyntheticStore(tmp) {
  const dataDir = path.join(tmp, 'data')
  const projectId = 'bench-core'
  const sourceId = 'wk-1'
  fs.mkdirSync(dataDir, { recursive: true })
  const { openMemoryStore } = await import(pathToFileURL(path.join(root, 'core/memory-store.mjs')).href)
  const { importMemo } = await import(pathToFileURL(path.join(root, 'core/import-memo.mjs')).href)
  const { userGate } = await import(pathToFileURL(path.join(root, 'core/policy.mjs')).href)
  const store = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate: userGate({ source: 'bench-core' }) })
  const v1 = importMemo(store, dataDir, projectId, { sourceId, version: 'v1', markdown: V1 })
  store.verify(v1.id, { reason: 'human verify v1' })
  const v2 = importMemo(store, dataDir, projectId, { sourceId, version: 'v2', markdown: V2 })
  const replaced = store.supersede(v1.id, {}, { gate: userGate({ source: 'bench-core' }), reason: 'synthetic replacement', candidateId: v2.id })
  if (!replaced.ok) throw new Error(`seed supersede failed: ${replaced.code}`)
  return { dataDir, projectId, sourceId, v1Id: v1.id, v2Id: v2.id, store, userGate }
}

export const sha256 = sha
