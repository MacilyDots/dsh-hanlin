// Assembly-time project guard: same project carries, switched/missing project stops.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.mjs'
import { openMemoryStore, userGate } from '../core/index.mjs'
import { buildHandoff } from '../core/handoff.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-handoff-assembly-'))
try {
  const dataDir = path.join(tmp, 'data')
  const projA = path.join(tmp, 'proj-a')
  const projB = path.join(tmp, 'proj-b')
  for (const d of [dataDir, projA, projB]) fs.mkdirSync(d, { recursive: true })

  const now = 1_764_600_000_000
  const entry = (id, title, content) => ({
    id, logicalId: id, layer: 'M2', kind: 'Fact', type: 'Fact',
    scope: 'project', projectId: 'proj-a', sessionId: null,
    title, content, source: { kind: 'manual' }, actor: 'user',
    lifecycle: 'Active', verification: 'Verified', approval: 'Approved', approvedBy: 'user',
    status: 'active', verified: 'verified', version: 1, locked: false,
    validAt: now - 1000, invalidAt: null, archivedAt: null, createdAt: now - 1000, updatedAt: now - 1000,
  })
  const entries = [
    entry('mem-a-obj', 'objective', 'WP05OBJ9D4F2A'),
    entry('mem-a-con', 'constraint', 'WP05CON7C3D4E'),
    entry('mem-a-done', 'done', 'WP05DONE9F5A6B'),
    entry('mem-a-next', 'next', 'WP05NEXT1B7C8D'),
    entry('mem-a-fail', 'failure', 'WP05FAIL3E9F0A'),
  ]
  const seed = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate: userGate({ confirmed: true }) })
  for (const e of entries) assert.equal(seed.add(e, { gate: userGate({ confirmed: true }) }).ok, true)
  // add() normalizes; verify rows so they are eligible.
  for (const e of entries) seed.verify(e.id, { gate: userGate({ confirmed: true }) })
  const stored = seed.all()
  seed.close()

  const handoffs = path.join(dataDir, 'handoffs')
  fs.mkdirSync(handoffs, { recursive: true })
  const handoff = buildHandoff({ entries: stored, projectId: 'proj-a', ownerSessionId: 'session-old', id: 'handoff-test', now })
  fs.writeFileSync(path.join(handoffs, 'handoff-test.json'), JSON.stringify(handoff, null, 2) + '\n')

  let promptDef = null
  const services = new Map()
  const mockCtx = {
    on() { return () => {} },
    inject(deps, fn) {
      if (deps.includes('systemPrompt')) {
        fn({ systemPrompt: { context(def) { if (def.name === 'hanlin:handoff') promptDef = def; return () => {} } }, effect() {} })
      }
      if (deps.includes('connection')) fn({ connection: { fetch: { register() { return () => {} } } } })
    },
    tools: { register() { return () => {} } },
    effect() {},
    provide(name, svc) { services.set(name, svc) },
    get() { return null },
  }
  apply(mockCtx, {
    dataDir,
    uiEnabled: false,
    projectRoots: [
      { root: projA, projectId: 'proj-a' },
      { root: projB, projectId: 'proj-b' },
    ],
    amc: { enabled: false },
  })
  assert.ok(promptDef, 'hanlin:handoff context must be registered')
  const svc = services.get('hanlin')
  const trusted = { actor: 'user', confirmed: true, cwd: projA }
  const loaded = svc.loadHandoff(trusted, { sessionId: 's1', handoffId: 'handoff-test' })
  assert.equal(loaded.ok, true)
  assert.equal(loaded.carried, 5)

  const textFor = (cwd) => promptDef.text({ agent: { session: { id: 's1', header: { cwd } } } })

  // 1) same project carries
  assert.match(textFor(projA), /WP05OBJ9D4F2A/)
  assert.match(textFor(projA), /WP05FAIL3E9F0A/)

  // 2) switched project stops (no fallback to loaded.projectId)
  assert.equal(textFor(projB), '')

  // 3) missing / unregistered cwd stops
  assert.equal(textFor(undefined), '')
  assert.equal(textFor(path.join(tmp, 'unregistered')), '')

  // 4) session revocation stops as well
  svc.revoke('s1')
  assert.equal(textFor(projA), '')

  console.log(JSON.stringify({ test: 'handoff-assembly', status: 'PASS', checks: 8 }))
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
