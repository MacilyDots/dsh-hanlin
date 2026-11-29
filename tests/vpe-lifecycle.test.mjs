// VPE 经验生命周期：去重、反例、重新资格、撤权、替代、增长控制。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  normalizeEntry, openExperienceStore, userGate,
  addExperienceCandidate, recordCounterexample, revalidateExperience,
  revokeExperience, supersedeExperience, experienceGrowth,
} from '../core/index.mjs'

const now = 1700000000000
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpe-lifecycle-'))
const exp = openExperienceStore({ file: path.join(dir, 'experience.json'), gate: userGate() })
const ctx = { actor: 'user', confirmed: true, sessionId: 's1', visibleProjects: ['p1'], projectId: 'p1' }
const entry = normalizeEntry({
  layer: 'M2', kind: 'Fact', content: 'VPE 生命周期测试条目。', projectId: 'p1',
  actor: 'user', createdAt: now - 5000, validAt: now - 5000,
}, now - 5000)
const validator = { validatorId: 'vpe', validatorVersion: '1.0.0', validatorConfigHash: 'a'.repeat(64), result: 'pass' }

const a = addExperienceCandidate({ store: exp, entry, payload: { validator, conditions: ['offline'] }, ctx, gate: userGate() })
assert.equal(a.ok, true)
assert.equal(a.row.payload.conditions[0], 'offline')
const dup = addExperienceCandidate({ store: exp, entry, payload: { validator, conditions: ['offline'] }, ctx, gate: userGate() })
assert.equal(dup.duplicate, true)
assert.equal(exp.rows('experience').length, 1)

const c = recordCounterexample({ store: exp, id: a.row.id, counterexample: '隔离环境下失败', ctx, gate: userGate() })
assert.equal(c.ok, true)
assert.equal(exp.getRow(a.row.id).state, 'suspended')
assert.equal(exp.getRow(a.row.id).payload.counterexamples.length, 1)

const rv = revalidateExperience({ store: exp, id: a.row.id, expectedValidator: validator, ctx, gate: userGate() })
assert.equal(rv.ok, true)
assert.equal(rv.row.state, 'active')
const rvBad = revalidateExperience({ store: exp, id: a.row.id, expectedValidator: { ...validator, validatorVersion: '2.0.0' }, ctx, gate: userGate() })
assert.equal(rvBad.code, 'VALIDATOR_CHANGED')
assert.equal(rvBad.row.state, 'suspended')

const rev = revokeExperience({ store: exp, id: a.row.id, ctx, gate: userGate(), reason: 'test' })
assert.equal(rev.ok, true)
assert.equal(rev.row.state, 'revoked')

const sup = supersedeExperience({ store: exp, id: a.row.id, entry, payload: { validator, conditions: ['offline'] }, ctx, gate: userGate() })
assert.equal(sup.ok, true)
assert.equal(sup.old.state, 'superseded')
assert.equal(sup.row.state, 'active')

const g = experienceGrowth({ store: exp, maxActive: 1 })
assert.equal(g.total, 2)
assert.equal(g.overLimit, false)

exp.close()
console.log(JSON.stringify({ test: 'vpe-lifecycle', status: 'PASS' }))
