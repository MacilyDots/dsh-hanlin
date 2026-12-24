// AMC-1/2：稳定记忆快照 + 任务相关召回。零模型调用；默认关闭。
import { createHash } from 'node:crypto'
import { appendFileSync, statSync } from 'node:fs'
import { currentView, effectiveAt, isConflict } from './memory-model.mjs'
import { searchEntries } from './memory-model.mjs'
import { buildSearchIndex } from './retrieval.mjs'
import { estimateTokens, neutralizeInstructionLike } from './context-compiler.mjs'
import { revisionOf } from './bridge.mjs'
import { contentHash } from './rules.mjs'
import { isSensitiveEntry, isSensitiveText } from './sensitive-text.mjs'
import { compileProjectBrief, verifyProjectBrief } from './project-brief.mjs'
import { extractStructuredSummary } from './summary-text.mjs'

export { isSensitiveText }

export const AMC_VERSION = 'amc-1.0.0'
export const AMC_POLICY_VERSION = 'amc-policy-1'
export const AMC_BUDGETS = Object.freeze({ p0: 512, p1: 1000, total: 1512, cumulative: 4096 })
// Dreaming-lite WP1：主题目录是独立小预算，并且仍受 totalBudget 约束（防膨胀）。
export const AMC_TOPIC_INDEX_BUDGET = 160
export const AMC_TOPIC_INDEX_GUIDANCE = 'M4 律令为硬性约束，必须遵守；M1/M2/M3 为静默背景参考，仅在与当前问题直接相关时自然使用，不要生硬复述或强行提及。'
// D5：AMC 自动召回的最小查询覆盖率。独立于 minScore，挡住"命中两个常用字"的无关条目。
// 整改：0.3 → 0.2。校准集（17 查询）与冻结验证集（10 查询）双向对比显示
// 0.2 的 precision/recall 都不低于 0.3（校准 0.833/0.882 vs 0.824/0.824；冻结 0.667/1.0 vs 0.643/0.9），
// 且无关查询在 bm25 区分度门槛下已归零。精确字面量命中另行豁免本门槛。
export const AMC_RECALL_MIN_COVERAGE = 0.2
export const AMC_RECALL_MIN_QUERY_LEN = 6

const sha = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex')
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)

function stableStringify(value, seen = new WeakSet()) {
  if (value === null) return 'null'
  const t = typeof value
  if (t === 'string') return JSON.stringify(value)
  if (t === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (t === 'boolean') return value ? 'true' : 'false'
  if (t === 'undefined') return 'null'
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error('cyclic')
    seen.add(value)
    const out = `[${value.map((v) => stableStringify(v, seen)).join(',')}]`
    seen.delete(value)
    return out
  }
  if (t === 'object') {
    if (seen.has(value)) throw new Error('cyclic')
    seen.add(value)
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
    const out = `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k], seen)}`).join(',')}}`
    seen.delete(value)
    return out
  }
  return 'null'
}

export function visibleTo(entry, ctx) {
  if (!entry || !ctx) return false
  if (entry.scope === 'global') return ctx.global === true
  return !!entry.projectId && Array.isArray(ctx.visibleProjects) && ctx.visibleProjects.includes(entry.projectId)
}

// 高置信度凭据形态检测已抽到 ./sensitive-text.mjs，供 project-brief 复用；
// 这里保留 re-export，外部调用 isSensitiveText 的行为不变。

// AMC 当前注入同时考虑已知区间的明确终点。业务历史沿用 effectiveAt。
function systemExpired(entry, now) {
  return Number.isSafeInteger(entry.createdAt) && entry.createdAt >= 0 && entry.validAt >= 0
    && Number.isSafeInteger(entry.expiredAt) && entry.expiredAt >= Math.max(entry.createdAt, entry.validAt)
    && entry.expiredAt <= now
    && entry.invalidAt == null && entry.archivedAt == null && entry.supersededBy == null
}

export function eligible(entry, ctx, now = Date.now()) {
  if (!entry) return false
  if (['credential', 'secret', 'token'].includes(entry.source?.kind)) return false
  if (entry.status !== 'active' || entry.lifecycle !== 'Active') return false
  if (!Number.isSafeInteger(entry.validAt) || !effectiveAt(entry, now)) return false
  if (systemExpired(entry, now)) return false
  if (!visibleTo(entry, ctx)) return false
  const verified = entry.verification
    ? entry.verification === 'Verified'
    : (entry.verified === 'verified' || entry.approvedBy === 'user')
  return verified
}

export function memoryRevisionOf(entries) {
  const rows = (entries ?? []).filter((e) => e && e.id).map((e) => [e.id, revisionOf(e), contentHash(e)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return sha(JSON.stringify(rows))
}

export function permissionRevisionOf(ctx) {
  return sha(JSON.stringify({
    visibleProjects: [...(ctx?.visibleProjects ?? [])].sort(),
    global: ctx?.global === true,
    projectId: ctx?.projectId ?? null,
  }))
}

export function queryHashOf(text) { return sha(String(text ?? '')) }

// 宿主每回合把整批注入写进同一条 user message，
// 顺序是 AGENTS.md → 工作区 AGENTS.md → runtime-context(含 AMC) → skill-catalog → time-context。
// 前四段包在 <system-reminder> 里，time-context 是裸露的尾巴。
// 一条 15178 字符的消息里，用户真正打的字只有开头 16 个字符。
// 这些注入词（记忆/论文/邮箱/预设/技能）会把检索带偏，必须剥干净再当 query 用。
const AMC_INJECTION_PATTERNS = [
  /<system-reminder>[\s\S]*?<\/system-reminder>/gi,
  /Time sampled while preparing turn[\s\S]*?(?:Elapsed since[^\n]*|$)/gi,
  /\[AMC amc-[\s\S]*?(?=\n\s*\n|$)/g,
  /(?:上下文注入|已注入上下文|取代先前的快照|Instructions from:)/g,
  /^(?:working-directory|sandbox|approval|subagent|harness|app):[a-z-]*$/gim,
  /^(?:Current working directory|Current DSH file policy|Approval prompts are enabled|You are the root agent|To message other agents|Use list_agents|Current DeepSeek Harness|Current DSH Web GUI)[^\n]*/gim,
  /^The following (?:workspace )?instructions may be relevant[^\n]*/gim,
  /^or direct user instructions\./gim,
]

export function stripHostInjection(text) {
  let t = String(text ?? '')
  for (const re of AMC_INJECTION_PATTERNS) t = t.replace(re, ' ')
  return t.replace(/\s+/g, ' ').trim()
}

export function extractUserQueryFromMessage(message) {
  if (message?.role !== 'user') return ''
  const content = message.content
  const raw = (Array.isArray(content)
    ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n')
    : String(content ?? '')).trim()
  if (!raw) return ''
  // 剥掉宿主注入后，只剩用户真正打的字。剥完为空说明这条整条都是注入
  // （例如 time-context 被单独追加成一条 user message），返回空串。
  const text = stripHostInjection(raw)
  if (text.length < 2) return ''
  return text.slice(0, 200)
}

export function latestUserText(session) {
  const candidates = []
  if (session && typeof session.deriveMessages === 'function') {
    try { candidates.push(...session.deriveMessages()) } catch {}
  }
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const text = extractUserQueryFromMessage(candidates[i])
    if (text) return text
  }
  return ''
}

function lineFor(entry) {
  // 敏感检测必须针对原始完整 title + content，不能因摘要干净而绕过。
  if (isSensitiveEntry(entry)) return null
  const n = neutralizeInstructionLike(extractStructuredSummary(entry.content ?? ''))
  if (isSensitiveText(n.text)) return null
  const label = entry.layer === 'M4' ? '规则'
    : entry.layer === 'M3' ? '决策'
      : (entry.layer === 'M1' && entry.source?.kind === 'task') ? '任务'
        : '记忆'
  return `[${label} ${entry.id} rev=${revisionOf(entry).slice(0, 8)}] ${n.text}`
}

const LAYER_ORDER = { M4: 0, M3: 1, M2: 2, M1: 3 }

/** 同题冲突的分组键，与 compileStable 的 sameTopic 判定保持一致。 */
const topicKeyOf = (e) => `${e.layer ?? ''}|${e.kind ?? e.type ?? ''}|${e.projectId ?? ''}|${String(e.title ?? '').trim()}`

/**
 * 仅当条目是"用户确认的项目任务状态"时，才允许 M1 进入稳定段。
 * 复用既有 source.kind='task'，不新增 SOURCE_KINDS 枚举。
 * 安全边界：无 sessionId、非会话/子代理来源、已 Verified、approvedBy=user、
 * 有明确 projectId、仍在业务有效期。任务状态只表达进度，不带任何执行权限。
 */
function taskStateScope(entry) {
  if (entry.layer !== 'M1') return false
  if (entry.source?.kind !== 'task') return false
  if (entry.sessionId) return false
  if (['session', 'subagent'].includes(entry.source?.kind)) return false
  if (entry.verification !== 'Verified') return false
  if (entry.approvedBy !== 'user') return false
  if (!entry.projectId) return false
  return true
}

function continuityScope(entry) {
  if (!['M4', 'M3', 'M2', 'M1'].includes(entry.layer)) return false
  // 会话态/子代理正文不得跨会话注入：这类来源本身就是"某次对话的内容"。
  if (['session', 'subagent'].includes(entry.source?.kind)) return false
  // M1 走更严格的 task-state 放行；其余 M1 仍被挡在稳定段之外。
  if (entry.layer === 'M1') return taskStateScope(entry)
  // entry.sessionId 只是写入溯源锚点，不是"会话私有"标记。
  // store.add 会给所有条目打上 sessionId，旧逻辑据此把工具提交并经用户审核的事实
  // 全部挡在稳定段外，导致"模型自动记住的事实跨会话不可见"（闭环断在最后一步）。
  // 现在只按来源类型排除会话态正文；事实/决策/规则是否可信由 eligible 的
  // Verified / approvedBy=user 判定，未经人审的内容仍然不会进稳定段。
  return true
}
export function continuityEligible(entry, ctx, now) {
  return continuityScope(entry) && eligible(entry, ctx, now)
}

function compileStable(entries, ctx, now, budget, prechecked = false) {
  const rows = entries
    .filter((e) => (prechecked ? continuityScope(e) : continuityEligible(e, ctx, now)))
    .sort((a, b) => (LAYER_ORDER[a.layer] ?? 9) - (LAYER_ORDER[b.layer] ?? 9) || (a.id < b.id ? -1 : 1))
  // 同层同类型同项目的冲突事实不得同时作为可信事实注入。
  // 冲突组只保留 updatedAt 最新的一条，并在行首标注 [冲突未决×N]；
  // supersede 链（同 logicalId）不算冲突，由 sameTopic 内部排除。
  // 不用 isConflict：它基于含中文单字的 tokenize，同项目中文条目共享 2 个汉字就会被判冲突，
  // 实测会误伤大量无关条目。这里收紧为"同题冲突"——标题、层级、类型、项目全部相同且正文不同。
  const sameTopic = (a, b) => a.layer === b.layer
    && (a.kind ?? a.type) === (b.kind ?? b.type)
    && (a.projectId ?? null) === (b.projectId ?? null)
    && String(a.title ?? '').trim() === String(b.title ?? '').trim()
    && String(a.content ?? '').trim() !== String(b.content ?? '').trim()
  const conflicts = new Map()
  const kept = []
  const dropped = new Set()
  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i]
    if (dropped.has(a.id)) continue
    const group = [a]
    for (let j = i + 1; j < rows.length; j += 1) {
      const b = rows[j]
      if (dropped.has(b.id)) continue
      if (sameTopic(a, b)) { group.push(b); dropped.add(b.id) }
    }
    if (group.length > 1) {
      group.sort((x, y) => (y.updatedAt ?? 0) - (x.updatedAt ?? 0))
      conflicts.set(group[0].id, group.length)
    }
    kept.push(group[0])
  }
  const lines = []
  const included = []
  let tokens = 0
  for (const e of kept) {
    const base = lineFor(e)
    if (!base) continue
    const n = conflicts.get(e.id)
    const line = n ? `[冲突未决×${n}] ${base}` : base
    const t = estimateTokens(line)
    // 单条就超过整个预算时跳过它，不要 break。
    // 否则一条 2000 字记忆会把后面所有短事实一起饿死（实测 8 条全丢）。
    if (tokens + t > budget) {
      if (t > budget) continue
      break
    }
    lines.push(line)
    included.push(e)
    tokens += t
  }
  return {
    lines, tokens, ids: included.map((e) => e.id),
    hits: included.map((e) => ({ id: e.id, revision: revisionOf(e), contentHash: contentHash(e) })),
    conflicts: [...conflicts.keys()],
    // 整改：把已注入条目的主题键交给召回段，避免同题冲突的另一条从召回段漏进来。
    topicKeys: included.map(topicKeyOf),
  }
}

function compileRecall(entries, ctx, query, now, { minScore = 2, minCoverage = AMC_RECALL_MIN_COVERAGE, maxItems = 5, budget = AMC_BUDGETS.p1, prechecked = false, searchIndex = null, excludeTopics = null, excludeIds = null } = {}) {
  const q = str(query)
  if (!q) return { lines: [], tokens: 0, hits: [], reason: 'NO_QUERY' }
  if (q.length < AMC_RECALL_MIN_QUERY_LEN && !/[A-Za-z0-9_./:-]{4,}/.test(q)) {
    return { lines: [], tokens: 0, hits: [], reason: 'QUERY_TOO_SHORT' }
  }
  const rows = searchEntries(prechecked ? entries : currentView(entries), { q, limit: Math.max(20, maxItems * 4) }, searchIndex)
    .filter((e) => {
      if (!(prechecked || eligible(e, ctx, now))) return false
      // 稳定段已注入的主题（含同题冲突组）不得再从召回段漏进来。
      if (excludeTopics && excludeTopics.has(topicKeyOf(e))) return false
      // 稳定段（含项目简报）已注入的条目 id 不得再从召回段重复注入。
      if (excludeIds && excludeIds.has(e.id)) return false
      if (Number(e.score ?? 0) < minScore) return false
      // D5：相关度门槛之外再加覆盖率门槛，挡住"命中两个常用字"的无关条目。
      // 精确字面量命中（路径/错误码/标识符）必须豁免覆盖率门槛。
      // LOCK_HELD 这类查询只贡献一个词项，coverage 天然 <0.3，旧逻辑把最该命中的条目挡掉。
      if (!e.exactMatch && Number.isFinite(e.coverage) && e.coverage < minCoverage) return false
      return true
    })
    .slice(0, maxItems)
  const lines = []
  const included = []
  let tokens = 0
  for (const e of rows) {
    const line = lineFor(e)
    if (!line) continue
    const t = estimateTokens(line)
    if (tokens + t > budget) break
    lines.push(line)
    included.push(e)
    tokens += t
  }
  return {
    lines, tokens,
    hits: included.map((e) => ({ id: e.id, revision: revisionOf(e), contentHash: contentHash(e) })),
    reason: lines.length ? 'OK' : 'NO_RELEVANT_HIT',
  }
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

/**
 * 极简「当前项目档案目录」：只列当前项目 eligible 条目的 [层级 条目ID 标题或前20字摘要]，
 * 不塞正文、不塞聊天记录；排除已在 P0/P1 注入的 id/topicKey；段头与条目受目录预算约束。
 * 引导语由调用方单独计入固定开销，不占用本目录预算。
 */
function compileTopicIndex(entries, ctx, now, { budget = AMC_TOPIC_INDEX_BUDGET, excludeIds = new Set(), excludeTopics = null } = {}) {
  const projectId = ctx?.projectId ?? null
  const empty = { lines: [], tokens: 0, hits: [], count: 0 }
  if (!projectId || !(budget > 0)) return empty
  const rows = entries
    .filter((e) => e && e.projectId === projectId && e.scope !== 'global' && e.layer !== 'M0'
      && eligible(e, ctx, now) && !excludeIds.has(e.id)
      && !(excludeTopics && excludeTopics.has(topicKeyOf(e))))
    .sort((a, b) => (LAYER_ORDER[a.layer] ?? 9) - (LAYER_ORDER[b.layer] ?? 9) || (a.id < b.id ? -1 : 1))
  const lines = []
  const hits = []
  let tokens = 0
  const accept = (line) => {
    const t = estimateTokens(line)
    if (tokens + t > budget) return false
    lines.push(line)
    tokens += t
    return true
  }
  const header = '[AMC 项目档案目录 v1（仅作路标；按需调用 hanlin_memory_search / hanlin_evidence 查原文）]'
  if (!accept(header)) return empty
  for (const e of rows) {
    if (isSensitiveEntry(e)) continue
    const rawTitle = String(e.title ?? '').trim() || String(extractStructuredSummary(e.content) ?? '').trim()
    if (!rawTitle) continue
    const short = Array.from(oneLine(rawTitle)).slice(0, 20).join('')
    if (!short) continue
    const clean = neutralizeInstructionLike(short).text
    const line = `[${e.layer} ${e.id} ${clean}]`
    if (isSensitiveText(line)) continue
    const t = estimateTokens(line)
    if (tokens + t > budget) break
    lines.push(line)
    tokens += t
    hits.push({ id: e.id, revision: revisionOf(e), contentHash: contentHash(e) })
  }
  if (!hits.length) return empty
  return { lines, tokens, hits, count: hits.length }
}

/**
 * 项目现行简报注入：先验证未 STALE，再按 P0 预算截断，逐行 neutralizeInstructionLike；
 * 预算内放不下任何锚定陈述时返回 null，由调用方无缝回退 compileStable()。
 */
function compileBriefStable(brief, entries, ctx, now, budget) {
  const verified = verifyProjectBrief(brief, entries, { now, projectId: ctx?.projectId ?? null, ctx })
  if (!verified.ok || !Array.isArray(brief?.sources) || brief.sources.length === 0) return null
  const lines = []
  const includedIds = new Set()
  let pending = []
  let pendingTokens = 0
  let tokens = 0
  for (const raw of String(brief.text ?? '').split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (/^#{1,6}\s/.test(trimmed)) {
      const heading = neutralizeInstructionLike(raw.trimEnd()).text
      pending.push(heading)
      pendingTokens += estimateTokens(heading)
      continue
    }
    const safe = neutralizeInstructionLike(raw.trimEnd()).text
    if (isSensitiveText(safe)) continue
    const t = estimateTokens(safe)
    if (tokens + pendingTokens + t > budget) break
    for (const heading of pending) lines.push(heading)
    tokens += pendingTokens
    pending = []
    pendingTokens = 0
    lines.push(safe)
    tokens += t
    for (const m of safe.matchAll(/\[([^\[\]\s@]+)@([0-9a-f]{8})\]/g)) includedIds.add(m[1])
  }
  if (!includedIds.size) return null
  const byId = new Map((Array.isArray(entries) ? entries : []).filter((e) => e && e.id).map((e) => [e.id, e]))
  const hits = brief.sources.filter((s) => includedIds.has(s.id))
    .map((s) => ({ id: s.id, revision: s.revision, contentHash: s.contentHash }))
  // 已注入条目的主题键必须交给召回段/目录段做同题屏蔽（与 compileStable 的 topicKeys 一致）。
  const topicKeys = []
  const topicKeySet = new Set()
  for (const id of includedIds) {
    const e = byId.get(id)
    if (!e) continue
    const key = topicKeyOf(e)
    if (!topicKeySet.has(key)) { topicKeySet.add(key); topicKeys.push(key) }
  }
  // 冲突组里被压下的较旧条目（sources 内与已注入条目同主题键但未注入的条目）显式屏蔽。
  const suppressedIds = []
  for (const source of brief.sources) {
    if (includedIds.has(source.id)) continue
    const e = byId.get(source.id)
    if (e && topicKeySet.has(topicKeyOf(e))) suppressedIds.push(source.id)
  }
  return {
    lines, tokens, ids: [...includedIds], suppressedIds, hits, topicKeys,
    mode: 'project-brief', briefHash: brief.briefHash,
  }
}

/**
 * 纯构建：稳定 P0 + 任务 P1，带内容指纹；相同输入得到相同文本。
 * 头不含 at= 时间戳，使用 memoryRevision / policy / snapshot 指纹。
 */
export function buildAmcSnapshot({ entries, ctx, query, now = Date.now(), stableBudget = AMC_BUDGETS.p0, recallBudget = AMC_BUDGETS.p1, totalBudget = AMC_BUDGETS.total, minScore = 2, maxItems = 5, prefiltered = null, searchIndex = null, topicIndex = null, projectBrief = null } = {}) {
  const allEntries = Array.isArray(entries) ? entries : []
  const relevant = prefiltered ?? allEntries.filter((e) => eligible(e, ctx, now))
  const memoryRevision = memoryRevisionOf(relevant)
  const permissionRevision = permissionRevisionOf(ctx)
  let stable = compileStable(relevant, ctx, now, stableBudget, true)
  let briefStatus = { enabled: projectBrief?.enabled === true, applied: false, code: null, briefHash: null }
  if (projectBrief?.enabled === true) {
    const brief = projectBrief.brief ?? null
    const verified = brief
      ? verifyProjectBrief(brief, allEntries, { now, projectId: ctx?.projectId ?? null, ctx })
      : { ok: false, code: 'MISSING', reasons: ['BRIEF_MISSING'] }
    if (verified.ok && Array.isArray(brief.sources) && brief.sources.length > 0) {
      // 全局 M4 律令沿用原 compileStable 规则且优先级最高（ctx.global 可见时已在 relevant 中）；
      // 先保留全局 M4，剩余 P0 预算再给当前项目简报，避免 projectBrief 吞掉全局规则。
      const globalRuleRows = allEntries.filter((e) => e && e.scope === 'global' && e.layer === 'M4'
        && eligible(e, ctx, now))
      const globalStable = globalRuleRows.length
        ? compileStable(globalRuleRows, ctx, now, stableBudget, true)
        : { lines: [], tokens: 0, ids: [], hits: [], conflicts: [], topicKeys: [] }
      const remainingBudget = Math.max(0, stableBudget - globalStable.tokens)
      const briefStable = compileBriefStable(brief, allEntries, ctx, now, remainingBudget)
      if (briefStable) {
        const globalIds = new Set(globalStable.ids)
        const globalHitIds = new Set((globalStable.hits ?? []).map((h) => h.id))
        stable = {
          lines: [...(globalStable.lines ?? []), ...briefStable.lines],
          tokens: (globalStable.tokens ?? 0) + briefStable.tokens,
          ids: [...(globalStable.ids ?? []), ...briefStable.ids.filter((id) => !globalIds.has(id))],
          suppressedIds: [
            ...new Set([...(globalStable.suppressedIds ?? []), ...(briefStable.suppressedIds ?? [])]),
          ],
          hits: [
            ...(globalStable.hits ?? []),
            ...briefStable.hits.filter((h) => !globalHitIds.has(h.id)),
          ],
          topicKeys: [...new Set([...(globalStable.topicKeys ?? []), ...(briefStable.topicKeys ?? [])])],
          mode: (globalStable.lines?.length ?? 0) > 0 ? 'project-brief+global-m4' : 'project-brief',
          briefHash: brief.briefHash,
        }
        briefStatus = {
          enabled: true, applied: true, code: 'VALID', briefHash: brief.briefHash,
          globalRules: globalStable.lines?.length ?? 0,
        }
      } else {
        briefStatus = { enabled: true, applied: false, code: 'BRIEF_EMPTY_AFTER_BUDGET', briefHash: brief.briefHash }
      }
    } else {
      briefStatus = {
        enabled: true, applied: false, code: verified.code ?? 'STALE', reasons: verified.reasons ?? [],
        briefHash: brief?.briefHash ?? null,
      }
    }
  }
  const recall = compileRecall(relevant, ctx, query, now, {
    minScore, maxItems, budget: recallBudget, prechecked: true, searchIndex,
    // 稳定段已注入的主题（含冲突组）不再从召回段重复/矛盾注入。
    excludeTopics: new Set(stable.topicKeys ?? []),
    excludeIds: new Set([...(stable.ids ?? []), ...(stable.suppressedIds ?? [])]),
  })
  let stableLines = stable.lines
  let recallLines = recall.lines
  // total budget：优先稳定 P0；P1 超出时截断/丢弃，不凑 Top-K。
  const header = `[AMC ${AMC_VERSION} policy=${AMC_POLICY_VERSION} memory=${memoryRevision.slice(0, 16)} permission=${permissionRevision.slice(0, 16)}]`
  const stableHeader = `[AMC 稳定记忆 v1 revision=${memoryRevision.slice(0, 16)}]`
  const recallHeader = `[AMC 任务记忆 v1 hits=${recall.hits.length} reason=${recall.reason}]`
  let text = [header, stableLines.length ? `${stableHeader}\n${stableLines.join('\n')}` : '',
    recallLines.length ? `${recallHeader}\n${recallLines.join('\n')}` : ''].filter(Boolean).join('\n')
  if (!stableLines.length && !recallLines.length) text = ''
  if (estimateTokens(text) > totalBudget) {
    recallLines = []
    text = [header, stableLines.length ? `${stableHeader}\n${stableLines.join('\n')}` : ''].filter(Boolean).join('\n')
    if (!stableLines.length) text = ''
  }
  // Dreaming-lite WP1：引导语与目录都追加在快照尾部（不改动 header/稳定段/召回段前缀，保护 KV Cache）。
  // FIX：引导语是固定开销，不占 topicIndex.budget 的 160 目录配额；二者共同受 totalBudget 约束。
  const baseMemoryPresent = stableLines.length > 0 || recallLines.length > 0
  let topic = {
    enabled: topicIndex?.enabled === true, applied: false,
    guidanceApplied: false, guidanceTokens: 0,
    directoryApplied: false, directoryTokens: 0,
    tokens: 0, count: 0, budget: null, ids: [], hits: [], lines: [],
  }
  if (topicIndex?.enabled === true && ctx?.projectId) {
    const requested = Number.isFinite(Number(topicIndex.budget))
      ? Math.max(0, Math.floor(Number(topicIndex.budget)))
      : AMC_TOPIC_INDEX_BUDGET
    const baseTokens = text ? estimateTokens(text) : estimateTokens(header)
    const remainingTotal = Math.max(0, totalBudget - baseTokens)
    const guidanceLine = `[AMC 引导] ${AMC_TOPIC_INDEX_GUIDANCE}`
    const guidanceTokens = estimateTokens(guidanceLine)
    const directoryBudget = Math.min(requested, Math.max(0, remainingTotal - guidanceTokens))
    const excludedIds = new Set([
      ...(stable.ids ?? []), ...(stable.suppressedIds ?? []), ...recall.hits.map((h) => h.id),
    ])
    const excludedTopics = new Set(stable.topicKeys ?? [])
    const compiled = compileTopicIndex(relevant, ctx, now, {
      budget: directoryBudget, excludeIds: excludedIds, excludeTopics: excludedTopics,
    })
    // 引导语与目录条目解耦：项目已有 P0/P1 记忆但无额外可列条目时，引导语仍可单独生效。
    if (baseMemoryPresent || compiled.lines.length > 0) {
      const appended = []
      let tokens = 0
      let guidanceApplied = false
      let directoryApplied = false
      if (guidanceTokens <= remainingTotal) {
        appended.push(guidanceLine)
        tokens += guidanceTokens
        guidanceApplied = true
        if (compiled.lines.length && compiled.tokens <= remainingTotal - guidanceTokens) {
          appended.push(...compiled.lines)
          tokens += compiled.tokens
          directoryApplied = true
        }
      }
      if (appended.length) {
        const candidate = text ? `${text}\n${appended.join('\n')}` : `${header}\n${appended.join('\n')}`
        if (estimateTokens(candidate) <= totalBudget) {
          text = candidate
          topic = {
            enabled: true, applied: true,
            guidanceApplied, guidanceTokens: guidanceApplied ? guidanceTokens : 0,
            directoryApplied, directoryTokens: directoryApplied ? compiled.tokens : 0,
            tokens, count: directoryApplied ? compiled.count : 0, budget: requested,
            ids: directoryApplied ? compiled.hits.map((h) => h.id) : [],
            hits: directoryApplied ? compiled.hits : [],
            lines: appended,
          }
        }
      }
    }
  }
  const fingerprint = sha(text)
  return {
    text, fingerprint, memoryRevision, permissionRevision,
    stable: {
      tokens: stable.tokens, count: stableLines.length, ids: stable.ids, hits: stable.hits,
      topicKeys: stable.topicKeys ?? [], suppressedIds: stable.suppressedIds ?? [],
      mode: stable.mode ?? 'stable-list', ...(stable.briefHash ? { briefHash: stable.briefHash } : {}),
    },
    recall: { tokens: recall.tokens, count: recallLines.length, hits: recall.hits, reason: recall.reason },
    topicIndex: topic,
    projectBrief: briefStatus,
    tokens: estimateTokens(text),
    cacheKey: [memoryRevision, permissionRevision, AMC_POLICY_VERSION, queryHashOf(query)].join('|'),
  }
}

// 进程内跨 reload 的保守预算账本；clear 不清账，防止清缓存绕过累计预算。
const AMC_BUDGET_LEDGERS = new Map()
const AMC_STORE_LEDGER_KEYS = new WeakMap()
let amcStoreLedgerSeq = 0
function ledgerKeyFor(store, explicit) {
  if (explicit) return String(explicit)
  if (!AMC_STORE_LEDGER_KEYS.has(store)) {
    amcStoreLedgerSeq += 1
    AMC_STORE_LEDGER_KEYS.set(store, `store-${amcStoreLedgerSeq}`)
  }
  return AMC_STORE_LEDGER_KEYS.get(store)
}
function ledgerFor(key) {
  const k = String(key || 'default')
  if (!AMC_BUDGET_LEDGERS.has(k)) AMC_BUDGET_LEDGERS.set(k, { sessions: new Map() })
  return AMC_BUDGET_LEDGERS.get(k)
}
function sessionLedger(ledger, sessionId) {
  if (!ledger.sessions.has(sessionId)) ledger.sessions.set(sessionId, { fingerprints: new Set(), tokens: 0 })
  return ledger.sessions.get(sessionId)
}

/** 状态化控制器：三层缓存、累计预算、统一授权。Provider 必须是同步的。 */
export function createAmcController({ store, config = {}, now = Date.now, authorize = null } = {}) {
  if (!store || typeof store.all !== 'function') throw new Error('AMC 需要 memory store')
  const retrievalCache = new Map()
  const hitCache = new Map()
  const textCache = new Map()
  let searchIndexCache = { revision: null, index: null }
  const revoked = new Set()
  const pendingQueries = new Map()
  let vpeRecall = null
  const compactionCounts = new Map()
  const ledger = ledgerFor(ledgerKeyFor(store, config.ledgerKey))

  function observeUserMessage(sessionId, message) {
    if (typeof sessionId !== 'string' || !sessionId) return { ok: false }
    const text = extractUserQueryFromMessage(message)
    if (!text) return { ok: false }
    if (pendingQueries.has(sessionId)) pendingQueries.delete(sessionId)
    pendingQueries.set(sessionId, text)
    if (pendingQueries.size > 200) {
      const oldest = pendingQueries.keys().next().value
      if (oldest !== undefined) pendingQueries.delete(oldest)
    }
    return { ok: true, query: text }
  }
  const stats = {
    assemblies: 0, cacheHits: 0, cacheMisses: 0, budgetBlocked: 0, revokedBlocks: 0,
    authDenied: 0, authError: 0, budgetReused: 0, cacheCleared: 0, compactions: 0,
    budgetMode: 'conservative-reservation', hostReceipt: 'UNVERIFIED',
    budgetAccounting: 'reserved-not-billed',
  }

  function isAllowed(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) { stats.authDenied += 1; return false }
    if (revoked.has(sessionId)) { stats.revokedBlocks += 1; return false }
    if (typeof authorize !== 'function') { stats.authError += 1; return false }
    try {
      if (authorize(sessionId) === true) return true
    } catch {
      stats.authError += 1
      return false
    }
    stats.authDenied += 1
    return false
  }

  const contextOf = (assembleCtx, session) => {
    const header = session?.header ?? {}
    const cwd = header.cwd ?? null
    const resolved = typeof config.projectIdFor === 'function' && cwd ? config.projectIdFor(cwd) : null
    const project = config.projectId ?? (resolved?.ok ? resolved.projectId : (cwd ? `cwd:${cwd}` : null))
    // 诊断（实机）：离线用真实消息结构跑能命中，运行时却拿不到 query。
    // 说明宿主传给 systemPrompt.context 的 assembleCtx 形状与假设不一致。
    // 这里记录一次形状，供 render 在 debugQuery 打开时输出。
    const shape = {
      ctxKeys: Object.keys(assembleCtx ?? {}).sort(),
      hasAgent: !!assembleCtx?.agent,
      agentKeys: Object.keys(assembleCtx?.agent ?? {}).sort(),
      sessionFrom: assembleCtx?.agent?.session ? 'agent.session' : (assembleCtx?.session ? 'session' : 'none'),
      sessionKeys: session ? Object.keys(session).sort().slice(0, 12) : [],
      hasDerive: typeof session?.deriveMessages === 'function',
      deriveLen: typeof session?.deriveMessages === 'function' ? (() => { try { return session.deriveMessages().length } catch { return -1 } })() : -1,
    }
    return {
      sessionId: session?.id ?? null,
      session,
      agent: assembleCtx?.agent ?? null,
      projectId: project,
      visibleProjects: project ? [project] : [],
      global: assembleCtx?.global === true,
      shape,
    }
  }

  function appendVpeSection(snapshot, extras, budget) {
    if (!Array.isArray(extras) || extras.length === 0 || budget <= 0) return snapshot
    const lines = []
    const seen = new Set()
    let tokens = 0
    for (const x of extras) {
      const text = neutralizeInstructionLike(String(x.content ?? '')).text
      if (isSensitiveText(text)) continue
      if (snapshot.text.includes(text)) continue
      const line = `[经验 ${x.id} grade=${x.grade ?? 'G3-A'} rev=${String(x.revision ?? '').slice(0, 8)}] ${text}`
      const fp = sha(line)
      if (seen.has(fp)) continue
      seen.add(fp)
      const t = estimateTokens(line)
      // 单条超预算时跳过，避免经验段被一条长经验整段吃掉。
      if (tokens + t > budget) {
        if (t > budget) continue
        break
      }
      lines.push(line)
      tokens += t
    }
    if (!lines.length) return snapshot
    const header = `[AMC 程序性经验 v1 count=${lines.length}]`
    const nextText = `${snapshot.text}\n${header}\n${lines.join('\n')}`
    return {
      ...snapshot,
      text: nextText,
      tokens: estimateTokens(nextText),
      fingerprint: sha(nextText),
      vpe: { count: lines.length, tokens, reason: 'G4_QUALIFIED' },
    }
  }

  function render(assembleCtx) {
    stats.assemblies += 1
    if (config.enabled === false) return ''
    const session = assembleCtx?.agent?.session ?? assembleCtx?.session
    if (!isAllowed(session?.id)) return ''
    const ctx = contextOf(assembleCtx, session)
    const pending = pendingQueries.get(ctx.sessionId) ?? ''
    const query = pending || latestUserText(ctx.session)
    const at = now()
    const entries = store.all()
    const relevant = entries.filter((e) => eligible(e, ctx, at))
    const memoryRevision = memoryRevisionOf(relevant)
    if (searchIndexCache.revision !== memoryRevision) {
      searchIndexCache = { revision: memoryRevision, index: buildSearchIndex(relevant) }
    }
    const permissionRevision = permissionRevisionOf(ctx)
    // FIX：简报解析提前到缓存键之前。显式 brief / loadBrief 的 briefHash（或 none）进入 cache key，
    // 简报更新、缺失或 STALE 时立即失效旧缓存；加载失败仍退化为无简报并由 buildAmcSnapshot 回退。
    // 仅在 projectBrief 开启时追加键段，关闭状态 cache key 与 0.4.8 基线保持一致。
    let resolvedBrief = null
    if (config.projectBrief?.enabled === true) {
      let brief = config.projectBrief.brief ?? null
      if (typeof config.projectBrief.loadBrief === 'function') {
        try { brief = config.projectBrief.loadBrief(ctx.projectId, { entries, ctx, now: at }) ?? null } catch { brief = null }
      } else if (!brief && ctx.projectId) {
        try { brief = compileProjectBrief(entries, { projectId: ctx.projectId, now: at }) } catch { brief = null }
      }
      resolvedBrief = { enabled: true, brief }
    }
    const vpeExtras = typeof vpeRecall === 'function' ? (vpeRecall(query, ctx) ?? []) : []
    const vpeRevision = vpeExtras.length
      ? sha(JSON.stringify(vpeExtras.map((x) => [x.id, x.revision, x.grade, sha(String(x.content ?? ''))].join('|'))))
      : 'none'
    const keyParts = [ctx.sessionId, memoryRevision, permissionRevision, AMC_POLICY_VERSION, queryHashOf(query), vpeRevision]
    if (config.projectBrief?.enabled === true) {
      keyParts.push(`brief:${resolvedBrief?.brief?.briefHash ?? 'none'}`)
    }
    const key = keyParts.join('|')
    const cachedHits = hitCache.get(key)
    const cachedText = textCache.get(key)
    if (cachedHits && cachedText && retrievalCache.has(key)) {
      // 缓存命中仍复核稳定段 + 动态命中集的授权、revision、哈希、业务有效期。
      const stableValid = (cachedText.stable?.hits ?? []).every((h) => {
        const e = entries.find((x) => x.id === h.id)
        return e && revisionOf(e) === h.revision && contentHash(e) === h.contentHash && eligible(e, ctx, at)
      })
      const hitsValid = cachedHits.every((h) => {
        const e = entries.find((x) => x.id === h.id)
        return e && revisionOf(e) === h.revision && contentHash(e) === h.contentHash && eligible(e, ctx, at)
      })
      const topicValid = (cachedText.topicIndex?.hits ?? []).every((h) => {
        const e = entries.find((x) => x.id === h.id)
        return e && revisionOf(e) === h.revision && contentHash(e) === h.contentHash && eligible(e, ctx, at)
      })
      const briefValid = config.projectBrief?.enabled !== true
        || (cachedText.projectBrief?.briefHash ?? null) === (resolvedBrief?.brief?.briefHash ?? null)
      if (stableValid && hitsValid && topicValid && briefValid) {
        if (!isAllowed(ctx.sessionId)) return ''
        stats.cacheHits += 1
        return cachedText.text
      }
      if (!isAllowed(ctx.sessionId)) return ''
      retrievalCache.delete(key)
      hitCache.delete(key)
      textCache.delete(key)
    }
    stats.cacheMisses += 1
    const snapshotOpts = {
      stableBudget: config.stableBudget ?? AMC_BUDGETS.p0,
      recallBudget: config.recallBudget ?? AMC_BUDGETS.p1,
      totalBudget: config.totalBudget ?? AMC_BUDGETS.total,
      minScore: config.minScore ?? 2,
      maxItems: config.maxItems ?? 5,
      topicIndex: config.topicIndex ?? null,
      projectBrief: resolvedBrief,
    }
    let snapshot = buildAmcSnapshot({
      entries, ctx, query, now: at, prefiltered: relevant, searchIndex: searchIndexCache.index, ...snapshotOpts,
    })
    snapshot = appendVpeSection(snapshot, vpeExtras, Math.max(0, (config.totalBudget ?? AMC_BUDGETS.total) - snapshot.tokens))
    const cumulativeBudget = config.cumulativeBudget ?? AMC_BUDGETS.cumulative
    const sl = sessionLedger(ledger, ctx.sessionId)
    let budget = { mode: 'new', generated: true, reserved: 0, charged: 0, actual: null, hostReceipt: 'UNVERIFIED', reason: 'NEW_TEXT' }
    if (sl.fingerprints.has(snapshot.fingerprint)) {
      budget = { mode: 'reused', generated: false, reserved: 0, charged: 0, actual: null, hostReceipt: 'UNVERIFIED', reason: 'SAME_TEXT' }
      stats.budgetReused += 1
    } else if (sl.tokens + snapshot.tokens > cumulativeBudget) {
      snapshot = buildAmcSnapshot({
        entries, ctx, query: '', now: at, prefiltered: relevant, searchIndex: searchIndexCache.index, ...snapshotOpts,
      })
      snapshot = appendVpeSection(snapshot, vpeExtras, Math.max(0, (config.totalBudget ?? AMC_BUDGETS.total) - snapshot.tokens))
      snapshot.recall.reason = 'CUMULATIVE_BUDGET_EXHAUSTED'
      stats.budgetBlocked += 1
      if (sl.fingerprints.has(snapshot.fingerprint)) {
        budget = { mode: 'reused', generated: false, reserved: 0, charged: 0, actual: null, hostReceipt: 'UNVERIFIED', reason: 'STABLE_TEXT_ALREADY_INJECTED' }
        stats.budgetReused += 1
      } else if (sl.tokens + snapshot.tokens > cumulativeBudget) {
        return ''
      } else {
        budget = { mode: 'stable-only', generated: true, reserved: snapshot.tokens, charged: 0, actual: null, hostReceipt: 'UNVERIFIED', reason: 'CUMULATIVE_BUDGET_EXHAUSTED' }
        sl.fingerprints.add(snapshot.fingerprint)
        sl.tokens += snapshot.tokens
      }
    } else {
      budget = { mode: 'new', generated: true, reserved: snapshot.tokens, charged: 0, actual: null, hostReceipt: 'UNVERIFIED', reason: 'NEW_TEXT' }
      sl.fingerprints.add(snapshot.fingerprint)
      sl.tokens += snapshot.tokens
    }
    snapshot.budget = budget
    if (!isAllowed(ctx.sessionId)) return ''
    retrievalCache.set(key, snapshot)
    hitCache.set(key, snapshot.recall.hits)
    textCache.set(key, snapshot)
    if (config.debug === true && typeof config.debugLogPath === 'string' && config.debugLogPath) {
      try {
        // 原实现落盘 queryHead（用户提问原文前 160 字符），
        // 违反「不落盘用户私密原文」。改为只记长度 + 不可逆摘要；
        // 命中敏感疑似内容时连摘要也不记。
        const q = String(query)
        const sensitive = isSensitiveText(q)
        const line = JSON.stringify({
          at: Date.now(),
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
          queryLen: q.length,
          queryHash: sensitive ? null : createHash('sha256').update(q, 'utf8').digest('hex').slice(0, 16),
          querySensitive: sensitive,
          shape: {
            ctxKeys: ctx.shape?.ctxKeys ?? [],
            sessionFrom: ctx.shape?.sessionFrom ?? null,
            hasDerive: ctx.shape?.hasDerive ?? null,
            deriveLen: ctx.shape?.deriveLen ?? null,
          },
          recallReason: snapshot.recall.reason,
          recallHits: snapshot.recall.hits?.length ?? 0,
          stableLines: snapshot.stable?.hits?.length ?? 0,
          totalChars: snapshot.text.length,
        })
        // 文件增长控制：超过 4 MB 就不再追加，避免长期开启 debug 撑爆磁盘。
        const size = (() => { try { return statSync(config.debugLogPath).size } catch { return 0 } })()
        if (size < 4 * 1024 * 1024) appendFileSync(config.debugLogPath, line + '\n', 'utf8')
      } catch {}
    }
    return snapshot.text
  }

  function onCompaction(sessionId, type = 'compaction/end') {
    if (!sessionId) return { ok: false, code: 'NO_SESSION' }
    compactionCounts.set(sessionId, (compactionCounts.get(sessionId) ?? 0) + 1)
    stats.compactions += 1
    // 压缩后不得复用旧快照缓存；下一次装配按当前 store/权限/时间重算。
    for (const map of [retrievalCache, hitCache, textCache]) {
      for (const key of [...map.keys()]) if (key.startsWith(`${sessionId}|`)) map.delete(key)
    }
    return { ok: true, sessionId, type, count: compactionCounts.get(sessionId) }
  }

  const budgetFor = (sessionId) => {
    const v = ledger.sessions.get(sessionId)
    return v ? { tokens: v.tokens, fingerprints: v.fingerprints.size } : { tokens: 0, fingerprints: 0 }
  }

  return {
    render,
    observeUserMessage,
    // 宿主取消任务时会发 agent/inbox/discarded（源码 L200，
    // 由 inbox.splice 在 discardRemoved 时对每条 removed 消息 emit）。
    // 被取消的消息不能再当 query 用，否则会拿用户已经撤回的问题去做召回。
    forgetQuery(sessionId) {
      if (typeof sessionId !== 'string' || !sessionId) return { ok: false }
      pendingQueries.delete(sessionId)
      return { ok: true }
    },
    onCompaction,
    setVpeRecall(fn) { vpeRecall = typeof fn === 'function' ? fn : null; return { ok: true } },
    revoke(sessionId) { if (sessionId) revoked.add(sessionId); return { ok: true } },
    isRevoked(sessionId) { return revoked.has(sessionId) },
    stats() {
      return {
        ...stats,
        cachedKeys: retrievalCache.size,
        cacheSizes: { retrieval: retrievalCache.size, hit: hitCache.size, text: textCache.size },
        compactions: Object.fromEntries(compactionCounts),
        budget: Object.fromEntries([...ledger.sessions].map(([sid, v]) => [sid, { tokens: v.tokens, fingerprints: v.fingerprints.size }])),
      }
    },
    budgetFor,
    clear(sessionId) {
      stats.cacheCleared += 1
      const drop = (map) => {
        for (const key of [...map.keys()]) {
          if (!sessionId || key.startsWith(`${sessionId}|`)) map.delete(key)
        }
      }
      // 只清缓存，不清 ledger：清缓存/重载不能绕过累计注入预算。
      drop(retrievalCache); drop(hitCache); drop(textCache)
      if (!sessionId) pendingQueries.clear()
      else pendingQueries.delete(sessionId)
      return { ok: true, budgetRetained: sessionId ? budgetFor(sessionId) : null }
    },
  }
}
