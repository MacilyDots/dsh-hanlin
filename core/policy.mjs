// Shared memory write authority. Trusted context is supplied by the host adapter.
// Model/system parameters never become user approval or lock authority here.

export const WRITE_OPERATIONS = Object.freeze([
  'add', 'verify', 'setLock', 'unlock', 'supersede', 'archive', 'invalidate', 'import', 'restore',
])

export const ACTOR_RANK = Object.freeze({ system: 0, model: 1, user: 2 })
const userOps = new Set(['add', 'verify', 'setLock', 'unlock', 'supersede', 'archive', 'invalidate'])

export function createWriteGate(input = {}) {
  const actor = ['user', 'system', 'model'].includes(input.actor) ? input.actor : 'system'
  const confirmed = input.confirmed === true
  const maintenance = input.maintenance === true && actor === 'user' && confirmed
  const source = typeof input.source === 'string' && input.source ? input.source : 'unspecified'
  const projectId = typeof input.projectId === 'string' ? input.projectId : null
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId : null
  const cwd = typeof input.cwd === 'string' ? input.cwd : null
  const authorizationRevision = Number.isSafeInteger(input.authorizationRevision) ? input.authorizationRevision : null

  function decide(operation, payload = {}) {
    if (!WRITE_OPERATIONS.includes(operation)) return { ok: false, code: 'UNKNOWN_OPERATION' }
    // SECURITY: system is an internal maintenance identity, never a user approver.
    // SECURITY: model can only add candidates; it cannot verify, lock or archive.
    if (actor === 'system') {
      if (operation !== 'add') return { ok: false, code: 'ACTOR_DENIED' }
      return { ok: true, actor, status: 'candidate', confirmed: false, maintenance: false, source }
    }
    if (actor === 'model') {
      if (operation !== 'add') return { ok: false, code: 'ACTOR_DENIED' }
      return { ok: true, actor, status: 'candidate', confirmed: false, maintenance: false, source }
    }
    // INVARIANT: import/restore are maintenance-only and still produce user-confirmed
    // data; a model or unconfirmed call must never reach this branch.
    if (operation === 'import' || operation === 'restore') {
      if (!maintenance || !confirmed) return { ok: false, code: 'MAINTENANCE_REQUIRED' }
      return { ok: true, actor, status: 'active', confirmed: true, maintenance: true, source }
    }
    if (!userOps.has(operation)) return { ok: false, code: 'OPERATION_DENIED' }
    if (!confirmed) return { ok: false, code: 'CONFIRMATION_REQUIRED' }
    return { ok: true, actor, status: 'active', confirmed: true, maintenance: false, source }
  }

  return {
    actor, confirmed, maintenance, source, projectId, sessionId, cwd, authorizationRevision,
    decide,
    can(operation, payload) { return decide(operation, payload).ok },
  }
}

export const userGate = (extra = {}) => createWriteGate({ actor: 'user', confirmed: true, source: 'local-user', ...extra })
export const modelGate = (extra = {}) => createWriteGate({ actor: 'model', confirmed: false, source: 'local-model', ...extra })
export const systemGate = (extra = {}) => createWriteGate({ actor: 'system', confirmed: false, source: 'local-system', ...extra })
export const maintenanceGate = (extra = {}) => createWriteGate({ actor: 'user', confirmed: true, maintenance: true, source: 'local-maintenance', ...extra })
