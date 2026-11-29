// M4：G3 回执与按主张裁决。人工确认身份只取宿主认证上下文，不采信请求正文自报。
import crypto from 'node:crypto'
import { trustedContext, validatorTriple, vpeFail, canonicalize, sha256Hex } from './vpe-common.mjs'

const normConditions = (list) => (Array.isArray(list) ? [...new Set(list.map(String))].sort() : [])
const sameBinding = (a, b) => a.taskId === b.taskId && a.executionId === b.executionId
  && a.environment === b.environment
  && JSON.stringify(normConditions(a.conditions)) === JSON.stringify(normConditions(b.conditions))

function effectiveGradeOf(grade, ctx) {
  if (grade === 'G3-M' && !ctx?.hostAttestor) return { grade: 'G3-A', downgrade: 'ATTESTOR_UNVERIFIED' }
  return { grade, downgrade: null }
}

function receiptKey(claim, input, effectiveGrade) {
  return {
    claimId: claim.claimId, taskId: claim.taskId, executionId: claim.executionId,
    environment: claim.environment, artifactHash: String(input?.artifactHash ?? '').toLowerCase(),
    grade: effectiveGrade, result: input?.result ?? 'unknown',
  }
}

function receiptId(claim, input, effectiveGrade) {
  return `vpe-receipt-${sha256Hex(canonicalize(receiptKey(claim, input, effectiveGrade))).slice(0, 16)}`
}

function adjudicate(claim, rows) {
  const binding = {
    taskId: claim.taskId, executionId: claim.executionId,
    environment: claim.environment, conditions: normConditions(claim.conditions),
  }
  const scoped = rows.filter((r) => r.claimId === claim.claimId)
  const inScope = scoped.filter((r) => sameBinding(r, binding))
  const outOfScope = scoped.filter((r) => !sameBinding(r, binding))
  const o = inScope.filter((r) => r.grade === 'G3-O' && r.independent === true)
  const oPass = o.filter((r) => r.result === 'pass')
  const oFail = o.filter((r) => r.result === 'fail')
  const oUnknown = o.filter((r) => r.result === 'unknown')
  const mPass = inScope.filter((r) => r.grade === 'G3-M' && r.result === 'pass')
  const aPass = inScope.filter((r) => r.grade === 'G3-A' && r.result === 'pass')
  let verdict
  let reason
  if (oPass.length && oFail.length) { verdict = 'suspended'; reason = 'CONFLICTING_OBJECTIVE' }
  else if (oFail.length) { verdict = 'refuted'; reason = 'OBJECTIVE_FAIL' }
  else if (oPass.length) { verdict = 'verified'; reason = 'OBJECTIVE_PASS' }
  else if (mPass.length) { verdict = 'manual-confirmed'; reason = 'MANUAL_ONLY' }
  else if (oUnknown.length) { verdict = 'unverified'; reason = 'OBJECTIVE_UNKNOWN' }
  else if (aPass.length) { verdict = 'unverified'; reason = 'AGENT_SELF_REPORT_ONLY' }
  else { verdict = 'unverified'; reason = 'NO_EVIDENCE' }
  return {
    claimId: claim.claimId, verdict, reason, scope: 'claim',
    counts: { objectivePass: oPass.length, objectiveFail: oFail.length, objectiveUnknown: oUnknown.length, manualPass: mPass.length, agentPass: aPass.length },
    outOfScope: outOfScope.map((r) => r.id),
  }
}

export function aggregateTask(claimIds, verdicts) {
  const rows = claimIds.map((id) => verdicts.find((v) => v.claimId === id))
  const missing = claimIds.filter((id, i) => !rows[i])
  const notVerified = rows.filter((v) => v && v.verdict !== 'verified').map((v) => v.claimId)
  if (missing.length) return { verdict: 'task-unknown', scope: 'task', missing }
  if (notVerified.length) return { verdict: 'task-not-verified', scope: 'task', pending: notVerified }
  return { verdict: 'task-verified', scope: 'task' }
}

/**
 * 提交回执。grade=G3-M 时，attestor 只取 ctx.hostAttestor；请求正文里的 attestor 一律忽略。
 * 身份不可核验时按契约降级为 G3-A。
 */
export function submitReceipt({ store, claim, input, ctx: ctxInput, gate }) {
  const ctx = trustedContext(ctxInput)
  const grade = input?.grade
  if (!['G3-O', 'G3-M', 'G3-A'].includes(grade)) throw vpeFail('INVALID', '未知证据等级')
  if (!claim?.claimId || !claim.taskId || !claim.executionId || !claim.environment) {
    throw vpeFail('INVALID', '主张缺 claimId/task/execution/environment')
  }
  const { grade: effectiveGrade, downgrade } = effectiveGradeOf(grade, ctx)
  if (grade === 'G3-O' && !validatorTriple(input?.validator)) {
    return { ok: false, code: 'VALIDATOR_MISSING' }
  }
  const artifactHash = String(input?.artifactHash ?? '')
  if (!/^[0-9a-f]{64}$/i.test(artifactHash)) return { ok: false, code: 'INVALID_EVIDENCE_HASH' }
  const id = receiptId(claim, input, effectiveGrade)
  const existing = store.getRow(id)
  if (existing) return { ok: true, duplicate: true, receiptId: id, receipt: existing, verdict: adjudicate(claim, store.rows('receipt')) }
  const row = {
    id, type: 'receipt', claimId: claim.claimId, taskId: claim.taskId,
    executionId: claim.executionId, environment: claim.environment,
    conditions: normConditions(claim.conditions),
    grade: effectiveGrade, requestedGrade: grade, result: input?.result ?? 'unknown',
    independent: input?.independent === true, artifactHash: artifactHash.toLowerCase(),
    validator: validatorTriple(input?.validator),
    validatorResult: input?.validator?.result ?? null,
    attestor: effectiveGrade === 'G3-M' ? ctx.hostAttestor : null,
    downgrade, actor: ctx.actor, sessionId: ctx.sessionId, seq: ctx.seq,
    projectId: ctx.projectId, visibleProjects: [...ctx.visibleProjects],
    submittedAt: Date.now(),
  }
  const res = store.addRow(row, { gate, reason: `receipt:${claim.claimId}` })
  if (!res.ok) return res
  return { ok: true, receiptId: id, receipt: res.row, verdict: adjudicate(claim, store.rows('receipt')) }
}

/**
 * 提交结果未知时恢复。只按稳定幂等键查找既有回执，不新建、不改级；
 * 身份变化不会把 G3-A 恢复成 G3-M，也不会重新构造不同回执。
 */
export function recoverReceipt({ store, claim, input, ctx: ctxInput, receiptId: explicitId }) {
  if (!store) return { ok: false, code: 'EXPERIENCE_UNAVAILABLE' }
  const ctx = trustedContext(ctxInput)
  if (ctx.actor === 'model' && !ctx.confirmed) return { ok: false, code: 'UNAUTHORIZED' }
  const candidates = []
  if (explicitId) candidates.push(explicitId)
  else {
    // 按三个稳定键查找既有行；不重算等级、不新建回执。
    for (const g of ['G3-O', 'G3-M', 'G3-A']) candidates.push(receiptId(claim, input, g))
  }
  for (const id of [...new Set(candidates)]) {
    const row = store.getRow(id)
    if (!row || row.type !== 'receipt') continue
    const visible = row.visibleProjects ?? []
    if (visible.some((p) => !ctx.visibleProjects.includes(p))) return { ok: false, code: 'SCOPE_DENIED' }
    return { ok: true, recovered: true, receiptId: id, receipt: row, grade: row.grade }
  }
  return { ok: false, code: 'NOT_FOUND' }
}

export { receiptId as receiptIdOf }

/** 读取时复核当前权限；提交后失权则回执不可用于裁决展示。 */
export function readReceipt({ store, id, ctx: ctxInput }) {
  const ctx = trustedContext(ctxInput)
  const row = store.getRow(id)
  if (!row || row.type !== 'receipt') return { ok: false, code: 'NOT_FOUND' }
  const visible = row.visibleProjects ?? []
  if (visible.some((p) => !ctx.visibleProjects.includes(p))) return { ok: false, code: 'SCOPE_DENIED' }
  return { ok: true, receipt: row }
}

export { adjudicate }
