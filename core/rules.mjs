// @ts-check
// RATIONALE：M4 律令只读快照。输出必须确定性可复现：同样的条目集合 → 同样的 revision。
// 本模块不写任何数据、不触发模型调用，也不代表"模型已经读取律令"——
// 真实注入链路必须由宿主消息构造侧证明，见 HANLIN-BRIDGE-CONTRACT-v1.md。
import crypto from 'node:crypto'
import { effectiveAt, verificationOfLegacy } from './memory-model.mjs'

export const RULE_SNAPSHOT_VERSION = 1

const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex')

export function contentHash(entry) {
  return sha256(`${entry?.layer ?? ''}|${entry?.kind ?? entry?.type ?? ''}|${entry?.content ?? ''}`)
}

/** 当前生效且获得人审的 M4 律令判定。 */
export function isEffectiveRule(entry, now) {
  if (!entry) return false
  if (entry.layer !== 'M4') return false
  if ((entry.kind ?? entry.type) !== 'Rule') return false
  if (entry.status !== 'active') return false
  if ((entry.lifecycle ?? 'Active') !== 'Active') return false
  if (!effectiveAt(entry, now)) return false
  return entry.approvedBy === 'user'
    && (entry.verification ?? verificationOfLegacy(entry.verified)) === 'Verified'
}

/**
 * 构建律令快照。
 * @param {any[]} entries 已按授权过滤的条目
 * @param {{now?:number, projectId?:string|null, includeGlobal?:boolean, includeProject?:boolean}} opts
 */
export function buildRuleSnapshot(entries, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const includeGlobal = opts.includeGlobal !== false
  const includeProject = opts.includeProject !== false
  const rows = (Array.isArray(entries) ? entries : []).filter((e) => {
    if (!isEffectiveRule(e, now)) return false
    const global = e.scope === 'global'
    if (global) return includeGlobal && (e.projectId ?? null) === null
    return includeProject && (opts.projectId === undefined || opts.projectId === null || e.projectId === opts.projectId)
  })
  const rules = rows.map((e) => ({
    id: e.id,
    layer: 'M4',
    kind: 'Rule',
    scope: e.scope ?? 'project',
    projectId: e.projectId ?? null,
    version: e.version ?? 1,
    title: e.title ?? null,
    content: e.content,
    locked: e.locked === true,
    approvedBy: e.approvedBy ?? null,
    verification: e.verification ?? 'Unverified',
    validAt: e.validAt ?? null,
    updatedAt: e.updatedAt ?? null,
    contentHash: contentHash(e),
  })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const revision = sha256(JSON.stringify(rules.map((r) => [r.id, r.version, r.updatedAt, r.contentHash])))
  return {
    version: RULE_SNAPSHOT_VERSION,
    revision,
    generatedAt: now,
    count: rules.length,
    rules,
  }
}

/**
 * 两次快照的差异：律令新增、内容/版本变更、撤销或失效。
 * @param {ReturnType<typeof buildRuleSnapshot>} prev
 * @param {ReturnType<typeof buildRuleSnapshot>} next
 */
export function diffRuleSnapshots(prev, next) {
  const before = new Map((prev?.rules ?? []).map((r) => [r.id, r]))
  const after = new Map((next?.rules ?? []).map((r) => [r.id, r]))
  const added = []
  const changed = []
  const removed = []
  for (const [id, r] of after) {
    const old = before.get(id)
    if (!old) { added.push(id); continue }
    if (old.contentHash !== r.contentHash || old.version !== r.version) changed.push(id)
  }
  for (const id of before.keys()) if (!after.has(id)) removed.push(id)
  return {
    changed: added.length + changed.length + removed.length > 0,
    fromRevision: prev?.revision ?? null,
    toRevision: next?.revision ?? null,
    added,
    changed,
    removed,
  }
}
