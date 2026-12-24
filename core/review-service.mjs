// Minimal review service for the standalone host. It uses the same memory model,
// userGate and short-lock store as the DSH plugin, without host-only AMC/VPE state.
import { userGate } from './policy.mjs'
import { checkMemory } from './memory-checkup.mjs'

export function createReviewService({ store, gate = userGate({ source: 'hanlin-ui-standalone' }) } = {}) {
  if (!store) throw new Error('review-service: missing store')
  let closed = false
  const closedResult = () => ({ ok: false, code: 'CLOSED' })
  return {
    owner: 'hanlin',
    version: '0.5.0',
    status() {
      if (closed) return closedResult()
      return { ok: true, ...store.snapshot(), uiEnabled: true, mode: 'standalone', revocation: { state: 'not_host_managed' } }
    },
    list(trusted = {}, query = {}) {
      if (closed) return closedResult()
      return { ok: true, entries: store.all().slice(0, Math.min(100, Number(query.limit) || 50)) }
    },
    search(trusted = {}, query = {}) {
      if (closed) return closedResult()
      const limit = Math.min(100, Math.max(1, Number(query.limit) || 50))
      return { ok: true, entries: store.search({ ...query, limit }) }
    },
    checkup() {
      if (closed) return closedResult()
      return checkMemory(store, { now: Date.now(), isAllowed: () => true })
    },
    verify(_trusted, id, reasonOrOpts) {
      if (closed) return closedResult()
      const opts = reasonOrOpts && typeof reasonOrOpts === 'object' ? reasonOrOpts : { reason: reasonOrOpts }
      return store.verify(id, { ...opts, gate })
    },
    setLock(_trusted, id, locked, reason) {
      if (closed) return closedResult()
      return store.setLock(id, locked === true, { gate, reason })
    },
    supersede(_trusted, id, input = {}, reason, candidateId) {
      if (closed) return closedResult()
      const target = store.all().find((entry) => entry.id === id)
      if (!target) return { ok: false, code: 'NOT_FOUND' }
      if (target.scope === 'global' && target.layer === 'M4' && input.layer && input.layer !== 'M4') {
        return { ok: false, code: 'SCOPE_LAYER_CONFLICT', message: '全局律令只能保持 M4' }
      }
      return store.supersede(id, { layer: target.layer, kind: target.kind ?? target.type, ...input }, { gate, reason, candidateId })
    },
    reject(_trusted, id, reason) {
      if (closed) return closedResult()
      return store.reject(id, { gate, reason })
    },
    restore(_trusted, id, reason) {
      if (closed) return closedResult()
      const target = store.all().find((entry) => entry.id === id)
      if (!target) return { ok: false, code: 'NOT_FOUND' }
      return store.add({
        layer: target.layer, kind: target.kind ?? target.type, title: target.title,
        content: target.content, projectId: target.projectId, scope: target.scope,
      }, { gate, restoreOf: id, reason })
    },
    archive(_trusted, id, reason) {
      if (closed) return closedResult()
      return store.archive(id, { gate, reason })
    },
    close() { closed = true },
  }
}
