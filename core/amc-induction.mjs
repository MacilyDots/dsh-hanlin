// AMC-6：确定性候选归纳。只产生非可信候选，不自动提交/晋级/改锁定记忆。
import crypto from 'node:crypto'

const sha = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex')

export const INDUCTION_SCHEMA = 'amc-candidate-v1'

// 质量整改参数。
// 背景： 实机 3 分钟产生 20 条「工具 X 执行完成」候选（6.7 条/分钟），
// 全是流水账，零审核价值，24 小时会撞 MAX_ENTRIES=5000。
// 整改口径：
// ① 单次成功调用没有记忆价值 —— 默认不产候选；
// ② 只有「同一工具 + 同一结果摘要」在 ≥2 个不同会话里重复出现，才算可复用模式；
// ③ 失败事件仍有排查价值 —— 产候选，但按 session+tool+errorCode 归并，只留首条；
// ④ 单次归纳上限收紧，防异常增长。
export const INDUCTION_LIMITS = Object.freeze({
  maxCandidatesPerRun: 8,
  patternMinSessions: 2,
  failureMergeWindowMs: 10 * 60 * 1000,
})

/**
 * 输入结构化事件（amc-event-v1），输出候选。所有候选默认 M1 Draft/Unverified/Pending。
 * 普通事件不得被提升为 M4 Rule；失败/未知不得成为 Fact。
 *
 * 降质防护（事故 历史事故 后补）：
 * - 没有有效工具名的事件不产候选。
 * - 既非明确成功也非明确失败的事件不产候选。
 * - 内容必须带可追溯锚点，禁止"第 N 步完成"这类无信息文本。
 *
 * 
 * - hanlin_* 自己的工具不作为归纳源（自指噪声）。
 *
 * 
 * - 成功调用默认不产候选；跨会话重复的模式才产（见 INDUCTION_LIMITS）。
 * - 失败候选按 session+tool+errorCode 归并。
 */
export function induceCandidates(events = [], { now = Date.now, maxCandidates = INDUCTION_LIMITS.maxCandidatesPerRun } = {}) {
  const out = []

  // ── 第一遍：筛出明确成功/失败的工具事件 ────────────────────────────────
  const rows = []
  for (const e of events) {
    if (!e || e.schema !== 'amc-event-v1') continue
    // compaction/end、turn/end 不是工具事件，不参与候选归纳。
    if (!['tool/result', 'tool/error'].includes(e.type)) continue
    const tool = typeof e.tool === 'string' && e.tool.trim() ? e.tool.trim().slice(0, 80) : null
    if (!tool) continue
    // 翰林自己的工具不能成为归纳源。
    if (/^hanlin_/i.test(tool)) continue
    const success = e.type === 'tool/result' && e.status === 'completed' && (e.exitCode === null || e.exitCode === 0) && !e.errorCode
    const failed = e.type === 'tool/error' || e.status === 'failed' || (e.exitCode !== null && e.exitCode !== 0) || !!e.errorCode
    if (!success && !failed) continue
    rows.push({ e, tool, success, failed, at: Number(e.at ?? 0) })
  }

  // ── 第二遍：跨会话重复的成功模式 ───────────────────────────────────────
  const patternMap = new Map() // `${tool}|${digest}` -> { tool, digest, sessions:Set, first, count }
  for (const r of rows) {
    if (!r.success || !r.e.resultDigest) continue
    const k = `${r.tool}|${r.e.resultDigest}`
    if (!patternMap.has(k)) patternMap.set(k, { tool: r.tool, digest: r.e.resultDigest, sessions: new Set(), first: r, count: 0 })
    const p = patternMap.get(k)
    p.sessions.add(String(r.e.sessionId ?? 'unknown'))
    p.count += 1
  }
  for (const p of patternMap.values()) {
    if (p.sessions.size < INDUCTION_LIMITS.patternMinSessions) continue
    const content = `工具 ${p.tool} 的同一输出在 ${p.sessions.size} 个不同会话中重复出现（共 ${p.count} 次，结果摘要 ${String(p.digest).slice(0, 16)}），可能是可复用做法。`
    const key = sha(['pattern', p.tool, p.digest, [...p.sessions].sort().join(',')])
    out.push({
      schema: INDUCTION_SCHEMA, id: `amc-cand-${key.slice(0, 20)}`,
      layer: 'M1', kind: 'Hypothesis',
      title: content.slice(0, 80), content,
      status: 'candidate', lifecycle: 'Draft', verification: 'Unverified', verified: 'unverified',
      approval: 'Pending', approvedBy: null,
      source: { kind: 'amc-event', eventId: p.first.e.id, sessionId: p.first.e.sessionId, seq: p.first.e.seq },
      evidence: { tool: p.tool, resultDigest: p.digest, sessions: p.sessions.size, occurrences: p.count },
      reviewRequired: true, createdAt: now(),
      tags: ['cross-session-pattern'],
    })
    if (out.length >= maxCandidates) return out
  }

  // ── 第三遍：失败事件（按 session+tool+errorCode 归并）────────────────────
  const failGroups = new Map()
  for (const r of rows) {
    if (!r.failed) continue
    const k = `${r.e.sessionId ?? 'unknown'}|${r.tool}|${r.e.errorCode ?? 'no-code'}`
    if (!failGroups.has(k)) failGroups.set(k, { first: r, count: 0, lastAt: 0 })
    const g = failGroups.get(k)
    g.count += 1
    g.lastAt = Math.max(g.lastAt, r.at)
  }
  for (const [k, g] of failGroups) {
    const { e, tool } = g.first
    const repeat = g.count > 1 ? `，10 分钟窗口内同类失败 ${g.count} 次` : ''
    const content = `工具 ${tool} 执行失败${e.errorCode ? `（错误码 ${e.errorCode}）` : ''}（会话 ${e.sessionId} 第 ${e.seq} 步）${repeat}。`
    const key = sha(['failure', k, g.first.at])
    out.push({
      schema: INDUCTION_SCHEMA, id: `amc-cand-${key.slice(0, 20)}`,
      layer: 'M1', kind: 'Hypothesis',
      title: content.slice(0, 80), content,
      status: 'candidate', lifecycle: 'Draft', verification: 'Unverified', verified: 'unverified',
      approval: 'Pending', approvedBy: null,
      source: { kind: 'amc-event', eventId: e.id, sessionId: e.sessionId, seq: e.seq },
      evidence: { tool, errorCode: e.errorCode ?? null, occurrences: g.count },
      reviewRequired: true, createdAt: now(),
      tags: ['tool-failure'],
    })
    if (out.length >= maxCandidates) break
  }

  return out
}

/** 只把候选交给现有受控提交工具/人工审核，不做自动提交。 */
export function candidateSubmission(candidate) {
  if (!candidate || candidate.schema !== INDUCTION_SCHEMA) return { ok: false, code: 'INVALID_CANDIDATE' }
  return {
    ok: true,
    submission: {
      content: candidate.content, layer: 'M1', kind: candidate.kind,
      title: candidate.title, source: { kind: 'amc-event', eventId: candidate.evidence.eventId },
    },
    requiresHumanReview: true,
  }
}

/** 候选去重/冲突提示；不自动合并。 */
export function candidateConflicts(candidates = []) {
  const byKey = new Map()
  for (const c of candidates) {
    const key = `${c.layer}|${c.kind}|${c.source?.eventId ?? c.id}`
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(c.id)
  }
  return [...byKey].filter(([, ids]) => ids.length > 1).map(([key, ids]) => ({ key, ids }))
}
