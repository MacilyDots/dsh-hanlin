// Explicit handoff: export eligibility, source traceability, reload filtering.
import assert from 'node:assert/strict'
import { buildHandoff, validateHandoff, renderHandoff, keyForEntry, HANDOFF_KEYS } from '../core/handoff.mjs'

const now = 1_764_600_000_000
const entry = (id, title, content, extra = {}) => ({
  id, logicalId: id, layer: 'M2', kind: 'Fact', type: 'Fact',
  scope: 'project', projectId: 'proj-a', sessionId: null,
  title, content, source: { kind: 'manual' }, actor: 'user',
  lifecycle: 'Active', verification: 'Verified', approval: 'Approved', approvedBy: 'user',
  status: 'active', verified: 'verified', version: 1, locked: false,
  validAt: now - 1000, invalidAt: null, archivedAt: null, createdAt: now - 1000, updatedAt: now - 1000,
  ...extra,
})

const entries = [
  entry('e-obj', 'WP03 objective', '目标=OBJ03'),
  entry('e-con', 'WP03 constraint', '约束=CON03'),
  entry('e-done', 'WP03 done', '已完成=DONE03'),
  entry('e-next', 'WP03 next', '下一步=NEXT03'),
  entry('e-fail', 'WP03 failure', '失败经验=FAIL03'),
  entry('e-expired', 'WP03 objective expired', '目标=OLD03', { invalidAt: now - 500 }),
  entry('e-projb', 'WP03 constraint other', '约束=PB03', { projectId: 'proj-b' }),
  entry('e-cand', 'WP03 done candidate', '已完成=CAND03', {
    actor: 'model', lifecycle: 'Draft', verification: 'Unverified', approval: 'Pending', approvedBy: null, status: 'candidate', verified: 'unverified',
  }),
]

// --- key classification ---
assert.equal(keyForEntry(entries[0]), 'objective')
assert.equal(keyForEntry(entries[1]), 'constraint')
assert.equal(keyForEntry(entries[4]), 'failure')
assert.equal(keyForEntry({ title: 'no slot here', content: 'nothing' }), null)

// --- export only takes eligible, in-project entries ---
const handoff = buildHandoff({ entries, projectId: 'proj-a', ownerSessionId: 'session-old', now })
assert.equal(handoff.version, 1)
assert.equal(handoff.items.length, 5)
assert.deepEqual(handoff.items.map((i) => i.key), HANDOFF_KEYS)
assert.equal(handoff.items.find((i) => i.key === 'objective').source.entryId, 'e-obj')
assert.ok(!handoff.items.some((i) => i.source.entryId === 'e-expired'), 'expired entry never exported')
assert.ok(!handoff.items.some((i) => i.source.entryId === 'e-projb'), 'cross-project entry never exported')
assert.ok(!handoff.items.some((i) => i.source.entryId === 'e-cand'), 'unapproved candidate never exported')

// --- reload under a different session: every source is re-checked ---
const resolve = (id) => entries.find((e) => e.id === id) ?? null
const okLoad = validateHandoff(handoff, { resolveEntry: resolve, projectId: 'proj-a', now })
assert.equal(okLoad.ok, true)
assert.equal(okLoad.items.length, 5)
assert.deepEqual(okLoad.dropped, [])

// missing source
const missing = validateHandoff({ ...handoff, items: [{ ...handoff.items[0], source: { entryId: 'e-gone' } }] }, { resolveEntry: resolve, projectId: 'proj-a', now })
assert.equal(missing.ok, false)
assert.equal(missing.code, 'NOTHING_TO_CARRY')
assert.equal(missing.dropped[0].reason, 'SOURCE_MISSING')

// no source at all
const noSource = validateHandoff({ ...handoff, items: [{ key: 'objective', text: 'x', source: {} }] }, { resolveEntry: resolve, projectId: 'proj-a', now })
assert.equal(noSource.dropped[0].reason, 'NO_SOURCE')

// expired / unapproved / cross-project drops on load
const expiredEntries = entries.map((e) => e.id === 'e-obj' ? { ...e, invalidAt: now - 500 } : e)
const exp = validateHandoff(handoff, { resolveEntry: (id) => expiredEntries.find((e) => e.id === id) ?? null, projectId: 'proj-a', now })
assert.equal(exp.items.length, 4)
assert.equal(exp.dropped[0].reason, 'NOT_ELIGIBLE')

const crossProject = validateHandoff(handoff, { resolveEntry: resolve, projectId: 'proj-b', now })
assert.equal(crossProject.ok, false)
assert.equal(crossProject.dropped.every((d) => d.reason === 'OUT_OF_PROJECT'), true)

// --- render keeps text and source reference ---
const text = renderHandoff(handoff)
assert.match(text, /^\[HANLIN 交接单 v1 id=handoff-/)
assert.match(text, /\[交接 objective\] 目标=OBJ03 \(来源 e-obj rev=/)
assert.match(text, /\[交接 failure\] 失败经验=FAIL03/)
assert.equal(renderHandoff({ version: 1, items: [] }), '')

// --- unknown slot never carried ---
const unknown = validateHandoff({ ...handoff, items: [{ key: 'mystery', text: 'x', source: { entryId: 'e-obj' } }] }, { resolveEntry: resolve, projectId: 'proj-a', now })
assert.equal(unknown.dropped[0].reason, 'UNKNOWN_SLOT')

// --- invalid payload ---
assert.equal(validateHandoff(null, { resolveEntry: resolve, projectId: 'proj-a' }).code, 'INVALID_HANDOFF')

// --- 每轮重查：装载后来源失效，下一次装配必须丢弃该项 ---
const laterExpired = entries.map((e) => e.id === 'e-con' ? { ...e, invalidAt: now - 1 } : e)
const afterExpiry = validateHandoff(handoff, { resolveEntry: (id) => laterExpired.find((e) => e.id === id) ?? null, projectId: 'proj-a', now })
assert.equal(afterExpiry.items.length, 4)
assert.equal(afterExpiry.dropped[0].reason, 'NOT_ELIGIBLE')
assert.ok(!afterExpiry.items.some((i) => i.key === 'constraint'), 'expired item leaves the next assembly')

// --- 敏感形态正文不渲染（沿用 AMC 的 isSensitiveText） ---
const withSecret = { ...handoff, items: [...handoff.items, { key: 'constraint', text: 'password: hunter2', source: { entryId: 'e-con' } }] }
assert.doesNotMatch(renderHandoff(withSecret), /hunter2/)

console.log(JSON.stringify({ test: 'handoff', status: 'PASS', checks: 24 }))
