import { dedupeKeyOf, isConflict, MEMORY_LAYERS, MEMORY_STATUSES } from './memory-model.mjs'

const MAX_PAIR_CHECKS = 10_000
const MAX_CONFLICT_RESULTS = 100
export const STALE_POLICY_DEFAULTS = Object.freeze({ staleM1Days: 14, expiryWarnDays: 7 })
const DAY_MS = 86_400_000
const STALE_REASON_ORDER = { M1_TASK_STALE: 0, CONFLICT_OLDER_ACTIVE: 1, EXPIRY_BOUNDARY: 2 }

const compareIds = (a, b) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1)
const isOpen = (entry) => entry.status === 'active' || entry.status === 'candidate'

/**
 * Read-only checkup over one in-memory store view. `isAllowed` is the trusted
 * synchronous authorization check (including source revocations); only explicit
 * true admits a row. Nothing is written, reclassified or resolved.
 */
export function checkMemory(store, {
  now = Date.now(), isAllowed = () => false,
  staleM1Days = STALE_POLICY_DEFAULTS.staleM1Days,
  expiryWarnDays = STALE_POLICY_DEFAULTS.expiryWarnDays,
} = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('now 必须是非负整数毫秒时间戳')
  if (typeof isAllowed !== 'function') throw new TypeError('isAllowed 必须是同步授权函数')
  if (!Number.isFinite(staleM1Days) || staleM1Days < 0) throw new RangeError('staleM1Days 必须是非负数')
  if (!Number.isFinite(expiryWarnDays) || expiryWarnDays < 0) throw new RangeError('expiryWarnDays 必须是非负数')
  const staleM1Ms = Math.round(staleM1Days * DAY_MS)
  const expiryWarnMs = Math.round(expiryWarnDays * DAY_MS)

  const visible = store.all().filter((entry) => {
    try { return isAllowed(structuredClone(entry)) === true } catch { return false }
  }).sort(compareIds)
  const byStatus = Object.fromEntries(MEMORY_STATUSES.map((status) => [status, 0]))
  const byLayer = Object.fromEntries(MEMORY_LAYERS.map((layer) => [layer, 0]))
  const archives = []
  const expiredCandidates = []
  const candidateBacklog = []
  const staleCandidates = []
  const staleSeen = new Set()
  const addStale = (row) => {
    const key = `${row.id}|${row.reasonCode}|${row.boundary ?? ''}`
    if (staleSeen.has(key)) return
    staleSeen.add(key)
    staleCandidates.push(row)
  }
  const duplicateGroups = new Map()
  const topics = new Map()
  let locked = 0

  for (const entry of visible) {
    const { id, layer, type, status, lifecycle, invalidAt } = entry
    if (byStatus[status] !== undefined) byStatus[status] += 1
    if (byLayer[layer] !== undefined) byLayer[layer] += 1
    if (entry.locked) locked += 1

    if (status === 'candidate') {
      const createdAt = Number.isSafeInteger(entry.createdAt) ? entry.createdAt : null
      candidateBacklog.push({
        id, createdAt, ageMs: createdAt === null ? null : Math.max(0, now - createdAt), approval: entry.approval ?? null,
      })
      if (Number.isSafeInteger(invalidAt) && invalidAt <= now) expiredCandidates.push({ id, invalidAt })
    }
    if (status === 'active' && (lifecycle ?? 'Active') === 'Active'
      && Number.isSafeInteger(invalidAt) && invalidAt <= now) {
      archives.push({ id, invalidAt })
    }
    const isActive = status === 'active' && (lifecycle ?? 'Active') === 'Active'
    if (isActive && layer === 'M1') {
      const seenAt = Number.isSafeInteger(entry.updatedAt) ? entry.updatedAt
        : (Number.isSafeInteger(entry.createdAt) ? entry.createdAt : null)
      if (seenAt !== null && now - seenAt > staleM1Ms) {
        const ageDays = Math.floor((now - seenAt) / DAY_MS)
        addStale({
          id, reasonCode: 'M1_TASK_STALE', recommendedAction: 'review',
          layer, updatedAt: seenAt, ageDays,
          message: `M1 进行态任务已 ${ageDays} 天未更新（阈值 ${staleM1Days} 天），建议人工复核是否归档。`,
        })
      }
    }
    if (isActive) {
      for (const boundary of ['expiredAt', 'invalidAt']) {
        const at = entry[boundary]
        if (!Number.isSafeInteger(at) || at > now + expiryWarnMs) continue
        const kind = boundary === 'expiredAt' ? '系统过期' : '业务失效'
        const reached = at <= now
        const daysLeft = Math.ceil((at - now) / DAY_MS)
        addStale({
          id, reasonCode: 'EXPIRY_BOUNDARY', recommendedAction: 'archive', layer, boundary, boundaryAt: at,
          alreadyReached: reached, daysLeft,
          message: reached
            ? `条目已到达${kind}边界（${at}），建议人工确认后归档。`
            : `条目将在 ${daysLeft} 天后到达${kind}边界（${at}），建议提前复核并归档。`,
        })
      }
    }

    if (!isOpen(entry)) continue
    // Duplicates match add: same scope. Conflicts match isConflict: scope is not compared.
    const dedupeKey = dedupeKeyOf(entry)
    const duplicateKey = JSON.stringify([entry.scope ?? 'project', dedupeKey])
    if (!duplicateGroups.has(duplicateKey)) duplicateGroups.set(duplicateKey, [])
    duplicateGroups.get(duplicateKey).push(id)
    const topic = JSON.stringify([layer, type, entry.projectId ?? ''])
    if (!topics.has(topic)) topics.set(topic, [])
    topics.get(topic).push({ entry, dedupeKey })
  }

  archives.sort((a, b) => (a.invalidAt - b.invalidAt) || compareIds(a, b))
  expiredCandidates.sort((a, b) => (a.invalidAt - b.invalidAt) || compareIds(a, b))
  candidateBacklog.sort((a, b) => ((a.createdAt ?? Infinity) - (b.createdAt ?? Infinity)) || compareIds(a, b))
  const { potentialConflicts, conflictScan } = scanConflicts(topics)
  // 同题冲突组中较旧的 Active 条目：只提建议（supersede / archive），绝不自动改写。
  const byId = new Map(visible.map((entry) => [entry.id, entry]))
  const olderToNewer = new Map()
  const stampOf = (entry) => (Number.isSafeInteger(entry.updatedAt) ? entry.updatedAt
    : (Number.isSafeInteger(entry.createdAt) ? entry.createdAt : 0))
  for (const pair of potentialConflicts) {
    const a = byId.get(pair.a)
    const b = byId.get(pair.b)
    if (!a || !b) continue
    if (a.status !== 'active' || b.status !== 'active') continue
    if ((a.lifecycle ?? 'Active') !== 'Active' || (b.lifecycle ?? 'Active') !== 'Active') continue
    const sa = stampOf(a)
    const sb = stampOf(b)
    if (sa === sb) continue
    const older = sa < sb ? a : b
    const newer = sa < sb ? b : a
    if (!olderToNewer.has(older.id) || stampOf(byId.get(olderToNewer.get(older.id))) < stampOf(newer)) {
      olderToNewer.set(older.id, newer.id)
    }
  }
  for (const [olderId, newerId] of olderToNewer) {
    addStale({
      id: olderId, reasonCode: 'CONFLICT_OLDER_ACTIVE', recommendedAction: 'supersede',
      layer: byId.get(olderId)?.layer ?? null, newerId,
      message: `与较新条目 ${newerId} 同题冲突，建议人工确认后执行 supersede（或 archive）。`,
    })
  }
  staleCandidates.sort((a, b) => (STALE_REASON_ORDER[a.reasonCode] - STALE_REASON_ORDER[b.reasonCode])
    || compareIds(a, b) || String(a.boundary ?? '').localeCompare(String(b.boundary ?? '')))

  return {
    ok: true,
    checkedAt: now,
    duplicates: [...duplicateGroups.values()].filter((ids) => ids.length > 1),
    archiveCandidates: archives.map(({ id }) => id),
    expiredCandidates,
    candidateBacklog,
    staleCandidates,
    stalePolicy: { staleM1Days, expiryWarnDays },
    potentialConflicts,
    conflictScan,
    stats: { total: visible.length, locked, byStatus, byLayer },
  }
}

function scanConflicts(topics) {
  const potentialConflicts = []
  let totalPairs = 0
  for (const rows of topics.values()) totalPairs += rows.length * (rows.length - 1) / 2
  // 原来直接调 isConflict，而 isConflict 用含中文单字的 tokenize，
  // 同项目中文条目共享 2 个汉字就判冲突。实机 50 条库报出 totalPairs=50 / matchedPairs=50，
  // 即"每一对都是冲突"，这个体检信号等于没有信息量。
  // 改为与 AMC 注入一致的"同题冲突"口径：同层同类型同项目且标题相同、正文不同。
  // isConflict 仍保留在 add 的写入防线里，那里是"拦住可疑写入"，宽一点可以接受；
  // 体检是"给用户看的清单"，必须准。
  const sameTopic = (a, b) => a && b
    && a.layer === b.layer
    && (a.kind ?? a.type) === (b.kind ?? b.type)
    && (a.projectId ?? '') === (b.projectId ?? '')
    && String(a.title ?? '').trim() === String(b.title ?? '').trim()
    && String(a.content ?? '').trim() !== String(b.content ?? '').trim()

  let checkedPairs = 0
  let matchedPairs = 0
  // ponytail: pair checks capped for a synchronous caller; use a token index if full coverage at capacity is required.
  scan: for (const rows of topics.values()) {
    for (let i = 0; i < rows.length; i += 1) {
      for (let j = i + 1; j < rows.length; j += 1) {
        if (checkedPairs === MAX_PAIR_CHECKS) break scan
        const a = rows[i]
        const b = rows[j]
        checkedPairs += 1
        if (a.dedupeKey === b.dedupeKey || !sameTopic(a.entry, b.entry)) continue
        matchedPairs += 1
        if (potentialConflicts.length < MAX_CONFLICT_RESULTS) potentialConflicts.push({ a: a.entry.id, b: b.entry.id })
      }
    }
  }

  return {
    potentialConflicts,
    conflictScan: { totalPairs, checkedPairs, matchedPairs, complete: checkedPairs === totalPairs },
  }
}
