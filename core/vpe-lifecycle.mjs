// VPE 经验生命周期补充：候选去重、条件/反例、重新资格检查、撤权、替代、增长控制。
// 仍只写 experience.json；不向 memory.json 增加任何 VPE 字段。
import { bindingOf, vpeFail, validatorTriple } from './vpe-common.mjs'

function userCtx(ctxInput) {
  if (!ctxInput || ctxInput.actor !== 'user' || ctxInput.confirmed !== true) throw vpeFail('UNAUTHORIZED', '需用户确认')
  return ctxInput
}

export function addExperienceCandidate({ store, entry, payload = {}, relation = 'supports', ctx, gate }) {
  userCtx(ctx)
  const conditions = Array.isArray(payload.conditions) ? payload.conditions.map(String) : []
  const counterexamples = Array.isArray(payload.counterexamples) ? payload.counterexamples.map(String) : []
  const p = { ...payload, conditions, counterexamples }
  const res = store.addExperience({ entry, payload: p, relation }, { gate })
  return res
}

export function recordCounterexample({ store, id, counterexample, ctx, gate, reason }) {
  userCtx(ctx)
  const row = store.getRow(id)
  if (!row || row.type !== 'experience') return { ok: false, code: 'NOT_FOUND' }
  if (!counterexample || typeof counterexample !== 'string') return { ok: false, code: 'INVALID' }
  const list = Array.isArray(row.payload?.counterexamples) ? row.payload.counterexamples : []
  if (list.includes(counterexample)) return { ok: true, duplicate: true, row }
  const next = {
    ...row,
    payload: { ...row.payload, counterexamples: [...list, counterexample].slice(-50) },
    state: row.state === 'active' ? 'suspended' : row.state,
    suspensionReason: 'COUNTEREXAMPLE_RECORDED',
  }
  const res = store.updateRow(id, next, { gate, reason: reason ?? 'counterexample' })
  return res
}

export function revalidateExperience({ store, id, expectedValidator, ctx, gate, reason }) {
  userCtx(ctx)
  const row = store.getRow(id)
  if (!row || row.type !== 'experience') return { ok: false, code: 'NOT_FOUND' }
  const actual = validatorTriple(row.payload?.validator)
  const expected = validatorTriple(expectedValidator)
  if (expected && (!actual || JSON.stringify(actual) !== JSON.stringify(expected))) {
    const suspended = { ...row, state: 'suspended', suspensionReason: 'VALIDATOR_CHANGED', revalidatedAt: Date.now() }
    const res = store.updateRow(id, suspended, { gate, reason: reason ?? 'validator-changed' })
    return res.ok ? { ok: false, code: 'VALIDATOR_CHANGED', row: res.row } : res
  }
  const next = { ...row, state: 'active', suspensionReason: null, revalidatedAt: Date.now() }
  const res = store.updateRow(id, next, { gate, reason: reason ?? 'revalidate' })
  return res
}

export function revokeExperience({ store, id, ctx, gate, reason }) {
  userCtx(ctx)
  const row = store.getRow(id)
  if (!row || row.type !== 'experience') return { ok: false, code: 'NOT_FOUND' }
  if (row.state === 'revoked') return { ok: true, duplicate: true, row }
  const next = { ...row, state: 'revoked', revokedAt: Date.now(), revocationReason: String(reason ?? '').slice(0, 160) }
  const res = store.updateRow(id, next, { gate, reason: 'revoke' })
  return res
}

export function supersedeExperience({ store, id, entry, payload = {}, ctx, gate, reason }) {
  userCtx(ctx)
  const old = store.getRow(id)
  if (!old || old.type !== 'experience') return { ok: false, code: 'NOT_FOUND' }
  const binding = bindingOf(entry)
  const row = store.addRow({
    type: 'experience', binding, relation: old.relation,
    payload: { ...payload, supersedes: id },
    state: 'active', supersedes: id,
  }, { gate, reason: reason ?? 'supersede' })
  if (!row.ok) return row
  const nextOld = { ...old, state: 'superseded', supersededBy: row.row.id, supersededAt: Date.now() }
  const upd = store.updateRow(id, nextOld, { gate, reason: 'superseded' })
  return upd.ok ? { ok: true, old: upd.row, row: row.row } : upd
}

export function experienceGrowth({ store, maxActive = 200 }) {
  const rows = store.rows('experience')
  const active = rows.filter((r) => r.state === 'active').length
  return {
    total: rows.length, active, overLimit: active > maxActive, limit: maxActive,
    candidates: rows.filter((r) => r.state === 'suspended' || r.state === 'revoked').length,
  }
}
