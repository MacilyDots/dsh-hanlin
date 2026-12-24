import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { openMemoryStore } from '../core/memory-store.mjs'
import { userGate } from '../core/policy.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-test-fencing-'))
const file = path.join(dir, 'memory.json')
const gate = userGate()
const storeUrl = new URL('../core/memory-store.mjs', import.meta.url).href
const args = [file, storeUrl]
const seed = { layer: 'M2', kind: 'Fact', content: 'baseline evidence' }
let owner
try {
  // This regression specifies the legacy long-held writer contract.
  owner = openMemoryStore({ file, gate, lockMode: 'exclusive' })
  assert.equal(owner.add(seed).ok, true)
  const epoch = owner.writerInfo().epoch
  const busy = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { openMemoryStore } = await import(process.argv[2]);
    try { openMemoryStore({file: process.argv[1], lockMode: 'exclusive'}); process.exit(9) }
    catch (e) { process.exit(e.code === 'LOCK_HELD' ? 0 : 8) }
  `, ...args], { stdio: 'inherit' })
  assert.equal(busy.status, 0)
  owner.close()
  const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { openMemoryStore } = await import(process.argv[2]);
    openMemoryStore({file: process.argv[1], lockMode: 'exclusive'}); process.exit(23)
  `, ...args], { stdio: 'inherit' })
  assert.equal(crashed.status, 23)
  const before = fs.readFileSync(file)
  owner = openMemoryStore({ file, gate, lockMode: 'exclusive', fsImpl: { ...fs, renameSync(from, to) {
    if (to === file) throw new Error('injected rename failure')
    return fs.renameSync(from, to)
  } } })
  assert.ok(owner.writerInfo().epoch > epoch)
  assert.throws(() => owner.add({ ...seed, content: 'failed candidate transaction' }))
  assert.equal(owner.all().length, 1)
  assert.deepEqual(fs.readFileSync(file), before)
  assert.equal(owner.add(seed).code, 'HALTED')
  owner.close()
  assert.throws(() => openMemoryStore({ file, gate, lockMode: 'exclusive' }), { code: 'ORPHAN_TMP' })
  const tmp = fs.readdirSync(dir).filter((name) => /^memory\.json\.[\w-]+\.tmp$/.test(name))
  assert.equal(tmp.length, 1)
  fs.renameSync(path.join(dir, tmp[0]), path.join(dir, 'quarantined.json'))
  owner = openMemoryStore({ file, gate, lockMode: 'exclusive' })
  assert.equal(owner.all()[0].content, seed.content)
  assert.deepEqual(fs.readFileSync(file), before)
  console.log('PASS store recovery: cross-process exclusion, dead writer takeover, failed rename, orphan quarantine')
} finally {
  owner?.close()
  fs.rmSync(dir, { recursive: true, force: true })
}
