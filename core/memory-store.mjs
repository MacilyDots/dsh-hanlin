// Shared Hanlin memory store: COW transaction, cross-process fencing, trusted WriteGate.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  normalizeEntry, validateEntry, dedupeKeyOf, isConflict, searchEntries, buildIndex,
  layerAllowsType, MEMORY_LAYERS, MEMORY_KINDS,
} from './memory-model.mjs'
import { acquireWriterLock, canonicalKey } from './file-lock.mjs'
import { createWriteGate, ACTOR_RANK } from './policy.mjs'

export const MEMORY_VERSION = 1
export const MAX_ENTRIES = 5000
export const MAX_AUDIT = 1000

const WRITER_KEY = Symbol.for('dsh-hanlin.memory.writer.v1')

export function openMemoryStore({
  file,
  fsImpl = fs,
  now = Date.now,
  maxEntries = MAX_ENTRIES,
  gate = createWriteGate({ actor: 'system', confirmed: false, source: 'unspecified' }),
} = {}) {
  if (typeof file !== 'string' || !file) throw new Error('记忆库缺文件路径')
  if (!gate || typeof gate.decide !== 'function') throw new Error('WriteGate 无效')
  const key = canonicalKey(file, fsImpl)
  const registry = (() => {
    if (!(globalThis[WRITER_KEY] instanceof Map)) globalThis[WRITER_KEY] = new Map()
    return globalThis[WRITER_KEY]
  })()
  if (registry.has(key)) throw Object.assign(new Error('记忆库已有活跃写者'), { code: 'LOCK_HELD' })

  let lock
  try { lock = acquireWriterLock({ file, fsImpl }) } catch (e) {
    if (e?.code === 'LOCK_HELD') throw e
    throw Object.assign(new Error(`无法获取写入锁：${e?.message ?? e}`), { code: 'LOCK_UNKNOWN' })
  }
  const token = { key, openedAt: now() }
  registry.set(key, token)
  const target = lock.canonical
  const dir = path.dirname(target)
  const base = path.basename(target)
  const tmpPrefix = `${base.toLowerCase()}.`
  let entries = []
  let audit = []
  let closed = false
  let halted = null
  let indexCache = null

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

  function load() {
    assertNoTmp()
    let raw
    try { raw = fsImpl.readFileSync(target, 'utf8') } catch (e) {
      if (e?.code === 'ENOENT') { entries = []; audit = []; return }
      throw new Error('记忆库不可读，已暂停', { cause: e })
    }
    let data
    try { data = JSON.parse(raw) } catch (e) { throw new Error('记忆库不可解析，已暂停', { cause: e }) }
    if (data?.version !== MEMORY_VERSION || !Array.isArray(data.entries)) throw new Error('记忆库格式非法，已暂停')
    const ids = new Set()
    for (const e of data.entries) {
      validateEntry(e)
      if (ids.has(e.id)) throw new Error(`记忆库存在重复 id：${e.id}，已暂停`)
      ids.add(e.id)
    }
    entries = data.entries
    audit = Array.isArray(data.audit) ? data.audit.slice(-MAX_AUDIT) : []
    indexCache = null
  }

  function writePayload(nextEntries, nextAudit) {
    const payload = JSON.stringify({ version: MEMORY_VERSION, epoch: lock.epoch, entries: nextEntries, audit: nextAudit }, null, 2)
    const tmp = `${target}.${crypto.randomUUID()}.tmp`
    try {
      fsImpl.mkdirSync(dir, { recursive: true })
      const fd = fsImpl.openSync(tmp, 'wx', 0o600)
      try {
        fsImpl.writeFileSync(fd, payload, 'utf8')
        if (typeof fsImpl.fsyncSync === 'function') fsImpl.fsyncSync(fd)
      } finally { fsImpl.closeSync(fd) }
      lock.assert()
      fsImpl.renameSync(tmp, target)
    } catch (e) {
      halted = String(e?.message ?? e).slice(0, 200)
      throw new Error('记忆库写入失败，已暂停；临时文件已保留，需人工核对', { cause: e })
    }
  }

  function authorize(operation, payload, callGate) {
    if (closed) return { ok: false, code: 'CLOSED', message: '记忆库已关闭' }
    if (halted) return { ok: false, code: 'HALTED', message: `记忆库已暂停：${halted}` }
    // Instance gate is the ceiling; a call gate may only narrow authority.
    const ceiling = gate.decide(operation, payload)
    if (!ceiling.ok) return ceiling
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
      if (invoked.maintenance === true && ceiling.maintenance !== true) {
        return { ok: false, code: 'MAINTENANCE_REQUIRED' }
      }
      effective = invoked
    }
    try { lock.assert() } catch (e) {
      halted = String(e?.message ?? e)
      return { ok: false, code: e?.code ?? 'LOCK_LOST' }
    }
    return effective
  }

  function commit(nextEntries, nextAudit, decision) {
    if (!decision?.ok) return { ok: false, code: decision?.code ?? 'DENIED' }
    for (const e of nextEntries) validateEntry(e)
    if (nextEntries.length > maxEntries) return { ok: false, code: 'CAPACITY', message: `记忆条目已达上限 ${maxEntries}` }
    // RECOVERY: durable write happens before memory promotion. If the lock was lost
    // mid-commit, halt instead of serving an in-memory state the disk may not own.
    writePayload(nextEntries, nextAudit)
    // Disk commit succeeded first; only now promote the authoritative in-memory state.
    entries = nextEntries
    audit = nextAudit
    indexCache = null
    try { lock.assert() } catch (e) {
      halted = String(e?.message ?? e)
      return { ok: false, code: 'COMMIT_UNCERTAIN', message: '磁盘已提交但写入权在提交后失效，已暂停' }
    }
    return { ok: true }
  }

  const auditAppend = (action, entryId, actor, note) =>
    [...audit, { at: now(), action, entryId: entryId ?? null, actor: actor ?? gate.actor, note: note ? String(note).slice(0, 200) : null }].slice(-MAX_AUDIT)

  function add(input, opts = {}) {
    const decision = authorize('add', { entry: input }, opts.gate)
    if (!decision.ok) return decision
    const actor = decision.actor
    const e = normalizeEntry({ ...input, actor }, now())
    e.id = `mem-${crypto.randomUUID()}`
    e.logicalId = e.logicalId ?? e.id
    e.createdAt = now()
    e.updatedAt = e.createdAt
    e.approvedBy = actor === 'user' && decision.confirmed === true ? 'user' : null
    if (actor === 'model') e.status = 'candidate'
    const keyOfEntry = dedupeKeyOf(e)
    const same = entries.filter((x) => dedupeKeyOf(x) === keyOfEntry)
    const exact = same.find((x) => x.status === 'active' && x.content.trim() === e.content.trim())
    if (exact && actor !== 'model') return { ok: true, duplicate: true, entry: exact }
    const locked = same.find((x) => x.locked && ['active', 'candidate'].includes(x.status))
    if (locked) return { ok: false, code: 'LOCKED', locked: locked.id, message: '同主题已存在锁定记忆，拒绝静默覆盖' }
    const sameTopic = entries.filter((x) => x.status === 'active' && x.layer === e.layer && x.type === e.type
      && (x.projectId ?? '') === (e.projectId ?? ''))
    const conflicts = sameTopic.filter((x) => isConflict(x, e)).map((x) => x.id)
    if (conflicts.length > 0 || actor === 'model') {
      e.status = 'candidate'; e.lifecycle = 'Draft'
      if (actor === 'model') { e.verification = 'Unverified'; e.approval = 'Pending'; e.verified = 'unverified' }
    }
    const nextAudit = auditAppend(conflicts.length ? 'add-conflict' : 'add', e.id, actor, conflicts.join(','))
    const res = commit([...entries, e], nextAudit, decision)
    return res.ok ? { ok: true, entry: e, conflicts } : res
  }

  function verify(id, opts = {}) {
    const decision = authorize('verify', { id, force: opts.force === true }, opts.gate)
    if (!decision.ok) return decision
    const idx = entries.findIndex((x) => x.id === id)
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' }
    const cur = entries[idx]
    if (cur.locked && !(decision.maintenance && opts.force === true)) return { ok: false, code: 'LOCKED', message: '锁定记忆需先解锁' }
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

  function setLock(id, locked, opts = {}) {
    const op = locked === true ? 'setLock' : 'unlock'
    const decision = authorize(op, { id, locked }, opts.gate)
    if (!decision.ok) return decision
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

  function supersede(id, input, opts = {}) {
    const decision = authorize('supersede', { id, reason: opts.reason }, opts.gate)
    if (!decision.ok) return decision
    const old = entries.find((x) => x.id === id)
    if (!old) return { ok: false, code: 'NOT_FOUND' }
    if (old.locked) return { ok: false, code: 'LOCKED', message: '锁定记忆不得被覆盖，请先解锁' }
    const reason = typeof opts.reason === 'string' && opts.reason.trim() ? opts.reason.trim() : null
    if (old.type === 'Decision' && !reason) return { ok: false, code: 'REASON_REQUIRED' }
    const e = normalizeEntry({ ...input, actor: decision.actor, supersedes: id, version: old.version + 1 }, now())
    e.id = `mem-${crypto.randomUUID()}`
    e.logicalId = old.logicalId ?? old.id
    Object.assign(e, { status: 'active', lifecycle: 'Active', verified: 'verified', verification: 'Verified', approval: 'Approved', approvedBy: decision.actor === 'user' ? 'user' : null, changeReason: reason, validAt: now(), createdAt: now(), updatedAt: now() })
    const nextOld = {
      ...old, status: 'superseded', lifecycle: 'Superseded', supersededBy: e.id,
      invalidAt: Number.isSafeInteger(old.invalidAt) ? old.invalidAt : now(), expiredAt: now(), updatedAt: now(),
    }
    const res = commit(entries.map((x) => (x.id === id ? nextOld : x)).concat([e]), auditAppend('supersede', e.id, decision.actor, reason), decision)
    return res.ok ? { ok: true, entry: e, previous: nextOld } : res
  }

  function terminal(id, status, opts = {}) {
    const decision = authorize(status, { id }, opts.gate)
    if (!decision.ok) return decision
    const idx = entries.findIndex((x) => x.id === id)
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' }
    if (entries[idx].locked) return { ok: false, code: 'LOCKED' }
    const cur = entries[idx]
    const lifecycle = status === 'archive' ? 'Archived' : 'Expired'
    const next = {
      ...cur, status: status === 'archive' ? 'archived' : 'invalid', lifecycle,
      verified: status === 'archive' ? 'unverified' : cur.verified,
      invalidAt: status === 'invalidate' && !Number.isSafeInteger(cur.invalidAt) ? now() : cur.invalidAt,
      archivedAt: status === 'archive' && !Number.isSafeInteger(cur.archivedAt) ? now() : cur.archivedAt,
      expiredAt: now(), archiveReason: typeof opts.reason === 'string' ? opts.reason.slice(0, 200) : null, updatedAt: now(),
    }
    const res = commit(entries.map((x, i) => (i === idx ? next : x)), auditAppend(status, id, decision.actor, opts.reason), decision)
    return res.ok ? { ok: true, entry: next } : res
  }

  /** Maintenance-only import. Locked records are preserved by id, logicalId and dedupe key. */
  function importSnapshot(snapshot, opts = {}) {
    const decision = authorize(opts.restore === true ? 'restore' : 'import', { snapshot }, opts.gate)
    if (!decision.ok) return decision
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

  /** Maintenance-only exact restore. Runs through the same lock/COW/epoch commit path. */
  function replaceSnapshot(snapshot, opts = {}) {
    const decision = authorize('restore', { snapshot }, opts.gate)
    if (!decision.ok) return decision
    // RECOVERY: validate the complete snapshot before commit so a bad backup cannot
    // partially replace a healthy store. Maintenance authority is checked above.
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.entries)) return { ok: false, code: 'INVALID' }
    const next = snapshot.entries.map((e) => { validateEntry(e); return { ...e } })
    const ids = new Set()
    for (const e of next) {
      if (ids.has(e.id)) return { ok: false, code: 'CORRUPT', message: `备份存在重复 id：${e.id}` }
      ids.add(e.id)
    }
    const res = commit(next, auditAppend('restore', null, decision.actor, `entries=${next.length}`), decision)
    return res.ok ? { ok: true, restored: next.length } : res
  }

  function conflicts() {
    const out = []
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        if (isConflict(entries[i], entries[j])) out.push({ a: entries[i].id, b: entries[j].id, key: dedupeKeyOf(entries[i]) })
      }
    }
    return out
  }

  function snapshot() {
    return {
      version: MEMORY_VERSION, file: target, epoch: lock.epoch,
      entries: entries.length, audit: audit.length,
      counts: {
        active: entries.filter((e) => e.status === 'active').length,
        candidate: entries.filter((e) => e.status === 'candidate').length,
        superseded: entries.filter((e) => e.status === 'superseded').length,
        archived: entries.filter((e) => e.status === 'archived').length,
        invalid: entries.filter((e) => e.status === 'invalid').length,
        locked: entries.filter((e) => e.locked).length,
      },
      conflicts: conflicts(), lastAuditAt: audit.length ? audit[audit.length - 1].at : null, halted,
    }
  }

  function close() {
    if (closed) return { ok: true, duplicate: true }
    closed = true
    if (registry.get(key) === token) registry.delete(key)
    try { lock.release(); return { ok: true } } catch (e) {
      return { ok: false, code: e?.code ?? 'LOCK_RELEASE_FAILED', message: String(e?.message ?? e) }
    }
  }

  try { load() } catch (e) {
    registry.delete(key)
    try { lock.release() } catch {}
    throw e
  }

  return {
    add, verify, setLock, supersede,
    archive: (id, opts) => terminal(id, 'archive', opts),
    invalidate: (id, opts) => terminal(id, 'invalidate', opts),
    importSnapshot, replaceSnapshot, conflicts,
    list: (filter = {}) => searchEntries(entries, { ...filter, q: filter.q ?? '' }),
    search: (query = {}) => searchEntries(entries, query),
    all: () => entries.slice(),
    snapshot,
    rebuildIndex: () => { indexCache = buildIndex(entries); return { tokens: indexCache.size, entries: entries.length } },
    close,
    writerInfo: () => ({ canonical: lock.canonical, token: lock.token, epoch: lock.epoch, gate: gate.actor }),
  }
}
