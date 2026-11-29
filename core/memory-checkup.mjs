import { dedupeKeyOf, isConflict, MEMORY_LAYERS, MEMORY_STATUSES } from './memory-model.mjs'

const MAX_PAIR_CHECKS = 10_000
const MAX_CONFLICT_RESULTS = 100

const compareIds = (a, b) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1)
const isOpen = (entry) => entry.status === 'active' || entry.status === 'candidate'

/**
 * Read-only checkup over one in-memory store view. `isAllowed` is the trusted
 * synchronous authorization check (including source revocations); only explicit
 * true admits a row. Nothing is written, reclassified or resolved.
 */
export function checkMemory(store, { now = Date.now(), isAllowed = () => false } = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('now 必须是非负整数毫秒时间戳')
  if (typeof isAllowed !== 'function') throw new TypeError('isAllowed 必须是同步授权函数')

  const visible = store.all().filter((entry) => {
    try { return isAllowed(structuredClone(entry)) === true } catch { return false }
  }).sort(compareIds)
  const byStatus = Object.fromEntries(MEMORY_STATUSES.map((status) => [status, 0]))
  const byLayer = Object.fromEntries(MEMORY_LAYERS.map((layer) => [layer, 0]))
  const archives = []
  const expiredCandidates = []
  const candidateBacklog = []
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

    if (!isOpen(entry)) continue
    // Duplicates match add(): same scope. Conflicts match isConflict(): scope is not compared.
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

  return {
    ok: true,
    checkedAt: now,
    duplicates: [...duplicateGroups.values()].filter((ids) => ids.length > 1),
    archiveCandidates: archives.map(({ id }) => id),
    expiredCandidates,
    candidateBacklog,
    potentialConflicts,
    conflictScan,
    stats: { total: visible.length, locked, byStatus, byLayer },
  }
}

function scanConflicts(topics) {
  const potentialConflicts = []
  let totalPairs = 0
  for (const rows of topics.values()) totalPairs += rows.length * (rows.length - 1) / 2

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
        if (a.dedupeKey === b.dedupeKey || !isConflict(a.entry, b.entry)) continue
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
