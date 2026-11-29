// AMC-1/2：稳定记忆快照 + 任务相关召回。零模型调用；默认关闭。
import { createHash } from 'node:crypto'
import { currentView, effectiveAt } from './memory-model.mjs'
import { searchEntries } from './memory-model.mjs'
import { buildSearchIndex } from './retrieval.mjs'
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

// 高置信度凭据形态；不因普通技术词 token/cache/security 误过滤。
const SENSITIVE_RE = new RegExp([
  String.raw`(?:api[_-]?key|secret|password|passphrase|credential|private[_-]?key)\s*[:=]\s*\S+`,
  String.raw`(?:token|auth(?:orization)?)\s*[:=]\s*(?:bearer\s+)?[A-Za-z0-9._~+/-]{12,}`,
  String.raw`bearer\s+[A-Za-z0-9._~+/-]{12,}`,
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  String.raw`sk-[A-Za-z0-9_-]{16,}`,
  String.raw`AKIA[0-9A-Z]{16}`,
  String.raw`gh[pousr]_[A-Za-z0-9]{20,}`,
  String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`,
  String.raw`(?:密码|密钥|凭据|令牌)\s*[:=]\s*\S+`,
].join('|'), 'i')
export function isSensitiveText(text) { return SENSITIVE_RE.test(String(text ?? '')) }

export function eligible(entry, ctx, now = Date.now()) {
  if (!entry) return false
  if (['credential', 'secret', 'token'].includes(entry.source?.kind)) return false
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

/** 只对当前可见且有效的条目计 revision；未验证候选/跨项目条目不制造快照抖动。 */
export function contextRevisionOf(entries, ctx, now = Date.now()) {
  return memoryRevisionOf((entries ?? []).filter((e) => eligible(e, ctx, now)))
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
    const text = (m.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim()
    if (!text || text.startsWith('<system-reminder>')) continue
    // 宿主 headless 的任务消息不总是 source.kind=user；只排除注入的 system-reminder。
    if (text) return text.slice(0, 2000)
  }
  return ''
}

function lineFor(entry) {
  const n = neutralizeInstructionLike(entry.content ?? '')
  if (isSensitiveText(n.text)) return null
  const label = entry.layer === 'M4' ? '规则' : entry.layer === 'M3' ? '决策' : '记忆'
  return `[${label} ${entry.id} rev=${revisionOf(entry).slice(0, 8)}] ${n.text}`
}

const LAYER_ORDER = { M4: 0, M3: 1, M2: 2 }
function continuityScope(entry) {
  if (!['M4', 'M3', 'M2'].includes(entry.layer)) return false
  // 旧会话/子代理正文不得跨会话注入；只允许项目级长期记忆。
  if (entry.sessionId) return false
  if (['session', 'subagent'].includes(entry.source?.kind)) return false
  return true
}
export function continuityEligible(entry, ctx, now) {
  return continuityScope(entry) && eligible(entry, ctx, now)
}

function compileStable(entries, ctx, now, budget, prechecked = false) {
  const rows = entries
    .filter((e) => (prechecked ? continuityScope(e) : continuityEligible(e, ctx, now)))
    .sort((a, b) => (LAYER_ORDER[a.layer] ?? 9) - (LAYER_ORDER[b.layer] ?? 9) || (a.id < b.id ? -1 : 1))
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
    lines, tokens, ids: included.map((e) => e.id),
    hits: included.map((e) => ({ id: e.id, revision: revisionOf(e), contentHash: contentHash(e) })),
  }
}

function compileRecall(entries, ctx, query, now, { minScore = 2, maxItems = 5, budget = AMC_BUDGETS.p1, prechecked = false, searchIndex = null } = {}) {
  const q = str(query)
  if (!q) return { lines: [], tokens: 0, hits: [], reason: 'NO_QUERY' }
  const rows = searchEntries(prechecked ? entries : currentView(entries), { q, limit: Math.max(20, maxItems * 4) }, searchIndex)
    .filter((e) => (prechecked || eligible(e, ctx, now)) && Number(e.score ?? 0) >= minScore)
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

/**
 * 纯构建：稳定 P0 + 任务 P1，带内容指纹；相同输入得到相同文本。
 * 头不含 at= 时间戳，使用 memoryRevision / policy / snapshot 指纹。
 */
export function buildAmcSnapshot({ entries, ctx, query, now = Date.now(), stableBudget = AMC_BUDGETS.p0, recallBudget = AMC_BUDGETS.p1, totalBudget = AMC_BUDGETS.total, minScore = 2, maxItems = 5, prefiltered = null, searchIndex = null } = {}) {
  const relevant = prefiltered ?? ((entries ?? []).filter((e) => eligible(e, ctx, now)))
  const memoryRevision = memoryRevisionOf(relevant)
  const permissionRevision = permissionRevisionOf(ctx)
  const stable = compileStable(relevant, ctx, now, stableBudget, true)
  const recall = compileRecall(relevant, ctx, query, now, { minScore, maxItems, budget: recallBudget, prechecked: true, searchIndex })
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
    stable: { tokens: stable.tokens, count: stableLines.length, ids: stable.ids, hits: stable.hits },
    recall: { tokens: recall.tokens, count: recallLines.length, hits: recall.hits, reason: recall.reason },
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
  let vpeRecall = null
  const compactionCounts = new Map()
  const ledger = ledgerFor(ledgerKeyFor(store, config.ledgerKey))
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
      if (tokens + t > budget) break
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
    const ctx = contextOf(assembleCtx)
    if (!isAllowed(ctx.sessionId)) return ''
    const query = latestUserText(ctx.session)
    const entries = store.all()
    const relevant = entries.filter((e) => eligible(e, ctx, now()))
    const memoryRevision = memoryRevisionOf(relevant)
    if (searchIndexCache.revision !== memoryRevision) {
      searchIndexCache = { revision: memoryRevision, index: buildSearchIndex(relevant) }
    }
    const permissionRevision = permissionRevisionOf(ctx)
    const vpeExtras = typeof vpeRecall === 'function' ? (vpeRecall(query, ctx) ?? []) : []
    const vpeRevision = vpeExtras.length
      ? sha(JSON.stringify(vpeExtras.map((x) => [x.id, x.revision, x.grade, sha(String(x.content ?? ''))].join('|'))))
      : 'none'
    const key = [ctx.sessionId, memoryRevision, permissionRevision, AMC_POLICY_VERSION, queryHashOf(query), vpeRevision].join('|')
    const cachedHits = hitCache.get(key)
    const cachedText = textCache.get(key)
    if (cachedHits && cachedText && retrievalCache.has(key)) {
      // 缓存命中仍复核稳定段 + 动态命中集的授权、revision、哈希、业务有效期。
      const stableValid = (cachedText.stable?.hits ?? []).every((h) => {
        const e = entries.find((x) => x.id === h.id)
        return e && revisionOf(e) === h.revision && contentHash(e) === h.contentHash && eligible(e, ctx, now())
      })
      const hitsValid = cachedHits.every((h) => {
        const e = entries.find((x) => x.id === h.id)
        return e && revisionOf(e) === h.revision && contentHash(e) === h.contentHash && eligible(e, ctx, now())
      })
      if (stableValid && hitsValid) {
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
    let snapshot = buildAmcSnapshot({
      entries, ctx, query, now: now(), prefiltered: relevant, searchIndex: searchIndexCache.index,
      stableBudget: config.stableBudget ?? AMC_BUDGETS.p0,
      recallBudget: config.recallBudget ?? AMC_BUDGETS.p1,
      totalBudget: config.totalBudget ?? AMC_BUDGETS.total,
      minScore: config.minScore ?? 2,
      maxItems: config.maxItems ?? 5,
    })
    snapshot = appendVpeSection(snapshot, vpeExtras, Math.max(0, (config.totalBudget ?? AMC_BUDGETS.total) - snapshot.tokens))
    const cumulativeBudget = config.cumulativeBudget ?? AMC_BUDGETS.cumulative
    const sl = sessionLedger(ledger, ctx.sessionId)
    let budget = { mode: 'new', generated: true, reserved: 0, charged: 0, actual: null, hostReceipt: 'UNVERIFIED', reason: 'NEW_TEXT' }
    if (sl.fingerprints.has(snapshot.fingerprint)) {
      budget = { mode: 'reused', generated: false, reserved: 0, charged: 0, actual: null, hostReceipt: 'UNVERIFIED', reason: 'SAME_TEXT' }
      stats.budgetReused += 1
    } else if (sl.tokens + snapshot.tokens > cumulativeBudget) {
      snapshot = buildAmcSnapshot({ entries, ctx, query: '', now: now(), stableBudget: config.stableBudget ?? AMC_BUDGETS.p0, totalBudget: config.totalBudget ?? AMC_BUDGETS.total, prefiltered: relevant, searchIndex: searchIndexCache.index })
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
      return { ok: true, budgetRetained: sessionId ? budgetFor(sessionId) : null }
    },
  }
}

