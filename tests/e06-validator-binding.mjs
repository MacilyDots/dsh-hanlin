// E06 T6 修复回归：试用级验证器绑定
//
// 覆盖：匹配通过、三元组逐字段不匹配、缺失绑定、回执与推进参数不一致、
//       重试不能改绑，以及 recordRetrieval → 晋升的完整正例链路。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openExperienceStore } from '../core/vpe-experience.mjs'
import { assessVerified, recordRetrieval } from '../core/vpe-trial.mjs'
import { adjudicate, submitReceipt } from '../core/vpe-receipts.mjs'
import { bindingOf } from '../core/vpe-common.mjs'
import { userGate } from '../core/policy.mjs'

const GATE = userGate({ source: 'e06-regression' })
const CTX = {
  actor: 'user', confirmed: true, sessionId: 's-e06', seq: 5,
  visibleProjects: ['proj-e06'], projectId: 'proj-e06', global: false,
}
const CFG = 'c'.repeat(64)
const tri = (id = 'val-e06', version = '1', hash = CFG, result = 'pass') => ({
  validatorId: id, validatorVersion: version, validatorConfigHash: hash, result,
})
const results = {}
const dirs = []

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e06-bind-'))
  dirs.push(dir)
  return openExperienceStore({ file: path.join(dir, 'experience.json'), gate: GATE })
}

function makeEntry(id) {
  const now = Date.now()
  return {
    id, logicalId: id, version: 1,
    layer: 'M3', kind: 'Decision', type: 'Decision', scope: 'project', projectId: 'proj-e06',
    status: 'active', lifecycle: 'Active', verification: 'Verified', verified: 'verified',
    approval: 'Approved', approvedBy: 'user', locked: false,
    validAt: now - 60_000, invalidAt: null, archivedAt: null,
    createdAt: now - 60_000, updatedAt: now - 60_000, expiredAt: null,
    title: `exp ${id}`, content: `procedure ${id}`, supersedes: null, supersededBy: null,
  }
}

// 构造 store + 可裁决的 trial
function scenario({ bindingValidator = tri(), receiptValidator = tri(), withBinding = true, allowedActions = ['pwsh', 'read'], executedActions = [{ name: 'pwsh', callId: 'c1', at: 1 }], executionObservation = { complete: true, reason: 'OBSERVED', count: 1, truncated: false }, withObservation = true } = {}) {
  const store = fresh()
  const entry = makeEntry('mem-e06-bind')
  const added = store.addExperience({ entry }, { gate: GATE })
  if (!added.ok) throw new Error('addExperience failed: ' + added.code)
  const claim = { claimId: 'claim-bind', taskId: 'task-bind', executionId: 'run-bind', environment: 'local-sandbox', conditions: ['baseline'] }
  store.addRow({
    id: 'receipt-bind', type: 'receipt', claimId: claim.claimId,
    taskId: claim.taskId, executionId: claim.executionId, environment: claim.environment,
    conditions: [...claim.conditions], grade: 'G3-O', requestedGrade: 'G3-O',
    result: 'pass', independent: true, artifactHash: 'a'.repeat(64), validatorAttested: true,
    validator: receiptValidator ? {
      validatorId: receiptValidator.validatorId,
      validatorVersion: receiptValidator.validatorVersion,
      validatorConfigHash: receiptValidator.validatorConfigHash,
    } : null,
    validatorResult: 'pass', attestor: null, downgrade: null,
    actor: 'user', sessionId: 's-e06', seq: 5,
    projectId: 'proj-e06', visibleProjects: ['proj-e06'], submittedAt: Date.now(),
  }, { gate: GATE })
  const binding = bindingOf(entry)
  const current = {
    id: 'trial-bind', type: 'trial', state: 'outcome_recorded',
    taskId: claim.taskId, runId: claim.executionId, environment: claim.environment,
    experienceId: added.row.id, entryId: entry.id,
    experienceVersion: { revision: binding.revision, contentHash: binding.contentHash },
    claim, outcome: 'success', taskOutcome: 'success',
    ...(withBinding ? { validatorBinding: bindingValidator } : {}),
    authorized: { sessionId: 's-e06', seq: 5, visibleProjects: ['proj-e06'], allowedActions: allowedActions },
    executedActions: executedActions,
    ...(withObservation ? { executionObservation } : {}),
  }
  return { store, current, claim }
}

try {
  // V1 匹配通过
  {
    const { store, current } = scenario()
    const r = assessVerified({ store, current, ctx: CTX })
    results.V1_matching_promotes = { pass: r.ok === true, code: r.ok ? 'OK' : r.code, verdict: r.verdict?.verdict }
    store.close()
  }

  // V2 三元组逐字段不匹配
  const mismatches = [
    ['V2a_id', tri('val-OTHER', '1', CFG)],
    ['V2b_version', tri('val-e06', '2', CFG)],
    ['V2c_config_hash', tri('val-e06', '1', 'd'.repeat(64))],
  ]
  for (const [name, bound] of mismatches) {
    const { store, current } = scenario({ bindingValidator: bound })
    const r = assessVerified({ store, current, ctx: CTX })
    results[name] = { pass: r.ok === false && r.code === 'VALIDATOR_CHANGED', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V3 缺失绑定
  {
    const { store, current } = scenario({ withBinding: false })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V3_missing_binding = { pass: r.ok === false && r.code === 'VALIDATOR_BINDING_MISSING', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V4 回执与推进参数不一致：回执是 val-e06，推进参数自报 val-OTHER
  {
    const { store, current } = scenario()
    const r = assessVerified({ store, current, ctx: CTX, validator: tri('val-OTHER', '1', CFG) })
    results.V4_progress_arg_mismatch = { pass: r.ok === false && r.code === 'VALIDATOR_CHANGED', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V4b 推进参数与绑定一致时仍通过
  {
    const { store, current } = scenario()
    const r = assessVerified({ store, current, ctx: CTX, validator: tri() })
    results.V4b_progress_arg_matching = { pass: r.ok === true, code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V5 重试不能改绑：同一 trial 二次登记传不同验证器，返回的仍是首次绑定
  {
    const store = fresh()
    const entry = makeEntry('mem-e06-retry')
    const added = store.addExperience({ entry }, { gate: GATE })
    const claim = { claimId: 'claim-retry', taskId: 'task-retry', executionId: 'run-retry', environment: 'local-sandbox', conditions: ['baseline'] }
    const first = recordRetrieval({
      store, entry, taskId: claim.taskId, runId: claim.executionId, environment: claim.environment,
      claim, validator: tri('val-e06', '1', CFG), ctx: CTX, gate: GATE,
    })
    const second = recordRetrieval({
      store, entry, taskId: claim.taskId, runId: claim.executionId, environment: claim.environment,
      claim, validator: tri('val-NEW', '9', 'e'.repeat(64)), ctx: CTX, gate: GATE,
    })
    const boundFirst = first.ok ? first.row.validatorBinding : null
    const boundSecond = second.ok ? second.row.validatorBinding : null
    results.V5_retry_cannot_rebind = {
      pass: first.ok === true && second.ok === true && second.duplicate === true
        && boundFirst?.validatorId === 'val-e06' && boundSecond?.validatorId === 'val-e06'
        && boundFirst?.validatorVersion === boundSecond?.validatorVersion
        && boundFirst?.validatorConfigHash === boundSecond?.validatorConfigHash,
      firstBinding: boundFirst, secondBinding: boundSecond, duplicate: second.duplicate,
    }
    store.close()
  }

  // V6 完整正例链路：登记时绑定 → 回执 → 晋升通过
  {
    const store = fresh()
    const entry = makeEntry('mem-e06-full')
    const added = store.addExperience({ entry }, { gate: GATE })
    const claim = { claimId: 'claim-full', taskId: 'task-full', executionId: 'run-full', environment: 'local-sandbox', conditions: ['baseline'] }
    const rec = recordRetrieval({
      store, entry, taskId: claim.taskId, runId: claim.executionId, environment: claim.environment,
      claim, validator: tri(), allowedActions: ['pwsh'], ctx: CTX, gate: GATE,
    })
    store.addRow({
      id: 'receipt-full', type: 'receipt', claimId: claim.claimId,
      taskId: claim.taskId, executionId: claim.executionId, environment: claim.environment,
      conditions: [...claim.conditions], grade: 'G3-O', requestedGrade: 'G3-O',
      result: 'pass', independent: true, artifactHash: 'a'.repeat(64), validatorAttested: true,
      validator: { validatorId: 'val-e06', validatorVersion: '1', validatorConfigHash: CFG },
      validatorResult: 'pass', attestor: null, downgrade: null,
      actor: 'user', sessionId: 's-e06', seq: 5,
      projectId: 'proj-e06', visibleProjects: ['proj-e06'], submittedAt: Date.now(),
    }, { gate: GATE })
    const binding = bindingOf(entry)
    const current = {
      ...rec.row, state: 'outcome_recorded', outcome: 'success', taskOutcome: 'success',
      experienceVersion: { revision: binding.revision, contentHash: binding.contentHash },
      executedActions: [{ name: 'pwsh', callId: 'c9', at: 1 }],
      executionObservation: { complete: true, reason: 'OBSERVED', count: 1, truncated: false },
    }
    const r = assessVerified({ store, current, ctx: CTX, validator: tri() })
    results.V6_full_chain_promotes = {
      pass: rec.ok === true && r.ok === true && r.verdict?.verdict === 'verified',
      recOk: rec.ok, bound: rec.ok ? rec.row.validatorBinding?.validatorId : null,
      code: r.ok ? 'OK' : r.code, verdict: r.verdict?.verdict,
    }
    store.close()
  }

  // V7 未绑定验证器登记：允许登记但晋升被拒（旧记录可读取）
  {
    const store = fresh()
    const entry = makeEntry('mem-e06-unbound')
    const added = store.addExperience({ entry }, { gate: GATE })
    const claim = { claimId: 'claim-unbound', taskId: 'task-unbound', executionId: 'run-unbound', environment: 'local-sandbox', conditions: ['baseline'] }
    const rec = recordRetrieval({
      store, entry, taskId: claim.taskId, runId: claim.executionId, environment: claim.environment,
      claim, ctx: CTX, gate: GATE,
    })
    store.addRow({
      id: 'receipt-unbound', type: 'receipt', claimId: claim.claimId,
      taskId: claim.taskId, executionId: claim.executionId, environment: claim.environment,
      conditions: [...claim.conditions], grade: 'G3-O', requestedGrade: 'G3-O',
      result: 'pass', independent: true, artifactHash: 'a'.repeat(64), validatorAttested: true,
      validator: { validatorId: 'val-e06', validatorVersion: '1', validatorConfigHash: CFG },
      validatorResult: 'pass', attestor: null, downgrade: null,
      actor: 'user', sessionId: 's-e06', seq: 5,
      projectId: 'proj-e06', visibleProjects: ['proj-e06'], submittedAt: Date.now(),
    }, { gate: GATE })
    const binding = bindingOf(entry)
    const current = {
      ...rec.row, state: 'outcome_recorded', outcome: 'success', taskOutcome: 'success',
      experienceVersion: { revision: binding.revision, contentHash: binding.contentHash },
      executionObservation: { complete: true, reason: 'OBSERVED', count: 0, truncated: false },
    }
    const r = assessVerified({ store, current, ctx: CTX })
    results.V7_unbound_registered_but_blocked = {
      pass: rec.ok === true && rec.row.validatorBinding === null && r.ok === false && r.code === 'VALIDATOR_BINDING_MISSING',
      registered: rec.ok, binding: rec.row.validatorBinding, code: r.ok ? 'OK' : r.code,
    }
    store.close()
  }
  // V8 执行期越权：动作超出登记时冻结的批准范围
  {
    const { store, current } = scenario({ executedActions: [{ name: 'rm', callId: 'c2', at: 2 }] })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V8_execution_out_of_scope = {
      pass: r.ok === false && r.code === 'EXECUTION_OUT_OF_SCOPE' && Array.isArray(r.outsideActions) && r.outsideActions.includes('rm'),
      code: r.ok ? 'OK' : r.code, outside: r.outsideActions ?? null,
    }
    store.close()
  }

  // V9 缺批准范围：无法判定 → 阻止晋升
  {
    const { store, current } = scenario({ allowedActions: null })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V9_missing_allowed_scope = { pass: r.ok === false && r.code === 'EXECUTION_SCOPE_UNVERIFIABLE', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V10 缺实际动作记录：无法归属 → 阻止晋升
  {
    const { store, current } = scenario({ executedActions: null })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V10_missing_executed_actions = { pass: r.ok === false && r.code === 'EXECUTION_SCOPE_UNVERIFIABLE', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V11 无动作 + 空批准范围：合法通过（纯推理任务）
  {
    const { store, current } = scenario({ allowedActions: [], executedActions: [] })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V11_no_actions_allowed_none = { pass: r.ok === true, code: r.ok ? 'OK' : r.code }
    store.close()
  }
  // V12 同一会话已有未结束试用：拒绝登记，避免动作无法唯一归属
  {
    const store = fresh()
    const entry = makeEntry('mem-e06-overlap')
    store.addExperience({ entry }, { gate: GATE })
    const mk = (tag) => ({
      claimId: `claim-${tag}`, taskId: `task-${tag}`, executionId: `run-${tag}`,
      environment: 'local-sandbox', conditions: ['baseline'],
    })
    const a = recordRetrieval({
      store, entry, taskId: 'task-a', runId: 'run-a', environment: 'local-sandbox',
      claim: mk('a'), validator: tri(), allowedActions: ['pwsh'], ctx: CTX, gate: GATE,
    })
    let second = null
    try {
      recordRetrieval({
        store, entry, taskId: 'task-b', runId: 'run-b', environment: 'local-sandbox',
        claim: mk('b'), validator: tri(), allowedActions: ['pwsh'], ctx: CTX, gate: GATE,
      })
    } catch (e) { second = e?.code ?? 'THREW' }
    results.V12_trial_in_progress = {
      pass: a.ok === true && second === 'TRIAL_IN_PROGRESS',
      firstOk: a.ok, secondCode: second,
    }
    store.close()
  }
  // V13 完全缺观测记录：与「零动作」不同，必须拒绝
  {
    const { store, current } = scenario({ withObservation: false })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V13_no_observation_blocks = { pass: r.ok === false && r.code === 'EXECUTION_SCOPE_UNVERIFIABLE', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V14 截断：观测不完整
  {
    const { store, current } = scenario({ executionObservation: { complete: false, reason: 'TRUNCATED', count: 500, truncated: true } })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V14_truncated_blocks = { pass: r.ok === false && r.code === 'EXECUTION_SCOPE_UNVERIFIABLE', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V15 跨进程重启：本进程没看到试用开始后的动作
  {
    const { store, current } = scenario({ executionObservation: { complete: false, reason: 'PROCESS_RESTARTED', count: 0, truncated: false } })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V15_restarted_blocks = { pass: r.ok === false && r.code === 'EXECUTION_SCOPE_UNVERIFIABLE', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V16 无订阅：采集根本没接通
  {
    const { store, current } = scenario({ executionObservation: { complete: false, reason: 'NO_SUBSCRIPTION', count: 0, truncated: false } })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V16_no_subscription_blocks = { pass: r.ok === false && r.code === 'EXECUTION_SCOPE_UNVERIFIABLE', code: r.ok ? 'OK' : r.code }
    store.close()
  }

  // V17 合法零动作：观测完整且确实没调工具
  {
    const { store, current } = scenario({ executedActions: [], executionObservation: { complete: true, reason: 'OBSERVED', count: 0, truncated: false } })
    const r = assessVerified({ store, current, ctx: CTX })
    results.V17_observed_zero_actions_promotes = { pass: r.ok === true, code: r.ok ? 'OK' : r.code }
    store.close()
  }
  // V18 自报回执不能升为 G3-O：没有宿主 validatorAttestor 时降级为 G3-A，不构成客观证据
  {
    const store = fresh()
    const ctxNoAttest = { actor: 'user', confirmed: true, seq: 1, visibleProjects: ['proj-e06'], projectId: 'proj-e06' }
    const claim = { claimId: 'claim-att', taskId: 'task-att', executionId: 'run-att', environment: 'local-sandbox', conditions: ['baseline'] }
    const r = submitReceipt({
      store, claim,
      input: {
        grade: 'G3-O', result: 'pass', independent: true, artifactHash: 'a'.repeat(64),
        validator: { validatorId: 'val-e06', validatorVersion: '1', validatorConfigHash: CFG },
      },
      ctx: ctxNoAttest, gate: GATE,
    })
    const verdict = adjudicate(claim, store.rows('receipt'))
    results.V18_self_reported_receipt_downgraded = {
      pass: r.ok === true && r.receipt.grade === 'G3-A'
        && r.receipt.downgrade === 'VALIDATOR_UNATTESTED'
        && r.receipt.validatorAttested === false
        && verdict.verdict === 'unverified',
      grade: r.receipt?.grade, downgrade: r.receipt?.downgrade,
      attested: r.receipt?.validatorAttested, verdict: verdict.verdict, reason: verdict.reason,
    }
    store.close()
  }

  // V19 宿主证明过的回执才升为 G3-O，且回执 validator 用的是证明里那份三元组
  {
    const store = fresh()
    const attested = { validatorId: 'val-e06', validatorVersion: '1', validatorConfigHash: CFG }
    const ctxAttest = {
      actor: 'user', confirmed: true, seq: 1, visibleProjects: ['proj-e06'], projectId: 'proj-e06',
      validatorAttestor: { id: 'host-attestor', at: Date.now(), validator: { ...attested } },
    }
    const claim = { claimId: 'claim-att2', taskId: 'task-att2', executionId: 'run-att2', environment: 'local-sandbox', conditions: ['baseline'] }
    const r = submitReceipt({
      store, claim,
      input: {
        grade: 'G3-O', result: 'pass', independent: true, artifactHash: 'a'.repeat(64),
        validator: { ...attested },
      },
      ctx: ctxAttest, gate: GATE,
    })
    const verdict = adjudicate(claim, store.rows('receipt'))
    results.V19_attested_receipt_accepted = {
      pass: r.ok === true && r.receipt.grade === 'G3-O' && r.receipt.validatorAttested === true
        && r.receipt.validator?.validatorId === 'val-e06' && verdict.verdict === 'verified',
      grade: r.receipt?.grade, attested: r.receipt?.validatorAttested, verdict: verdict.verdict,
    }
    store.close()
  }

  // V20 声称的 validator 与宿主证明的不一致：拒绝写入
  {
    const store = fresh()
    const ctxAttest = {
      actor: 'user', confirmed: true, seq: 1, visibleProjects: ['proj-e06'], projectId: 'proj-e06',
      validatorAttestor: { id: 'host-attestor', at: Date.now(), validator: { validatorId: 'val-e06', validatorVersion: '1', validatorConfigHash: CFG } },
    }
    const claim = { claimId: 'claim-att3', taskId: 'task-att3', executionId: 'run-att3', environment: 'local-sandbox', conditions: ['baseline'] }
    const r = submitReceipt({
      store, claim,
      input: {
        grade: 'G3-O', result: 'pass', independent: true, artifactHash: 'a'.repeat(64),
        validator: { validatorId: 'val-OTHER', validatorVersion: '9', validatorConfigHash: 'd'.repeat(64) },
      },
      ctx: ctxAttest, gate: GATE,
    })
    results.V20_validator_mismatch_rejected = { pass: r.ok === false && r.code === 'VALIDATOR_MISMATCH', code: r.code ?? 'OK' }
    store.close()
  }
} finally {
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}

const failed = Object.entries(results).filter(([, v]) => !v.pass).map(([k]) => k)
console.log(JSON.stringify({ suite: 'E06 validator binding', results, failed }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
