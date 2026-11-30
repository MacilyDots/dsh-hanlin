// Shared Hanlin memory model. Pure logic; no host or Mnemon dependency.
import { searchBm25, searchWithIndex } from './retrieval.mjs'
export const MEMORY_LAYERS = Object.freeze(['M0', 'M1', 'M2', 'M3', 'M4'])
export const MEMORY_TYPES = Object.freeze(['Fact', 'Claim', 'Hypothesis', 'Decision', 'Rule'])
export const MEMORY_KINDS = Object.freeze(['Claim', 'Fact', 'Hypothesis', 'Decision', 'Verdict', 'Rule'])
export const VERIFICATION_STATES = Object.freeze(['Unverified', 'Supported', 'Verified', 'Refuted', 'Disputed'])
export const LIFECYCLE_STATES = Object.freeze(['Draft', 'Active', 'Superseded', 'Expired', 'Archived'])
export const APPROVAL_STATES = Object.freeze(['Pending', 'Approved', 'Rejected', 'NotRequired'])
export const MEMORY_STATUSES = Object.freeze(['candidate', 'active', 'superseded', 'archived', 'invalid'])
export const VERIFY_STATES = Object.freeze(['unverified', 'verified', 'disputed'])
export const ACTORS = Object.freeze(['user', 'model', 'system'])
export const SOURCE_KINDS = Object.freeze(['session_ref', 'summary_version', 'project_fact', 'task', 'idea', 'rule', 'manual'])
export const MAX_CONTENT_CHARS = 2000
export const MAX_TITLE_CHARS = 160

export function lifecycleOfStatus(status) {
  return ({ candidate: 'Draft', active: 'Active', superseded: 'Superseded', archived: 'Archived', invalid: 'Expired' })[status] ?? 'Draft'
}
export function statusOfLifecycle(lifecycle) {
  return ({ Draft: 'candidate', Active: 'active', Superseded: 'superseded', Archived: 'archived', Expired: 'invalid' })[lifecycle] ?? 'candidate'
}
export function verificationOfLegacy(verified) {
  return ({ unverified: 'Unverified', verified: 'Verified', disputed: 'Disputed' })[verified] ?? 'Unverified'
}
export function legacyOfVerification(verification) {
  return ({ Unverified: 'unverified', Supported: 'unverified', Verified: 'verified', Refuted: 'disputed', Disputed: 'disputed' })[verification] ?? 'unverified'
}

const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)

export function memoryFail(code, message) {
  const e = new Error(message)
  e.code = code
  return e
}

export function layerAllowsType(layer, type) {
  if (!MEMORY_LAYERS.includes(layer) || !MEMORY_KINDS.includes(type)) return false
  if (layer === 'M0') return type === 'Fact' || type === 'Claim'
  if (layer === 'M4') return type === 'Rule'
  if (layer === 'M3') return type !== 'Rule'
  return true
}

export function normalizeSource(src) {
  if (!obj(src) || !SOURCE_KINDS.includes(src.kind)) throw memoryFail('INVALID', '来源类型无效')
  const out = { kind: src.kind }
  if (str(src.sessionId)) out.sessionId = str(src.sessionId).slice(0, 120)
  if (int(src.seq) !== null) out.seq = int(src.seq)
  if (str(src.versionId)) out.versionId = str(src.versionId).slice(0, 120)
  if (str(src.projectId)) out.projectId = str(src.projectId).slice(0, 120)
  if (str(src.taskId)) out.taskId = str(src.taskId).slice(0, 120)
  if (str(src.ideaId)) out.ideaId = str(src.ideaId).slice(0, 120)
  if (str(src.ref)) out.ref = str(src.ref).slice(0, 160)
  if (str(src.note)) out.note = str(src.note).slice(0, 200)
  return out
}

export function normalizeEntry(input, now = Date.now()) {
  if (!obj(input)) throw memoryFail('INVALID', '记忆必须是对象')
  const layer = str(input.layer)
  const kindRaw = str(input.kind) ?? str(input.type)
  if (!MEMORY_LAYERS.includes(layer)) throw memoryFail('INVALID', `层级无效：${layer}`)
  if (!MEMORY_KINDS.includes(kindRaw)) throw memoryFail('INVALID', `类型无效：${kindRaw}`)
  if (!layerAllowsType(layer, kindRaw)) throw memoryFail('INVALID', `层级 ${layer} 不允许类型 ${kindRaw}`)
  const content = str(input.content)
  if (!content) throw memoryFail('INVALID', '记忆缺 content')
  const actor = ACTORS.includes(input.actor) ? input.actor : 'user'
  const source = normalizeSource(input.source ?? { kind: 'manual', by: actor })
  const title = (str(input.title) ?? content).slice(0, MAX_TITLE_CHARS)
  const at = int(input.createdAt) ?? now
  // Trusted invariant: model-authored entries cannot claim authority or lock state.
  const isCandidateActor = actor === 'model' || actor === 'system'
  const lifecycle = isCandidateActor ? 'Draft'
    : (LIFECYCLE_STATES.includes(input.lifecycle) ? input.lifecycle
      : (MEMORY_STATUSES.includes(input.status) ? lifecycleOfStatus(input.status) : 'Active'))
  const verification = isCandidateActor ? 'Unverified'
    : (VERIFICATION_STATES.includes(input.verification) ? input.verification
      : (VERIFY_STATES.includes(input.verified) ? verificationOfLegacy(input.verified) : 'Unverified'))
  const approval = isCandidateActor ? 'Pending'
    : (APPROVAL_STATES.includes(input.approval) ? input.approval : 'NotRequired')
  const locked = isCandidateActor ? false : input.locked === true
  const projectId = str(input.projectId)
  const scope = actor === 'user' && input.scope === 'global' ? 'global' : 'project'
  return {
    id: str(input.id) ?? null,
    logicalId: str(input.logicalId) ?? null,
    layer, kind: kindRaw, type: kindRaw,
    scope,
    projectId, sessionId: str(input.sessionId),
    // D3：允许从 source.taskId 派生任务关联，供 source.kind='task' 的任务状态回溯。
    taskId: str(input.taskId) ?? (source.kind === 'task' ? str(source.taskId) : null),
    title, content: content.slice(0, MAX_CONTENT_CHARS), source, actor,
    lifecycle, verification, approval, status: statusOfLifecycle(lifecycle), verified: legacyOfVerification(verification),
    version: Number.isSafeInteger(input.version) && input.version > 0 ? input.version : 1,
    supersedes: str(input.supersedes), supersededBy: str(input.supersededBy),
    locked,
    lockedBy: locked ? (str(input.lockedBy) ?? actor) : null,
    lockedAt: locked ? (int(input.lockedAt) ?? at) : null,
    validAt: int(input.validAt) ?? at,
    invalidAt: int(input.invalidAt) ?? null,
    archivedAt: int(input.archivedAt) ?? null,
    createdAt: at,
    expiredAt: int(input.expiredAt) ?? null,
    updatedAt: int(input.updatedAt) ?? at,
    archiveReason: str(input.archiveReason),
    changeReason: str(input.changeReason),
  }
}

export function validateEntry(e) {
  if (!obj(e)) throw memoryFail('CORRUPT', '记忆条目不是对象')
  if (!str(e.id)) throw memoryFail('CORRUPT', '缺 id')
  if (!MEMORY_LAYERS.includes(e.layer)) throw memoryFail('CORRUPT', `层级无效：${e.layer}`)
  if (!MEMORY_KINDS.includes(e.type)) throw memoryFail('CORRUPT', `类型无效：${e.type}`)
  if (!layerAllowsType(e.layer, e.type)) throw memoryFail('CORRUPT', `层级/类型不匹配：${e.layer}/${e.type}`)
  if (!str(e.content)) throw memoryFail('CORRUPT', '缺 content')
  if (!MEMORY_STATUSES.includes(e.status)) throw memoryFail('CORRUPT', `状态无效：${e.status}`)
  if (!VERIFY_STATES.includes(e.verified)) throw memoryFail('CORRUPT', `验证状态无效：${e.verified}`)
  if (!MEMORY_KINDS.includes(e.kind ?? e.type)) throw memoryFail('CORRUPT', `kind 无效：${e.kind ?? e.type}`)
  for (const field of ['lifecycle', 'verification', 'approval']) {
    const enums = { lifecycle: LIFECYCLE_STATES, verification: VERIFICATION_STATES, approval: APPROVAL_STATES }
    if (e[field] !== undefined && !enums[field].includes(e[field])) throw memoryFail('CORRUPT', `${field} 无效：${e[field]}`)
  }
  for (const k of ['validAt', 'invalidAt', 'archivedAt', 'createdAt', 'expiredAt', 'updatedAt']) {
    if (e[k] !== undefined && e[k] !== null && !Number.isSafeInteger(e[k])) throw memoryFail('CORRUPT', `${k} 必须是整数时间戳`)
  }
  const approvedByUser = e.approval === 'Approved' && e.approvedBy === 'user'
  // SECURITY: authority is a persisted invariant, not just a write-time check.
  // This blocks corrupt/imported rows from becoming user-approved or locked.
  if (e.actor === 'system') {
    if (e.lifecycle === 'Active' || e.verification === 'Verified' || e.approval === 'Approved'
      || e.status === 'active' || e.verified === 'verified') {
      throw memoryFail('CORRUPT', 'system 记忆不得获得用户级批准状态')
    }
    if (e.locked === true || e.lockedBy !== null || e.lockedAt !== null) {
      throw memoryFail('CORRUPT', 'system 记忆不得自带锁定状态')
    }
  }
  if (e.actor === 'model' && !approvedByUser) {
    if (e.lifecycle === 'Active' || e.verification === 'Verified' || e.approval === 'Approved'
      || e.status === 'active' || e.verified === 'verified') {
      throw memoryFail('CORRUPT', '未经用户批准的模型记忆不得为 Active/Verified/Approved')
    }
    if (e.locked === true || e.lockedBy !== null || e.lockedAt !== null) {
      throw memoryFail('CORRUPT', '模型生成的候选不得自带锁定状态')
    }
  }
  if (e.approvedBy !== undefined && e.approvedBy !== null && e.approvedBy !== 'user') {
    throw memoryFail('CORRUPT', `approvedBy 无效：${e.approvedBy}`)
  }
  if (e.approval === 'Approved' && e.approvedBy !== 'user') {
    throw memoryFail('CORRUPT', '只有用户批准记录可以标记 Approved')
  }
  if (e.scope !== undefined && !['project', 'global'].includes(e.scope)) {
    throw memoryFail('CORRUPT', `scope 无效：${e.scope}`)
  }
  if (e.scope === 'global') {
    if (e.layer !== 'M4') throw memoryFail('CORRUPT', '只有 M4 规则可以设为全局范围')
    if (e.projectId !== null && e.projectId !== undefined) throw memoryFail('CORRUPT', '全局规则不得绑定项目')
    if (e.approvedBy !== 'user') throw memoryFail('CORRUPT', '全局规则必须有用户授权')
  }
  if (!ACTORS.includes(e.actor)) throw memoryFail('CORRUPT', `写入主体无效：${e.actor}`)
  if (!Number.isSafeInteger(e.version) || e.version < 1) throw memoryFail('CORRUPT', 'version 非法')
  if (typeof e.locked !== 'boolean') throw memoryFail('CORRUPT', 'locked 必须是布尔值')
  normalizeSource(e.source)
  if ((e.status === 'candidate' || e.status === 'archived') && e.verified === 'verified') {
    throw memoryFail('CORRUPT', `${e.status} 记忆不应带 verified`)
  }
  return true
}

export function dedupeKeyOf(e) {
  const norm = String(e?.content ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
  return [e?.layer ?? '', e?.type ?? '', e?.projectId ?? '', norm].join('|')
}

export function isConflict(a, b) {
  if (!a || !b || a.id === b.id) return false
  if (a.layer !== b.layer || a.type !== b.type) return false
  if ((a.projectId ?? '') !== (b.projectId ?? '')) return false
  if (a.logicalId && b.logicalId && a.logicalId === b.logicalId) return false
  if (['superseded', 'archived', 'invalid'].includes(a.status) || ['superseded', 'archived', 'invalid'].includes(b.status)) return false
  if (a.content.trim() === b.content.trim()) return false
  const ta = new Set(tokenize(`${a.title ?? ''} ${a.content ?? ''}`))
  let shared = 0
  for (const t of tokenize(`${b.title ?? ''} ${b.content ?? ''}`)) {
    if (ta.has(t)) shared += 1
    if (shared >= 2) return true
  }
  return false
}

export function tokenize(text) {
  const s = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const w of s.match(/[a-z0-9_][a-z0-9_-]*/g) ?? []) tokens.add(w)
  const cjk = s.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i < cjk.length; i += 1) {
    tokens.add(cjk[i])
    if (i + 1 < cjk.length) tokens.add(cjk.slice(i, i + 2))
  }
  return [...tokens]
}

function businessEnd(e) {
  // Archive time is not business invalidation. Only invalidAt ends business validity.
  return Number.isSafeInteger(e.invalidAt) ? e.invalidAt : null
}

/** Business-time validity. Historical superseded entries remain visible for past t. */
export function effectiveAt(entry, t) {
  if (!entry) return false
  if (!Number.isSafeInteger(entry.validAt) || entry.validAt > t) return false
  const end = businessEnd(entry)
  return !(Number.isSafeInteger(end) && t >= end)
}

/** System-time knowledge: what the system knew at t. */
export function knownAt(entry, t) {
  return !!entry && Number.isSafeInteger(entry.createdAt) && entry.createdAt <= t
    && !(Number.isSafeInteger(entry.expiredAt) && entry.expiredAt <= t)
}

/** Current view: active + business-valid only. */
export function currentView(entries, now = Date.now()) {
  return (Array.isArray(entries) ? entries : []).filter((e) => e
    && (e.lifecycle ?? lifecycleOfStatus(e.status)) === 'Active'
    && (e.status === 'active')
    && effectiveAt(e, now))
}

export function queryAsOf(entries, t, mode = 'effective') {
  if (!Number.isSafeInteger(t)) return []
  const rows = Array.isArray(entries) ? entries : []
  return mode === 'known'
    ? rows.filter((e) => knownAt(e, t))
    : rows.filter((e) => effectiveAt(e, t))
}

export function queryBitemporal(entries, { t, mode = 'current', now = Date.now() } = {}) {
  const rows = Array.isArray(entries) ? entries : []
  if (mode === 'current') return { ok: true, view: 'current', entries: currentView(rows, now) }
  if (!Number.isSafeInteger(t)) return { ok: false, code: 'INVALID_TIME', entries: [] }
  if (mode === 'known' && rows.length > 0 && !rows.some((e) => Number.isSafeInteger(e.createdAt) && e.createdAt <= t)) {
    return { ok: false, code: 'INSUFFICIENT_HISTORY', entries: [] }
  }
  return { ok: true, view: mode, entries: queryAsOf(rows, t, mode) }
}

export function buildIndex(entries) {
  const inverted = new Map()
  for (const e of entries) {
    const text = `${e.title ?? ''} ${e.content ?? ''} ${e.projectId ?? ''} ${e.type} ${e.layer}`
    for (const t of tokenize(text)) {
      if (!inverted.has(t)) inverted.set(t, new Set())
      inverted.get(t).add(e.id)
    }
  }
  return inverted
}

export function searchEntries(entries, query = {}, trustedIndex = null) {
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50))
  const q = str(query.q)
  const rows = (Array.isArray(entries) ? entries : []).filter((e) => {
    if (!e) return false
    if (query.projectId && e.projectId !== query.projectId) return false
    if (query.sessionId && e.sessionId !== query.sessionId && e.source?.sessionId !== query.sessionId) return false
    if (query.taskId && e.taskId !== query.taskId) return false
    if (query.type && e.type !== query.type) return false
    if (query.status && e.status !== query.status) return false
    if (query.layer && e.layer !== query.layer) return false
    if (Number.isFinite(query.from) && e.updatedAt < query.from) return false
    if (Number.isFinite(query.to) && e.updatedAt > query.to) return false
    return true
  })
  // RATIONALE：权限与过滤先做完，再交给检索打分；索引不会跨授权共享。
  if (trustedIndex && trustedIndex.entryCount === rows.length
    && trustedIndex.entries.every((entry, i) => entry.id === rows[i]?.id)) {
    // 仅信任调用方单独传入的内部索引；查询参数里的 index 一律忽略，避免跨权限索引注入。
    return searchWithIndex(trustedIndex, { ...query, q: q ?? '', limit })
  }
  return searchBm25(rows, { ...query, q: q ?? '', limit })
}

/** v0.1.1 原算法，保留用于 A/B 对照与可解释回退。 */
export function searchEntriesLegacy(entries, query = {}) {
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50))
  const q = str(query.q)
  const tokens = q ? tokenize(q) : []
  // 原门槛只数"命中 token 数 ≥ min(2, tokens.length)"，
  // 中文长查询靠单字（的/是/理/制）就能凑够 2 个，导致完全无关的条目被召回。
  // 改为区分度门槛：必须有中文 bigram / 长度≥3 的 ASCII 词命中，
  // 或命中查询里的标识符字面量；否则要求覆盖率 ≥ minCoverage（默认 0.2）。
  const strong = new Set(tokens.filter((t) => (/[\u4e00-\u9fff]/.test(t) ? [...t].length >= 2 : t.length >= 3)))
  const literals = q ? (q.match(/[A-Za-z][A-Za-z0-9_.\-:/\\]{2,}/g) ?? []).map((s) => s.toLowerCase()) : []
  const minCoverage = Number.isFinite(query.minCoverage) ? query.minCoverage : 0.2
  const scored = []
  for (const e of entries) {
    if (query.projectId && e.projectId !== query.projectId) continue
    if (query.sessionId && e.sessionId !== query.sessionId && e.source?.sessionId !== query.sessionId) continue
    if (query.taskId && e.taskId !== query.taskId) continue
    if (query.type && e.type !== query.type) continue
    if (query.status && e.status !== query.status) continue
    if (query.layer && e.layer !== query.layer) continue
    if (Number.isFinite(query.from) && e.updatedAt < query.from) continue
    if (Number.isFinite(query.to) && e.updatedAt > query.to) continue
    let score = 0
    let coverage = 1
    let exactMatch = false
    if (tokens.length > 0) {
      const text = `${e.title ?? ''} ${e.content ?? ''}`.toLowerCase()
      let matched = 0
      let strongMatched = 0
      for (const t of tokens) {
        if (!text.includes(t)) continue
        matched += 1
        if (strong.has(t)) strongMatched += 1
      }
      for (const lit of literals) { if (text.includes(lit)) { exactMatch = true; break } }
      coverage = matched / tokens.length
      if (!exactMatch && strongMatched === 0 && coverage < minCoverage) continue
      score = matched
    } else score = 1
    if (e.status === 'active') score += 2
    if (e.verified === 'verified') score += 2
    if (e.locked) score += 1
    scored.push({ entry: e, score, coverage: Number(coverage.toFixed(3)), exactMatch })
  }
  scored.sort((a, b) => (b.score - a.score) || (b.entry.updatedAt - a.entry.updatedAt))
  return scored.slice(0, limit).map((x) => ({
    ...x.entry, score: x.score, coverage: x.coverage, exactMatch: x.exactMatch, engine: 'lexical-v1',
  }))
}
