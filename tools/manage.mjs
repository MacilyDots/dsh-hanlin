// Isolated management interface for dsh-hanlin. No HTTP server, no credentials.
// Write commands require --confirm; import/restore requires --maintenance.
import fs from 'node:fs'
import path from 'node:path'
import { openMemoryStore, userGate, maintenanceGate, currentView, queryBitemporal } from '../core/index.mjs'

const argv = process.argv.slice(2)
const get = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback
}
const has = (name) => argv.includes(`--${name}`)
const command = argv[0]
const dataDir = path.resolve(get('data-dir', path.join(process.cwd(), 'hanlin-data')))
fs.mkdirSync(dataDir, { recursive: true })
const expectedToken = process.env.HANLIN_MAINTENANCE_TOKEN
const maintenanceAuthorized = has('maintenance') && has('confirm')
  && typeof expectedToken === 'string' && expectedToken.length > 0
  && get('maintenance-token') === expectedToken
const gate = maintenanceAuthorized ? maintenanceGate({ source: 'hanlin-cli-maintenance' }) : userGate({ source: 'hanlin-cli', confirmed: has('confirm') })
const store = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate })
const out = { command, dataDir, ok: false }

try {
  if (command === 'status') out.result = store.snapshot()
  else if (command === 'add') {
    if (!has('confirm')) throw new Error('add requires --confirm')
    out.result = store.add({
      layer: get('layer', 'M2'), kind: get('kind', 'Fact'), content: get('content'),
      projectId: get('project-id'), title: get('title'), scope: get('scope'),
    }, { gate })
  }
  else if (command === 'list') out.result = (has('all') ? store.all() : currentView(store.all())).slice(0, Number(get('limit', 50)))
  else if (command === 'detail') out.result = store.all().find((e) => e.id === get('id')) ?? null
  else if (command === 'as-of') out.result = queryBitemporal(store.all(), { t: Number(get('at')), mode: get('mode', 'effective') })
  else if (command === 'verify') {
    if (!has('confirm')) throw new Error('verify requires --confirm')
    out.result = store.verify(get('id'), { reason: get('reason', 'cli confirm') })
  } else if (command === 'lock' || command === 'unlock') {
    if (!has('confirm')) throw new Error(`${command} requires --confirm`)
    out.result = store.setLock(get('id'), command === 'lock', { reason: get('reason', 'cli lock') })
  } else if (command === 'supersede') {
    if (!has('confirm')) throw new Error('supersede requires --confirm')
    out.result = store.supersede(get('id'), { layer: 'M2', kind: 'Fact', content: get('content') }, { reason: get('reason', 'cli supersede') })
  } else if (command === 'archive') {
    if (!has('confirm')) throw new Error('archive requires --confirm')
    out.result = store.archive(get('id'), { reason: get('reason', 'cli archive') })
  } else if (command === 'import') {
    if (!maintenanceAuthorized) throw new Error('import requires --maintenance --confirm and a matching maintenance token')
    out.result = store.importSnapshot(JSON.parse(fs.readFileSync(get('file'), 'utf8')))
  } else throw new Error(`unknown command: ${command}`)
  out.ok = out.result?.ok !== false
} catch (e) {
  out.error = String(e?.message ?? e)
} finally {
  store.close()
}
console.log(JSON.stringify(out, null, 2))
process.exitCode = out.ok ? 0 : 1
