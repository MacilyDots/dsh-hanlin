// Shared review/write HTTP contract for the DSH plugin and the standalone UI.
// The 21-route core is identical in both hosts; DSH-only routes stay opt-in.
import crypto from 'node:crypto'
import { userGate } from './policy.mjs'
import { MEMORY_LAYERS, MEMORY_KINDS, layerAllowsType } from './memory-model.mjs'
import { importMemo, matchesMemo, memoSourceQuery } from './import-memo.mjs'
import { resolveCurrent, readOriginal } from './readonly-core.mjs'
import { revisionOf } from './bridge.mjs'
import { resolveExtractSync, preview as previewExtractSync, summarizePreview } from './extract-sync.mjs'

function classificationText(entry = {}) {
  let body = String(entry.content ?? '')
  try {
    const parsed = JSON.parse(body)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && typeof parsed.summary === 'string' && parsed.summary.trim()) body = parsed.summary.trim()
  } catch {}
  return `${entry.title ?? ''} ${body}`
}

const ONE_OFF_TICKET_RE = /(?:(?:SEC|WP|CUTOVER|HANLIN|FIX)-[A-Z0-9-]+|\b0[12][A-Z]\b|\bR\d+\b|第[一二三四五六七八九十\d]+轮|阶段[一二三四\d]|执行令|限定编码授权|本轮(?:仅允许|严禁|禁止|不得|不授权|测试|切装))/i

export function suggestClassification(entry = {}) {
  const text = classificationText(entry)
  const note = String(entry.source?.note ?? '')
  const isOneOffTicket = ONE_OFF_TICKET_RE.test(text)
  if (/target=user/i.test(note) || (!isOneOffTicket && /(禁止|必须|永远不要|切勿|严禁|不得|不允许|务必|一律不)/.test(text))) {
    return { layer: 'M4', kind: 'Rule', reason: '含跨任务强约束/禁止语义或源自 USER.md' }
  }
  if (/(决定|裁决|选用|弃用|替代|切换|采用|架构定|方案定|结论是|定为|敲定)/.test(text)) {
    return { layer: 'M3', kind: 'Decision', reason: isOneOffTicket ? '单次任务/工单裁决（不自动建议 M4）' : '含决策/方案裁决语义' }
  }
  if (/(待办|下一步|当前任务|临时|正在|尚未完成|进行中|还没做完)/.test(text)) {
    return { layer: 'M1', kind: 'Claim', reason: '含短期任务/进度语义' }
  }
  return { layer: 'M2', kind: 'Fact', reason: isOneOffTicket ? '单次任务/工单边界（不自动建议 M4）' : '项目事实/技术根因' }
}

export const SHARED_REVIEW_ROUTES = Object.freeze([
  '/status', '/list', '/expand', '/entry', '/verify', '/reject', '/lock', '/supersede', '/archive',
  '/batch', '/purge', '/restore', '/import-memo',
  '/checkup', '/amc-status', '/vpe-status', '/pause', '/resume',
  '/extract-sync/status', '/extract-sync/preview', '/extract-sync/run',
])

export function createHttpRoutes({
  service,
  store,
  retrieve,
  config = {},
  knownProjects = new Set(),
  dataDir,
  uiTrusted,
  syncProposalInbox = () => null,
  getProposalInbox = () => null,
  extractJobs,
  getAmc = () => null,
  getVpe = () => null,
  isPaused = () => false,
  setPaused = () => {},
  revocationDiagnostic = () => null,
  revocationContract = null,
  maintenanceTickets = new Set(),
  purgeMaintenanceGate,
  isDisposed = () => false,
  mode = 'plugin',
  includeHostExtensions = true,
  extractRunDeps = {},
} = {}) {
  if (!service || !store || typeof retrieve !== 'function') throw new Error('http-routes: missing service/store/retrieve')
  if (!extractJobs || typeof extractJobs.start !== 'function') throw new Error('http-routes: missing extractJobs')
  const routes = []
  const json = (payload, status = 200) => new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
  const readBody = async (request) => { try { return await request.json() } catch { return null } }
  const fromStore = (r) => {
    if (r?.ok) return json(r)
    const code = String(r?.code ?? '')
    if (code === 'NOT_FOUND') return json(r, 404)
    if (['LOCKED', 'REASON_REQUIRED', 'CAPACITY', 'LOCK_HELD', 'LOCK_LOST', 'COMMIT_UNCERTAIN'].includes(code)) return json(r, 409)
    if (['ACTOR_DENIED', 'UNAUTHORIZED', 'CONFIRMATION_REQUIRED', 'MAINTENANCE_REQUIRED'].includes(code)) return json(r, 403)
    return json(r, 400)
  }
  const route = (routePath, methods, handler) => {
    routes.push({
      path: `/api/dsh-hanlin${routePath}`,
      methods,
      requestBody: 'buffered',
      fetch: async (request) => {
        if (isDisposed()) return json({ ok: false, code: 'CLOSED', error: '插件已卸载' }, 503)
        try { return await handler(request) } catch (e) {
          return json({ ok: false, code: e?.code ?? 'ERROR', error: String(e?.message ?? e) }, 400)
        }
      },
    })
  }
  const requireConfirm = (body) => (body?.confirm === true ? null : json({ ok: false, code: 'CONFIRMATION_REQUIRED', error: '写操作需要显式 confirm' }, 400))
  const defaultProjectId = knownProjects.size ? [...knownProjects][0] : undefined
  const resolveBodyProjectId = (raw) => {
    if (typeof raw !== 'string' || !raw.trim()) {
      if (!defaultProjectId) return { ok: false, code: 'NO_PROJECT_REGISTERED' }
      return { ok: true, projectId: defaultProjectId }
    }
    const pid = raw.trim()
    if (knownProjects.size && !knownProjects.has(pid)) return { ok: false, code: 'PROJECT_UNKNOWN' }
    return { ok: true, projectId: pid }
  }
  const standaloneOnly = () => mode === 'standalone'
    ? json({ ok: false, code: 'STANDALONE_HOST_ONLY' }, 409)
    : null

  route('/status', ['GET'], async () => {
    syncProposalInbox()
    const snap = service.status()
    if (!snap?.ok) return fromStore(snap)
    const projectRoots = Array.isArray(config.projectRoots) ? config.projectRoots : []
    return json({ ...snap, projectRoots, proposalInbox: getProposalInbox() })
  })

  route('/list', ['GET'], async (request) => {
    syncProposalInbox()
    const u = new URL(request.url, 'http://localhost')
    const q = (u.searchParams.get('q') ?? '').trim()
    const status = u.searchParams.get('status') ?? 'all'
    const layer = u.searchParams.get('layer') ?? ''
    const limitRaw = Number(u.searchParams.get('limit'))
    const limit = Math.min(200, Math.max(1, Number.isSafeInteger(limitRaw) && limitRaw > 0 ? limitRaw : 100))

    let filtered = store.all()
    let current = null
    const sourceId = u.searchParams.get('sourceId')
    const sourceVersion = u.searchParams.get('version')
    const project = u.searchParams.get('projectId')
    if (project !== null || sourceId !== null || sourceVersion !== null) {
      const resolved = resolveBodyProjectId(project)
      if (!resolved.ok || !knownProjects.has(resolved.projectId)) return fromStore({ ok: false, code: resolved.code ?? 'PROJECT_UNKNOWN' })
      filtered = filtered.filter((entry) => entry.projectId === resolved.projectId)
      if (sourceId !== null || sourceVersion !== null) {
        const source = memoSourceQuery(sourceId, sourceVersion, { allVersions: true })
        if (!source.ok) return fromStore(source)
        filtered = filtered.filter((entry) => matchesMemo(entry, resolved.projectId, source))
        if (sourceId !== null) {
          const resolvedCurrent = resolveCurrent(store, resolved.projectId, sourceId)
          if (!resolvedCurrent.ok) return fromStore(resolvedCurrent)
          current = resolvedCurrent.current
        }
      }
    }
    if (status === 'locked') filtered = filtered.filter((e) => e.locked === true)
    else if (status && status !== 'all') filtered = filtered.filter((e) => e.status === status)
    if (layer) filtered = filtered.filter((e) => e.layer === layer)

    let entries
    if (q) {
      const byId = /^mem-[0-9a-f-]+$/i.test(q)
      entries = byId ? filtered.filter((e) => e.id === q).slice(0, limit) : retrieve(filtered, { q, limit })
    } else {
      entries = filtered.slice().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, limit)
    }
    return json({
      ok: true,
      total: filtered.length,
      counts: store.snapshot().counts,
      ...(sourceId !== null ? { current } : {}),
      entries: entries.map((e) => ({ ...e, rev: revisionOf(e).slice(0, 8), suggested: suggestClassification(e) })),
    })
  })

  route('/entry', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    const pidRes = resolveBodyProjectId(body.projectId)
    if (!pidRes.ok) return json({ ok: false, code: pidRes.code, error: 'projectId 未注册，拒绝写入' }, 400)
    const gate = userGate({ source: 'dsh-hanlin-ui', confirmed: true })
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined
    const suggested = suggestClassification({ title, content: body.content })
    let layer = MEMORY_LAYERS.includes(body.layer) ? body.layer : suggested.layer
    let kind = MEMORY_KINDS.includes(body.kind) ? body.kind : (layer === 'M4' ? 'Rule' : suggested.kind)
    if (!layerAllowsType(layer, kind)) {
      layer = suggested.layer
      kind = suggested.kind
    }
    const entryInput = {
      layer, kind, title, content: body.content,
      projectId: pidRes.projectId,
      scope: body.scope === 'global' && layer === 'M4' ? 'global' : 'project',
      source: body.asTask === true
        ? { kind: 'task', taskId: typeof body.taskId === 'string' && body.taskId.trim() ? body.taskId.trim() : undefined }
        : undefined,
    }
    return fromStore(store.add(entryInput, { gate }))
  })

  route('/import-memo', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    const pidRes = resolveBodyProjectId(body?.projectId)
    if (!pidRes.ok || !knownProjects.has(pidRes.projectId)) return fromStore({ ok: false, code: pidRes.code ?? 'PROJECT_UNKNOWN' })
    return fromStore(importMemo(store, dataDir, pidRes.projectId, {
      sourceId: body?.sourceId, version: body?.version, markdown: body?.markdown,
    }))
  })

  route('/expand', ['GET'], async (request) => {
    const u = new URL(request.url, 'http://localhost')
    const pidRes = resolveBodyProjectId(u.searchParams.get('projectId'))
    if (!pidRes.ok || !knownProjects.has(pidRes.projectId)) return fromStore({ ok: false, code: pidRes.code ?? 'PROJECT_UNKNOWN' })
    return fromStore(readOriginal(store, dataDir, pidRes.projectId, {
      sourceId: u.searchParams.get('sourceId') ?? '',
      version: u.searchParams.get('version') ?? '',
    }))
  })

  route('/verify', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
    return fromStore(service.verify(uiTrusted, body.id, {
      reason: body.reason, title: body.title, content: body.content, layer: body.layer, kind: body.kind, scope: body.scope,
    }))
  })

  route('/batch', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    const action = String(body?.action ?? '')
    if (!['verify', 'reject', 'archive'].includes(action)) return json({ ok: false, error: 'action 必须是 verify/reject/archive' }, 400)
    const items = Array.isArray(body?.items) ? body.items.slice(0, 200) : []
    if (items.length === 0) return json({ ok: false, error: '缺少待处理列表' }, 400)
    const results = []
    let succeeded = 0
    let failed = 0
    for (const item of items) {
      const id = typeof item === 'string' ? item : item?.id
      if (typeof id !== 'string' || !id) {
        failed += 1; results.push({ id: id ?? null, ok: false, code: 'INVALID' }); continue
      }
      let r
      if (action === 'verify') {
        r = service.verify(uiTrusted, id, {
          reason: (typeof item === 'object' ? item?.reason : undefined) ?? body.reason ?? 'ui batch verify',
          title: typeof item === 'object' ? item.title : undefined,
          content: typeof item === 'object' ? item.content : undefined,
          layer: typeof item === 'object' ? item.layer : undefined,
          kind: typeof item === 'object' ? item.kind : undefined,
          scope: typeof item === 'object' ? item.scope : undefined,
        })
      } else if (action === 'reject') {
        r = service.reject(uiTrusted, id, body.reason ?? 'ui batch reject')
      } else {
        r = service.archive(uiTrusted, id, body.reason ?? 'ui batch archive')
      }
      if (r?.ok) succeeded += 1; else failed += 1
      results.push({ id, ok: Boolean(r?.ok), code: r?.code ?? null })
    }
    return json({ ok: true, action, succeeded, failed, results })
  })

  route('/purge', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    const flowOnly = body?.flowOnly === true
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x) => typeof x === 'string' && x) : []
    if (!flowOnly && ids.length === 0) return json({ ok: false, error: '缺少 ids 或 flowOnly' }, 400)
    const all = store.all()
    const targetIds = new Set(ids)
    const isFlow = (e) => String(e.source?.note ?? '').startsWith('amc-event:')
    const deletable = (e) => !e.locked && ['invalid', 'archived'].includes(e.status)
    const shouldRemove = (e) => (deletable(e) && (flowOnly ? isFlow(e) : targetIds.has(e.id)))
    const removed = all.filter(shouldRemove)
    if (removed.length === 0) {
      return json({ ok: true, removed: 0, remaining: all.length, note: '没有符合条件的条目（需 invalid/archived 且未锁定）' })
    }
    const kept = all.filter((e) => !shouldRemove(e))
    const ticket = { id: crypto.randomUUID(), at: Date.now(), scope: 'purge' }
    maintenanceTickets.add(ticket.id)
    try {
      const r = store.replaceSnapshot({ version: 1, entries: kept }, { gate: purgeMaintenanceGate, maintenanceAuth: ticket })
      if (!r?.ok) return fromStore(r)
      return json({ ok: true, removed: removed.length, remaining: kept.length })
    } finally { maintenanceTickets.delete(ticket.id) }
  })

  route('/lock', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
    return fromStore(service.setLock(uiTrusted, body.id, body.locked === true, body.reason))
  })

  route('/supersede', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
    if (body.candidateId !== undefined) {
      if (typeof body.candidateId !== 'string' || !body.candidateId) return fromStore({ ok: false, code: 'INVALID_REPLACEMENT_CANDIDATE' })
      if (typeof body.reason !== 'string' || !body.reason.trim()) return fromStore({ ok: false, code: 'REASON_REQUIRED' })
      return fromStore(service.supersede(uiTrusted, body.id, {}, body.reason, body.candidateId))
    }
    if (typeof body?.content !== 'string' || !body.content.trim()) return json({ ok: false, error: '缺少新内容' }, 400)
    const hasBodyProject = typeof body.projectId === 'string' && body.projectId.trim().length > 0
    if (hasBodyProject) {
      const pidRes = resolveBodyProjectId(body.projectId)
      if (!pidRes.ok) return json({ ok: false, code: pidRes.code, error: 'projectId 未注册，拒绝写入' }, 400)
    }
    const patch = {
      content: body.content,
      ...(typeof body.title === 'string' && body.title.trim() ? { title: body.title.trim() } : {}),
      ...(MEMORY_LAYERS.includes(body.layer) ? { layer: body.layer } : {}),
      ...(MEMORY_KINDS.includes(body.kind) ? { kind: body.kind } : {}),
      ...(hasBodyProject ? { projectId: body.projectId.trim() } : {}),
      ...(body.scope === 'global' ? { scope: 'global' } : {}),
    }
    return fromStore(service.supersede(uiTrusted, body.id, patch, body.reason))
  })

  route('/checkup', ['GET'], async () => {
    const report = service.checkup(uiTrusted)
    if (!report?.ok) return fromStore(report)
    return json(report)
  })

  route('/amc-status', ['GET'], async () => {
    const hostOnly = standaloneOnly()
    if (hostOnly) return hostOnly
    const amc = getAmc()
    return json({
      ...(amc ? { ok: true, paused: isPaused(), ...amc.stats() } : { ok: false, code: 'AMC_DISABLED', paused: isPaused() }),
      revocationContract, revocation: revocationDiagnostic(),
    })
  })
  route('/vpe-status', ['GET'], async () => {
    const hostOnly = standaloneOnly()
    if (hostOnly) return hostOnly
    const vpe = getVpe()
    return json(vpe ? { ok: true, ...vpe.status() } : { ok: false, code: 'VPE_DISABLED' })
  })
  route('/pause', ['POST'], async (request) => {
    const denied = requireConfirm(await readBody(request))
    if (denied) return denied
    const hostOnly = standaloneOnly()
    if (hostOnly) return hostOnly
    setPaused(true)
    return json({ ok: true, paused: true, scope: 'capture-and-injection' })
  })
  route('/resume', ['POST'], async (request) => {
    const denied = requireConfirm(await readBody(request))
    if (denied) return denied
    const hostOnly = standaloneOnly()
    if (hostOnly) return hostOnly
    setPaused(false)
    return json({ ok: true, paused: false })
  })

  route('/reject', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
    return fromStore(service.reject(uiTrusted, body.id, body.reason ?? 'ui reject'))
  })

  route('/restore', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason : 'ui restore'
    return fromStore(service.restore(uiTrusted, body.id, reason))
  })

  route('/archive', ['POST'], async (request) => {
    const body = await readBody(request)
    const denied = requireConfirm(body)
    if (denied) return denied
    if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
    return fromStore(service.archive(uiTrusted, body.id, body.reason))
  })

  route('/extract-sync/preview', ['POST'], async (request) => {
    try {
      const options = resolveExtractSync(config)
      const body = (await readBody(request)) ?? {}
      const { result } = await previewExtractSync(options, body, { signal: request.signal })
      const summary = summarizePreview(result)
      if (!summary.planId) throw Object.assign(new Error('扫描服务没有返回冻结计划'), { code: 'INVALID_PREVIEW' })
      return json({ ok: true, ...summary })
    } catch (e) {
      if (e?.code === 'EXTRACT_SYNC_CANCELLED') return json({ ok: false, code: e.code, error: '已取消免费预估' }, 499)
      return json({ ok: false, code: e?.code ?? 'EXTRACT_SYNC_UNAVAILABLE', error: `扫描服务不可用：${String(e?.message ?? e)}` }, e?.code === 'INVALID_ARGUMENT' ? 400 : 503)
    }
  })
  route('/extract-sync/run', ['POST'], async (request) => {
    const body = (await readBody(request)) ?? {}
    if (body.confirm !== true) return json({ ok: false, code: 'CONFIRMATION_REQUIRED', error: '必须先查看预估并显式确认提炼' }, 400)
    try {
      const options = resolveExtractSync(config)
      const job = extractJobs.start(options, body, {
        store,
        ...extractRunDeps,
        fallbackProjectId: extractRunDeps.fallbackProjectId ?? [...knownProjects][0] ?? null,
      })
      return json({ ok: true, job }, 202)
    } catch (e) {
      if (e?.code === 'EXTRACT_SYNC_BUSY') {
        return json({ ok: false, code: e.code, error: '已有提炼任务运行中，请等待完成或查看进度', job: e.job }, 409)
      }
      return json({ ok: false, code: e?.code ?? 'EXTRACT_SYNC_UNAVAILABLE', error: `扫描服务不可用：${String(e?.message ?? e)}` }, e?.code === 'INVALID_ARGUMENT' || e?.code === 'CONFIRMATION_REQUIRED' ? 400 : 503)
    }
  })
  route('/extract-sync/status', ['GET'], async () => json({ ok: true, job: extractJobs.status() }))

  if (includeHostExtensions) {
    route('/verify-batch', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const items = Array.isArray(body?.items) ? body.items.slice(0, 100) : []
      if (items.length === 0) return json({ ok: false, error: '缺少待确认列表' }, 400)
      const results = []; let succeeded = 0; let failed = 0
      for (const item of items) {
        const id = typeof item === 'string' ? item : item?.id
        if (typeof id !== 'string' || !id) { failed += 1; results.push({ id: id ?? null, ok: false, code: 'INVALID' }); continue }
        const r = service.verify(uiTrusted, id, {
          reason: typeof item === 'object' ? (item.reason ?? body.reason ?? 'ui batch verify') : (body.reason ?? 'ui batch verify'),
          title: typeof item === 'object' ? item.title : undefined,
          content: typeof item === 'object' ? item.content : undefined,
          layer: typeof item === 'object' ? item.layer : undefined,
          kind: typeof item === 'object' ? item.kind : undefined,
          scope: typeof item === 'object' ? item.scope : undefined,
        })
        if (r?.ok) succeeded += 1; else failed += 1
        results.push({ id, ok: Boolean(r?.ok), code: r?.code ?? null })
      }
      return json({ ok: true, succeeded, failed, results })
    })
    route('/revoke', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
      if (!sessionId) return json({ ok: false, code: 'INVALID_SESSION', error: '缺少 sessionId' }, 400)
      const result = service.revoke(sessionId)
      if (result?.ok === false && result.code === 'REVOCATION_STORE_MAINTENANCE_REQUIRED') return json(result, 409)
      return json(result)
    })
    route('/revoke-recover', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const result = service.recoverRevocation(body ?? {})
      if (result?.ok === false && result.code === 'REVOCATION_STORE_NOT_IN_MAINTENANCE') return json(result, 409)
      return json(result, result?.ok === false ? 400 : 200)
    })
    route('/handoff/export', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const trusted = { ...uiTrusted, cwd: typeof body?.cwd === 'string' ? body.cwd : null }
      return fromStore(service.exportHandoff(trusted, { sessionId: typeof body?.sessionId === 'string' ? body.sessionId : '', projectId: typeof body?.projectId === 'string' ? body.projectId : null }))
    })
    route('/handoff/load', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const trusted = { ...uiTrusted, cwd: typeof body?.cwd === 'string' ? body.cwd : null }
      return fromStore(service.loadHandoff(trusted, { sessionId: body?.sessionId ?? '', handoffId: body?.handoffId ?? '' }))
    })
    route('/handoff/status', ['GET'], async (request) => {
      const url = new URL(request.url ?? '/', 'http://localhost')
      return fromStore(service.handoffStatus(url.searchParams.get('sessionId') ?? ''))
    })
  }
  return routes
}
