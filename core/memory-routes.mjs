// Memory HTTP routes. Trusted gate is resolved by the adapter before registration;
// request-body actor/confirm are never identity sources.
const BASE = '/api/dsh-wangchao'

const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)

export function buildMemoryRoutes({
  memory,
  read,
  pack,
  resolveGate = async () => null,
  stateIssue = () => null,
  revision = () => null,
  jsonResponse,
} = {}) {
  if (!memory || typeof read !== 'function' || typeof pack !== 'function' || typeof jsonResponse !== 'function') {
    throw Object.assign(new Error('记忆路由依赖不全'), { code: 'INVALID' })
  }
  const respond = (payload, status) => jsonResponse(payload, status)
  const routes = new Map()
  const define = (routePath, methods, handler) => {
    const full = BASE + routePath
    if (routes.has(full)) throw Object.assign(new Error(`路由重复定义：${full}`), { code: 'INVALID' })
    routes.set(full, { path: full, methods, requestBody: 'buffered', fetch: handler })
  }
  const guard = async (fn) => {
    if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503)
    const before = revision()
    try {
      const out = await fn()
      if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503)
      if (revision() !== before) return respond({ ok: false, error: '授权或状态已变更，请重试' }, 409)
      return out
    } catch (e) {
      if (e?.code === 'STALE_AUTHORIZATION') return respond({ ok: false, error: '授权已变化，请重试' }, 409)
      if (['INVALID', 'CORRUPT'].includes(e?.code)) return respond({ ok: false, error: '请求或数据格式非法' }, 400)
      return respond({ ok: false, error: '记忆操作失败' }, 500)
    }
  }
  const readBody = async (request) => { try { return await request.json() } catch { return null } }
  const requireConfirm = (body) => (body?.confirm === true ? null : respond({ ok: false, error: '写操作需要显式 confirm' }, 400))
  const fromStore = (r) => {
    if (r?.ok) return respond(r)
    const code = String(r?.code ?? '')
    if (code === 'NOT_FOUND') return respond(r, 404)
    if (['LOCKED', 'REASON_REQUIRED', 'CAPACITY', 'LOCK_HELD', 'LOCK_LOST', 'COMMIT_UNCERTAIN'].includes(code)) return respond(r, 409)
    if (['ACTOR_DENIED', 'CONFIRMATION_REQUIRED', 'MAINTENANCE_REQUIRED', 'OPERATION_DENIED'].includes(code)) return respond(r, 403)
    return respond(r, 400)
  }
  const withGate = async (request, body, operation, fn) => {
    const denied = requireConfirm(body)
    if (denied) return denied
    const gate = await resolveGate(request, operation)
    if (!gate || typeof gate.decide !== 'function') return respond({ ok: false, code: 'UNAUTHORIZED', error: '无可信调用上下文' }, 403)
    return fromStore(await fn(gate))
  }

  define('/memory', ['GET'], (request) => guard(async () => {
    const u = new URL(request.url, 'http://localhost')
    const parseTs = (name) => {
      const raw = u.searchParams.get(name)
      if (raw === null || raw === '') return undefined
      const n = Number(raw)
      return Number.isSafeInteger(n) && n >= 0 ? n : undefined
    }
    const query = {
      q: u.searchParams.get('q') ?? '',
      projectId: u.searchParams.get('projectId') ?? undefined,
      sessionId: u.searchParams.get('sessionId') ?? undefined,
      taskId: u.searchParams.get('taskId') ?? undefined,
      type: u.searchParams.get('type') ?? undefined,
      status: u.searchParams.get('status') ?? undefined,
      layer: u.searchParams.get('layer') ?? undefined,
      from: parseTs('from'), to: parseTs('to'), limit: parseTs('limit') ?? 50,
    }
    return respond({ ok: true, ...(await read(query)) })
  }))

  define('/memory/pack', ['GET'], () => guard(async () => respond({ ok: true, pack: await pack() })))

  define('/memory/entry', ['POST'], (request) => guard(async () => {
    const body = await readBody(request)
    return withGate(request, body, 'add', (gate) => memory.add(body?.entry ?? body, { gate }))
  }))

  define('/memory/verify', ['POST'], (request) => guard(async () => {
    const body = await readBody(request)
    if (typeof body?.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400)
    return withGate(request, body, 'verify', (gate) => memory.verify(body.id, { gate, reason: body.reason, disputed: body.disputed === true }))
  }))

  define('/memory/lock', ['POST'], (request) => guard(async () => {
    const body = await readBody(request)
    if (typeof body?.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400)
    return withGate(request, body, body.locked === true ? 'setLock' : 'unlock',
      (gate) => memory.setLock(body.id, body.locked === true, { gate, reason: body.reason }))
  }))

  define('/memory/supersede', ['POST'], (request) => guard(async () => {
    const body = await readBody(request)
    if (typeof body?.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400)
    return withGate(request, body, 'supersede', (gate) => memory.supersede(body.id, body.entry ?? {}, { gate, reason: body.reason }))
  }))

  define('/memory/archive', ['POST'], (request) => guard(async () => {
    const body = await readBody(request)
    if (typeof body?.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400)
    const op = body.invalidate === true ? 'invalidate' : 'archive'
    return withGate(request, body, op, (gate) => memory[op](body.id, { gate, reason: body.reason }))
  }))

  return [...routes.values()]
}
