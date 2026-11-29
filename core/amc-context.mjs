// AMC-1/2：稳定记忆快照 + 任务相关召回。零模型调用；默认关闭。
import { createHash } from 'node:crypto'
import { currentView, effectiveAt } from './memory-model.mjs'
import { searchEntries } from './memory-model.mjs'
import { compileContext, estimateTokens, neutralizeInstructionLike } from './context-compiler.mjs'
import { revisionOf } from './bridge.mjs'
import { contentHash } from './rules.mjs'

export const AMC_VERSION = 'amc-1.0.0'
export const AMC_POLICY_VERSION = 'amc-policy-1'
export const AMC_BUDGETS = Object.freeze({ p0: 512, p1: 1000, total: 1512, cumulative: 4096 })
export const AMC_STABLE_NAME = 'hanlin:amc-stable'
export const AMC_RECALL_NAME = 'hanlin:amc-recall'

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

export function eligible(entry, ctx, now = Date.now()) {
  if (!entry) return false
  if (entry.status !== 'active' || entry.lifecycle !== 'Active') return false
  if (!Number.isSafeInteger(entry.validAt) || !effectiveAt(entry, now)) return false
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

export function latestUserText(session) {
  if (!session || typeof session.deriveMessages !== 'function') return ''
  const messages = session.deriveMessages()
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m?.role !== 'user') continue
    if (m.source?.kind !== 'user') continue
    const text = (m.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim()
    if (text) return text.slice(0, 2000)
  }
  return ''
}

function lineFor(entry) {
  const n = neutralizeInstructionLike(entry.content ?? '')
  return `[记忆 ${entry.id} rev=${revisionOf(entry).slice(0, 8)}] ${n.text}`
}

function compileStable(entries, ctx, now, budget) {
  const rows = entries
    .filter((e) => (e.layer === 'M4' || e.layer === 'M2') && eligible(e, ctx, now))
    .sort((a, b) => (a.layer === 'M4' ? -1 : 1) - (b.layer === 'M4' ? -1 : 1) || (a.id < b.id ? -1 : 1))
  const lines = []
  let tokens = 0
  for (const e of rows) {
    const line = lineFor(e)
    const t = estimateTokens(line)
    if (tokens + t > budget) break
    lines.push(line)
    tokens += t
  }
  return { lines, tokens, ids: rows.slice(0, lines.length).map((e) => e.id) }
}

function compileRecall(entries, ctx, query, now, { minScore = 2, maxItems = 5, budget = AMC_BUDGETS.p1 } = {}) {
  const q = str(query)
  if (!q) return { lines: [], tokens: 0, hits: [], reason: 'NO_QUERY' }
  const rows = searchEntries(currentView(entries), { q, limit: Math.max(20, maxItems * 4) })
    .filter((e) => eligible(e, ctx, now) && Number(e.score ?? 0) >= minScore)
    .slice(0, maxItems)
  const lines = []
  let tokens = 0
  for (const e of rows) {
    const line = lineFor(e)
    const t = estimateTokens(line)
    if (tokens + t > budget) break
    lines.push(line)
    tokens += t
  }
  return {
    lines, tokens,
    hits: rows.slice(0, lines.length).map((e) => ({ id: e.id, revision: revisionOf(e), contentHash: contentHash(e) })),
    reason: lines.length ? 'OK' : 'NO_RELEVANT_HIT',
  }
}

/**
 * 纯构建：稳定 P0 + 任务 P1，带内容指纹；相同输入得到相同文本。
 * 头不含 at= 时间戳，使用 memoryRevision / policy / snapshot 指纹。
 */
export function buildAmcSnapshot({ entries, ctx, query, now = Date.now(), stableBudget = AMC_BUDGETS.p0, recallBudget = AMC_BUDGETS.p1, totalBudget = AMC_BUDGETS.total, minScore = 2, maxItems = 5 } = {}) {
  const memoryRevision = memoryRevisionOf(entries)
  const permissionRevision = permissionRevisionOf(ctx)
  const stable = compileStable(entries ?? [], ctx, now, stableBudget)
  const recall = compileRecall(entries ?? [], ctx, query, now, { minScore, maxItems, budget: recallBudget })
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
  }
  const fingerprint = sha(text)
  return {
    text, fingerprint, memoryRevision, permissionRevision,
    stable: { tokens: stable.tokens, count: stableLines.length, ids: stable.ids },
    recall: { tokens: recall.tokens, count: recallLines.length, hits: recall.hits, reason: recall.reason },
    tokens: estimateTokens(text),
    cacheKey: [memoryRevision, permissionRevision, AMC_POLICY_VERSION, queryHashOf(query)].join('|'),
  }
}

/** 状态化控制器：三层缓存、累计预算、撤权。Provider 必须是同步的。 */
export function createAmcController({ store, config = {}, now = Date.now } = {}) {
  if (!store || typeof store.all !== 'function') throw new Error('AMC 需要 memory store')
  const retrievalCache = new Map()
  const hitCache = new Map()
  const textCache = new Map()
  const cumulative = new Map()
  const revoked = new Set()
  const stats = { assemblies: 0, cacheHits: 0, cacheMisses: 0, budgetBlocked: 0, revokedBlocks: 0 }

  const contextOf = (assembleCtx) => {
    const session = assembleCtx?.agent?.session ?? assembleCtx?.session ?? null
    const header = session?.header ?? {}
    const cwd = header.cwd ?? null
    const resolved = typeof config.projectIdFor === 'function' && cwd ? config.projectIdFor(cwd) : null
    const project = config.projectId ?? (resolved?.ok ? resolved.projectId : (cwd ? `cwd:${cwd}` : null))
    return {
      sessionId: session?.id ?? null,
      session,
      projectId: project,
      visibleProjects: project ? [project] : [],
      global: assembleCtx?.global === true,
    }
  }

  function render(assembleCtx) {
    stats.assemblies += 1
    const ctx = contextOf(assembleCtx)
    if (!ctx.sessionId || revoked.has(ctx.sessionId) || config.enabled === false) {
      stats.revokedBlocks += ctx.sessionId && revoked.has(ctx.sessionId) ? 1 : 0
      return ''
    }
    const query = latestUserText(ctx.session)
    const entries = store.all()
    const memoryRevision = memoryRevisionOf(entries)
    const permissionRevision = permissionRevisionOf(ctx)
    const key = [ctx.sessionId, memoryRevision, permissionRevision, AMC_POLICY_VERSION, queryHashOf(query)].join('|')
    const cachedHits = hitCache.get(key)
    const cachedText = textCache.get(key)
    if (cachedHits && cachedText && retrievalCache.has(key)) {
      // 命中集缓存 + 文本缓存；命中后仍逐条复核授权、revision、内容哈希与有效期。
      const stillValid = cachedHits.every((h) => {
        const e = entries.find((x) => x.id === h.id)
        return e && revisionOf(e) === h.revision && contentHash(e) === h.contentHash && eligible(e, ctx, now())
      })
      if (stillValid) {
        stats.cacheHits += 1
        return cachedText.text
      }
      retrievalCache.delete(key)
      hitCache.delete(key)
      textCache.delete(key)
    }
    stats.cacheMisses += 1
    let snapshot = buildAmcSnapshot({
      entries, ctx, query, now: now(),
      stableBudget: config.stableBudget ?? AMC_BUDGETS.p0,
      recallBudget: config.recallBudget ?? AMC_BUDGETS.p1,
      totalBudget: config.totalBudget ?? AMC_BUDGETS.total,
      minScore: config.minScore ?? 2,
      maxItems: config.maxItems ?? 5,
    })
    const used = cumulative.get(ctx.sessionId) ?? 0
    if (used + snapshot.tokens > (config.cumulativeBudget ?? AMC_BUDGETS.cumulative)) {
      snapshot = buildAmcSnapshot({ entries, ctx, query: '', now: now(), stableBudget: config.stableBudget ?? AMC_BUDGETS.p0, totalBudget: config.totalBudget ?? AMC_BUDGETS.total })
      snapshot.recall.reason = 'CUMULATIVE_BUDGET_EXHAUSTED'
      stats.budgetBlocked += 1
    }
    cumulative.set(ctx.sessionId, used + snapshot.tokens)
    retrievalCache.set(key, snapshot)
    hitCache.set(key, snapshot.recall.hits)
    textCache.set(key, snapshot)
    return snapshot.text
  }

  return {
    render,
    revoke(sessionId) { if (sessionId) revoked.add(sessionId); return { ok: true } },
    isRevoked(sessionId) { return revoked.has(sessionId) },
    stats() { return { ...stats, cachedKeys: retrievalCache.size, cumulative: Object.fromEntries(cumulative) } },
    clear(sessionId) {
      if (!sessionId) { retrievalCache.clear(); hitCache.clear(); textCache.clear(); cumulative.clear(); return }
      for (const key of [...retrievalCache.keys()]) if (key.startsWith(`${sessionId}|`)) retrievalCache.delete(key)
      for (const key of [...textCache.keys()]) if (key.startsWith(`${sessionId}|`)) textCache.delete(key)
      cumulative.delete(sessionId)
    },
  }
}
