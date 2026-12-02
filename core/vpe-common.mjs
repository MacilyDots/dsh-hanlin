// VPE 公共原语：确定性规范化、可信上下文、经验绑定。零模型调用。
import crypto from 'node:crypto'
import { revisionOf } from './bridge.mjs'
import { contentHash } from './rules.mjs'

export const EXPERIENCE_SCHEMA = 'hanlin-experience-v1'
export const EXPERIENCE_VERSION = 1
export const SNAPSHOT_SCHEMA = 'hanlin-snapshot-manifest-v1'

export const vpeFail = (code, message) => {
  const e = new Error(message)
  e.code = code
  return e
}

export function utf16Compare(a, b) {
  const sa = String(a)
  const sb = String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

/** 确定性 JSON 规范化：UTF-16 排序、递归、数组保序、非规范输入拒绝。 */
export function canonicalize(value, seen = new WeakSet(), at = '$') {
  if (value === null) return 'null'
  const t = typeof value
  if (t === 'string') return JSON.stringify(value)
  if (t === 'boolean') return value ? 'true' : 'false'
  if (t === 'number') {
    if (!Number.isFinite(value)) throw vpeFail('NON_CANONICAL_INPUT', `${at}: 非有限数字`)
    return JSON.stringify(value)
  }
  if (t === 'undefined') throw vpeFail('NON_CANONICAL_INPUT', `${at}: undefined`)
  if (t === 'bigint' || t === 'function' || t === 'symbol') throw vpeFail('NON_CANONICAL_INPUT', `${at}: 不支持的 ${t}`)
  if (Array.isArray(value)) {
    if (seen.has(value)) throw vpeFail('NON_CANONICAL_INPUT', `${at}: 循环引用`)
    seen.add(value)
    const body = value.map((v, i) => canonicalize(v, seen, `${at}[${i}]`)).join(',')
    seen.delete(value)
    return `[${body}]`
  }
  if (t === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) throw vpeFail('NON_CANONICAL_INPUT', `${at}: 非普通对象`)
    if (seen.has(value)) throw vpeFail('NON_CANONICAL_INPUT', `${at}: 循环引用`)
    seen.add(value)
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(utf16Compare)
    const body = keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k], seen, `${at}.${k}`)}`).join(',')
    seen.delete(value)
    return `{${body}}`
  }
  throw vpeFail('NON_CANONICAL_INPUT', `${at}: 不支持的类型 ${t}`)
}

export const sha256Hex = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')
export const sha256Bytes = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** 经验侧绑定：entryId + revision + contentHash，全部来自真实 core 函数。 */
export function bindingOf(entry) {
  return { entryId: entry?.id ?? null, revision: revisionOf(entry), contentHash: contentHash(entry) }
}

/** 只接受宿主认证上下文；请求正文自报身份一律不进入这里。 */
export function trustedContext(input) {
  if (!input || typeof input !== 'object') throw vpeFail('UNAUTHORIZED', '缺可信上下文')
  const actor = input.actor
  if (!['user', 'system', 'model'].includes(actor)) throw vpeFail('UNAUTHORIZED', 'actor 无效')
  if (!Number.isSafeInteger(input.seq) || input.seq < 0) throw vpeFail('UNAUTHORIZED', 'seq 无效')
  if (!Array.isArray(input.visibleProjects)) throw vpeFail('UNAUTHORIZED', 'visibleProjects 缺失')
  const out = {
    actor, confirmed: input.confirmed === true, sessionId: input.sessionId ?? null,
    seq: input.seq, visibleProjects: [...input.visibleProjects],
    projectId: input.projectId ?? null, global: input.global === true,
    termId: input.termId ?? null, termEpoch: input.termEpoch ?? null,
    authorizationRevision: input.authorizationRevision ?? null,
    trialAuthorized: input.trialAuthorized === true,
  }
  // 人工确认身份只能来自宿主认证面，不接受请求体 attestor。
  if (input.hostAttestor && typeof input.hostAttestor.id === 'string' && input.hostAttestor.id
    && Number.isSafeInteger(input.hostAttestor.at)) {
    out.hostAttestor = { id: input.hostAttestor.id, at: input.hostAttestor.at }
  }
  // 客观证据的验证器执行证明同样只能来自宿主。请求体自报的 validator 不被采信为
  // 「这个验证器确实跑过」的证据，它只是一份声称。
  if (input.validatorAttestor && typeof input.validatorAttestor.id === 'string' && input.validatorAttestor.id
    && Number.isSafeInteger(input.validatorAttestor.at)
    && input.validatorAttestor.validator && typeof input.validatorAttestor.validator === 'object') {
    out.validatorAttestor = {
      id: input.validatorAttestor.id,
      at: input.validatorAttestor.at,
      validator: { ...input.validatorAttestor.validator },
    }
  }
  return out
}

export function canSee(entry, ctx) {
  if (!entry || !ctx) return false
  if (ctx.global === true && entry.scope === 'global') return true
  if (entry.scope === 'global') return false
  return !!entry.projectId && ctx.visibleProjects.includes(entry.projectId)
}

export function validatorTriple(v) {
  if (!v || typeof v.validatorId !== 'string' || !v.validatorId
    || typeof v.validatorVersion !== 'string' || !v.validatorVersion
    || typeof v.validatorConfigHash !== 'string' || !/^[0-9a-f]{64}$/i.test(v.validatorConfigHash)) {
    return null
  }
  return { validatorId: v.validatorId, validatorVersion: v.validatorVersion, validatorConfigHash: v.validatorConfigHash.toLowerCase() }
}

export function validatorChanged(prev, next) {
  if (!prev || !next) return true
  return prev.validatorId !== next.validatorId
    || prev.validatorVersion !== next.validatorVersion
    || prev.validatorConfigHash !== next.validatorConfigHash
}
