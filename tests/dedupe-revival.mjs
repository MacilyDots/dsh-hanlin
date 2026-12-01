// WP04: dedupe, revival blocking, and explicit human restore.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openMemoryStore } from '../core/memory-store.mjs'
import { userGate, modelGate, systemGate, maintenanceGate } from '../core/policy.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-dedupe-'))
const file = path.join(dir, 'memory.json')
const user = userGate({ projectId: 'p1', confirmed: true })
const unconfirmed = userGate({ projectId: 'p1', confirmed: false })
const model = modelGate({ projectId: 'p1', sessionId: 's1' })
let at = Date.UTC(2026, 0, 1)
const clock = () => at
const maintenanceVerifier = (auth, operation) => {
  if (!auth || auth.scope !== 'test-restore' || auth.id !== 'ticket-1') return { ok: false, code: 'INVALID_MAINTENANCE' }
  if (!['restore', 'import'].includes(operation)) return { ok: false, code: 'OPERATION_DENIED' }
  return { ok: true }
}
let store = openMemoryStore({ file, gate: maintenanceGate(), now: clock, maintenanceVerifier })
let checks = 0
const eq = (actual, expected, message) => { checks += 1; assert.equal(actual, expected, message) }
const deep = (actual, expected, message) => { checks += 1; assert.deepEqual(actual, expected, message) }
const ok = (value, message) => { checks += 1; assert.ok(value, message) }
const addUser = (content, extra = {}) => store.add({ layer: 'M2', kind: 'Fact', content, ...extra }, { gate: user })
const addModel = (content, source = { kind: 'session_ref', sessionId: 's1', seq: 1 }, extra = {}) => store.add({
  layer: 'M2', kind: 'Fact', content,
  // Forged provenance must be ignored for agent writes.
  projectId: 'spoof', sessionId: 'spoof', logicalId: 'spoof', validAt: 1, version: 9,
  source: { kind: 'manual', note: 'spoof' }, ...extra,
}, { gate: model, trustedSource: source })

try {
  const seed = addUser('The release process requires signed artifacts and a human approval before production deployment.')
  eq(seed.ok, true, 'user seed stored')
  eq(addModel(seed.entry.content).duplicate, true, 'exact active is idempotent for model writes')
  const rewrite = addModel('The release process requires signed artifacts and a human approval before deployment to production.', { kind: 'session_ref', sessionId: 's1', seq: 2 })
  eq(rewrite.ok, true, 'light rewrite accepted')
  eq(rewrite.entry.status, 'candidate', 'agent rewrite never becomes active')
  deep(rewrite.relatedIds, [seed.entry.id], 'minor rewrites link to the existing entry')
  eq(rewrite.entry.projectId, 'p1', 'model cannot spoof trusted project scope')
  eq(rewrite.entry.logicalId === 'spoof', false, 'model cannot set logicalId')
  eq(rewrite.entry.version, 1, 'model cannot set version')
  eq(rewrite.entry.validAt > 1, true, 'model cannot backdate validAt')
  eq(rewrite.entry.source.seq, 2, 'trusted source replaces input source')

  const rule = { layer: 'M4', kind: 'Rule', content: 'Global publishing requires signed release manifests for external packages.' }
  const global = store.add({ ...rule, scope: 'global' }, { gate: userGate() })
  eq(global.ok, true, 'user writes a global rule')
  const scoped = addModel(rule.content, null, { layer: rule.layer, kind: rule.kind })
  eq(scoped.entry.scope, 'project', 'project rule has its own write scope')
  eq(scoped.entry.status, 'candidate', 'global rule does not become a project exact duplicate')
  deep(scoped.relatedIds, [global.entry.id], 'project candidate links to applicable global rule')

  const rejected = addModel('The fallback deployment uses signed artifacts and needs two reviewers before production.', { kind: 'session_ref', sessionId: 's1', seq: 3 })
  const reject = store.verify(rejected.entry.id, { gate: user, reject: true, reason: 'evidence insufficient' })
  eq(reject.ok, true, 'user rejects a candidate')
  eq(reject.entry.status, 'invalid', 'rejected candidate leaves the active and archive pools')
  eq(reject.entry.approval, 'Rejected', 'rejection is persisted on the entry')
  eq(store.verify(rejected.entry.id, { gate: user, reject: true }).duplicate, true, 'rejection is idempotent')
  const retry = addModel('The fallback deployment uses signed artifacts and needs two reviewers before production.', { kind: 'session_ref', sessionId: 's1', seq: 3 })
  eq(retry.code, 'RECENTLY_REJECTED', 'same evidence cannot be resubmitted')
  deep(retry.relatedIds, [rejected.entry.id], 'blocked retry reports the rejected row')
  const layered = addModel('The fallback deployment uses signed artifacts and requires two reviewers before production.', { kind: 'session_ref', sessionId: 's1', seq: 3, note: 'changed note' }, { layer: 'M1', kind: 'Claim', title: 'unrelated title' })
  eq(layered.code, 'RECENTLY_REJECTED', 'layer, title and wording changes do not bypass rejection')
  const spoofedSource = addModel(rejected.entry.content, null, { source: { kind: 'session_ref', sessionId: 's1', seq: 900 } })
  eq(spoofedSource.code, 'RECENTLY_REJECTED', 'input provenance cannot bypass rejection')
  const fresh = addModel('The fallback deployment uses signed artifacts and needs two reviewers before production.', { kind: 'summary_version', sessionId: 's1', versionId: 'summary-v2' })
  eq(fresh.ok, true, 'newly anchored evidence may be reviewed')
  eq(fresh.entry.status, 'candidate', 'new evidence stays a candidate')
  eq(fresh.entry.approval, 'Pending', 'new evidence needs human approval')
  eq(fresh.entry.reviewReason, 'NEW_EVIDENCE_REVIEW', 'new evidence reason recorded')

  const superseded = addUser('Legacy retention policy keeps audit logs for thirty days.')
  eq(store.verify(superseded.entry.id, { gate: user }).ok, true, 'user activates the seed')
  const replacement = store.supersede(superseded.entry.id, { layer: 'M2', kind: 'Fact', content: 'Current retention policy keeps audit logs for ninety days.' }, { gate: user, reason: 'policy updated' })
  eq(replacement.ok, true, 'supersede succeeds')
  eq(addModel('Legacy retention policy keeps audit logs for thirty days.', { kind: 'session_ref', sessionId: 's1', seq: 4 }).code, 'REVIVAL_BLOCKED', 'model cannot revive superseded content')
  eq(addUser('Legacy retention policy keeps audit logs for thirty days.').code, 'RESTORE_REQUIRED', 'plain user add cannot revive either')
  eq(store.verify(superseded.entry.id, { gate: user }).code, 'RESTORE_REQUIRED', 'history rows need explicit restore')
  const restoreProposal = store.add({ layer: 'M2', kind: 'Fact', content: superseded.entry.content }, {
    gate: user, restoreOf: superseded.entry.id, reason: 'user requests reconsideration',
  })
  eq(restoreProposal.ok, true, 'explicit restore proposes a candidate')
  eq(restoreProposal.entry.status, 'candidate', 'restore proposal still needs review')
  eq(restoreProposal.entry.reviewReason, 'EXPLICIT_RESTORE_REVIEW', 'restore reason recorded')
  eq(store.verify(restoreProposal.entry.id, { gate: unconfirmed }).code, 'CONFIRMATION_REQUIRED', 'restore approval needs explicit confirmation')
  const changedRestore = store.add({ layer: 'M2', kind: 'Fact', content: 'Legacy retention policy keeps all audit logs for thirty days.' }, {
    gate: user, restoreOf: superseded.entry.id, reason: 'user requests reconsideration',
  })
  eq(changedRestore.code, 'INVALID_RESTORE', 'similar text cannot qualify as explicit restoration')
  const agentRestore = store.add({ layer: 'M2', kind: 'Fact', content: superseded.entry.content }, {
    gate: model, restoreOf: superseded.entry.id, reason: 'pretend approval',
  })
  eq(agentRestore.code, 'INVALID_RESTORE', 'agents cannot use restoreOf')
  eq(store.verify(restoreProposal.entry.id, { gate: user, reason: 'reviewed' }).ok, true, 'user verifies the restored candidate')
  eq(store.all().find((e) => e.id === superseded.entry.id).status, 'superseded', 'restoring leaves the original row intact')

  const refuted = addUser('Deprecated cache policy allows stale credentials to remain indefinitely.')
  eq(store.verify(refuted.entry.id, { gate: user, disputed: true }).ok, true, 'user marks the seed disputed')
  const snapshot = { version: 1, entries: store.all().map((e) => e.id === refuted.entry.id
    ? { ...e, verification: 'Refuted', verified: 'disputed' } : e) }
  eq(store.replaceSnapshot(snapshot, { gate: user }).code, 'MAINTENANCE_REQUIRED', 'snapshot restore requires maintenance approval')
  eq(store.replaceSnapshot(snapshot, { gate: maintenanceGate() }).code, 'MAINTENANCE_REQUIRED', 'maintenance restore without a ticket is rejected')
const restoreAuth = { scope: 'test-restore', id: 'ticket-1', at: 1 }
eq(store.replaceSnapshot(snapshot, { gate: maintenanceGate(), maintenanceAuth: restoreAuth }).ok, true, 'maintenance restore injects a refuted row')
  eq(addModel('Deprecated cache policy allows stale credentials to remain indefinitely.', { kind: 'session_ref', sessionId: 's1', seq: 5 }).code, 'REVIVAL_BLOCKED', 'refuted content is not revived')

  const locked = addUser('Locked memory must remain untouched by deduplication writes.')
  const lockedBefore = store.setLock(locked.entry.id, true, { gate: user })
  eq(lockedBefore.ok, true, 'user locks the row')
  eq(addModel(locked.entry.content).duplicate, true, 'exact locked adds stay idempotent')
  eq(addModel('Locked memory must remain untouched by automatic deduplication writes.').code, 'LOCKED', 'near-duplicate cannot overwrite a locked row')
  eq(store.archive(locked.entry.id, { gate: user }).code, 'LOCKED', 'archive respects the lock')
  eq(store.supersede(locked.entry.id, { layer: 'M2', kind: 'Fact', content: 'replacement' }, { gate: user }).code, 'LOCKED', 'supersede respects the lock')
  deep(store.all().find((e) => e.id === locked.entry.id), lockedBefore.entry, 'locked entry unchanged')

  const system = store.add({ layer: 'M2', kind: 'Fact', content: 'system candidate boundary' }, { gate: systemGate() })
  eq(system.ok, true, 'system proposal accepted')
  eq(system.entry.status, 'candidate', 'system proposal is a candidate')
  eq(system.entry.approval, 'Pending', 'system proposal is not auto-approved')
  eq(store.verify(system.entry.id, { gate: systemGate() }).code, 'ACTOR_DENIED', 'system cannot verify')
  eq(store.verify(system.entry.id, { gate: model }).code, 'ACTOR_DENIED', 'model cannot verify')
  eq(store.setLock(system.entry.id, true, { gate: model }).code, 'ACTOR_DENIED', 'model cannot lock')
  eq(store.archive(system.entry.id, { gate: model }).code, 'ACTOR_DENIED', 'model cannot archive')

  const before = store.all().length
  store.close()
  store = openMemoryStore({ file, gate: maintenanceGate(), now: clock })
  eq(store.all().length, before, 'dedupe decisions survive a reload')
  ok(store.all().every((e) => e.actor !== 'model' || (e.status !== 'active' && e.approval !== 'Approved')), 'no model row became approved after reload')
  const day = 24 * 60 * 60 * 1000
  at += 29 * day
  eq(store.invalidate(rejected.entry.id, { gate: user }).duplicate, true, 'repeated terminal transitions leave the rejection clock alone')
  eq(addModel(rejected.entry.content, { kind: 'session_ref', sessionId: 's1', seq: 3 }).code, 'RECENTLY_REJECTED', 'rejection still holds within 30 days')
  at += 2 * day
  eq(addModel(rejected.entry.content, { kind: 'session_ref', sessionId: 's1', seq: 3 }).entry.status, 'candidate', 'rejection window expires from original decision')

  console.log(JSON.stringify({ test: 'dedupe-revival', status: 'PASS', checks }, null, 2))
} finally {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
}
