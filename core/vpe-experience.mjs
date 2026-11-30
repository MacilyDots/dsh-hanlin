// M1：独立版本化经验存储。只从 experience.json 单向绑定 memory.json；memory.json 零 VPE 字段。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { acquireWriterLock } from './file-lock.mjs'
import { createWriteGate } from './policy.mjs'
import { effectiveAt } from './memory-model.mjs'
import {
  EXPERIENCE_SCHEMA, EXPERIENCE_VERSION, vpeFail, bindingOf, canonicalize, sha256Hex,
  trustedContext, canSee,
} from './vpe-common.mjs'

const ROW_TYPES = ['experience', 'trial', 'receipt']

export function openExperienceStore({
  file,
  fsImpl = fs,
  now = Date.now,
  gate = createWriteGate({ actor: 'user', confirmed: true, source: 'vpe-experience' }),
  maintenanceVerifier = null,
} = {}) {
  if (typeof file !== 'string' || !file) throw new Error('经验库缺文件路径')
  if (!gate || typeof gate.decide !== 'function') throw new Error('WriteGate 无效')
  const lock = acquireWriterLock({ file, fsImpl })
  const target = lock.canonical
  const dir = path.dirname(target)
  const base = path.basename(target)
  let closed = false
  let halted = null
  let data = { schema: EXPERIENCE_SCHEMA, version: EXPERIENCE_VERSION, epoch: 0, rows: [], audit: [] }

  const assertNoTmp = () => {
    let names
    try { names = fsImpl.readdirSync(dir) } catch (e) {
      if (e?.code === 'ENOENT') return
      throw new Error('经验库目录不可读，已暂停', { cause: e })
    }
    if (names.some((n) => n.toLowerCase().startsWith(`${base.toLowerCase()}.`) && /\.tmp$/i.test(n))) {
      halted = 'ORPHAN_TMP'
      throw vpeFail('ORPHAN_TMP', '经验库存在未落盘临时文件，状态不可确认，已暂停')
    }
  }

  function load() {
    assertNoTmp()
    let raw
    try { raw = fsImpl.readFileSync(target, 'utf8') } catch (e) {
      if (e?.code === 'ENOENT') { data = { schema: EXPERIENCE_SCHEMA, version: EXPERIENCE_VERSION, epoch: 0, rows: [], audit: [] }; return }
      throw new Error('经验库不可读，已暂停', { cause: e })
    }
    let parsed
    try { parsed = JSON.parse(raw) } catch (e) { halted = 'CORRUPT'; throw vpeFail('CORRUPT', '经验库不可解析，已暂停') }
    if (parsed?.schema !== EXPERIENCE_SCHEMA || parsed?.version !== EXPERIENCE_VERSION || !Array.isArray(parsed.rows)) {
      halted = 'UNSUPPORTED_SCHEMA'
      throw vpeFail('UNSUPPORTED_SCHEMA', '经验库 schema/版本不支持，VPE 保持不可用')
    }
    const ids = new Set()
    for (const row of parsed.rows) {
      if (!row || typeof row.id !== 'string' || !row.id || !ROW_TYPES.includes(row.type)) {
        halted = 'CORRUPT'; throw vpeFail('CORRUPT', '经验行非法，已暂停')
      }
      if (ids.has(row.id)) { halted = 'CORRUPT'; throw vpeFail('CORRUPT', '经验行 id 重复，已暂停') }
      ids.add(row.id)
      if (row.type === 'experience') {
        const b = row.binding
        if (!b || typeof b.entryId !== 'string' || typeof b.revision !== 'string' || typeof b.contentHash !== 'string') {
          halted = 'CORRUPT'; throw vpeFail('CORRUPT', '经验绑定字段缺失，已暂停')
        }
      }
    }
    data = {
      schema: EXPERIENCE_SCHEMA, version: EXPERIENCE_VERSION,
      epoch: Number.isSafeInteger(parsed.epoch) ? parsed.epoch : 0,
      rows: parsed.rows, audit: Array.isArray(parsed.audit) ? parsed.audit.slice(-1000) : [],
    }
  }

  function commit(nextRows, nextAudit, decision) {
    const payload = JSON.stringify({
      schema: EXPERIENCE_SCHEMA, version: EXPERIENCE_VERSION,
      epoch: lock.epoch + 1, rows: nextRows, audit: nextAudit,
    }, null, 2)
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
      data.epoch = lock.epoch + 1
      data.rows = nextRows
      data.audit = nextAudit
      return { ok: true, epoch: data.epoch }
    } catch (e) {
      halted = String(e?.message ?? e).slice(0, 200)
      throw vpeFail('EXPERIENCE_WRITE_FAILED', '经验库写入失败，已暂停；临时文件保留待人工核对')
    }
  }

  function authorize(operation, payload, callGate, opts = {}) {
    if (closed) return vpeFail('CLOSED', '经验库已关闭')
    if (halted) return vpeFail('HALTED', `经验库已暂停：${halted}`)
    const maintenanceOperation = operation === 'restore' || operation === 'import'
    if (opts.maintenanceAuth) {
      if (!maintenanceOperation) return vpeFail('OPERATION_DENIED', '维护授权不得用于普通操作')
      if (typeof maintenanceVerifier !== 'function') return vpeFail('MAINTENANCE_UNAVAILABLE', '维护校验器不可用')
      const verified = maintenanceVerifier(opts.maintenanceAuth, operation, payload)
      if (!verified || verified.ok !== true) return verified ?? vpeFail('INVALID_MAINTENANCE', '维护凭据无效')
      if (!callGate || typeof callGate.decide !== 'function') return vpeFail('MAINTENANCE_GATE_REQUIRED', '缺维护态 callGate')
      const invoked = callGate.decide(operation, payload)
      if (!invoked.ok) return invoked
      if (invoked.maintenance !== true || invoked.actor !== 'user' || invoked.confirmed !== true) {
        return vpeFail('INVALID_MAINTENANCE_GATE', '维护态 callGate 无效')
      }
      return { ok: true, actor: 'user', confirmed: true, maintenance: true }
    }
    if (maintenanceOperation) return vpeFail('MAINTENANCE_REQUIRED', '维护操作需专用授权')
    const raw = gate.decide(operation, payload)
    if (!raw.ok) return raw
    const ceiling = { ...raw, maintenance: false }
    if (!callGate) return ceiling
    if (typeof callGate.decide !== 'function') return vpeFail('INVALID_GATE', '调用 gate 无效')
    const invoked = callGate.decide(operation, payload)
    if (!invoked.ok) return invoked
    if (invoked.maintenance === true) return vpeFail('MAINTENANCE_REQUIRED', '普通操作不得携带维护态')
    return ceiling
  }

  function auditAppend(action, rowId, actor, note) {
    return [...data.audit, { at: now(), action, rowId, actor, note: String(note ?? '').slice(0, 200) }].slice(-1000)
  }

  function deterministicId(type, key) {
    return `vpe-${type}-${sha256Hex(canonicalize(key)).slice(0, 16)}`
  }

  /** 经验行只绑定记忆条目；不写 memory.json，不持有回指权威字段。 */
  function addExperience({ entry, payload = {}, relation = 'supports' }, opts = {}) {
    const decision = authorize('add', { type: 'experience' }, opts.gate)
    if (!decision.ok) return decision
    const binding = bindingOf(entry)
    const id = deterministicId('experience', binding)
    const existing = data.rows.find((r) => r.id === id)
    if (existing) return { ok: true, duplicate: true, row: existing }
    const row = {
      id, type: 'experience', binding, relation,
      payload, state: 'active', createdAt: now(), updatedAt: now(),
    }
    const res = commit([...data.rows, row], auditAppend('experience-add', id, decision.actor, relation), decision)
    return res.ok ? { ok: true, row } : res
  }

  function addRow(rowInput, opts = {}) {
    const decision = authorize(rowInput.type === 'receipt' ? 'add' : 'add', { type: rowInput.type }, opts.gate)
    if (!decision.ok) return decision
    if (!ROW_TYPES.includes(rowInput.type)) return vpeFail('INVALID', '未知行类型')
    const id = rowInput.id ?? deterministicId(rowInput.type, rowInput.key ?? rowInput)
    const existing = data.rows.find((r) => r.id === id)
    if (existing) return { ok: true, duplicate: true, row: existing }
    const row = { ...rowInput, id, createdAt: rowInput.createdAt ?? now(), updatedAt: now() }
    const res = commit([...data.rows, row], auditAppend(`${rowInput.type}-add`, id, decision.actor, rowInput.reason), decision)
    return res.ok ? { ok: true, row } : res
  }

  function getRow(id) { return data.rows.find((r) => r.id === id) ?? null }
  function rows(type) { return data.rows.filter((r) => !type || r.type === type) }

  function invalidate(id, reason, opts = {}) {
    const decision = authorize('add', { type: 'invalidate', id }, opts.gate)
    if (!decision.ok) return decision
    const idx = data.rows.findIndex((r) => r.id === id)
    if (idx < 0) return vpeFail('NOT_FOUND', '经验行不存在')
    const next = data.rows.map((r, i) => i === idx
      ? { ...r, state: 'invalid', invalidAt: now(), invalidReason: String(reason ?? '').slice(0, 200), updatedAt: now() }
      : r)
    const res = commit(next, auditAppend('experience-invalidate', id, decision.actor, reason), decision)
    return res.ok ? { ok: true, row: next[idx] } : res
  }

  /** 适用资格：仅绑定匹配 + 业务有效 + 授权可见 + 状态有效；不模糊回退、不自动重绑。 */
  function resolveExperience(entry, ctxInput) {
    const ctx = trustedContext(ctxInput)
    if (ctx.actor === 'model' && !ctx.confirmed) return { applicable: false, state: 'invalid', reason: 'UNAUTHORIZED' }
    if (!canSee(entry, ctx)) return { applicable: false, state: 'invalid', reason: 'SCOPE_DENIED' }
    if (!Number.isSafeInteger(entry?.validAt) || !effectiveAt(entry, now())) {
      return { applicable: false, state: 'invalid', reason: 'NOT_EFFECTIVE' }
    }
    const candidates = rows('experience').filter((r) => r.binding?.entryId === entry.id && r.state === 'active')
    if (!candidates.length) return { applicable: false, state: 'invalid', reason: 'BINDING_MISSING' }
    const b = bindingOf(entry)
    const match = candidates.find((r) => r.binding.revision === b.revision && r.binding.contentHash === b.contentHash)
    if (!match) return { applicable: false, state: 'invalid', reason: 'BINDING_STALE' }
    return { applicable: true, state: 'active', reason: 'BINDING_OK', row: match }
  }

  function updateRow(id, patch, opts = {}) {
    const decision = authorize('add', { type: 'update', id }, opts.gate)
    if (!decision.ok) return decision
    const idx = data.rows.findIndex((r) => r.id === id)
    if (idx < 0) return vpeFail('NOT_FOUND', '经验行不存在')
    const next = data.rows.map((r, i) => (i === idx ? { ...r, ...patch, id: r.id, updatedAt: now() } : r))
    const res = commit(next, auditAppend('row-update', id, decision.actor, opts.reason), decision)
    return res.ok ? { ok: true, row: next[idx] } : res
  }

  function replaceRows(nextRows, opts = {}) {
    const decision = authorize('restore', { rows: nextRows.length }, opts.gate, opts)
    if (!decision.ok) return decision
    if (!Array.isArray(nextRows)) return vpeFail('INVALID', '非法快照')
    const ids = new Set()
    for (const r of nextRows) {
      if (!r || typeof r.id !== 'string' || !ROW_TYPES.includes(r.type) || ids.has(r.id)) return vpeFail('CORRUPT', '快照行非法或重复')
      ids.add(r.id)
    }
    const res = commit(nextRows, auditAppend('restore', null, decision.actor, `rows=${nextRows.length}`), decision)
    return res.ok ? { ok: true, restored: nextRows.length } : res
  }

  function state() {
    return {
      schema: data.schema, version: data.version, epoch: data.epoch,
      rows: data.rows.length, audit: data.audit.length, halted, closed,
      counts: Object.fromEntries(ROW_TYPES.map((t) => [t, rows(t).length])),
    }
  }

  function close() {
    if (closed) return { ok: true, duplicate: true }
    closed = true
    try { lock.release(); return { ok: true } } catch (e) { return { ok: false, code: e?.code ?? 'LOCK_RELEASE_FAILED' } }
  }

  load()
  return {
    addExperience, addRow, updateRow, getRow, rows, invalidate, resolveExperience, replaceRows,
    state, auditLog: () => [...data.audit], close,
    raw: () => JSON.parse(JSON.stringify(data)),
  }
}
