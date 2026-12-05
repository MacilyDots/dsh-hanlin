// M3：试用状态机。retrieved → trial_applied → outcome_recorded → verified/invalid。
// 检索命中 ≠ 采用；采用 ≠ 任务成功；任务成功 ≠ 经验已验证。
import crypto from 'node:crypto'
import { trustedContext, canSee, bindingOf, validatorTriple, validatorChanged, vpeFail } from './vpe-common.mjs'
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
 *
 * 验证器绑定（E06 T6）：期望三元组来自 recordRetrieval 时冻结的 validatorBinding，
 * 实际三元组取自参与裁决的 G3-O 回执。两边分别来自任务开始与结果阶段，相等才有意义——
 * 若都取自调用方在结果阶段的自报值，即使相等也证明不了绑定。
 */
export function assessVerified({ store, current, ctx, validator }) {
  if (current.outcome !== 'success') return { ok: false, code: 'TASK_OUTCOME_NOT_SUCCESS' }
  if (!experienceRowStillActive(store, current)) return { ok: false, code: 'EXPERIENCE_STALE' }
  if (!current.claim?.claimId) return { ok: false, code: 'CLAIM_MISSING' }
  const receipts = store.rows('receipt').filter((r) => r.claimId === current.claim.claimId)
  const verdict = adjudicate(current.claim, receipts)
  if (verdict.verdict === 'suspended') return { ok: false, code: 'OBJECTIVE_CONFLICT', verdict }
  if (verdict.verdict !== 'verified') return { ok: false, code: 'OBJECTIVE_EVIDENCE_REQUIRED', verdict }

  // 1) 期望绑定：没有冻结过验证器的旧试用不能晋级，须重新登记。
  const expected = validatorTriple(current.validatorBinding)
  if (!expected) return { ok: false, code: 'VALIDATOR_BINDING_MISSING', verdict }

  // 2) 实际三元组：只能取自参与裁决的客观通过回执。
  const evidence = Array.isArray(verdict.objectivePassEvidence) ? verdict.objectivePassEvidence : []
  if (evidence.length === 0) return { ok: false, code: 'OBJECTIVE_EVIDENCE_REQUIRED', verdict }
  const actuals = evidence.map((e) => validatorTriple(e.validator))
  if (actuals.some((a) => !a)) return { ok: false, code: 'VALIDATOR_MISSING', verdict }
  for (const actual of actuals) {
    if (validatorChanged(expected, actual)) return { ok: false, code: 'VALIDATOR_CHANGED', verdict }
  }

  // 3) 推进参数若显式给出，必须与回执一致，否则等于结果阶段另报了一个验证器。
  if (validator) {
    const passed = validatorTriple(validator)
    if (!passed) return { ok: false, code: 'VALIDATOR_MISSING', verdict }
    for (const actual of actuals) {
      if (validatorChanged(passed, actual)) return { ok: false, code: 'VALIDATOR_CHANGED', verdict }
    }
    if (validator.result === 'fail') return { ok: false, code: 'VALIDATOR_FAILED', verdict }
    if (validator.result !== 'pass') return { ok: false, code: 'UNKNOWN_RESULT', verdict }
  }

  // 4) 执行期授权（E06 T3）：先确认观测完整，再比对批准范围。
  //    「没观测到动作」不等于「没有越权动作」：无订阅、跨进程重启、触顶截断都必须按未知处理。
  const observed = current.executionObservation
  if (!observed || observed.complete !== true) {
    return { ok: false, code: 'EXECUTION_SCOPE_UNVERIFIABLE', verdict, observation: observed ?? null }
  }
  const allowed = Array.isArray(current.authorized?.allowedActions) ? current.authorized.allowedActions : null
  if (!allowed) return { ok: false, code: 'EXECUTION_SCOPE_UNVERIFIABLE', verdict, observation: observed }
  const executed = Array.isArray(current.executedActions) ? current.executedActions : null
  if (!executed) return { ok: false, code: 'EXECUTION_SCOPE_UNVERIFIABLE', verdict, observation: observed }
  const outside = [...new Set(executed
    .map((a) => (typeof a === 'string' ? a : String(a?.name ?? '')))
    .filter((name) => name && !allowed.includes(name)))]
  if (outside.length) return { ok: false, code: 'EXECUTION_OUT_OF_SCOPE', verdict, outsideActions: outside }

  const recorded = current.authorized?.visibleProjects ?? []
  if (recorded.some((p) => !ctx.visibleProjects.includes(p))) return { ok: false, code: 'SCOPE_DENIED' }
  return { ok: true, verdict }
}

export function recordRetrieval({ store, entry, taskId, runId, environment, claim, validator, allowedActions, ctx: ctxInput, gate }) {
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
  // 同一试用的重试沿用首次绑定：命中既有记录就直接返回，绝不改绑。
  if (existing) return { ok: true, duplicate: true, row: existing }
  // 归属唯一性：tool/call 是会话级事件，没有 run 标识。若同一会话存在另一个未结束的
  // 试用，就无法把它归属到某一次执行。这里直接拒绝登记，而不是事后猜测。
  const activeInSession = store.rows('trial').filter((r) => r
    && r.id !== id
    && r.authorized?.sessionId === ctx.sessionId
    && !Number.isSafeInteger(r.endedAt)
    && r.state !== 'verified'
    && r.state !== 'invalid')
  if (activeInSession.length > 0) {
    throw vpeFail('TRIAL_IN_PROGRESS', '同一会话已有未结束的试用，无法唯一归属执行动作')
  }
  const startedAt = Date.now()
  // 任务开始时冻结期望验证器三元组。调用方应传入受控配置指定的验证器；
  // 拿不到合法三元组时绑定为空，该试用仍可读取，但晋升会被 VALIDATOR_BINDING_MISSING 拒绝。
  const validatorBinding = validatorTriple(validator)
  // 批准的动作范围同样在登记时冻结。null = 未声明（晋升按未知处理），[] = 不允许任何动作。
  const allowed = Array.isArray(allowedActions) ? [...new Set(allowedActions.map(String))] : null
  const row = {
    id, type: 'trial', state: 'retrieved', taskId, runId, environment,
    startedAt,
    experienceId: g1.row.id, entryId: entry.id,
    experienceVersion: { revision: binding.revision, contentHash: binding.contentHash },
    validatorBinding,
    claim: { ...claim, conditions: [...(claim.conditions ?? [])] },
    authorized: {
      sessionId: ctx.sessionId, seq: ctx.seq, visibleProjects: [...ctx.visibleProjects],
      termId: ctx.termId, termEpoch: ctx.termEpoch,
      allowedActions: allowed,
    },
    history: [{ from: null, to: 'retrieved', at: Date.now(), actor: ctx.actor, reason: 'retrieval' }],
  }
  return store.addRow(row, { gate, reason: 'retrieval' })
}

export function transitionTrial({ store, id, to, ctx: ctxInput, gate, outcome, validator, claim, executedActions, executionObservation, reason }) {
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
    // 不把 current.validator 当兜底：那只是历史记录值，不能代替本次推进的显式声明。
    const assessment = assessVerified({
      store, current: { ...current, claim: nextClaim }, ctx, validator,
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
    // 执行期实际动作只在记录结果时固化一次，之后不可改写。
    executedActions: to === 'outcome_recorded'
      ? (Array.isArray(executedActions)
        ? executedActions.map((a) => (typeof a === 'string'
          ? { name: a, callId: null, at: null }
          : { name: String(a?.name ?? ''), callId: a?.callId ?? null, at: a?.at ?? null }))
        : current.executedActions)
      : current.executedActions,
    // 观测完整性只在记录结果时固化一次。complete=false 表示「不知道有没有越权动作」，
    // 与「确实没有动作」是两件事，晋升端必须区分。
    executionObservation: to === 'outcome_recorded'
      ? (executionObservation && typeof executionObservation === 'object'
        ? { ...executionObservation }
        : current.executionObservation)
      : current.executionObservation,
    // 结束时间与 startedAt 一起界定动作归属窗口。
    endedAt: to === 'outcome_recorded' ? Date.now() : current.endedAt,
    history: [...(current.history ?? []), { from, to, at: Date.now(), actor: ctx.actor, reason: String(reason ?? '').slice(0, 160) }],
  }
  return store.updateRow(id, next, { gate, reason: `trial:${from}->${to}` })
}
