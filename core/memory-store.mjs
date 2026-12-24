// Shared Hanlin memory store: COW transaction, cross-process fencing, trusted WriteGate.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  normalizeEntry, validateEntry, dedupeKeyOf, isConflict, searchEntries, searchEntriesLegacy, buildIndex, tokenize,
  layerAllowsType, MEMORY_LAYERS, MEMORY_KINDS,
} from './memory-model.mjs'
import { acquireWriterLock, canonicalKey, canonicalPath, readEpochFile, sleepSync } from './file-lock.mjs'
import { writeFileAtomicSync } from './atomic-write.mjs'
import { buildSearchIndex } from './retrieval.mjs'
import { createWriteGate, ACTOR_RANK } from './policy.mjs'
import { isImportedMemo, sameMemo } from './import-memo.mjs'

export const MEMORY_VERSION = 1
export const MAX_ENTRIES = 5000
export const MAX_AUDIT = 1000
const REJECTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
// RELATED links a review candidate; BLOCK_SCORE ends a revival attempt.
const NEAR_DUPLICATE = 0.5
const BLOCK_SCORE = 0.75
const MAINTENANCE_OPS = new Set(['import', 'restore'])
const historical = (e) => ['superseded', 'archived', 'invalid'].includes(e.status)
  || ['Superseded', 'Archived', 'Expired'].includes(e.lifecycle)
  || e.verification === 'Refuted' || e.approval === 'Rejected'
const sourceFields = {
  session_ref: ['sessionId', 'seq'], summary_version: ['sessionId', 'versionId'],
  project_fact: ['projectId', 'ref'], task: ['taskId', 'ref'], idea: ['ideaId', 'ref'], rule: ['ref'],
}
function evidenceKey(source) {
  const anchors = sourceFields[source?.kind]?.map((key) => source[key])
  return anchors?.every((value) => Number.isSafeInteger(value) && value >= 0
    || typeof value === 'string' && value.trim()) ? JSON.stringify([source.kind, ...anchors]) : null
}

const WRITER_KEY = Symbol.for('dsh-hanlin.memory.writer.v1')

export function openMemoryStore({
  file,
  fsImpl = fs,
  now = Date.now,
  maxEntries = MAX_ENTRIES,
  lockMode = 'short',
  // 与插件默认一致：旧算法为默认（零退化），bm25-v2 显式启用。
  searchEngine = 'lexical-v1',
  gate = createWriteGate({ actor: 'system', confirmed: false, source: 'unspecified' }),
  maintenanceVerifier = null,
} = {}) {
  if (typeof file !== 'string' || !file) throw new Error('记忆库缺文件路径')
  if (!gate || typeof gate.decide !== 'function') throw new Error('WriteGate 无效')
  if (!['short', 'exclusive'].includes(lockMode)) throw new Error('lockMode 必须是 short 或 exclusive')
  const key = canonicalKey(file, fsImpl)
  const registry = (() => {
    if (!(globalThis[WRITER_KEY] instanceof Map)) globalThis[WRITER_KEY] = new Map()
    return globalThis[WRITER_KEY]
  })()
  if (registry.has(key)) throw Object.assign(new Error('记忆库已有活跃写者'), { code: 'LOCK_HELD' })

  const exclusive = lockMode === 'exclusive'
  let lock = null
  let registryToken = null
  if (exclusive) {
    registryToken = { key, openedAt: now(), mode: 'exclusive' }
    registry.set(key, registryToken)
    try { lock = acquireWriterLock({ file, fsImpl, attempts: 20, intervalMs: 25 }) } catch (e) {
      registry.delete(key)
      if (e?.code === 'LOCK_HELD') throw e
      throw Object.assign(new Error(`无法获取写入锁：${e?.message ?? e}`), { code: 'LOCK_UNKNOWN' })
    }
  }
  const target = lock?.canonical ?? canonicalPath(file, fsImpl)
  const dir = path.dirname(target)
  const base = path.basename(target)
  const tmpPrefix = `${base.toLowerCase()}.`
  const epochPath = `${target}.epoch`
  let entries = []
  let audit = []
  let closed = false
  let halted = null
  let txLock = null
  let diskEpoch = 0
  let lastFingerprint = null
  let indexCache = null
  // ponytail: 单份语料索引，commit/load 时失效；收窄过滤的查询会临时重建。
  let searchCache = null

  const assertNoTmp = () => {
    let names
    try { names = fsImpl.readdirSync(dir) } catch (e) {
      if (e?.code === 'ENOENT') return
      throw new Error('记忆库目录不可读，已暂停', { cause: e })
    }
    if (names.some((n) => n.toLowerCase().startsWith(tmpPrefix) && /\.tmp$/i.test(n))) {
      throw Object.assign(new Error('记忆库存在未落盘临时文件，状态不可确认，已暂停；需人工核对后清理'), { code: 'ORPHAN_TMP' })
    }
  }

  // Windows may briefly deny a read while another process atomically replaces the
  // target. A lock-free read never treats a transient .tmp as an orphan: freshness
  // is decided from the committed file plus the append-only epoch size.
  const READ_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
  function fingerprint() {
    const one = (p) => {
      try { const s = fsImpl.statSync(p); return `${s.mtimeMs}:${s.size}` } catch (e) {
        if (e?.code === 'ENOENT') return 'missing'
        throw new Error('记忆库状态不可读，已暂停', { cause: e })
      }
    }
    // Both fields are required: Windows can reuse mtime and size on a fast rewrite,
    // while every lock transaction appends to the epoch log and changes its size.
    return `${one(target)}|${one(epochPath)}`
  }

  function load() {
    let raw = null
    let stable = false
    let lastError = null
    for (let attempt = 0; attempt < 8 && !stable; attempt += 1) {
      const before = fingerprint()
      try {
        raw = fsImpl.readFileSync(target, 'utf8')
      } catch (e) {
        if (e?.code === 'ENOENT') raw = null
        else if (READ_RETRY_CODES.has(e?.code)) {
          lastError = e
          sleepSync(5 * (attempt + 1))
          continue
        } else throw new Error('记忆库不可读，已暂停', { cause: e })
      }
      const after = fingerprint()
      if (before !== after) { sleepSync(3); continue }
      stable = true
      lastFingerprint = after
    }
    if (!stable) {
      if (lastError) throw new Error('记忆库读取持续被占用，已暂停', { cause: lastError })
      throw new Error('记忆库在读取期间持续变化，已暂停')
    }
    let data = null
    if (raw !== null) {
      try { data = JSON.parse(raw) } catch (e) { throw new Error('记忆库不可解析，已暂停', { cause: e }) }
      if (data?.version !== MEMORY_VERSION || !Array.isArray(data.entries)) throw new Error('记忆库格式非法，已暂停')
    }
    let parsedEpoch = readEpochFile(epochPath, fsImpl)
    if (!parsedEpoch && Number.isSafeInteger(data?.epoch)) parsedEpoch = data.epoch
    const ids = new Set()
    for (const e of data?.entries ?? []) {
      validateEntry(e)
      if (ids.has(e.id)) throw new Error(`记忆库存在重复 id：${e.id}，已暂停`)
      ids.add(e.id)
    }
    diskEpoch = parsedEpoch
    entries = data?.entries ?? []
    audit = Array.isArray(data?.audit) ? data.audit.slice(-MAX_AUDIT) : []
    indexCache = null
    searchCache = null
  }

  function refreshForRead() {
    if (lastFingerprint !== null && fingerprint() === lastFingerprint) return
    load()
  }

  function writePayload(nextEntries, nextAudit) {
    const active = txLock ?? lock
    if (!active) throw Object.assign(new Error('当前没有写事务锁'), { code: 'LOCK_LOST' })
    const payload = JSON.stringify({ version: MEMORY_VERSION, epoch: active.epoch, entries: nextEntries, audit: nextAudit }, null, 2)
    try {
      writeFileAtomicSync(target, payload, {
        fsImpl,
        mode: 0o600,
        fsync: true,
        beforeRename: () => active.assert(),
        cleanupOnError: false,
      })
    } catch (e) {
      halted = String(e?.message ?? e).slice(0, 200)
      throw new Error('记忆库写入失败，已暂停；临时文件已保留，需人工核对', { cause: e })
    }
  }

  // Pure, filesystem-free policy decision. Every writer runs this before touching
  // the lock (so an agent cannot inflate the epoch log) and again on the fresh disk
  // state while holding its transaction lock.
  function authorizePolicy(operation, payload, callGate, opts = {}) {
    if (closed) return { ok: false, code: 'CLOSED', message: '记忆库已关闭' }
    if (halted) return { ok: false, code: 'HALTED', message: `记忆库已暂停：${halted}` }
    const maintenanceOperation = MAINTENANCE_OPS.has(operation)
    // Maintenance is a separate path: whitelisted operation + verifier ticket +
    // maintenance callGate. A bare boolean or normal gate can never unlock it.
    if (opts.maintenanceAuth) {
      if (!maintenanceOperation) return { ok: false, code: 'OPERATION_DENIED' }
      if (typeof maintenanceVerifier !== 'function') return { ok: false, code: 'MAINTENANCE_UNAVAILABLE' }
      const verified = maintenanceVerifier(opts.maintenanceAuth, operation, payload)
      if (!verified || verified.ok !== true) return verified ?? { ok: false, code: 'INVALID_MAINTENANCE' }
      if (!callGate || typeof callGate.decide !== 'function') return { ok: false, code: 'MAINTENANCE_GATE_REQUIRED' }
      const invoked = callGate.decide(operation, payload)
      if (!invoked.ok) return invoked
      if (invoked.maintenance !== true || invoked.actor !== 'user' || invoked.confirmed !== true) {
        return { ok: false, code: 'INVALID_MAINTENANCE_GATE' }
      }
      return { ok: true, actor: 'user', confirmed: true, maintenance: true }
    }
    if (maintenanceOperation) return { ok: false, code: 'MAINTENANCE_REQUIRED' }
    // Instance gate is the ceiling; a call gate may only narrow authority.
    // Maintenance must never propagate through the instance gate into ordinary ops.
    const rawCeiling = gate.decide(operation, payload)
    if (!rawCeiling.ok) return rawCeiling
    const ceiling = { ...rawCeiling, maintenance: false }
    let effective = ceiling
    if (callGate) {
      if (typeof callGate.decide !== 'function') return { ok: false, code: 'INVALID_GATE' }
      const invoked = callGate.decide(operation, payload)
      if (!invoked.ok) return invoked
      if ((ACTOR_RANK[invoked.actor] ?? -1) > (ACTOR_RANK[ceiling.actor] ?? -1)) {
        return { ok: false, code: 'ACTOR_DENIED' }
      }
      if (invoked.confirmed === true && ceiling.confirmed !== true) {
        return { ok: false, code: 'CONFIRMATION_REQUIRED' }
      }
      if (invoked.maintenance === true) return { ok: false, code: 'MAINTENANCE_REQUIRED' }
      effective = invoked
    }
    // SECURITY: store-level boundary. Policy already denies agents, but a custom gate
    // must not be able to turn an agent decision into user authority for approval ops.
    if (operation !== 'add' && effective.actor !== 'user') return { ok: false, code: 'ACTOR_DENIED' }
    if (effective.actor === 'user' && effective.confirmed !== true) return { ok: false, code: 'CONFIRMATION_REQUIRED' }
    return effective
  }

  function lockError(e) {
    return Object.assign(new Error(`无法获取写入锁：${e?.message ?? e}`), { code: e?.code === 'LOCK_HELD' ? 'LOCK_HELD' : 'LOCK_UNKNOWN' })
  }

  function withWriteLock(operation, payload, opts, fn) {
    const preflight = authorizePolicy(operation, payload, opts.gate, opts)
    if (!preflight.ok) return preflight

    // Exclusive is the maintenance/legacy mode: one persistent writer token is held
    // from open through close. It still reloads and rechecks before every commit.
    if (exclusive) {
      assertNoTmp()
      load()
      diskEpoch = lock.epoch
      const decision = authorizePolicy(operation, payload, opts.gate, opts)
      if (!decision.ok) return decision
      return fn(decision)
    }

    for (let attempt = 0; attempt <= 20; attempt += 1) {
      if (closed) return { ok: false, code: 'CLOSED', message: '记忆库已关闭' }
      if (halted) return { ok: false, code: 'HALTED', message: `记忆库已暂停：${halted}` }
      if (registry.has(key)) {
        if (attempt < 20) { sleepSync(25); continue }
        return { ok: false, code: 'LOCK_HELD', message: '记忆空间已有活跃写者' }
      }
      const token = { key, openedAt: now(), mode: 'short' }
      registry.set(key, token)
      let acquired
      try {
        acquired = acquireWriterLock({ file, fsImpl, attempts: 20, intervalMs: 25 })
      } catch (e) {
        if (registry.get(key) === token) registry.delete(key)
        if (e?.code === 'LOCK_HELD') return { ok: false, code: 'LOCK_HELD', message: '记忆空间已有活跃写者' }
        throw lockError(e)
      }
      registryToken = token
      txLock = acquired
      try {
        // A real orphan is fatal only to writers. Freshness is re-read after taking
        // the lock so dedupe, revival, conflict and lock gates see the latest state.
        assertNoTmp()
        load()
        diskEpoch = acquired.epoch
        const decision = authorizePolicy(operation, payload, opts.gate, opts)
        if (!decision.ok) return decision
        return fn(decision)
      } finally {
        txLock = null
        try { acquired.release() } finally {
          if (registry.get(key) === token) registry.delete(key)
          registryToken = null
        }
      }
    }
    return { ok: false, code: 'LOCK_HELD', message: '记忆空间已有活跃写者' }
  }

  function commit(nextEntries, nextAudit, decision, writeMemoSource) {
    if (!decision?.ok) return { ok: false, code: decision?.code ?? 'DENIED' }
    for (const e of nextEntries) validateEntry(e)
    if (nextEntries.length > maxEntries) return { ok: false, code: 'CAPACITY', message: `记忆条目已达上限 ${maxEntries}` }
    // RECOVERY: durable write happens before memory promotion. If the lock was lost
    // mid-commit, halt instead of serving an in-memory state the disk may not own.
    // Imported originals are written before the store commit; a failed write aborts.
    if (writeMemoSource) {
      const result = writeMemoSource()
      if (!result.ok) return result
    }
    const active = txLock ?? lock
    writePayload(nextEntries, nextAudit)
    // Disk commit succeeded first; only now promote the authoritative in-memory state.
    entries = nextEntries
    audit = nextAudit
    indexCache = null
    searchCache = null
    diskEpoch = active.epoch
    lastFingerprint = fingerprint()
    try { active.assert() } catch (e) {
      halted = String(e?.message ?? e)
      return { ok: false, code: 'COMMIT_UNCERTAIN', message: '磁盘已提交但写入权在提交后失效，已暂停' }
    }
    return { ok: true }
  }

  const auditAppend = (action, entryId, actor, note) =>
    [...audit, { at: now(), action, entryId: entryId ?? null, actor: actor ?? gate.actor, note: note ? String(note).slice(0, 200) : null }].slice(-MAX_AUDIT)

  // ponytail: bounded O(entries × audit) scan; MAX_ENTRIES/MAX_AUDIT cap it without a second index.
  const squash = (v) => String(v ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, ' ').trim()
  const similarity = (candidate, entry) => {
    const left = squash(candidate.content)
    const right = squash(entry.content)
    if (left === right) return 1
    const a = new Set(tokenize(left))
    const b = new Set(tokenize(right))
    if (!a.size || !b.size) return 0
    let shared = 0
    for (const token of a) if (b.has(token)) shared += 1
    return shared / (a.size + b.size - shared)
  }
  const nearEntries = (candidate) => entries
    .filter((x) => x.layer === candidate.layer && x.type === candidate.type
      && ((x.projectId ?? '') === (candidate.projectId ?? '')
        || (candidate.layer === 'M4' && x.scope === 'global' && x.approvedBy === 'user')))
    .map((entry) => ({ entry, score: similarity(candidate, entry) }))
    .filter((x) => x.score >= NEAR_DUPLICATE)
  // SECURITY: 复活/拒绝拦截不能按层过滤。模型把被拒的 M2 事实改投 M1 主张，
  // 层与类型都会变，只比同层就会漏掉。这里只按项目范围比对正文。
  const blockingEntries = (candidate) => entries
    .filter((x) => (x.projectId ?? '') === (candidate.projectId ?? '')
      || (x.scope === 'global' && x.approvedBy === 'user'))
    .map((entry) => ({ entry, score: similarity(candidate, entry) }))
    .filter((x) => x.score >= BLOCK_SCORE)
  const recentRejection = (entry) => {
    if (entry.status === 'active') return false
    const awaitingReview = entry.approval === 'Pending' || (entry.actor !== 'user' && !entry.approvedBy)
    const reject = audit.find((r) => r?.entryId === entry.id && r.actor === 'user' && (r.action === 'reject'
      || awaitingReview && ['invalidate', 'archive'].includes(r.action)))
    if (!reject && entry.approval !== 'Rejected' && !awaitingReview) return false
    const at = reject?.at
      ?? (Number.isSafeInteger(entry.archivedAt) ? entry.archivedAt
        : Number.isSafeInteger(entry.expiredAt) ? entry.expiredAt
          : (entry.approval === 'Rejected' ? entry.updatedAt : null))
    return Number.isSafeInteger(at) && now() - at <= REJECTION_WINDOW_MS
  }

  function addLocked(input, opts, decision) {
    // 容量检查原本只在 commit 里，导致库满时每次写入
    // 仍要跑完去重、相似度、冲突扫描（10000 条实测 475ms/次）才被拒。
    // 这里前置判定：先保持"同正文幂等"语义，再直接返回 CAPACITY。
    if (entries.length >= maxEntries) {
      const wantContent = String(input?.content ?? '').trim()
      const wantProject = input?.projectId ?? (opts.gate ?? gate)?.projectId ?? null
      const existing = entries.find((x) => String(x.content ?? '').trim() === wantContent
        && (x.projectId ?? null) === (wantProject ?? null))
      if (existing) return { ok: true, duplicate: true, entry: existing, reason: 'CAPACITY_EXISTING' }
      return { ok: false, code: 'CAPACITY', message: `记忆条目已达上限 ${maxEntries}` }
    }
    const actor = decision.actor
    const trusted = opts.gate ?? gate
    // SECURITY: agents get a fixed field allowlist and a host-supplied source identity.
    const trustedInput = actor === 'user'
      ? { ...input, projectId: input.projectId ?? trusted.projectId ?? null, sessionId: input.sessionId ?? trusted.sessionId ?? null, source: opts.trustedSource ?? input.source, actor }
      : {
        layer: input.layer, kind: input.kind, type: input.type, title: input.title, content: input.content,
        projectId: trusted.projectId ?? null,
        // 显式 sessionId=null 表示项目级条目（task 状态），不能被 gate 的会话回填覆盖。
        // 模型不能自行晋级，taskStateScope 仍要求 Verified + approvedBy=user。
        sessionId: input.sessionId !== undefined ? input.sessionId : (trusted.sessionId ?? null),
        source: opts.trustedSource ?? { kind: 'manual' }, actor,
      }
    const e = normalizeEntry(trustedInput, now())
    e.id = `mem-${crypto.randomUUID()}`
    e.logicalId = e.logicalId ?? e.id
    e.createdAt = now()
    e.updatedAt = e.createdAt
    e.approvedBy = actor === 'user' && decision.confirmed === true ? 'user' : null
    // SECURITY: agents (model/system) only ever produce Draft candidates.
    if (actor !== 'user') {
      Object.assign(e, { status: 'candidate', lifecycle: 'Draft', verification: 'Unverified', verified: 'unverified', approval: 'Pending' })
    }
    const newMemoVersion = (row) => opts.writeMemoSource && sameMemo(row, e) && row.source.versionId !== e.source.versionId
    const keyOfEntry = dedupeKeyOf(e)
    const same = entries.filter((x) => dedupeKeyOf(x) === keyOfEntry)
    const sameScope = (x) => (x.scope ?? 'project') === (e.scope ?? 'project')
    const exact = same.find((x) => x.status === 'active' && !historical(x) && sameScope(x) && x.content.trim() === e.content.trim() && !newMemoVersion(x))
    if (exact) return { ok: true, duplicate: true, entry: exact, relatedIds: [exact.id], reason: 'EXACT_ACTIVE' }
    const locked = same.find((x) => sameScope(x) && x.locked && ['active', 'candidate'].includes(x.status))
    if (locked) return { ok: false, code: 'LOCKED', locked: locked.id, message: '同主题已存在锁定记忆，拒绝静默覆盖' }

    const related = nearEntries(e)
    let relatedIds = related.map(({ entry }) => entry.id)
    const lockedNear = related.find(({ entry, score }) => score >= BLOCK_SCORE && sameScope(entry)
      && entry.locked && ['active', 'candidate'].includes(entry.status))
    if (lockedNear) return { ok: false, code: 'LOCKED', locked: lockedNear.entry.id, relatedIds, message: '邻近已有锁定记忆，拒绝静默覆盖' }

    // Single source of truth: live entry status plus audit rows. No second rejection table.
    const restoreOf = typeof opts.restoreOf === 'string' ? opts.restoreOf : null
    const restoreTarget = restoreOf ? entries.find((x) => x.id === restoreOf) : null
    const restoring = !!restoreTarget && historical(restoreTarget) && actor === 'user'
      && restoreTarget.approval !== 'Rejected' && decision.confirmed === true
      && sameScope(restoreTarget) && dedupeKeyOf(restoreTarget) === keyOfEntry
      && restoreTarget.content.trim() === e.content.trim()
    if (isImportedMemo(restoreTarget)) return { ok: false, code: 'IMPORT_NEW_VERSION_REQUIRED' }
    if (restoreOf && !restoring) return { ok: false, code: 'INVALID_RESTORE', relatedIds, message: 'restoreOf 必须是用户确认的同范围、同内容历史条目' }
    if (restoring && restoreTarget.locked) return { ok: false, code: 'LOCKED', locked: restoreOf }
    if (restoring && !(typeof opts.reason === 'string' && opts.reason.trim())) return { ok: false, code: 'REASON_REQUIRED' }
    const blocking = blockingEntries(e)
    const terminalRows = blocking.filter(({ entry }) => !newMemoVersion(entry)
      && (entry.status === 'superseded' || entry.supersededBy || entry.verification === 'Refuted'))
    const rejectedRows = blocking.filter(({ entry }) => recentRejection(entry))
    const anchor = evidenceKey(e.source)
    const newEvidence = !!anchor && rejectedRows.length > 0
      && rejectedRows.every(({ entry }) => newMemoVersion(entry) || anchor !== evidenceKey(entry.source))
    // 拦截集合不按层过滤，链接给审阅者的 ID 必须把这些行也带上，否则人工看不到原拒绝/替代记录。
    const blockingIds = [...new Set([...terminalRows, ...rejectedRows].map((x) => x.entry.id))]
    if (blockingIds.length) relatedIds = [...new Set([...relatedIds, ...blockingIds])]
    if (!restoring) {
      if (terminalRows.length) {
        return actor === 'user'
          ? { ok: false, code: 'RESTORE_REQUIRED', relatedIds: terminalRows.map((x) => x.entry.id), message: '历史条目已被替代或证伪；确需恢复请以 restoreOf 指定原条目并经人审' }
          : { ok: false, code: 'REVIVAL_BLOCKED', relatedIds: terminalRows.map((x) => x.entry.id), reason: 'TERMINAL_HISTORY', message: '历史已被替代或证伪，模型不得复活' }
      }
      if (rejectedRows.length && !newEvidence) {
        return { ok: false, code: 'RECENTLY_REJECTED', relatedIds: rejectedRows.map((x) => x.entry.id), reason: 'RECENT_HUMAN_REJECTION', message: '近期人工拒绝过相同或类似内容；请提供新证据或由用户显式恢复' }
      }
    }

    // 候选去重此前只覆盖模型提交，用户通过 /entry 重复提交
    // 同正文候选会每次落一行，污染审核队列。这里对用户提交放宽来源锚点要求：
    // 同项目同层同类型同正文的 Pending 候选一律视为重复。
    {
      const pending = same.find((x) => x.status === 'candidate' && x.approval !== 'Rejected' && sameScope(x)
        && x.content.trim() === e.content.trim() && (actor === 'user' || evidenceKey(x.source) === anchor) && !newMemoVersion(x))
      if (pending) return { ok: true, duplicate: true, entry: pending, reason: 'EXACT_CANDIDATE' }
    }
    const sameTopic = entries.filter((x) => x.status === 'active' && x.layer === e.layer && x.type === e.type
      && (x.projectId ?? '') === (e.projectId ?? ''))
    const conflicts = sameTopic.filter((x) => isConflict(x, e)).map((x) => x.id)
    const reviewReason = restoring ? 'EXPLICIT_RESTORE_REVIEW'
      : newEvidence ? 'NEW_EVIDENCE_REVIEW'
        : related.length > 0 ? 'SIMILAR_ENTRY_REVIEW' : conflicts.length > 0 ? 'CONFLICT_REVIEW' : null
    if (reviewReason) {
      Object.assign(e, {
        status: 'candidate', lifecycle: 'Draft', verification: 'Unverified', verified: 'unverified', approval: 'Pending',
        approvedBy: null, relatedIds, reviewReason,
      })
    }
    if (restoring) e.restoreOf = restoreOf
    const action = restoring ? 'restore-request' : conflicts.length ? 'add-conflict' : 'add'
    const nextAudit = auditAppend(action, e.id, actor, restoring ? `${restoreOf} ${opts.reason.trim()}` : relatedIds.join(',') || conflicts.join(','))
    const res = commit([...entries, e], nextAudit, decision, opts.writeMemoSource)
    return res.ok ? { ok: true, entry: e, conflicts, relatedIds, reason: reviewReason } : res
  }

  function add(input, opts = {}) {
    return withWriteLock('add', { entry: input }, opts, (decision) => addLocked(input, opts, decision))
  }

  function verifyLocked(id, opts, decision) {
    const idx = entries.findIndex((x) => x.id === id)
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' }
    const cur = entries[idx]
    if (cur.locked && !(decision.maintenance && opts.force === true)) return { ok: false, code: 'LOCKED', message: '锁定记忆需先解锁' }
    if (opts.reject === true && cur.approval === 'Rejected') return { ok: true, duplicate: true, entry: cur }
    if (historical(cur)) return { ok: false, code: 'RESTORE_REQUIRED', message: '历史条目需显式提议恢复并审核新候选' }
    if (opts.reject === true) {
      if (cur.status !== 'candidate') return { ok: false, code: 'CANDIDATE_ONLY' }
      const at = now()
      // 被拒候选不是"归档记忆"：用 invalid + Rejected 与真正的人工归档区分，
      // 避免它出现在归档视图里、被再次提议恢复而形成重复链。审计与防复活照常保留。
      const rejected = {
        ...cur, lifecycle: 'Expired', status: 'invalid', verification: 'Unverified', verified: 'unverified',
        approval: 'Rejected', approvedBy: null, invalidAt: at, expiredAt: at, updatedAt: at,
      }
      const res = commit(entries.map((x, i) => (i === idx ? rejected : x)), auditAppend('reject', id, decision.actor, opts.reason), decision)
      return res.ok ? { ok: true, entry: rejected } : res
    }
    // SECURITY: title/content edits are pre-approval only. Active/locked/archived/
    // superseded rows must use supersede so their history and reason are preserved.
    const editsText = opts.title !== undefined || opts.content !== undefined
    if (editsText && cur.status !== 'candidate') return { ok: false, code: 'CANDIDATE_ONLY', message: '仅候选记忆可编辑正文或标题；已生效条目请走 supersede' }
    let nextTitle = cur.title
    let nextContent = cur.content
    if (opts.title !== undefined) {
      if (typeof opts.title !== 'string') return { ok: false, code: 'INVALID', message: 'title 必须是字符串' }
      nextTitle = opts.title.trim().slice(0, 200)
    }
    if (opts.content !== undefined) {
      if (typeof opts.content !== 'string') return { ok: false, code: 'INVALID', message: 'content 必须是字符串' }
      nextContent = opts.content.trim().slice(0, 2000)
      if (!nextContent) return { ok: false, code: 'INVALID', message: 'content 不能为空' }
    }
    const nextLayer = MEMORY_LAYERS.includes(opts.layer) ? opts.layer : cur.layer
    const nextKind = MEMORY_KINDS.includes(opts.kind) ? opts.kind : (cur.kind ?? cur.type)
    if (!layerAllowsType(nextLayer, nextKind)) {
      return { ok: false, code: 'INVALID', message: `层级 ${nextLayer} 不允许类型 ${nextKind}` }
    }
    if (isImportedMemo(cur)) {
      if (nextTitle !== cur.title || nextContent !== cur.content || nextLayer !== cur.layer || nextKind !== (cur.kind ?? cur.type)) {
        return { ok: false, code: 'IMPORT_NEW_VERSION_REQUIRED' }
      }
      if (entries.some((row) => row.id !== id && row.status === 'active' && sameMemo(cur, row))) {
        return { ok: false, code: 'USE_SUPERSEDE' }
      }
      if (opts.scope === 'global' || (opts.projectId && opts.projectId !== cur.projectId)) {
        return { ok: false, code: 'SOURCE_SCOPE_REQUIRED' }
      }
    }
    let nextScope = cur.scope ?? 'project'
    let nextProjectId = cur.projectId ?? null
    if (opts.scope === 'global' && nextLayer === 'M4') {
      nextScope = 'global'
      nextProjectId = null
    } else if (opts.scope === 'project') {
      nextScope = 'project'
      if (typeof opts.projectId === 'string' && opts.projectId.trim()) nextProjectId = opts.projectId.trim()
    }
    const next = {
      ...cur,
      // Schema v1 reserves an approved system proposal's write to the reviewing user.
      actor: cur.actor === 'system' ? 'user' : cur.actor,
      title: nextTitle,
      content: nextContent,
      layer: nextLayer,
      kind: nextKind,
      type: nextKind,
      scope: nextScope,
      projectId: nextProjectId,
      status: 'active',
      lifecycle: 'Active',
      verified: opts.disputed === true ? 'disputed' : 'verified',
      verification: opts.disputed === true ? 'Disputed' : 'Verified',
      approval: 'Approved',
      approvedBy: 'user',
      updatedAt: now(),
    }
    const res = commit(entries.map((x, i) => (i === idx ? next : x)), auditAppend('verify', id, decision.actor, opts.reason), decision)
    return res.ok ? { ok: true, entry: next } : res
  }

  function verify(id, opts = {}) {
    return withWriteLock('verify', { id, force: opts.force === true }, opts,
      (decision) => verifyLocked(id, opts, decision))
  }

  function setLockLocked(id, locked, opts, decision) {
    const op = locked === true ? 'setLock' : 'unlock'
    const idx = entries.findIndex((x) => x.id === id)
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' }
    const next = {
      ...entries[idx], locked: locked === true,
      lockedBy: locked === true ? decision.actor : null,
      lockedAt: locked === true ? now() : null,
      updatedAt: now(),
    }
    const res = commit(entries.map((x, i) => (i === idx ? next : x)), auditAppend(op, id, decision.actor, opts.reason), decision)
    return res.ok ? { ok: true, entry: next } : res
  }

  function setLock(id, locked, opts = {}) {
    const op = locked === true ? 'setLock' : 'unlock'
    return withWriteLock(op, { id, locked }, opts, (decision) => setLockLocked(id, locked, opts, decision))
  }

  function supersedeLocked(id, input, opts, decision) {
    const old = entries.find((x) => x.id === id)
    if (!old) return { ok: false, code: 'NOT_FOUND' }
    if (old.locked) return { ok: false, code: 'LOCKED', message: '锁定记忆不得被覆盖，请先解锁' }
    const reason = typeof opts.reason === 'string' && opts.reason.trim() ? opts.reason.trim() : null
    if (old.type === 'Decision' && !reason) return { ok: false, code: 'REASON_REQUIRED' }
    if (isImportedMemo(old) && opts.candidateId === undefined) return { ok: false, code: 'IMPORT_NEW_VERSION_REQUIRED' }
    const candidate = opts.candidateId === undefined ? null : entries.find((x) => x.id === opts.candidateId)
    if (opts.candidateId !== undefined && (!candidate || old.status !== 'active' || historical(old)
      || candidate.status !== 'candidate' || candidate.approval !== 'Pending' || candidate.locked
      || !sameMemo(candidate, old) || candidate.source.versionId === old.source.versionId
      || candidate.scope !== old.scope)) {
      return { ok: false, code: 'INVALID_REPLACEMENT_CANDIDATE' }
    }
    // 修订产生新行，但语义归属必须沿用原条目：层级/类别/范围/项目/会话/来源
    // 都不该因为「只改正文」而漂移。只有 input 里显式给的字段才覆盖。
    // 此前这里不继承，projectId 会变成 null，新条目随即被 visibleTo() 排除。
    const at = now()
    const e = normalizeEntry({
      layer: old.layer,
      kind: old.kind ?? old.type,
      type: old.type,
      scope: old.scope,
      projectId: old.projectId,
      sessionId: old.sessionId,
      source: old.source,
      ...(candidate ? {} : input),
      actor: decision.actor,
      supersedes: id,
      ...(candidate ? { content: candidate.content, title: candidate.title, source: candidate.source } : {}),
      version: old.version + 1,
    }, at)
    e.id = candidate?.id ?? `mem-${crypto.randomUUID()}`
    e.logicalId = old.logicalId ?? old.id
    Object.assign(e, { status: 'active', lifecycle: 'Active', verified: 'verified', verification: 'Verified', approval: 'Approved', approvedBy: decision.actor === 'user' ? 'user' : null, changeReason: reason, validAt: at, createdAt: candidate?.createdAt ?? at, updatedAt: at })
    const nextOld = {
      ...old, status: 'superseded', lifecycle: 'Superseded', supersededBy: e.id,
      invalidAt: Number.isSafeInteger(old.invalidAt) ? old.invalidAt : at, expiredAt: at, updatedAt: at,
    }
    const nextEntries = entries.map((row) => {
      if (row.id === id) return nextOld
      if (row.id === candidate?.id) return e
      return row
    })
    if (!candidate) nextEntries.push(e)
    const res = commit(nextEntries, auditAppend('supersede', e.id, decision.actor, reason), decision)
    return res.ok ? { ok: true, entry: e, previous: nextOld } : res
  }

  function supersede(id, input, opts = {}) {
    return withWriteLock('supersede', { id, reason: opts.reason }, opts,
      (decision) => supersedeLocked(id, input, opts, decision))
  }

  function terminalLocked(id, status, opts, decision) {
    const idx = entries.findIndex((x) => x.id === id)
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' }
    if (entries[idx].locked) return { ok: false, code: 'LOCKED' }
    const cur = entries[idx]
    // 已归档/已失效的行再做终态操作是空操作（避免反复刷新 expiredAt 与拒绝窗口）；
    // 但 superseded 只是"被新版本替代"，仍应允许人工归档清理。
    if (cur.status === 'archived' || cur.status === 'invalid') return { ok: true, duplicate: true, entry: cur }
    const rejected = cur.status === 'candidate'
    const lifecycle = status === 'archive' ? 'Archived' : 'Expired'
    const next = {
      ...cur, status: status === 'archive' ? 'archived' : 'invalid', lifecycle,
      approval: rejected ? 'Rejected' : cur.approval,
      approvedBy: rejected ? null : cur.approvedBy,
      verified: status === 'archive' ? 'unverified' : cur.verified,
      invalidAt: status === 'invalidate' && !Number.isSafeInteger(cur.invalidAt) ? now() : cur.invalidAt,
      archivedAt: status === 'archive' && !Number.isSafeInteger(cur.archivedAt) ? now() : cur.archivedAt,
      expiredAt: now(), archiveReason: typeof opts.reason === 'string' ? opts.reason.slice(0, 200) : null, updatedAt: now(),
    }
    const res = commit(entries.map((x, i) => (i === idx ? next : x)), auditAppend(rejected ? 'reject' : status, id, decision.actor, opts.reason), decision)
    return res.ok ? { ok: true, entry: next } : res
  }

  function terminal(id, status, opts = {}) {
    return withWriteLock(status, { id }, opts, (decision) => terminalLocked(id, status, opts, decision))
  }

  /** Maintenance-only import. Locked records are preserved by id, logicalId and dedupe key. */
  function importSnapshotLocked(snapshot, opts, decision) {
    if (!snapshot || !Array.isArray(snapshot.entries)) return { ok: false, code: 'INVALID' }
    const incoming = snapshot.entries.map((e) => { validateEntry(e); return { ...e } })

    const locked = entries.filter((e) => e.locked)
    const lockedIds = new Set(locked.map((e) => e.id))
    const lockedLogical = new Set(locked.map((e) => e.logicalId).filter(Boolean))
    const lockedKeys = new Set(locked.map((e) => dedupeKeyOf(e)))
    const internal = new Map()
    const seen = []
    for (const e of incoming) {
      const key = dedupeKeyOf(e)
      const content = String(e.content ?? '').trim()
      if (internal.has(key) && internal.get(key) !== content) {
        return { ok: false, code: 'IMPORT_CONFLICT', message: '导入集合内部存在同主题冲突，拒绝静默合并' }
      }
      internal.set(key, content)
      if (seen.some((prev) => isConflict(prev, e))) {
        return { ok: false, code: 'IMPORT_CONFLICT', message: '导入集合内部存在主题冲突，拒绝静默合并' }
      }
      seen.push(e)
    }

    const merged = new Map(entries.map((e) => [e.id, e]))
    let preserved = 0
    let imported = 0
    for (const e of incoming) {
      if (lockedIds.has(e.id) || (e.logicalId && lockedLogical.has(e.logicalId)) || lockedKeys.has(dedupeKeyOf(e))) {
        preserved += 1
        continue
      }
      merged.set(e.id, e)
      imported += 1
    }
    const res = commit([...merged.values()], auditAppend('import', null, decision.actor, `imported=${imported},preserved=${preserved}`), decision)
    return res.ok ? { ok: true, imported, preserved } : res
  }

  function importSnapshot(snapshot, opts = {}) {
    return withWriteLock(opts.restore === true ? 'restore' : 'import', { snapshot }, opts,
      (decision) => importSnapshotLocked(snapshot, opts, decision))
  }

  /** Maintenance-only exact restore. Runs through the same lock/COW/epoch commit path. */
  function replaceSnapshotLocked(snapshot, opts, decision) {
    // RECOVERY: validate the complete snapshot before commit so a bad backup cannot
    // partially replace a healthy store. Maintenance authority is checked above.
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.entries)) return { ok: false, code: 'INVALID' }
    const next = snapshot.entries.map((e) => { validateEntry(e); return { ...e } })
    // SECURITY: 恢复不得成为修改或删除锁定条目的旁路。锁定行必须原样存在。
    const incomingById = new Map(next.map((e) => [e.id, e]))
    for (const cur of entries.filter((e) => e.locked)) {
      const kept = incomingById.get(cur.id)
      if (!kept) return { ok: false, code: 'LOCKED', locked: cur.id, message: '备份缺少锁定条目，拒绝恢复' }
      if (!isDeepStrictEqual(kept, cur)) {
        return { ok: false, code: 'LOCKED', locked: cur.id, message: '备份会改动锁定条目，拒绝恢复' }
      }
    }
    const ids = new Set()
    for (const e of next) {
      if (ids.has(e.id)) return { ok: false, code: 'CORRUPT', message: `备份存在重复 id：${e.id}` }
      ids.add(e.id)
    }
    const res = commit(next, auditAppend('restore', null, decision.actor, `entries=${next.length}`), decision)
    return res.ok ? { ok: true, restored: next.length } : res
  }

  function replaceSnapshot(snapshot, opts = {}) {
    return withWriteLock('restore', { snapshot }, opts,
      (decision) => replaceSnapshotLocked(snapshot, opts, decision))
  }

  // 原实现对全部条目做 O(n²) 配对，每对内部还要 tokenize 两条，
  // 1000 条实测 3.27s、10000 条直接 OOM/超时；而 /status、/list、service.status 都会走这里。
  // 改为先按 (layer|type|projectId) 分组（isConflict 本就要求这三项相同），再设配对硬上限。
  const CONFLICT_MAX_PAIRS = 20000
  function conflicts() {
    refreshForRead()
    const out = []
    const groups = new Map()
    for (const e of entries) {
      const k = `${e.layer ?? ''}|${e.type ?? ''}|${e.projectId ?? ''}`
      let list = groups.get(k)
      if (!list) { list = []; groups.set(k, list) }
      list.push(e)
    }
    let pairs = 0
    let truncated = false
    for (const list of groups.values()) {
      if (list.length < 2) continue
      for (let i = 0; i < list.length && !truncated; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          if (pairs >= CONFLICT_MAX_PAIRS) { truncated = true; break }
          pairs += 1
          if (isConflict(list[i], list[j])) {
            out.push({ a: list[i].id, b: list[j].id, key: dedupeKeyOf(list[i]) })
          }
        }
      }
      if (truncated) break
    }
    out.scannedPairs = pairs
    out.truncated = truncated
    return out
  }

  function snapshot() {
    refreshForRead()
    // 状态查询不做冲突扫描。
    // conflicts 需要两两 tokenize，即使分组+上限，1000 条实测仍要 1.4 s、10000 条 2.7 s，
    // 而 /status、/list、service.status 每次都会走到这里，属于纯浪费。
    // 冲突分析改由 checkMemory（/checkup）按需做，那里本来就有 MAX_PAIR_CHECKS 上限。
    return {
      version: MEMORY_VERSION, file: target, epoch: diskEpoch,
      entries: entries.length, audit: audit.length,
      counts: {
        active: entries.filter((e) => e.status === 'active').length,
        candidate: entries.filter((e) => e.status === 'candidate').length,
        superseded: entries.filter((e) => e.status === 'superseded').length,
        archived: entries.filter((e) => e.status === 'archived').length,
        invalid: entries.filter((e) => e.status === 'invalid').length,
        locked: entries.filter((e) => e.locked).length,
      },
      conflicts: [], conflictTotal: null,
      conflictScan: { skipped: true, reason: 'USE_CHECKUP' },
      lastAuditAt: audit.length ? audit[audit.length - 1].at : null, halted,
    }
  }

  function close() {
    if (closed) return { ok: true, duplicate: true }
    closed = true
    if (registryToken && registry.get(key) === registryToken) registry.delete(key)
    if (!lock) return { ok: true }
    try { lock.release(); return { ok: true } } catch (e) {
      return { ok: false, code: e?.code ?? 'LOCK_RELEASE_FAILED', message: String(e?.message ?? e) }
    }
  }

  try {
    if (exclusive) assertNoTmp()
    load()
    if (exclusive) diskEpoch = lock.epoch
  } catch (e) {
    if (registryToken && registry.get(key) === registryToken) registry.delete(key)
    try { lock?.release() } catch {}
    throw e
  }

  // 无收窄过滤时复用同一份语料索引；带过滤的查询由 searchEntries 现建（索引不跨集合复用）。
  const corpusIndex = () => {
    if (!searchCache || searchCache.source !== entries) {
      searchCache = { source: entries, index: buildSearchIndex(entries) }
    }
    return searchCache.index
  }
  const hasNarrowing = (q) => ['projectId', 'sessionId', 'taskId', 'type', 'status', 'layer'].some((k) => q?.[k])
    || Number.isFinite(q?.from) || Number.isFinite(q?.to)
  // 检索引擎由调用方显式选择；插件把配置里的 searchEngine 一路传下来，避免 UI 与模型工具用两套算法。
  const searchWith = searchEngine === 'lexical-v1' ? searchEntriesLegacy : searchEntries

  return {
    add, verify, setLock, supersede,
    reject: (id, opts) => verify(id, { ...opts, reject: true }),
    archive: (id, opts) => terminal(id, 'archive', opts),
    invalidate: (id, opts) => terminal(id, 'invalidate', opts),
    importSnapshot, replaceSnapshot, conflicts,
    list: (filter = {}) => {
      refreshForRead()
      return searchWith(entries, { ...filter, q: filter.q ?? '' }, hasNarrowing(filter) ? null : corpusIndex())
    },
    search: (query = {}) => {
      refreshForRead()
      return searchWith(entries, query, hasNarrowing(query) ? null : corpusIndex())
    },
    all: () => { refreshForRead(); return entries.slice() },
    snapshot,
    rebuildIndex: () => {
      refreshForRead()
      indexCache = buildIndex(entries)
      return { tokens: indexCache.size, entries: entries.length }
    },
    close,
    writerInfo: () => ({
      canonical: target, token: (txLock ?? lock)?.token ?? null, epoch: diskEpoch,
      gate: gate.actor, lockMode, activeLock: Boolean(txLock ?? lock),
    }),
  }
}
