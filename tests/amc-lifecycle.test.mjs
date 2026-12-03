import assert from 'node:assert/strict'
import { AMC_BUDGETS, createAmcController, eligible } from '../core/amc-context.mjs'
import { estimateTokens } from '../core/context-compiler.mjs'
import { queryAsOf } from '../core/memory-model.mjs'

const projectId = 'lifecycle-project'
const context = { visibleProjects: [projectId], projectId, global: false }
const base = (id, extra = {}) => ({
  id, logicalId: id, layer: 'M2', kind: 'Fact', type: 'Fact', scope: 'project', projectId,
  title: `Lifecycle ${id}`, content: `Lifecycle fact ${id} stays available for this project.`,
  status: 'active', lifecycle: 'Active', verification: 'Verified', verified: 'verified',
  approval: 'Approved', approvedBy: 'user', actor: 'user', locked: false,
  source: { kind: 'project_fact', id, ref: `fixture/${id}` },
  validAt: 100, invalidAt: null, archivedAt: null, createdAt: 100, expiredAt: null, updatedAt: 100,
  ...extra,
})
const coherentExpired = base('coherent-expired', { expiredAt: 150 })
const futureExpiry = base('future-expiry', { expiredAt: 300 })
const linkedExpired = base('linked-expired', { expiredAt: 150, supersededBy: 'replacement' })
const earlyExpiry = base('early-expiry', { expiredAt: 90 })
const current = base('current')
const otherProject = base('other-project', { projectId: 'other-project' })
let clock = 200
let clockCalls = 0
let reads = 0
const rows = [coherentExpired, futureExpiry, linkedExpired, earlyExpiry, current, otherProject]
const store = { all() { reads += 1; return rows } }
const controller = createAmcController({ store, now: () => { clockCalls += 1; return clock }, config: { projectId }, authorize: (sid) => sid === 'session-ok' })
const session = { id: 'session-ok', header: { cwd: 'synthetic-project' }, deriveMessages: () => [{ role: 'user', content: 'Lifecycle facts available for this project?' }] }
const render = () => controller.render({ agent: { session } })

// 1. Coherent system expiry is excluded; contradictory rows keep baseline behavior.
const initial = render()
assert.match(initial, /current/)
assert.match(initial, /future-expiry/)
assert.doesNotMatch(initial, /coherent-expired/)
assert.match(initial, /linked-expired/, 'supersededBy makes the row contradictory; keep baseline behavior')
assert.match(initial, /early-expiry/, 'expiredAt before validAt is contradictory; keep baseline behavior')
assert.doesNotMatch(initial, /other-project/)
assert.ok(estimateTokens(initial) <= AMC_BUDGETS.total, 'injection respects the frozen total budget')
assert.equal(clockCalls, 1, 'one assembly must resolve exactly one query time')

// 2. Existing lifecycle gates are unchanged.
assert.equal(eligible(base('business-ended', { invalidAt: 199 }), context, clock), false)
assert.equal(eligible(base('business-open', { invalidAt: 201 }), context, clock), true)
for (const [status, lifecycle] of [['invalid', 'Expired'], ['archived', 'Archived'], ['superseded', 'Superseded']]) {
  assert.equal(eligible(base(`${status}-state`, { status, lifecycle }), context, clock), false)
}
assert.equal(eligible(base('unknown-state', { status: 'mystery', lifecycle: 'mystery' }), context, clock), false)
assert.equal(eligible(base('revoked-source', { source: { kind: 'credential', id: 'x' } }), context, clock), false)
assert.equal(eligible(base('draft-lifecycle', { lifecycle: 'Draft' }), context, clock), false)

// 3. Double-active conflict is not lifecycle death.
const conflicted = [base('twin-a'), base('twin-b', { content: 'Lifecycle fact twin-b stays available for this project.' })]
for (const row of conflicted) assert.equal(eligible(row, context, clock), true)
assert.equal(eligible({ ...conflicted[0], status: 'active', lifecycle: 'Active', supersededBy: 'twin-b' }, context, clock), true,
  'a supersededBy pointer without terminal status must not fabricate lifecycle death')

// 4. Time crossing is re-evaluated against the same query time in the cache path.
clock = 300
const afterEnd = render()
assert.doesNotMatch(afterEnd, /future-expiry/)
assert.match(afterEnd, /current/)
assert.equal(reads, 2)
assert.equal(clockCalls, 2)

// 5. Management history keeps bitemporal semantics: expiredAt changes known-at, not effective-at.
assert.equal(queryAsOf([futureExpiry], 299, 'known').length, 1)
assert.equal(queryAsOf([futureExpiry], 300, 'known').length, 0)
assert.equal(queryAsOf([futureExpiry], 200, 'effective').length, 1)

// 6. Authorization precedes store access, including after revocation.
const guarded = createAmcController({ store: { all() { throw new Error('store read before authorization') } }, now: () => clock, config: { projectId }, authorize: () => false })
let unauthorizedReads = 0
const deniedSession = { ...session, deriveMessages() { unauthorizedReads += 1; return [] } }
assert.equal(guarded.render({ agent: { session: deniedSession } }), '')
assert.equal(unauthorizedReads, 0, 'authorization must precede reading conversation messages as well as memory')
controller.revoke('session-ok')
assert.equal(render(), '')
assert.equal(reads, 2, 'revoked session must not reach the store')

console.log(JSON.stringify({ test: 'amc-lifecycle', status: 'PASS', observation: 'one business-time reference per authorized assembly' }))
