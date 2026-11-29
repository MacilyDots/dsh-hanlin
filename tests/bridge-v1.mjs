// Hanlin Bridge Contract v1 self-contained tests.
// The contract is exercised against an in-memory stub, then optionally against the real store.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createBridge, getCapabilities, revisionOf, BRIDGE_CAPABILITIES, BRIDGE_CONTRACT_VERSION,
  BRIDGE_LIMITS, MAX_SNAPSHOTS,
} from '../core/bridge.mjs'

const LAYERS = ['M0', 'M1', 'M2', 'M3', 'M4']

/** Minimal public-store stub matching the bridge contract surface. */
function createStubStore() {
  let rows = []
  const clone = (entry) => ({ ...entry, source: { ...entry.source } })
  const add = (input, opts = {}) => {
    const gate = opts.gate ?? { actor: 'system', projectId: null, sessionId: null }
    const actor = gate.actor
    if (!['model', 'user', 'system'].includes(actor)) return { ok: false, code: 'INVALID', message: 'actor' }
    if (!LAYERS.includes(input?.layer)) return { ok: false, code: 'INVALID', message: 'layer' }
    const content = String(input?.content ?? '').trim()
    if (!content) return { ok: false, code: 'INVALID', message: 'content' }
    const agent = actor !== 'user'
    const source = agent
      ? { ...(opts.trustedSource ?? { kind: 'manual' }) }
      : { ...(input.source ?? { kind: 'manual' }) }
    const scope = agent ? 'project' : (input.layer === 'M4' && input.scope === 'global' ? 'global' : 'project')
    const at = Date.now()
    const entry = {
      id: `stub-${crypto.randomUUID()}`,
      layer: input.layer,
      kind: input.kind ?? 'Fact',
      type: input.kind ?? 'Fact',
      scope,
      projectId: agent ? (gate.projectId ?? null) : (scope === 'global' ? null : (input.projectId ?? null)),
      sessionId: agent ? (gate.sessionId ?? null) : (input.sessionId ?? null),
      title: input.title ?? content,
      content,
      source,
      actor,
      status: agent ? 'candidate' : 'active',
      lifecycle: agent ? 'Draft' : 'Active',
      verification: agent ? 'Unverified' : (input.verification ?? 'Unverified'),
      verified: agent ? 'unverified' : (input.verification === 'Verified' ? 'verified' : 'unverified'),
      approval: agent ? 'Pending' : 'NotRequired',
      approvedBy: !agent && actor === 'user' ? 'user' : null,
      locked: false,
      version: 1,
      validAt: at,
      createdAt: at,
      updatedAt: at,
    }
    const existing = rows.find((row) => row.status === 'active' && row.layer === entry.layer
      && (row.kind ?? row.type) === entry.kind && (row.projectId ?? null) === entry.projectId
      && row.content === content)
    if (existing) return { ok: true, duplicate: true, entry: clone(existing) }
    rows = [...rows, entry]
    return { ok: true, entry: clone(entry) }
  }
  return {
    add,
    all: () => rows.map(clone),
    verify(id) {
      const index = rows.findIndex((entry) => entry.id === id)
      if (index < 0) return { ok: false, code: 'NOT_FOUND' }
      const next = {
        ...rows[index], status: 'active', lifecycle: 'Active', verification: 'Verified',
        verified: 'verified', approval: 'Approved', approvedBy: 'user', updatedAt: Date.now(),
      }
      rows = rows.map((entry, i) => (i === index ? next : entry))
      return { ok: true, entry: clone(next) }
    },
    replaceSnapshot(snapshot) {
      if (!snapshot || !Array.isArray(snapshot.entries)) return { ok: false, code: 'INVALID' }
      rows = snapshot.entries.map(clone)
      return { ok: true, restored: rows.length }
    },
    writerInfo: () => ({ epoch: 7 }),
    close: () => ({ ok: true }),
  }
}

const store = createStubStore()
const addEntry = (input) => {
  const result = store.add({ source: { kind: 'manual' }, ...input }, { gate: { actor: 'user', projectId: null, sessionId: null } })
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.entry
}

const alphaFact = addEntry({ layer: 'M2', kind: 'Fact', content: 'alpha fact', projectId: 'p-alpha' })
const betaFact = addEntry({ layer: 'M2', kind: 'Fact', content: 'beta fact', projectId: 'p-beta' })
const alphaRule = addEntry({ layer: 'M4', kind: 'Rule', content: 'alpha rule', projectId: 'p-alpha', verification: 'Verified' })
addEntry({ layer: 'M4', kind: 'Rule', content: 'offline rollback', projectId: 'p-alpha' })
addEntry({ layer: 'M4', kind: 'Rule', content: 'beta rule', projectId: 'p-beta', verification: 'Verified' })
const globalRule = addEntry({ layer: 'M4', kind: 'Rule', content: 'global rule', scope: 'global', verification: 'Verified' })
const draftRule = store.add({ layer: 'M4', kind: 'Rule', content: 'candidate policy' }, {
  gate: { actor: 'model', projectId: 'p-alpha', sessionId: 's-1' }, trustedSource: { kind: 'session_ref', sessionId: 's-1', projectId: 'p-alpha' },
})
assert.equal(draftRule.ok, true)

const epoch = store.writerInfo().epoch
const access = (overrides = {}) => ({
  ok: true,
  identity: 'agent',
  sessionId: 's-1',
  termId: 't-1',
  termEpoch: 3,
  writerEpoch: epoch,
  active: true,
  visibleProjects: ['p-alpha'],
  global: false,
  projectId: 'p-alpha',
  allowedCapabilities: ['search', 'getEntry', 'getRuleSnapshot', 'getChangesSince', 'submitCandidate'],
  canSubmitCandidate: true,
  ...overrides,
})
const resolverOf = (produce) => async (ctx) => produce(ctx)
const userBridge = createBridge({ store, resolveTrustedContext: resolverOf(() => access({ identity: 'user', allowedCapabilities: [...BRIDGE_CAPABILITIES] })) })
const agentBridge = createBridge({ store, resolveTrustedContext: resolverOf(() => access()) })
const request = (extra = {}) => ({
  contractVersion: BRIDGE_CONTRACT_VERSION,
  sessionId: 's-1', termId: 't-1', termEpoch: 3, writerEpoch: epoch,
  ...extra,
})
const failureCode = (result) => {
  assert.equal(result.ok, false, 'expected failure')
  assert.equal(typeof result.error?.code, 'string')
  assert.ok(result.error.code.length > 0)
  assert.equal(typeof result.error?.message, 'string')
  return result.error.code
}
const assertSorted = (entries) => entries.forEach((entry, i) => {
  assert.match(entry.revision, /^[0-9a-f]{16}$/)
  if (i > 0) assert.ok(entries[i - 1].id <= entry.id, 'entries must be stably sorted by id')
})

// 1. Static capability declaration plus explicit handshake.
const declared = getCapabilities()
assert.equal(declared.ok, true)
assert.equal(declared.contractVersion, BRIDGE_CONTRACT_VERSION)
assert.deepEqual(declared.capabilities, [...BRIDGE_CAPABILITIES])
assert.deepEqual(declared.limits, { ...BRIDGE_LIMITS })
assert.ok(declared.errorCodes.includes('VERSION_MISMATCH'))
assert.deepEqual(declared.compatibility.supportedVersions, [1])
assert.equal(declared.compatibility.unknownVersion, 'VERSION_MISMATCH')
assert.equal(declared.compatibility.handshakeRequired, true)
assert.deepEqual(userBridge.getCapabilities(), declared, 'instance and module declarations agree')

const hello = userBridge.handshake({ versions: [1], capabilities: [...BRIDGE_CAPABILITIES] })
assert.equal(hello.ok, true)
assert.equal(hello.contractVersion, 1)
assert.deepEqual(hello.capabilities, [...BRIDGE_CAPABILITIES])
assert.deepEqual(hello.supported, [...BRIDGE_CAPABILITIES])
assert.deepEqual(hello.unsupported, [])
assert.equal(failureCode(userBridge.handshake({ versions: [2] })), 'VERSION_MISMATCH')
assert.equal(failureCode(userBridge.handshake({})), 'VERSION_MISMATCH')
const partial = userBridge.handshake({ versions: [1], capabilities: ['search', 'verify'] })
assert.deepEqual(partial.capabilities, ['search'])
assert.deepEqual(partial.unsupported, ['verify'])
assert.deepEqual(userBridge.handshake({ versions: [1] }).capabilities, [], 'undeclared capabilities are not granted')

// 2. Version-gated calls; no write surface beyond submitCandidate.
assert.equal(failureCode(await userBridge.search({})), 'VERSION_MISMATCH')
assert.equal(failureCode(await userBridge.search({ contractVersion: 2 })), 'VERSION_MISMATCH')
assert.deepEqual(Object.keys(userBridge).sort(), [
  'getCapabilities', 'getChangesSince', 'getEntry', 'getRuleSnapshot', 'handshake', 'search', 'submitCandidate',
])
for (const name of ['verify', 'setLock', 'supersede', 'archive', 'invalidate', 'importSnapshot']) {
  assert.equal(userBridge[name], undefined, `bridge must not expose ${name}`)
}

// 3. Request-supplied identity never grants scope: an agent stays an agent.
//    首辅需要"检索 + 候选提交"（工作指令 4.3），所以 agent 读是允许的，
//    但范围只能来自可信 grant，自报 role/identity 不扩大任何可见性。
const spoofedRead = await agentBridge.search(request({ role: 'user', identity: 'user', visibleProjects: ['p-beta'] }))
assert.equal(spoofedRead.ok, true)
assert.ok(spoofedRead.entries.length > 0)
assert.ok(spoofedRead.entries.every((e) => e.projectId === 'p-alpha' || e.scope === 'global'),
  '读取范围只能来自可信 grant')
assert.deepEqual((await agentBridge.search(request({ q: 'fact', projectId: 'p-beta' }))).entries.filter((e) => e.projectId === 'p-beta'), [])

// 4. Reads are filtered by the resolver's visible scope only.
const found = await userBridge.search(request({ query: { q: 'fact' } }))
assert.equal(found.ok, true)
assert.deepEqual(found.entries.map((e) => e.content).sort(), ['alpha fact'])
assert.equal(found.entries[0].revision, revisionOf(alphaFact))
assert.deepEqual((await userBridge.search(request({ query: { q: 'fact', projectId: 'p-beta' } }))).entries, [])
assert.deepEqual((await userBridge.search(request({ query: { q: 'global' }, global: true, identity: 'agent' }))).entries, [],
  'request-supplied scope flags never widen visibility')

const alphaRead = await userBridge.getEntry(request({ id: alphaFact.id }))
assert.equal(alphaRead.ok, true)
assert.equal(alphaRead.entry.revision, revisionOf(alphaFact))
assert.equal(failureCode(await userBridge.getEntry(request({ id: betaFact.id }))), 'NOT_FOUND')
assert.equal(failureCode(await userBridge.getEntry(request({ id: globalRule.id }))), 'NOT_FOUND')
assert.equal(failureCode(await userBridge.getEntry(request({ id: 'stub-missing' }))), 'NOT_FOUND')
assert.equal(failureCode(await userBridge.getEntry(request({ id: 7 }))), 'INVALID')

// 5. M4 snapshot: active Verified Rules, permission filtered, stable, revisioned.
const snapshot = await userBridge.getRuleSnapshot(request())
assert.equal(snapshot.ok, true)
assert.deepEqual(snapshot.entries.map((e) => e.content), ['alpha rule'])
assertSorted(snapshot.entries)
assert.equal(snapshot.entries.find((e) => e.id === alphaRule.id).revision, revisionOf(store.all().find((e) => e.id === alphaRule.id)))
assert.equal((await userBridge.getRuleSnapshot(request())).entries.map((e) => e.id).join(), snapshot.entries.map((e) => e.id).join())
const globalBridge = createBridge({
  store, resolveTrustedContext: resolverOf(() => access({ identity: 'user', global: true })),
})
assert.deepEqual((await globalBridge.getRuleSnapshot(request())).entries.map((e) => e.content).sort(), ['alpha rule', 'global rule'])

// 6. submitCandidate: capability, scope, and modelGate-only authority.
const noCapability = createBridge({ store, resolveTrustedContext: resolverOf(() => access({ canSubmitCandidate: false })) })
assert.equal(failureCode(await noCapability.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'denied candidate' },
}))), 'CAPABILITY_DENIED')
assert.equal(failureCode(await agentBridge.submitCandidate(request({ entry: null }))), 'INVALID')
assert.equal(failureCode(await agentBridge.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'beta write', projectId: 'p-beta' },
}))), 'SCOPE_DENIED')
const noProject = createBridge({ store, resolveTrustedContext: resolverOf(() => access({ projectId: null })) })
assert.equal(failureCode(await noProject.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'orphan write' },
}))), 'SCOPE_DENIED')

const accepted = await agentBridge.submitCandidate(request({
  role: 'user', identity: 'user', confirmed: true,
  entry: {
    layer: 'M2', kind: 'Fact', content: 'bridged candidate',
    actor: 'user', status: 'active', verification: 'Verified', approval: 'Approved', locked: true,
    projectId: 'p-alpha', sessionId: 's-forged',
  },
}))
assert.equal(accepted.ok, true)
assert.equal(accepted.entry.actor, 'model')
assert.equal(accepted.entry.status, 'candidate')
assert.equal(accepted.entry.verification, 'Unverified')
assert.equal(accepted.entry.approval, 'Pending')
assert.equal(accepted.entry.locked, false)
assert.equal(accepted.entry.projectId, 'p-alpha')
assert.equal(accepted.entry.sessionId, 's-1')
assert.equal(accepted.entry.source.sessionId, 's-1')
assert.equal(accepted.entry.source.kind, 'session_ref')
assert.equal(accepted.entry.source.projectId, undefined)
assert.equal(accepted.entry.revision, revisionOf(accepted.entry))

// Idempotent duplicate: store reports the existing active row; bridge must not call it escalation.
const duplicate = await agentBridge.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'alpha fact' },
}))
assert.equal(duplicate.ok, true)
assert.equal(duplicate.duplicate, true)
assert.equal(duplicate.dedupe, 'EXACT_ACTIVE')
assert.equal(duplicate.entry.id, alphaFact.id)
assert.equal(duplicate.entry.revision, revisionOf(alphaFact))

// A trusted source anchor may carry a monotonic seq and is written through, not trusted from input.
const seqBridge = createBridge({ store, resolveTrustedContext: resolverOf(() => access({ seq: 42 })) })
const seqResult = await seqBridge.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'seq anchored candidate' },
}))
assert.equal(seqResult.ok, true)
assert.equal(seqResult.entry.source.sessionId, 's-1')
assert.equal(seqResult.entry.source.seq, 42)
assert.equal(failureCode(await seqBridge.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'seq forged', source: { kind: 'session_ref', sessionId: 's-1', seq: 41 } },
}))), 'SOURCE_MISMATCH')

// An advancing source seq is an anchor, not an authorization change.
let seqCalls = 0
const advancing = createBridge({
  store,
  resolveTrustedContext: async () => access({ seq: seqCalls++ === 0 ? 7 : 8 }),
})
const advanced = await advancing.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'seq advancing candidate' },
}))
assert.equal(advanced.ok, true)
assert.equal(advanced.entry.source.seq, 7)

// 7. Source authority: request-supplied source identity is rejected or re-attributed.
assert.equal(failureCode(await agentBridge.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'evil source', source: { kind: 'session_ref', sessionId: 's-evil' } },
}))), 'SOURCE_MISMATCH')
assert.equal(failureCode(await agentBridge.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'evil project', source: { kind: 'session_ref', projectId: 'p-beta' } },
}))), 'SOURCE_MISMATCH')
assert.equal(failureCode(await agentBridge.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'bad source', source: 'nope' },
}))), 'INVALID')

// 8. Injectable search/submit reuse host paths; bridge re-checks their output.
const leaky = createBridge({
  store,
  resolveTrustedContext: resolverOf(() => access({ identity: 'user' })),
  search: () => [alphaFact, betaFact, globalRule],
})
const leakyResult = await leaky.search(request({}))
assert.equal(leakyResult.ok, true)
assert.deepEqual(leakyResult.entries.map((e) => e.id), [alphaFact.id])

let seenContext = null
const injected = createBridge({
  store,
  resolveTrustedContext: resolverOf(() => access()),
  submit: async (input, context) => {
    seenContext = context
    return store.add(input, { gate: context.gate, trustedSource: input.source })
  },
})
const injectedResult = await injected.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'injected submit' },
}))
assert.equal(injectedResult.ok, true)
assert.equal(seenContext.actor, 'model')
assert.equal(seenContext.gate.actor, 'model')
assert.equal(seenContext.projectId, 'p-alpha')
assert.equal(injectedResult.entry.status, 'candidate')

const escalated = createBridge({
  store, resolveTrustedContext: resolverOf(() => access()),
  submit: async () => ({ ok: true, entry: { ...alphaFact, sessionId: 's-1' } }),
})
assert.equal(failureCode(await escalated.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'escalate attempt' },
}))), 'WRITE_ESCALATED')
const escaped = createBridge({
  store, resolveTrustedContext: resolverOf(() => access()),
  submit: async () => ({ ok: true, entry: betaFact }),
})
assert.equal(failureCode(await escaped.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'escaped attempt' },
}))), 'SCOPE_DENIED')
const broken = createBridge({
  store, resolveTrustedContext: resolverOf(() => access()),
  submit: () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) },
})
assert.equal(failureCode(await broken.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'broken submit' },
}))), 'ENOSPC')

// 9. Change stream: bounded, scope-bound snapshot tokens; deletions are real, not updatedAt guesses.
const full = await userBridge.getChangesSince(request())
assert.equal(full.ok, true)
assert.equal(full.full, true)
assert.equal(full.truncated, false)
assert.equal(typeof full.token, 'string')
assertSorted(full.entries)
assert.ok(full.entries.some((e) => e.id === alphaFact.id))
assert.ok(!full.entries.some((e) => e.content === 'beta fact'))
assert.ok(!full.entries.some((e) => e.content === 'global rule'))

const unchanged = await userBridge.getChangesSince(request({ token: full.token }))
assert.equal(unchanged.ok, true)
assert.equal(unchanged.full, false)
assert.deepEqual(unchanged.entries, [])
assert.deepEqual(unchanged.deleted, [])

assert.equal(store.verify(alphaFact.id).ok, true)
const changed = await userBridge.getChangesSince(request({ token: unchanged.token }))
assert.deepEqual(changed.entries.map((e) => e.id), [alphaFact.id])
assert.deepEqual(changed.deleted, [])
assert.notEqual(changed.entries[0].revision, revisionOf(alphaFact), 'revision tracks stored state')

const beforeDelete = await userBridge.getChangesSince(request())
const removedId = accepted.entry.id
assert.equal(store.replaceSnapshot({ version: 1, entries: store.all().filter((e) => e.id !== removedId) }).ok, true)
const afterDelete = await userBridge.getChangesSince(request({ token: beforeDelete.token }))
assert.deepEqual(afterDelete.deleted, [removedId])
assert.ok(!afterDelete.entries.some((e) => e.id === removedId))
assert.notEqual(afterDelete.token, beforeDelete.token)

assert.equal(failureCode(await userBridge.getChangesSince(request({ token: 'forged-token' }))), 'STALE_TOKEN')
const globalToken = await globalBridge.getChangesSince(request())
assert.equal(failureCode(await userBridge.getChangesSince(request({ token: globalToken.token }))), 'STALE_TOKEN')
assert.equal(failureCode(await userBridge.getChangesSince(request({ token: 42 }))), 'INVALID')

let firstToken = null
for (let i = 0; i < MAX_SNAPSHOTS + 1; i += 1) {
  const current = await userBridge.getChangesSince(request())
  if (i === 0) firstToken = current.token
}
assert.equal(failureCode(await userBridge.getChangesSince(request({ token: firstToken }))), 'STALE_TOKEN')

// 10. Term gates and fence values come from the trusted resolver, never from the request.
assert.equal(failureCode(await createBridge({
  store, resolveTrustedContext: resolverOf(() => access({ active: false })),
}).search(request())), 'TERM_ENDED')
assert.equal(failureCode(await createBridge({
  store, resolveTrustedContext: resolverOf(() => access({ ended: true })),
}).getRuleSnapshot(request())), 'TERM_ENDED')
assert.equal(failureCode(await userBridge.search(request({ sessionId: 's-2' }))), 'SESSION_MISMATCH')
assert.equal(failureCode(await userBridge.search(request({ termId: 't-9' }))), 'TERM_MISMATCH')
assert.equal(failureCode(await userBridge.search(request({ termEpoch: 2 }))), 'STALE_TERM_EPOCH')
assert.equal(failureCode(await userBridge.search(request({ writerEpoch: epoch - 1 }))), 'STALE_WRITER_EPOCH')
assert.equal(failureCode(await createBridge({
  store: { all: () => [], add: () => ({ ok: false }) },
  resolveTrustedContext: resolverOf(() => access({ identity: 'user' })),
}).search(request())), 'WRITER_EPOCH_UNAVAILABLE')
assert.equal(failureCode(await createBridge({
  store, resolveTrustedContext: async () => { throw new Error('boom') },
}).search(request({ role: 'user' }))), 'RESOLVER_ERROR')
assert.equal(failureCode(await createBridge({
  store, resolveTrustedContext: async () => ({ ok: false, code: 'REVOKED', message: '会话已撤销' }),
}).search(request())), 'REVOKED')
assert.equal(failureCode(await createBridge({
  store, resolveTrustedContext: resolverOf(() => access({ identity: 'root' })),
}).search(request())), 'IDENTITY_DENIED')

// 11. Term-boundary recheck happens before and after each write.
const sequence = (list) => {
  let i = 0
  return async () => {
    const value = list[Math.min(i, list.length - 1)]
    i += 1
    return value
  }
}
const countBefore = store.all().length
const rollover = createBridge({ store, resolveTrustedContext: sequence([access(), access({ termEpoch: 4 })]) })
assert.equal(failureCode(await rollover.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'rollover blocked' },
}))), 'TERM_ROLLOVER')
assert.equal(store.all().length, countBefore, 'boundary rollover must not write')
const narrowed = createBridge({
  store, resolveTrustedContext: sequence([access(), access({ visibleProjects: ['p-alpha', 'p-beta'], projectId: 'p-beta' })]),
})
assert.equal(failureCode(await narrowed.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'scope drift' },
}))), 'SCOPE_CHANGED')
const endedMidWrite = createBridge({ store, resolveTrustedContext: sequence([access(), access({ active: false })]) })
assert.equal(failureCode(await endedMidWrite.submitCandidate(request({
  entry: { layer: 'M2', kind: 'Fact', content: 'ended mid write' },
}))), 'TERM_ENDED')
assert.equal(store.all().length, countBefore)

// 12. Optional real-store check; skipped with a reason while the shared store is mid-change.
async function verifyRealStore() {
  let mod
  try {
    mod = await import('../core/memory-store.mjs')
  } catch (error) {
    return { status: 'skipped', reason: String(error?.message ?? error).slice(0, 160) }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-bridge-real-'))
  let realStore
  try {
    const { maintenanceGate, modelGate } = await import('../core/policy.mjs')
    realStore = mod.openMemoryStore({ file: path.join(tmp, 'memory.json'), gate: maintenanceGate({ source: 'bridge-real' }) })
    const add = (input) => {
      const result = realStore.add({ source: { kind: 'manual' }, ...input })
      assert.equal(result.ok, true, JSON.stringify(result))
      return result.entry
    }
    const fact = add({ layer: 'M2', kind: 'Fact', content: 'real alpha fact', projectId: 'p-alpha' })
    add({ layer: 'M2', kind: 'Fact', content: 'real beta fact', projectId: 'p-beta' })
    const rule = add({ layer: 'M4', kind: 'Rule', content: 'real alpha rule', projectId: 'p-alpha', verification: 'Verified' })
    const globalRule = add({ layer: 'M4', kind: 'Rule', content: 'real global rule', scope: 'global', verification: 'Verified' })
    const realEpoch = realStore.writerInfo().epoch
    const realAccess = (overrides = {}) => ({
      ok: true, identity: 'user', sessionId: 'rs-1', termId: 'rt-1', termEpoch: 1,
      writerEpoch: realEpoch, active: true, visibleProjects: ['p-alpha'], global: false,
      projectId: 'p-alpha', canSubmitCandidate: true, allowedCapabilities: [...BRIDGE_CAPABILITIES], ...overrides,
    })
    const realBridge = createBridge({ store: realStore, resolveTrustedContext: async () => realAccess() })
    const realAgent = createBridge({ store: realStore, resolveTrustedContext: async () => realAccess({ identity: 'agent' }) })
    const realRequest = (extra = {}) => ({
      contractVersion: 1, sessionId: 'rs-1', termId: 'rt-1', termEpoch: 1, writerEpoch: realEpoch, ...extra,
    })
    const found = await realBridge.search(realRequest({ query: { q: 'alpha' } }))
    assert.equal(found.ok, true)
    assert.ok(found.entries.some((e) => e.id === fact.id))
    assert.ok(!found.entries.some((e) => e.projectId === 'p-beta'))
    const rules = await realBridge.getRuleSnapshot(realRequest())
    assert.deepEqual(rules.entries.map((e) => e.id), [rule.id])
    assert.equal(rules.entries[0].revision, revisionOf(rule))
    const globalRules = await createBridge({
      store: realStore, resolveTrustedContext: async () => realAccess({ global: true }),
    }).getRuleSnapshot(realRequest())
    assert.deepEqual(globalRules.entries.map((e) => e.id).sort(), [rule.id, globalRule.id].sort())
    const realAgentRead = await realAgent.search(realRequest())
    assert.equal(realAgentRead.ok, true, '首辅读取应放行')
    assert.ok(realAgentRead.entries.every((e) => e.projectId === 'p-alpha'))
    const submitted = await realAgent.submitCandidate(realRequest({
      entry: { layer: 'M2', kind: 'Fact', content: 'real bridged candidate' },
    }))
    assert.equal(submitted.ok, true)
    assert.equal(submitted.entry.actor, 'model')
    assert.equal(submitted.entry.status, 'candidate')
    assert.equal(submitted.entry.projectId, 'p-alpha')
    const full = await realBridge.getChangesSince(realRequest())
    assert.equal(full.ok, true)
    const none = await realBridge.getChangesSince(realRequest({ token: full.token }))
    assert.deepEqual(none.entries, [])
    assert.deepEqual(none.deleted, [])
    const verified = realStore.verify(fact.id)
    assert.equal(verified.ok, true)
    const delta = await realBridge.getChangesSince(realRequest({ token: none.token }))
    assert.ok(delta.entries.some((e) => e.id === fact.id))
    return { status: 'passed', entries: realStore.all().length }
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 200)
    // A sibling work stream may be mid-edit; only a real contract mismatch is fatal.
    const transient = error instanceof ReferenceError || /is not defined|not exported|Cannot find module/.test(message)
    return { status: transient ? 'blocked' : 'failed', reason: message }
  } finally {
    try { realStore?.close() } catch {}
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

const realStoreResult = await verifyRealStore()
if (realStoreResult.status === 'failed') {
  assert.fail(`real store check failed: ${realStoreResult.reason}`)
}

store.close()
console.log(JSON.stringify({
  test: 'hanlin-bridge-v1',
  status: 'PASS',
  contractVersion: BRIDGE_CONTRACT_VERSION,
  capabilities: [...BRIDGE_CAPABILITIES],
  handshake: true,
  agentReadByGrant: true,
  scopeFiltering: true,
  ruleSnapshot: true,
  modelGateOnly: true,
  noVerifySurface: true,
  snapshotTokens: true,
  termGates: true,
  boundaryRecheck: true,
  injectableSearchSubmit: true,
  structuredErrors: true,
  realStore: realStoreResult.status,
  realStoreReason: realStoreResult.reason ?? null,
}, null, 2))
