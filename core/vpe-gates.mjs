// M2：G1/G2/G4 确定性门禁。G4 在排序与 Top-K 前过滤，返回前再复查权限与版本。
import { effectiveAt } from './memory-model.mjs'
import {
  trustedContext, canSee, validatorTriple, validatorChanged, vpeFail,
} from './vpe-common.mjs'

export const GATE_CODES = Object.freeze([
  'EVIDENCE_MISSING', 'EVIDENCE_MODIFIED', 'BINDING_MISMATCH', 'UNSUPPORTED_SCHEMA',
  'SCOPE_DENIED', 'NOT_EFFECTIVE', 'ROW_INVALID', 'TRIAL_NOT_AUTHORIZED',
  'VALIDATOR_MISSING', 'VALIDATOR_CHANGED', 'VALIDATOR_FAILED', 'VALIDATOR_INVALID', 'UNKNOWN_RESULT',
])

/** G1：来源完整性。证据存在、绑定三元组一致、schema 未失权。 */
export function evaluateG1({ entry, experienceStore, ctxInput, ctx: ctxAlias }) {
  const ctx = trustedContext(ctxInput ?? ctxAlias)
  if (!experienceStore) return { ok: false, code: 'EVIDENCE_MISSING' }
  const resolved = experienceStore.resolveExperience(entry, ctx)
  if (resolved.reason === 'BINDING_MISSING') return { ok: false, code: 'EVIDENCE_MISSING' }
  if (resolved.reason === 'BINDING_STALE') return { ok: false, code: 'BINDING_MISMATCH' }
  if (resolved.reason === 'SCOPE_DENIED') return { ok: false, code: 'SCOPE_DENIED' }
  if (resolved.reason === 'UNSUPPORTED_SCHEMA') return { ok: false, code: 'UNSUPPORTED_SCHEMA' }
  if (!resolved.applicable) return { ok: false, code: resolved.reason ?? 'EVIDENCE_MISSING' }
  return { ok: true, row: resolved.row }
}

/** G2：适用条件、试用准入、权限、生命周期、业务有效期、验证器版本。 */
export function evaluateG2({ entry, row, ctxInput, ctx: ctxAlias, validator, expectedValidator, mode = 'normal', now = Date.now() }) {
  const ctx = trustedContext(ctxInput ?? ctxAlias)
  if (!canSee(entry, ctx)) return { ok: false, code: 'SCOPE_DENIED' }
  if (entry.status !== 'active' || entry.lifecycle !== 'Active' || !effectiveAt(entry, now)) {
    return { ok: false, code: 'NOT_EFFECTIVE' }
  }
  if (!row || row.state !== 'active') return { ok: false, code: 'ROW_INVALID' }
  if (mode === 'trial' && !(ctx.trialAuthorized === true && ctx.actor === 'user' && ctx.confirmed === true)) {
    return { ok: false, code: 'TRIAL_NOT_AUTHORIZED' }
  }
  const expected = validatorTriple(expectedValidator)
  const actual = validatorTriple(validator)
  if (expected && !actual) return { ok: false, code: 'VALIDATOR_MISSING' }
  if (expected && validatorChanged(expected, actual)) return { ok: false, code: 'VALIDATOR_CHANGED' }
  if (validator) {
    if (validator.result === 'fail') return { ok: false, code: 'VALIDATOR_FAILED' }
    if (validator.result === 'unknown') return { ok: false, code: 'UNKNOWN_RESULT' }
    if (validator.result !== 'pass') return { ok: false, code: 'VALIDATOR_INVALID' }
  } else if (expected) {
    return { ok: false, code: 'VALIDATOR_MISSING' }
  }
  return { ok: true }
}

/** G4：过滤必须在排序/Top-K 之前完成。 */
export function filterBeforeRanking(entries, { experienceStore, ctx, validator, expectedValidator, mode = 'normal', now = Date.now() } = {}) {
  const out = []
  for (const entry of entries ?? []) {
    const g1 = evaluateG1({ entry, experienceStore, ctx })
    if (!g1.ok) continue
    const g2 = evaluateG2({ entry, row: g1.row, ctx, validator, expectedValidator, mode, now })
    if (g2.ok) out.push(entry)
  }
  return out
}

/** 返回前复查：权限收紧、验证器变更、经验失效都要能拦下已经排序的结果。 */
export function recheckBeforeReturn(results, opts = {}) {
  return (results ?? []).filter((item) => {
    const entry = item?.entry ?? item
    const g1 = evaluateG1({ entry, experienceStore: opts.experienceStore, ctx: opts.ctx })
    if (!g1.ok) return false
    return evaluateG2({
      entry, row: g1.row, ctx: opts.ctx,
      validator: opts.validator, expectedValidator: opts.expectedValidator,
      mode: opts.mode, now: opts.now,
    }).ok
  })
}

/**
 * 完整 G4 路径：先过滤 → 再排序截断 → 返回前复查。
 * search 为注入的真实检索函数，签名为 (entries, query) => results。
 */
export function rankWithG4({ entries, query, search, limit = 5, ...opts }) {
  const eligible = filterBeforeRanking(entries, opts)
  const ranked = search(eligible, { ...query, limit })
  const checked = recheckBeforeReturn(ranked, opts)
  return checked.slice(0, limit)
}
