// M3：试用状态机。retrieved → trial_applied → outcome_recorded → verified/invalid。
// 检索命中 ≠ 采用；采用 ≠ 任务成功；任务成功 ≠ 经验已验证。
import crypto from 'node:crypto'
import { trustedContext, canSee, bindingOf, validatorTriple, vpeFail } from './vpe-common.mjs'
import { evaluateG1 } from './vpe-gates.mjs'
import { adjudicate } from './vpe-receipts.mjs'

export const TRIAL_STATES = Object.freeze(['retrieved', 'trial_applied', 'outcome_recorded', 'verified', 'invalid'])
const ALLOWED = Object.freeze({
  retrieved: ['trial_applied', 'invalid'],
  trial_applied: ['outcome_recorded', 'invalid'],
  outcome_recorded: ['verified', 'invalid'],
  verified: ['invalid'],
  invalid: [],
})

function requireTrusted(ctxInput) {
  const ctx = trustedContext(ctxInput)
  if (ctx.actor === 'model' && !ctx.confirmed) throw vpeFail('UNAUTHORIZED', '模型不能记录试用状态')
  return ctx
}

function assertClaim(claim, taskId, runId, environment) {
  if (!claim || typeof claim.claimId !== 'string' || !claim.claimId) throw vpeFail('CLAIM_MISSING', '试用必须绑定 claimId')
  if (claim.taskId !== taskId) throw vpeFail('CLAIM_MISMATCH', 'claim.taskId 与试用 taskId 不一致')
  if (claim.executionId !== runId) throw vpeFail('CLAIM_MISMATCH', 'claim.executionId 与 runId 不一致')
  if (claim.environment !== environment) throw vpeFail('CLAIM_MISMATCH', 'claim.environment 与试用环境不一致')
}

function experienceRowStillActive(store, current) {
  const row = store.getRow(current.experienceId)
  if (!row || row.type !== 'experience' || row.state !== 'active') return false
  const v = current.experienceVersion
  return !!v && row.binding.revision === v.revision && row.binding.contentHash === v.contentHash
}

/**
 * verified 准入：受控试用已完成、任务 success、必要主张有有效 G3-O 客观证据、
 * 无未解决客观冲突、授权/证据/验证器仍有效。failure、unknown、仅自报、仅人工确认均不得晋级。
 */
export function assessVerified({ store, current, ctx, validator }) {
  if (current.outcome !== 'success') return { ok: false, code: 'TASK_OUTCOME_NOT_SUCCESS' }
  if (!experienceRowStillActive(store, current)) return { ok: false, code: 'EXPERIENCE_STALE' }
  if (!current.claim?.claimId) return { ok: false, code: 'CLAIM_MISSING' }
  const receipts = store.rows('receipt').filter((r) => r.claimId === current.claim.claimId)
  const verdict = adjudicate(current.claim, receipts)
  if (verdict.verdict === 'suspended') return { ok: false, code: 'OBJECTIVE_CONFLICT', verdict }
  if (verdict.verdict !== 'verified') return { ok: false, code: 'OBJECTIVE_EVIDENCE_REQUIRED', verdict }
  const triple = validatorTriple(validator ?? current.validator)
  if (!triple) return { ok: false, code: 'VALIDATOR_MISSING' }
  const result = (validator ?? current.validator)?.result
  if (result === 'fail') return { ok: false, code: 'VALIDATOR_FAILED' }
  if (result !== 'pass') return { ok: false, code: 'UNKNOWN_RESULT' }
  const recorded = current.authorized?.visibleProjects ?? []
  if (recorded.some((p) => !ctx.visibleProjects.includes(p))) return { ok: false, code: 'SCOPE_DENIED' }
  return { ok: true, verdict }
}

export function recordRetrieval({ store, entry, taskId, runId, environment, claim, ctx: ctxInput, gate }) {
  const ctx = requireTrusted(ctxInput)
  if (!taskId || !runId) throw vpeFail('INVALID', 'trial 必须绑定 taskId 与 runId')
  if (!canSee(entry, ctx)) throw vpeFail('SCOPE_DENIED', '条目不在授权范围')
  assertClaim(claim, taskId, runId, environment)
  const g1 = evaluateG1({ entry, experienceStore: store, ctx })
  if (!g1.ok) throw vpeFail(g1.code, '经验来源不完整，不能进入试用')
  const binding = bindingOf(entry)
  const key = { entryId: entry.id, taskId, runId, environment, claimId: claim.claimId }
  const id = `vpe-trial-${crypto.createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 16)}`
  const existing = store.getRow(id)
  if (existing) return { ok: true, duplicate: true, row: existing }
  const row = {
    id, type: 'trial', state: 'retrieved', taskId, runId, environment,
    experienceId: g1.row.id, entryId: entry.id,
    experienceVersion: { revision: binding.revision, contentHash: binding.contentHash },
    claim: { ...claim, conditions: [...(claim.conditions ?? [])] },
    authorized: {
      sessionId: ctx.sessionId, seq: ctx.seq, visibleProjects: [...ctx.visibleProjects],
      termId: ctx.termId, termEpoch: ctx.termEpoch,
    },
    history: [{ from: null, to: 'retrieved', at: Date.now(), actor: ctx.actor, reason: 'retrieval' }],
  }
  return store.addRow(row, { gate, reason: 'retrieval' })
}

export function transitionTrial({ store, id, to, ctx: ctxInput, gate, outcome, validator, claim, reason }) {
  const ctx = requireTrusted(ctxInput)
  if (!TRIAL_STATES.includes(to)) throw vpeFail('INVALID', '未知试用状态')
  const current = store.getRow(id)
  if (!current || current.type !== 'trial') throw vpeFail('NOT_FOUND', '试用记录不存在')
  const from = current.state
  if (!ALLOWED[from]?.includes(to)) throw vpeFail('INVALID_TRANSITION', `${from} → ${to} 不允许`)
  if (to === 'trial_applied' && !(ctx.trialAuthorized === true && ctx.actor === 'user' && ctx.confirmed === true)) {
    throw vpeFail('TRIAL_NOT_AUTHORIZED', '试用需用户显式授权')
  }
  if (claim) assertClaim(claim, current.taskId, current.runId, current.environment)
  if (to === 'outcome_recorded' && !['success', 'failure', 'unknown'].includes(outcome)) {
    throw vpeFail('INVALID', 'outcome 必须是 success/failure/unknown')
  }
  // 权限收紧：记录时的可见项目必须仍是当前授权的子集。
  const recorded = current.authorized?.visibleProjects ?? []
  if (to !== 'invalid' && recorded.some((p) => !ctx.visibleProjects.includes(p))) {
    throw vpeFail('SCOPE_DENIED', '权限已收紧，拒绝状态推进')
  }
  const nextClaim = claim ? { ...claim, conditions: [...(claim.conditions ?? [])] } : current.claim
  if (to === 'verified') {
    const assessment = assessVerified({
      store, current: { ...current, claim: nextClaim }, ctx, validator: validator ?? current.validator,
    })
    if (!assessment.ok) throw vpeFail(assessment.code, '经验晋级条件未满足')
  }
  const next = {
    ...current,
    state: to,
    claim: nextClaim,
    taskOutcome: to === 'outcome_recorded' ? outcome : current.taskOutcome,
    outcome: to === 'outcome_recorded' ? outcome : current.outcome,
    experienceVerification: to === 'verified' ? 'verified'
      : (to === 'outcome_recorded' ? 'unverified' : current.experienceVerification),
    validator: validator ?? current.validator,
    validatorResult: (validator ?? current.validator)?.result ?? null,
    history: [...(current.history ?? []), { from, to, at: Date.now(), actor: ctx.actor, reason: String(reason ?? '').slice(0, 160) }],
  }
  return store.updateRow(id, next, { gate, reason: `trial:${from}->${to}` })
}

export function invalidateTrial({ store, id, reason, ctx, gate }) {
  const ctx2 = requireTrusted(ctx)
  const current = store.getRow(id)
  if (!current || current.type !== 'trial') throw vpeFail('NOT_FOUND', '试用记录不存在')
  if (current.state === 'invalid') return { ok: true, duplicate: true, row: current }
  return transitionTrial({ store, id, to: 'invalid', ctx: ctx2, gate, reason })
}
