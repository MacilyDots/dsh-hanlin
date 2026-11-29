// AMC-6：确定性候选归纳。只产生非可信候选，不自动提交/晋级/改锁定记忆。
import crypto from 'node:crypto'

const sha = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex')

export const INDUCTION_SCHEMA = 'amc-candidate-v1'

/**
 * 输入结构化事件（amc-event-v1），输出候选。所有候选默认 M1 Draft/Unverified/Pending。
 * 普通事件不得被提升为 M4 Rule；失败/未知不得成为 Fact。
 */
export function induceCandidates(events = [], { now = Date.now, maxCandidates = 50 } = {}) {
  const out = []
  const seen = new Set()
  for (const e of events) {
    if (!e || e.schema !== 'amc-event-v1') continue
    if (!['tool/result', 'tool/error', 'compaction/end', 'turn/end'].includes(e.type)) continue
    const success = e.type === 'tool/result' && e.status === 'completed' && (e.exitCode === null || e.exitCode === 0) && !e.errorCode
    const failed = e.type === 'tool/error' || e.status === 'failed' || (e.exitCode !== null && e.exitCode !== 0) || !!e.errorCode
    const kind = success ? 'Fact' : 'Hypothesis'
    const content = success
      ? `工具 ${e.tool ?? 'unknown'} 在会话 ${e.sessionId} 第 ${e.seq} 步完成。`
      : `工具 ${e.tool ?? 'unknown'} 在会话 ${e.sessionId} 第 ${e.seq} 步未确认成功${e.errorCode ? `（错误码 ${e.errorCode}）` : ''}。`
    const key = sha([e.id, kind, content])
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      schema: INDUCTION_SCHEMA, id: `amc-cand-${key.slice(0, 20)}`,
      layer: 'M1', kind,
      title: content.slice(0, 80), content,
      status: 'candidate', lifecycle: 'Draft', verification: 'Unverified', verified: 'unverified',
      approval: 'Pending', approvedBy: null,
      source: { kind: 'amc-event', eventId: e.id, sessionId: e.sessionId, seq: e.seq },
      evidence: { eventId: e.id, resultDigest: e.resultDigest ?? null, errorCode: e.errorCode ?? null },
      reviewRequired: true, createdAt: now(),
      tags: success ? ['tool-success'] : ['tool-failure'],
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
