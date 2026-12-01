// Minimal explicit handoff: export a five-part task card from authorized
// memory, reload it into a new session only when every item's source is still
// traceable and still eligible under the *loading* session's authorization.
//
// Design constraints:
// - The user triggers export and load explicitly (service methods / routes).
// - Export filters by the exporting session's authorization and project scope.
// - Load re-checks every item against the loading session's scope; an item
//   whose source entry is missing, expired, unapproved, or out of project is
//   dropped, never silently carried.
// - Items without a traceable source id are never carried.
// - Raw evidence text is kept in the item so a later model can re-read it.
import { eligible, isSensitiveText } from './amc-context.mjs'
import { revisionOf } from './bridge.mjs'

export const HANDOFF_VERSION = 1
export const HANDOFF_KEYS = Object.freeze(['objective', 'constraint', 'done', 'next', 'failure'])

const KEY_PATTERNS = [
  ['objective', /(^|\s)objective\b|目标/i],
  ['constraint', /(^|\s)constraint\b|约束/i],
  ['done', /(^|\s)done\b|已完成/i],
  ['next', /(^|\s)next\b|下一步/i],
  ['failure', /(^|\s)failure\b|已知失败|失败经验/i],
]

/** Classify one entry into a handoff slot; unknown entries belong to no slot. */
export function keyForEntry(entry) {
  const text = `${entry?.title ?? ''} ${entry?.content ?? ''}`
  for (const [key, re] of KEY_PATTERNS) if (re.test(text)) return key
  return null
}

const scopeCtx = (projectId) => ({ projectId, visibleProjects: projectId ? [projectId] : [], global: false })

/** Build a handoff from already-authorized entries. Missing slots stay missing. */
export function buildHandoff({ entries, projectId, ownerSessionId, sessionId = null, now = Date.now(), id }) {
  const ctx = scopeCtx(projectId)
  const usable = (entries ?? []).filter((e) => e && e.id && eligible(e, ctx, now))
  const items = []
  for (const key of HANDOFF_KEYS) {
    const entry = usable.find((e) => keyForEntry(e) === key)
    if (!entry) continue
    items.push({
      key,
      text: String(entry.content ?? ''),
      source: {
        entryId: entry.id,
        revision: revisionOf(entry),
        sessionId: entry.source?.sessionId ?? null,
        seq: Number.isSafeInteger(entry.source?.seq) ? entry.source.seq : null,
      },
    })
  }
  return {
    version: HANDOFF_VERSION,
    id: id ?? `handoff-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    projectId: projectId ?? null,
    ownerSessionId: ownerSessionId ?? sessionId ?? null,
    createdAt: now,
    items,
  }
}

/**
 * Validate a handoff for loading under the given project scope.
 * Returns carried items plus a per-item drop reason, never a silent loss.
 */
export function validateHandoff(handoff, { resolveEntry, projectId, now = Date.now() } = {}) {
  if (!handoff || handoff.version !== HANDOFF_VERSION || !Array.isArray(handoff.items)) {
    return { ok: false, code: 'INVALID_HANDOFF' }
  }
  const ctx = scopeCtx(projectId)
  const items = []
  const dropped = []
  for (const item of handoff.items) {
    const key = HANDOFF_KEYS.includes(item?.key) ? item.key : null
    if (!key) { dropped.push({ key: item?.key ?? null, reason: 'UNKNOWN_SLOT' }); continue }
    if (!item?.source?.entryId) { dropped.push({ key, reason: 'NO_SOURCE' }); continue }
    let entry = null
    try { entry = resolveEntry?.(item.source.entryId) ?? null } catch { entry = null }
    if (!entry) { dropped.push({ key, reason: 'SOURCE_MISSING', entryId: item.source.entryId }); continue }
    if (entry.projectId !== projectId) { dropped.push({ key, reason: 'OUT_OF_PROJECT', entryId: entry.id }); continue }
    if (!eligible(entry, ctx, now)) {
      dropped.push({ key, reason: 'NOT_ELIGIBLE', entryId: entry.id, status: entry.status, lifecycle: entry.lifecycle })
      continue
    }
    items.push({
      key,
      text: String(entry.content ?? ''),
      source: { ...item.source, revision: revisionOf(entry) },
    })
  }
  return { ok: items.length > 0, code: items.length > 0 ? undefined : 'NOTHING_TO_CARRY', items, dropped }
}

/** Render the carried slice for a system-prompt context. */
export function renderHandoff(handoff) {
  const id = handoff?.id ?? 'unknown'
  const owner = handoff?.ownerSessionId ?? 'unknown'
  const project = handoff?.projectId ?? 'unknown'
  const lines = [`[HANLIN 交接单 v1 id=${id} owner=${owner} project=${project}]`]
  for (const item of handoff?.items ?? []) {
    // 沿用 AMC 的敏感形态过滤：凭据形态的正文即使有来源也不进上下文。
    if (isSensitiveText(item.text)) continue
    const src = item.source ?? {}
    const ref = `来源 ${src.entryId ?? '?'}${src.revision ? ` rev=${String(src.revision).slice(0, 8)}` : ''}${src.sessionId ? ` session=${src.sessionId}` : ''}`
    lines.push(`[交接 ${item.key}] ${item.text} (${ref})`)
  }
  return lines.length > 1 ? lines.join('\n') : ''
}
