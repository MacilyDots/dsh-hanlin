// dsh-hanlin minimal plugin: independent storage, bounded retrieval tools, user-only admin service.
import fs from 'node:fs'
import path from 'node:path'
import {
  openMemoryStore, userGate, modelGate, createProjectScope, currentView, searchEntries,
  queryBitemporal, neutralizeInstructionLike, layerAllowsType, MEMORY_LAYERS, MEMORY_KINDS,
} from './core/index.mjs'

export const name = 'dsh-hanlin'
export const inject = ['tools']

const OUT_DEF = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }
const MAX_RESULTS = 10

export function suggestClassification(entry = {}) {
  const text = `${entry.title ?? ''} ${entry.content ?? ''}`
  const note = String(entry.source?.note ?? '')
  if (/target=user/i.test(note) || /(禁止|必须|永远不要|切勿|严禁|规则|约定|偏好|规范|纪律|不得)/.test(text)) {
    return { layer: 'M4', kind: 'Rule', reason: '含规则/约束语义或源自 USER.md' }
  }
  if (/(决定|裁决|选用|方案|架构|弃用|替代|切换|采用|结论)/.test(text)) {
    return { layer: 'M3', kind: 'Decision', reason: '含决策/方案语义' }
  }
  if (/(待办|进度|下一步|当前任务|临时|正在)/.test(text)) {
    return { layer: 'M1', kind: 'Claim', reason: '含短期任务/进度语义' }
  }
  return { layer: 'M2', kind: 'Fact', reason: '项目事实/技术根因' }
}

function trustedFromExec(exec) {
  const session = exec?.agent?.session
  return {
    sessionId: session?.id ?? null,
    cwd: session?.header?.cwd ?? null,
    preset: session?.header?.agentPreset ?? null,
  }
}

function trustedUser(trusted) {
  if (!trusted || trusted.actor !== 'user' || trusted.confirmed !== true) return null
  return userGate({
    source: 'dsh-hanlin-user', confirmed: true,
    sessionId: trusted.sessionId ?? null, cwd: trusted.cwd ?? null,
    projectId: trusted.projectId ?? null,
  })
}

function resolveDataDir(config, ctx) {
  const explicit = typeof config.dataDir === 'string' ? config.dataDir.trim() : ''
  if (explicit) {
    if (!path.isAbsolute(explicit)) throw new Error('dsh-hanlin: dataDir 必须是绝对路径')
    return path.resolve(explicit)
  }
  const profileDir = (() => {
    try {
      const profile = ctx.get?.('profileContext')
      if (profile && typeof profile.dir === 'string' && profile.dir.trim()) return profile.dir.trim()
    } catch {}
    return typeof process.env.DSH_PROFILE_DIR === 'string' ? process.env.DSH_PROFILE_DIR.trim() : ''
  })()
  if (!profileDir) {
    throw new Error('dsh-hanlin: 未配置 dataDir，且宿主没有 profileContext.dir 或 DSH_PROFILE_DIR；请显式配置 dataDir')
  }
  return path.join(path.resolve(profileDir), 'hanlin-data')
}

function prepareDataDir(dataDir) {
  try {
    fs.mkdirSync(dataDir, { recursive: true })
  } catch (e) {
    const code = e?.code ? `（${e.code}）` : ''
    throw new Error(`dsh-hanlin: 无法创建数据目录 ${dataDir}${code}：${String(e?.message ?? e)}`)
  }
  let stat
  try {
    stat = fs.statSync(dataDir)
  } catch (e) {
    throw new Error(`dsh-hanlin: 无法读取数据目录 ${dataDir}：${String(e?.message ?? e)}`)
  }
  if (!stat.isDirectory()) throw new Error(`dsh-hanlin: 数据目录不是文件夹：${dataDir}`)
  const memoryFile = path.join(dataDir, 'memory.json')
  if (fs.existsSync(memoryFile) && fs.statSync(memoryFile).isDirectory()) {
    throw new Error(`dsh-hanlin: memory.json 是文件夹，无法作为记忆文件：${memoryFile}`)
  }
}

export function apply(ctx, config = {}) {
  const uiEnabled = config.uiEnabled !== false
  const dataDir = resolveDataDir(config, ctx)
  prepareDataDir(dataDir)
  const scope = createProjectScope(Array.isArray(config.projectRoots) ? config.projectRoots : [])
  const store = openMemoryStore({
    file: path.join(dataDir, 'memory.json'),
    gate: userGate({ source: 'dsh-hanlin-instance' }),
  })
  const revoked = new Set()
  // LIFECYCLE: disposal is a hard fence. Tools and service reads must not use the
  // closed store after the host unloads this plugin; late callbacks return CLOSED.
  let disposed = false
  const disposers = []

  const closed = () => ({ ok: false, code: 'CLOSED' })
  const isAuthorized = (sessionId) => !revoked.has(sessionId)
    && !(typeof config.revocationFile === 'string' && config.revocationFile && fs.existsSync(config.revocationFile))
  const service = {
    owner: 'hanlin',
    serviceId: `hanlin:${dataDir}`,
    status() {
      if (disposed) return closed()
      return { ok: true, ...store.snapshot(), uiEnabled, mode: config.memoryMode ?? 'builtin' }
    },
    list(trusted = {}, query = {}) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return { ok: true, entries: currentView(store.all()).slice(0, Math.min(100, Number(query.limit) || 50)) }
    },
    search(trusted = {}, query = {}) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const limit = Math.min(100, Math.max(1, Number(query.limit) || 50))
      return { ok: true, entries: searchEntries(currentView(store.all()), { ...query, limit }) }
    },
    detail(trusted = {}, id) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const entry = store.all().find((e) => e.id === id)
      return entry ? { ok: true, entry } : { ok: false, code: 'NOT_FOUND' }
    },
    asOf(trusted = {}, { at, mode = 'effective' } = {}) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return queryBitemporal(store.all(), { t: at, mode })
    },
    submitCandidate(trusted = {}, input = {}) {
      if (disposed) return closed()
      if (!trusted.sessionId || !trusted.cwd) return { ok: false, code: 'NO_TRUSTED_CONTEXT' }
      if (!isAuthorized(trusted.sessionId)) return { ok: false, code: 'UNAUTHORIZED' }
      const project = scope.projectIdFor(trusted.cwd)
      if (!project.ok) return { ok: false, code: project.code }
      const suggested = suggestClassification(input)
      let layer = MEMORY_LAYERS.includes(input?.layer) ? input.layer : suggested.layer
      let kind = MEMORY_KINDS.includes(input?.kind) ? input.kind : (layer === 'M4' ? 'Rule' : suggested.kind)
      if (!layerAllowsType(layer, kind)) {
        layer = suggested.layer
        kind = suggested.kind
      }
      const gate = modelGate({
        source: 'dsh-hanlin-service', sessionId: trusted.sessionId,
        cwd: trusted.cwd, projectId: project.projectId,
      })
      return store.add({
        ...input,
        layer, kind,
        projectId: project.projectId, sessionId: trusted.sessionId, actor: 'model', scope: 'project',
      }, { gate })
    },
    verify(trusted = {}, id, reasonOrOpts) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const opts = (reasonOrOpts && typeof reasonOrOpts === 'object') ? reasonOrOpts : { reason: reasonOrOpts }
      return store.verify(id, { ...opts, gate })
    },
    setLock(trusted = {}, id, locked, reason) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.setLock(id, locked === true, { gate, reason })
    },
    supersede(trusted = {}, id, input = {}, reason) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.supersede(id, { layer: 'M2', kind: 'Fact', ...input }, { gate, reason })
    },
    archive(trusted = {}, id, reason) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.archive(id, { gate, reason })
    },
    revoke(sessionId) {
      if (disposed) return closed()
      if (typeof sessionId === 'string' && sessionId) revoked.add(sessionId)
      return { ok: true }
    },
    isAuthorized(sessionId) { return !disposed && isAuthorized(sessionId) },
    writerInfo() { return disposed ? closed() : store.writerInfo() },
  }
  ctx.provide('hanlin', service)

  const searchTool = {
    name: 'hanlin_memory_search',
    description: 'Search current, authorized Hanlin memory on demand. Call only when the task needs project history, established decisions, pitfalls, or personal rules that current context does not provide; skip casual chat and purely local code edits. Returns a bounded list with evidence and verification status.',
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'keyword query' },
        limit: { type: 'integer', description: `max results, capped at ${MAX_RESULTS}` },
        sessionId: { type: 'string', description: 'ignored: trusted session comes from host' },
        cwd: { type: 'string', description: 'ignored: trusted cwd comes from host' },
        projectId: { type: 'string', description: 'ignored: project is derived from trusted cwd' },
      },
      additionalProperties: false,
    },
    output: OUT_DEF,
    async execute(args, exec) {
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      const trusted = trustedFromExec(exec)
      if (!trusted.sessionId) return JSON.stringify({ ok: false, code: 'NO_TRUSTED_SESSION' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      const project = scope.projectIdFor(trusted.cwd)
      if (!project.ok) return JSON.stringify({ ok: false, code: project.code })
      const limit = Math.min(MAX_RESULTS, Math.max(1, Number(args?.limit) || MAX_RESULTS))
      // Scope first: project memories plus explicitly global, user-authorized M4 rules.
      // Missing projectId alone never makes an entry global.
      const visible = currentView(store.all()).filter((e) =>
        e.projectId === project.projectId
        || (e.scope === 'global' && e.layer === 'M4' && e.approvedBy === 'user'))
      if (typeof config.beforeReturn === 'function') {
        await config.beforeReturn({ sessionId: trusted.sessionId, service })
      }
      // Re-check before delivery: revocation or disposal must withhold results.
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      const rows = searchEntries(visible, { q: String(args?.q ?? '').slice(0, 200), limit })
        .slice(0, limit)
        .map((e) => {
          const safe = neutralizeInstructionLike(e.content)
          const safeTitle = neutralizeInstructionLike(e.title ?? '')
          return {
            id: e.id, title: safeTitle.text, content: safe.text,
            instructionSuspect: safe.suspect || safeTitle.suspect,
            layer: e.layer, kind: e.kind ?? e.type, scope: e.scope ?? 'project',
            status: e.status, verification: e.verification, approvedBy: e.approvedBy ?? null,
            source: e.source, validAt: e.validAt, invalidAt: e.invalidAt, expiredAt: e.expiredAt,
          }
        })
      // Re-check before delivery: revocation or disposal must withhold results.
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      return JSON.stringify({ ok: true, projectId: project.projectId, sessionId: trusted.sessionId, count: rows.length, entries: rows })
    },
  }

  const submitTool = {
    name: 'hanlin_memory_submit',
    description: 'Submit one candidate memory. Source-lean format: 1-3 high-density sentences with the conclusion/rule plus hard anchors (file path, command, parameter, error code, numeric limit); no greetings or process filler, and do not drop anchors for brevity. Fill layer when clear: M0 底档, M1 随记, M2 实录, M3 决议, M4 律令. Fill kind when clear: 事实(Fact), 决策(Decision), 主张(Claim), 假设(Hypothesis). M4 is fixed as 律令 and does not take a separate kind. Model cannot confirm, lock, overwrite or archive authoritative memory.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'candidate content, max 2000 chars' },
        title: { type: 'string' },
        layer: { type: 'string', enum: ['M1', 'M2', 'M3', 'M4'], description: 'optional memory layer: M1(short-term), M2(fact), M3(decision), M4(rule)' },
        kind: { type: 'string', enum: ['Fact', 'Claim', 'Hypothesis', 'Decision', 'Rule'], description: 'optional memory kind' },
      },
      required: ['content'],
      additionalProperties: false,
    },
    output: OUT_DEF,
    async execute(args, exec) {
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      const trusted = trustedFromExec(exec)
      if (!trusted.sessionId) return JSON.stringify({ ok: false, code: 'NO_TRUSTED_SESSION' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      const project = scope.projectIdFor(trusted.cwd)
      if (!project.ok) return JSON.stringify({ ok: false, code: project.code })
      const content = String(args?.content ?? '').slice(0, 2000)
      const title = typeof args?.title === 'string' ? args.title.slice(0, 160) : null
      const suggested = suggestClassification({ title, content })
      let layer = MEMORY_LAYERS.includes(args?.layer) ? args.layer : suggested.layer
      let kind = MEMORY_KINDS.includes(args?.kind) ? args.kind : (layer === 'M4' ? 'Rule' : suggested.kind)
      if (!layerAllowsType(layer, kind)) {
        layer = suggested.layer
        kind = suggested.kind
      }
      const gate = modelGate({ source: 'dsh-hanlin-model', sessionId: trusted.sessionId, cwd: trusted.cwd, projectId: project.projectId })
      const result = store.add({
        layer, kind, content, title,
        projectId: project.projectId, sessionId: trusted.sessionId, actor: 'model',
      }, { gate })
      return JSON.stringify(result.ok
        ? { ok: true, id: result.entry.id, layer: result.entry.layer, kind: result.entry.kind, status: result.entry.status, verification: result.entry.verification }
        : { ok: false, code: result.code ?? 'DENIED' })
    },
  }

  disposers.push(ctx.tools.register(searchTool))
  disposers.push(ctx.tools.register(submitTool))

  const registerRoutes = (connection) => {
    if (!uiEnabled) return
    const fetchSvc = connection?.fetch
    if (!fetchSvc || typeof fetchSvc.register !== 'function') return
    const json = (payload, status = 200) => new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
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
      disposers.push(fetchSvc.register({
        path: `/api/dsh-hanlin${routePath}`,
        methods,
        requestBody: 'buffered',
        fetch: async (request) => {
          if (disposed) return json({ ok: false, code: 'CLOSED', error: '插件已卸载' }, 503)
          try { return await handler(request) } catch (e) {
            return json({ ok: false, code: e?.code ?? 'ERROR', error: String(e?.message ?? e) }, 400)
          }
        },
      }))
    }
    const requireConfirm = (body) => (body?.confirm === true ? null : json({ ok: false, code: 'CONFIRMATION_REQUIRED', error: '写操作需要显式 confirm' }, 400))

    route('/status', ['GET'], async () => {
      const snap = service.status()
      if (!snap?.ok) return fromStore(snap)
      const projectRoots = Array.isArray(config.projectRoots) ? config.projectRoots : []
      return json({ ...snap, projectRoots })
    })

    route('/list', ['GET'], async (request) => {
      const u = new URL(request.url, 'http://localhost')
      const q = (u.searchParams.get('q') ?? '').trim()
      const status = u.searchParams.get('status') ?? 'all'
      const layer = u.searchParams.get('layer') ?? ''
      const limitRaw = Number(u.searchParams.get('limit'))
      const limit = Math.min(200, Math.max(1, Number.isSafeInteger(limitRaw) && limitRaw > 0 ? limitRaw : 100))

      let filtered = store.all()
      if (status === 'locked') filtered = filtered.filter((e) => e.locked === true)
      else if (status && status !== 'all') filtered = filtered.filter((e) => e.status === status)
      if (layer) filtered = filtered.filter((e) => e.layer === layer)

      let entries
      if (q) {
        entries = searchEntries(filtered, { q, limit })
      } else {
        entries = filtered.slice().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, limit)
      }
      return json({
        ok: true,
        total: filtered.length,
        counts: store.snapshot().counts,
        entries: entries.map((e) => ({ ...e, suggested: suggestClassification(e) })),
      })
    })

    route('/entry', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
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
        layer,
        kind,
        title,
        content: body.content,
        projectId: typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : undefined,
        scope: body.scope === 'global' && layer === 'M4' ? 'global' : 'project',
      }
      return fromStore(store.add(entryInput, { gate }))
    })

    route('/verify', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      return fromStore(service.verify({ actor: 'user', confirmed: true }, body.id, {
        reason: body.reason,
        title: body.title,
        content: body.content,
        layer: body.layer,
        kind: body.kind,
        scope: body.scope,
      }))
    })

    route('/verify-batch', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const items = Array.isArray(body?.items) ? body.items.slice(0, 100) : []
      if (items.length === 0) return json({ ok: false, error: '缺少待确认列表' }, 400)
      const results = []
      let succeeded = 0
      let failed = 0
      for (const item of items) {
        const id = typeof item === 'string' ? item : item?.id
        if (typeof id !== 'string' || !id) {
          failed += 1
          results.push({ id: id ?? null, ok: false, code: 'INVALID' })
          continue
        }
        const r = service.verify({ actor: 'user', confirmed: true }, id, {
          reason: typeof item === 'object' ? (item.reason ?? body.reason ?? 'ui batch verify') : (body.reason ?? 'ui batch verify'),
          title: typeof item === 'object' ? item.title : undefined,
          content: typeof item === 'object' ? item.content : undefined,
          layer: typeof item === 'object' ? item.layer : undefined,
          kind: typeof item === 'object' ? item.kind : undefined,
          scope: typeof item === 'object' ? item.scope : undefined,
        })
        if (r?.ok) succeeded += 1
        else failed += 1
        results.push({ id, ok: Boolean(r?.ok), code: r?.code ?? null })
      }
      return json({ ok: true, succeeded, failed, results })
    })

    route('/lock', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      return fromStore(service.setLock({ actor: 'user', confirmed: true }, body.id, body.locked === true, body.reason))
    })

    route('/supersede', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      if (typeof body?.content !== 'string' || !body.content.trim()) return json({ ok: false, error: '缺少新内容' }, 400)
      return fromStore(service.supersede({ actor: 'user', confirmed: true }, body.id, {
        layer: body.layer ?? 'M2',
        kind: body.kind ?? 'Fact',
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined,
        content: body.content,
        projectId: typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : undefined,
        scope: body.scope === 'global' ? 'global' : 'project',
      }, body.reason))
    })

    route('/archive', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      return fromStore(service.archive({ actor: 'user', confirmed: true }, body.id, body.reason))
    })
  }

  // LIFECYCLE: connection may become available after this plugin loads. Register
  // routes in a child fiber so the plugin remains usable in headless hosts.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (connectionCtx) => { registerRoutes(connectionCtx.connection) })
  } else {
    registerRoutes(ctx.connection ?? (typeof ctx.get === 'function' ? ctx.get('connection') : null))
  }

  ctx.effect(() => () => {
    disposed = true
    for (const d of disposers.splice(0).reverse()) { try { d() } catch {} }
    try { store.close() } catch {}
  })
  return service
}
