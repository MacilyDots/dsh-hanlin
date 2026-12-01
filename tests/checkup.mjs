import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkMemory } from '../core/memory-checkup.mjs'
import { openMemoryStore } from '../core/memory-store.mjs'
import { modelGate, userGate } from '../core/policy.mjs'

const entries = [
  { id: 'a', layer: 'M2', type: 'Fact', status: 'active', lifecycle: 'Active', scope: 'project', projectId: 'p', content: 'alpha beta', title: 'A', createdAt: 100, validAt: 100, invalidAt: 900, locked: false, approval: 'Approved' },
  { id: 'b', layer: 'M2', type: 'Fact', status: 'active', lifecycle: 'Active', scope: 'project', projectId: 'p', content: 'alpha beta', title: 'B', createdAt: 200, validAt: 200, invalidAt: 900, locked: true, approval: 'Approved' },
  { id: 'c', layer: 'M2', type: 'Fact', status: 'candidate', lifecycle: 'Draft', scope: 'project', projectId: 'p', content: 'alpha beta gamma', title: 'C', createdAt: 300, validAt: 300, invalidAt: 400, locked: false, approval: 'Pending' },
  { id: 'd', layer: 'M3', type: 'Decision', status: 'candidate', lifecycle: 'Draft', scope: 'project', projectId: 'p', content: 'private data', title: 'D', createdAt: 800, validAt: 800, invalidAt: null, locked: false, approval: 'Rejected' },
  { id: 'hidden', layer: 'M4', type: 'Rule', status: 'active', lifecycle: 'Active', scope: 'global', projectId: null, content: 'secret rule', title: 'Hidden', createdAt: 50, validAt: 50, invalidAt: 900, locked: false, approval: 'Approved' },
  { id: 'old', layer: 'M1', type: 'Claim', status: 'archived', lifecycle: 'Archived', scope: 'project', projectId: 'p', content: 'archived', title: 'Old', createdAt: 10, validAt: 10, invalidAt: 20, locked: false, approval: 'NotRequired' },
  { id: 'z', layer: 'M2', type: 'Fact', status: 'archived', lifecycle: 'Archived', scope: 'project', projectId: 'p', content: 'alpha beta', title: 'Archived copy', createdAt: 20, validAt: 20, invalidAt: 30, locked: false, approval: 'NotRequired' },
  { id: 'g1', layer: 'M4', type: 'Rule', status: 'active', lifecycle: 'Active', scope: 'global', projectId: null, content: 'rule x', title: 'Global rule', createdAt: 400, validAt: 400, invalidAt: null, locked: false, approval: 'Approved' },
  { id: 'g2', layer: 'M4', type: 'Rule', status: 'candidate', lifecycle: 'Draft', scope: 'project', projectId: null, content: 'rule x', title: 'Project rule', createdAt: 500, validAt: 500, invalidAt: null, locked: false, approval: 'Pending' },
]
const before = JSON.stringify(entries)
const store = { all: () => entries }
const report = checkMemory(store, { now: 1_000, isAllowed: (entry) => entry.id !== 'hidden' })

assert.deepEqual(report.duplicates, [['a', 'b']])
assert.deepEqual(report.archiveCandidates, ['a', 'b'])
assert.deepEqual(report.expiredCandidates, [{ id: 'c', invalidAt: 400 }])
assert.deepEqual(report.candidateBacklog, [
  { id: 'c', createdAt: 300, ageMs: 700, approval: 'Pending' },
  { id: 'g2', createdAt: 500, ageMs: 500, approval: 'Pending' },
  { id: 'd', createdAt: 800, ageMs: 200, approval: 'Rejected' },
])
assert.deepEqual(report.potentialConflicts, [])
assert.deepEqual(report.stats, {
  total: 8, locked: 1,
  byStatus: { candidate: 3, active: 3, superseded: 0, archived: 2, invalid: 0 },
  byLayer: { M0: 0, M1: 1, M2: 4, M3: 1, M4: 2 },
})
assert.deepEqual(report.conflictScan, { totalPairs: 4, checkedPairs: 4, matchedPairs: 0, complete: true })
assert.deepEqual(checkMemory({ all: () => entries.toReversed() }, {
  now: 1_000, isAllowed: (entry) => entry.id !== 'hidden',
}), report)
assert.equal(checkMemory(store, { now: 1_000 }).stats.total, 0)
assert.equal(checkMemory(store, { now: 1_000, isAllowed: () => 1 }).stats.total, 0)
assert.equal(checkMemory(store, {
  now: 1_000,
  isAllowed(entry) {
    entry.content = 'mutated'
    if (entry.id === 'hidden') throw new Error('revoked')
    return true
  },
}).stats.total, 8)
// 同标题不同正文必须报冲突；不同标题不得被误计。
const topicEntries = [
  { id: 't1', layer: 'M2', type: 'Fact', status: 'active', lifecycle: 'Active', scope: 'project', projectId: 'p', title: 'Same topic', content: 'body one', createdAt: 1, validAt: 1, invalidAt: null, locked: false, approval: 'Approved' },
  { id: 't2', layer: 'M2', type: 'Fact', status: 'active', lifecycle: 'Active', scope: 'project', projectId: 'p', title: 'Same topic', content: 'body two', createdAt: 2, validAt: 2, invalidAt: null, locked: false, approval: 'Approved' },
  { id: 't3', layer: 'M2', type: 'Fact', status: 'active', lifecycle: 'Active', scope: 'project', projectId: 'p', title: 'Other topic', content: 'body two', createdAt: 3, validAt: 3, invalidAt: null, locked: false, approval: 'Approved' },
]
const topicReport = checkMemory({ all: () => topicEntries }, { now: 1_000, isAllowed: () => true })
assert.deepEqual(topicReport.potentialConflicts, [{ a: 't1', b: 't2' }], '同标题不同正文必须报冲突')
assert.equal(topicReport.conflictScan.matchedPairs, 1, '只有同标题的那一对被计入')
assert.equal(topicReport.conflictScan.checkedPairs, 3, '三条同组条目的配对全部被检查')

assert.equal(JSON.stringify(entries), before, 'checkup must not mutate store entries')
assert.throws(() => checkMemory(store, { now: -1 }), /now/)

const bounded = checkMemory({ all: () => Array.from({ length: 151 }, (_, i) => ({
  id: `x${String(i).padStart(3, '0')}`, layer: 'M2', type: 'Fact', status: 'active', lifecycle: 'Active',
  scope: 'project', projectId: 'p', title: 'same', content: `different ${i}`, createdAt: i, validAt: i, invalidAt: null,
})) }, { now: 1_000, isAllowed: () => true })
assert.equal(bounded.conflictScan.totalPairs, 11_325)
assert.equal(bounded.conflictScan.checkedPairs, 10_000)
assert.equal(bounded.conflictScan.complete, false)
assert.equal(bounded.potentialConflicts.length, 100)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-checkup-'))
let liveStore
try {
  const file = path.join(dir, 'memory.json')
  const gate = userGate({ source: 'checkup-test' })
  liveStore = openMemoryStore({ file, gate })
  const seeded = liveStore.add({ layer: 'M2', kind: 'Fact', content: 'disk probe' }, {
    gate: modelGate({ source: 'checkup-test-model' }),
  })
  assert.equal(seeded.ok, true)
  const beforeFile = fs.readFileSync(file)
  const beforeSnapshot = liveStore.snapshot()
  const live = checkMemory(liveStore, { isAllowed: () => true })
  assert.equal(live.stats.total, 1)
  assert.deepEqual(live.candidateBacklog.map((row) => row.id), [seeded.entry.id])
  assert.deepEqual(liveStore.snapshot(), beforeSnapshot)
  assert.deepEqual(fs.readFileSync(file), beforeFile)
} finally {
  liveStore?.close()
  assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()))
  assert.match(path.basename(dir), /^hanlin-checkup-/)
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log('PASS checkup: deterministic report, bounded conflict scan, unchanged store and file')
