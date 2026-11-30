import { createHash, randomUUID } from 'node:crypto'
import { searchEntries } from './memory-model.mjs'
import { isEffectiveRule } from './rules.mjs'
import { modelGate } from './policy.mjs'

export const BRIDGE_CONTRACT_VERSION = 1
export const BRIDGE_CAPABILITIES = Object.freeze([
  'getCapabilities', 'search', 'getEntry', 'submitCandidate', 'getRuleSnapshot', 'getChangesSince',
])
export const MAX_CHANGE_ENTRIES = 200
export const MAX_SNAPSHOTS = 8
export const BRIDGE_LIMITS = Object.freeze({
  searchLimitMax: 100,
  changePageMax: MAX_CHANGE_ENTRIES,
  snapshotTokenMax: MAX_SNAPSHOTS,
})
export const BRIDGE_ERROR_CODES = Object.freeze([
  'VERSION_MISMATCH', 'UNAUTHORIZED', 'IDENTITY_DENIED', 'CAPABILITY_DENIED', 'TERM_ENDED',
  'INVALID_GRANT', 'SESSION_MISMATCH', 'TERM_MISMATCH', 'STALE_TERM_EPOCH', 'STALE_WRITER_EPOCH',
  'WRITER_EPOCH_UNAVAILABLE', 'RESOLVER_ERROR', 'INVALID', 'NOT_FOUND', 'SCOPE_DENIED',
  'SOURCE_MISMATCH', 'WRITE_FAILED', 'WRITE_ESCALATED', 'STALE_TOKEN', 'TERM_ROLLOVER',
  'SCOPE_CHANGED', 'SEARCH_FAILED', 'BRIDGE_FAILED', 'CLOSED', 'COMMIT_UNCERTAIN',
  'RECENTLY_REJECTED', 'REVIVAL_BLOCKED', 'LOCKED', 'LOCK_LOST', 'HALTED', 'CAPACITY',
])

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = (value) => typeof value === 'string' && value.trim() === value && value.length > 0
const epoch = (value) => Number.isSafeInteger(value) && value >= 0
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const failure = (code, message = code) => ({ ok: false, error: { code, message } })
const pick = (value, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key))
  .map((key) => [key, value[key]]))

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (record(value)) {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex')

/** Content revision: stable across clocks and processes, changes whenever the stored row changes. */
export function revisionOf(entry) {
  // 检索结果会附加 score/relevance/coverage/engine/exactMatch 等派生字段。
  // 这些字段不是条目内容的一部分，必须在算 revision 时剥离，否则
  // recheckBeforeReturn 会用"带打分的副本"重算 revision 并误判 BINDING_STALE。
  const { score, relevance, coverage, engine, revision, exactMatch, ...content } = entry
  return digest(content).slice(0, 16)
}

const withRevision = (entry) => ({ ...structuredClone(entry), revision: revisionOf(entry) })
const visible = (entry, access) => (entry.scope === 'global'
  ? access.global
  : (entry.scope ?? 'project') === 'project' && nonempty(entry.projectId)
    && access.visibleProjects.includes(entry.projectId))
const fenceFields = ['sessionId', 'termId', 'termEpoch', 'writerEpoch']
const fenceCodes = ['SESSION_MISMATCH', 'TERM_MISMATCH', 'STALE_TERM_EPOCH', 'STALE_WRITER_EPOCH']
// seq is a source anchor, not an authorization scope; it may advance during one write.
const comparable = (access) => {
  const { seq, ...scope } = access
  return scope
}

/** Pure static capability/version/limit declaration; never touches host authority. */
export function getCapabilities() {
  return {
    ok: true,
    contractVersion: BRIDGE_CONTRACT_VERSION,
    capabilities: [...BRIDGE_CAPABILITIES],
    limits: { ...BRIDGE_LIMITS },
    errorCodes: [...BRIDGE_ERROR_CODES],
    compatibility: {
      supportedVersions: [1],
      currentVersion: 1,
      unknownVersion: 'VERSION_MISMATCH',
      handshakeRequired: true,
      additiveMinorChanges: false,
      note: '仅支持 v1；未知版本一律 VERSION_MISMATCH，不做隐式降级。',
    },
  }
}

/** The host authenticates hostContext separately and resolves the current grant on every call. */
export function createBridge({ store, resolveTrustedContext, search = searchEntries, submit } = {}) {
  if (typeof store?.all !== 'function' || (submit === undefined && typeof store.add !== 'function')) {
    throw new TypeError('Bridge 需要公开 memory store 方法')
  }
  if (typeof resolveTrustedContext !== 'function' || typeof search !== 'function'
    || (submit !== undefined && typeof submit !== 'function')) {
    throw new TypeError('Bridge 需要有效的宿主回调')
  }
  const commit = submit ?? ((entry, { gate }) => store.add(entry, { gate, trustedSource: entry.source }))
  const snapshots = new Map()

  async function authorize(fences, capability, hostContext, before) {
    let raw
    try {
      raw = await resolveTrustedContext({ capability, hostContext, ...fences })
    } catch {
      return failure('RESOLVER_ERROR', '宿主授权解析失败')
    }
    if (raw?.ok !== true) {
      return failure(typeof raw?.code === 'string' ? raw.code : 'UNAUTHORIZED',
        typeof raw?.message === 'string' ? raw.message : '宿主拒绝授权')
    }
    if (!['user', 'agent'].includes(raw.identity)) return failure('IDENTITY_DENIED', '宿主身份无效')
    if (raw.active === false || raw.ended === true) return failure('TERM_ENDED', '任期已结束')
    if (raw.active !== true || !nonempty(raw.sessionId) || !nonempty(raw.termId)
      || !epoch(raw.termEpoch) || !epoch(raw.writerEpoch)) {
      return failure('INVALID_GRANT', '宿主未提供有效的活动任期及完整闸门')
    }
    const allowedCapabilities = BRIDGE_CAPABILITIES.filter((item) => Array.isArray(raw.allowedCapabilities)
      && raw.allowedCapabilities.includes(item))
    if (!allowedCapabilities.includes(capability)) return failure('CAPABILITY_DENIED', '该调用方未获此能力授权')
    if (capability === 'submitCandidate' && raw.canSubmitCandidate !== true) {
      return failure('CAPABILITY_DENIED', '该调用方未获候选提交授权')
    }
    const access = {
      identity: raw.identity,
      allowedCapabilities,
      ...pick(raw, fenceFields),
      seq: epoch(raw.seq) ? raw.seq : null,
      projectId: nonempty(raw.projectId) ? raw.projectId : null,
      visibleProjects: [...new Set((Array.isArray(raw.visibleProjects)
        ? raw.visibleProjects : []).filter(nonempty))].sort(),
      global: raw.global === true,
      canSubmitCandidate: raw.canSubmitCandidate === true,
      authorizationRevision: epoch(raw.authorizationRevision) ? raw.authorizationRevision : null,
    }
    if (before && fenceFields.some((field) => before[field] !== access[field])) {
      return failure('TERM_ROLLOVER', '调用期间会话、任期或写入者已切换')
    }
    if (before && canonical(comparable(before)) !== canonical(comparable(access))) {
      return failure('SCOPE_CHANGED', '调用期间授权范围已变化')
    }
    for (const [i, field] of fenceFields.entries()) {
      if (Object.hasOwn(fences, field) && fences[field] !== access[field]) return failure(fenceCodes[i])
    }
    if (typeof store.writerInfo === 'function') {
      if (store.writerInfo().epoch !== access.writerEpoch) {
        return failure('STALE_WRITER_EPOCH', '写入世代已失效')
      }
    } else if (Object.hasOwn(fences, 'writerEpoch') || epoch(raw.writerEpoch)) {
      return failure('WRITER_EPOCH_UNAVAILABLE', 'store 未提供 writerEpoch，无法验证闸门')
    }
    return { ok: true, access }
  }

  function operation(capability, run) {
    return async (request, hostContext) => {
      if (!record(request) || request.contractVersion !== BRIDGE_CONTRACT_VERSION) {
        return failure('VERSION_MISMATCH', '需要 Bridge Contract v1')
      }
      try {
        const fences = pick(request, fenceFields)
        const result = await authorize(fences, capability, hostContext)
        if (!result.ok) return result
        return await run(request, result.access, () => authorize(fences, capability, hostContext, result.access))
      } catch (error) {
        return failure(typeof error?.code === 'string' ? error.code : 'BRIDGE_FAILED', 'Bridge 操作失败')
      }
    }
  }

  function handshake(input) {
    if (!record(input) || !Array.isArray(input.versions) || !input.versions.includes(BRIDGE_CONTRACT_VERSION)) {
      return failure('VERSION_MISMATCH', '不支持的 Bridge Contract 版本')
    }
    const requested = new Set((Array.isArray(input.capabilities) ? input.capabilities : [])
      .filter((item) => typeof item === 'string'))
    return {
      ok: true,
      contractVersion: BRIDGE_CONTRACT_VERSION,
      supported: [...BRIDGE_CAPABILITIES],
      capabilities: BRIDGE_CAPABILITIES.filter((item) => requested.has(item)),
      unsupported: [...requested].filter((item) => !BRIDGE_CAPABILITIES.includes(item)),
    }
  }

  const visibleRows = (access) => store.all().filter((entry) => visible(entry, access))
  const scopeOf = (access) => digest({
    identity: access.identity, sessionId: access.sessionId, termId: access.termId,
    termEpoch: access.termEpoch, writerEpoch: access.writerEpoch, projectId: access.projectId,
    allowedCapabilities: access.allowedCapabilities,
    visibleProjects: access.visibleProjects, global: access.global,
    canSubmitCandidate: access.canSubmitCandidate, authorizationRevision: access.authorizationRevision,
  })

  const searchMemory = operation('search', async (request, access, recheck) => {
    if (request.query !== undefined && !record(request.query)) return failure('INVALID', 'query 必须是对象')
    const query = pick(request.query ?? {},
      ['q', 'limit', 'projectId', 'sessionId', 'taskId', 'type', 'status', 'layer', 'from', 'to'])
    const limit = Math.min(BRIDGE_LIMITS.searchLimitMax, Math.max(1, Number(query.limit) || 50))
    const rows = visibleRows(access)
    const results = await search(rows.map((entry) => structuredClone(entry)), { ...query, limit })
    const grant = await recheck()
    if (!grant.ok) return grant
    if (!Array.isArray(results)) return failure('SEARCH_FAILED', '宿主检索未返回条目数组')
    const allowed = new Map(rows.map((entry) => [entry.id, entry]))
    const entries = []
    for (const result of results) {
      const entry = allowed.get(result?.id)
      if (!entry) continue
      allowed.delete(entry.id)
      entries.push({ ...withRevision(entry), ...(Number.isFinite(result.score) ? { score: result.score } : {}) })
      if (entries.length >= limit) break
    }
    return { ok: true, entries }
  })

  const getEntry = operation('getEntry', (request, access) => {
    if (!nonempty(request.id)) return failure('INVALID', 'id 必须是非空字符串')
    const row = visibleRows(access).find(({ id }) => id === request.id)
    return row ? { ok: true, entry: withRevision(row) } : failure('NOT_FOUND', '条目不存在或不可见')
  })

  const submitCandidate = operation('submitCandidate', async (request, access, recheck) => {
    if (access.identity === 'agent' && !access.canSubmitCandidate) {
      return failure('CAPABILITY_DENIED', '宿主未授权提交候选')
    }
    const input = request.entry
    if (!record(input)) return failure('INVALID', 'entry 必须是对象')
    const { projectId, sessionId, seq } = access
    if (!projectId || !access.visibleProjects.includes(projectId)
      || (input.projectId !== undefined && input.projectId !== projectId)) {
      return failure('SCOPE_DENIED', '候选只能提交到宿主指定的 project')
    }
    if (input.source !== undefined) {
      if (!record(input.source)) return failure('INVALID', 'source 必须是对象')
      const expected = { kind: 'session_ref', sessionId, ...(seq !== null ? { seq } : {}) }
      if (Object.entries(input.source).some(([key, value]) => expected[key] !== value)) {
        return failure('SOURCE_MISMATCH', '来源必须匹配宿主授权的 session 锚点')
      }
    }
    const trustedSource = { kind: 'session_ref', sessionId, ...(seq !== null ? { seq } : {}) }
    const payload = {
      ...pick(input, ['layer', 'kind', 'type', 'title', 'content']),
      actor: 'model', scope: 'project', projectId, sessionId, source: trustedSource,
    }
    const context = {
      ...access,
      actor: 'model',
      gate: modelGate({ source: 'bridge-v1', sessionId, projectId, authorizationRevision: access.authorizationRevision }),
    }
    const before = await recheck()
    if (!before.ok) return before
    const result = await commit(payload, context)
    const after = await recheck()
    if (!after.ok) return result?.ok && !result.duplicate
      ? failure('COMMIT_UNCERTAIN', '候选已提交，返回时授权已变化；请在重新授权后查询') : after
    if (!result?.ok) {
      return failure(typeof result?.code === 'string' ? result.code : 'WRITE_FAILED', '候选提交失败')
    }
    if (result.duplicate === true) {
      if (!visible(result.entry, access)) return failure('SCOPE_DENIED', '重复结果越出授权范围')
      const dedupe = result.reason === 'EXACT_CANDIDATE' ? 'EXACT_CANDIDATE' : 'EXACT_ACTIVE'
      const { id, status } = result.entry
      const entry = dedupe === 'EXACT_ACTIVE' && access.allowedCapabilities.includes('getEntry')
        ? withRevision(result.entry) : { id, status }
      return { ok: true, duplicate: true, dedupe, entry }
    }
    const entry = result.entry
    if (entry?.projectId !== projectId || entry?.scope !== 'project' || entry?.sessionId !== sessionId) {
      return failure('SCOPE_DENIED', '候选结果越出授权范围')
    }
    if (entry.actor !== 'model' || entry.status !== 'candidate' || entry.locked || entry.approval === 'Approved') {
      return failure('WRITE_ESCALATED', '提交路径返回了越权状态')
    }
    return { ok: true, entry: withRevision(entry) }
  })

  const getRuleSnapshot = operation('getRuleSnapshot', (_request, access) => {
    // 与 core/rules.mjs 用同一个生效判定，避免出现第二套"什么算有效律令"的定义。
    const now = Date.now()
    const entries = visibleRows(access).filter((row) => isEffectiveRule(row, now))
      .sort(byId).map(withRevision)
    return { ok: true, revision: digest(entries.map(({ id, revision }) => [id, revision])), entries }
  })

  const getChangesSince = operation('getChangesSince', (request, access) => {
    const full = request.token === undefined
    if (!full && !nonempty(request.token)) return failure('INVALID', 'token 必须是非空字符串')
    const scope = scopeOf(access)
    const previous = full ? { scope, revisions: new Map() } : snapshots.get(request.token)
    if (!previous || previous.scope !== scope) {
      return failure('STALE_TOKEN', '快照 token 已失效，请重新获取快照')
    }
    const rows = visibleRows(access).sort(byId).map(withRevision)
    const current = new Set(rows.map(({ id }) => id))
    const changed = rows.filter(({ id, revision }) => previous.revisions.get(id) !== revision)
    const deleted = Array.from(previous.revisions.keys()).filter((id) => !current.has(id)).sort()
    const entries = changed.slice(0, BRIDGE_LIMITS.changePageMax)
    const removed = deleted.slice(0, BRIDGE_LIMITS.changePageMax)
    const revisions = new Map(previous.revisions)
    for (const { id, revision } of entries) revisions.set(id, revision)
    for (const id of removed) revisions.delete(id)
    const token = randomUUID()
    snapshots.set(token, { scope, revisions })
    if (snapshots.size > BRIDGE_LIMITS.snapshotTokenMax) {
      snapshots.delete(snapshots.keys().next().value)
    }
    return {
      ok: true, full, token, entries, deleted: removed,
      truncated: changed.length > entries.length || deleted.length > removed.length,
    }
  })

  return Object.freeze({
    getCapabilities, handshake, search: searchMemory, getEntry, submitCandidate, getRuleSnapshot, getChangesSince,
  })
}
