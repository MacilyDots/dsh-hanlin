// 可溯源「项目现行简报（Compiled Project Brief）」：零模型、确定性编译。
// 每条陈述强制附带 [<entryId>@<rev8>]；任何上游条目变化、到期或项目撤权都会使简报判 STALE。
// 精炼（LLM）通道只产生待人工确认候选，绝不自动覆盖由本模块编译出的生效视图。
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { revisionOf } from './bridge.mjs'
import { contentHash } from './rules.mjs'
import { effectiveAt } from './memory-model.mjs'
import { estimateTokens, neutralizeInstructionLike } from './context-compiler.mjs'
import { isSensitiveEntry, isSensitiveText } from './sensitive-text.mjs'
import { extractStructuredSummary } from './summary-text.mjs'

export const BRIEF_VERSION = 'project-brief-1'
export const BRIEF_SECTIONS = Object.freeze([
  Object.freeze({ layer: 'M4', title: '律令(M4)' }),
  Object.freeze({ layer: 'M3', title: '现行决议(M3)' }),
  Object.freeze({ layer: 'M2', title: '关键事实(M2)' }),
  Object.freeze({ layer: 'M1', title: '进行中任务(M1)' }),
])
export const BRIEF_ANCHOR_INVALID = 'BRIEF_ANCHOR_INVALID'
export const BRIEF_SENSITIVE_CONTENT = 'SENSITIVE_CONTENT'

const LAYER_RANK = { M4: 0, M3: 1, M2: 2, M1: 3 }
const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()
const verifiedOf = (e) => (e.verification
  ? e.verification === 'Verified'
  : (e.verified === 'verified' || e.approvedBy === 'user'))

/**
 * 简报上游资格：指定项目、Active + Verified + 业务/系统未到期 + 凭据与非敏感过滤；
 * 与 AMC continuityScope / taskStateScope 对齐：排除 session/subagent 会话态来源，
 * M1 任务态必须 source.kind='task'、无 sessionId、verification='Verified' 且 approvedBy='user'。
 */
export function briefEligible(entry, { projectId, now = Date.now() } = {}) {
  if (!entry || typeof projectId !== 'string' || !projectId) return false
  if (entry.projectId !== projectId) return false
  if (entry.scope === 'global') return false
  if (!(entry.layer in LAYER_RANK)) return false
  if (entry.status !== 'active' || (entry.lifecycle ?? 'Active') !== 'Active') return false
  // 对齐 continuityScope：会话态/子代理来源的正文跨会话不稳定，不得进入项目简报。
  if (['session', 'subagent'].includes(entry.source?.kind)) return false
  if (entry.layer === 'M1') {
    // 对齐 taskStateScope：M1 任务态四项同时满足，不能借用 legacy verified 兜底。
    if (entry.source?.kind !== 'task') return false
    if (entry.sessionId) return false
    if (entry.verification !== 'Verified') return false
    if (entry.approvedBy !== 'user') return false
  } else if (!verifiedOf(entry)) return false
  if (!Number.isSafeInteger(entry.validAt) || !effectiveAt(entry, now)) return false
  if (Number.isSafeInteger(entry.expiredAt) && entry.expiredAt <= now) return false
  if (['credential', 'secret', 'token'].includes(entry.source?.kind)) return false
  if (isSensitiveEntry(entry)) return false
  return true
}

function sameTopic(a, b) {
  return a.layer === b.layer
    && (a.kind ?? a.type) === (b.kind ?? b.type)
    && String(a.title ?? '').trim() === String(b.title ?? '').trim()
    && String(a.content ?? '').trim() !== String(b.content ?? '').trim()
}

function sanitizeStatement(content) {
  const neutral = neutralizeInstructionLike(oneLine(content)).text
  // 正文中形似 [id@rev] 的字面量改用全角括号，避免伪造锚点或让校验器误判。
  return neutral.replace(/\[([^\[\]\s]+)@([^\[\]\s]+)\]/g, '［$1@$2］')
}

export function anchorOf(entry) {
  return `[${entry.id}@${revisionOf(entry).slice(0, 8)}]`
}

/**
 * 确定性编译。返回对象包含 projectId / briefHash / compiledAt / sources / text。
 * sources 记录所有参与编译的上游条目（含冲突组中未展示的较旧条目），任一变化都影响 briefHash。
 */
export function compileProjectBrief(entries, { projectId, now = Date.now() } = {}) {
  if (typeof projectId !== 'string' || !projectId) throw new TypeError('projectId 必填')
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('now 必须是非负整数毫秒时间戳')
  const rows = (Array.isArray(entries) ? entries : [])
    .filter((e) => briefEligible(e, { projectId, now }))
    .slice()
    .sort((a, b) => (LAYER_RANK[a.layer] - LAYER_RANK[b.layer]) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const sources = rows.map((e) => ({ id: e.id, layer: e.layer, revision: revisionOf(e), contentHash: contentHash(e) }))
  const lines = [`# 项目现行简报（${projectId}）`]
  let conflicts = 0
  let included = 0
  for (const section of BRIEF_SECTIONS) {
    const layerRows = rows.filter((e) => e.layer === section.layer)
    if (!layerRows.length) continue
    const sectionLines = []
    const dropped = new Set()
    const seenContent = new Set()
    for (let i = 0; i < layerRows.length; i += 1) {
      const a = layerRows[i]
      if (dropped.has(a.id)) continue
      const group = [a]
      for (let j = i + 1; j < layerRows.length; j += 1) {
        const b = layerRows[j]
        if (dropped.has(b.id)) continue
        if (sameTopic(a, b)) { group.push(b); dropped.add(b.id) }
      }
      const conflictCount = group.length
      if (conflictCount > 1) {
        group.sort((x, y) => ((y.updatedAt ?? y.createdAt ?? 0) - (x.updatedAt ?? x.createdAt ?? 0)) || (x.id < y.id ? -1 : 1))
        conflicts += conflictCount
      }
      const chosen = group[0]
      const contentKey = `${oneLine(chosen.title)}|${oneLine(chosen.content)}`
      if (seenContent.has(contentKey)) continue
      seenContent.add(contentKey)
      const prefix = conflictCount > 1 ? `[冲突未决×${conflictCount}] ` : ''
      sectionLines.push(`- ${prefix}${sanitizeStatement(extractStructuredSummary(chosen.content))} ${anchorOf(chosen)}`)
      included += 1
    }
    if (sectionLines.length) lines.push('', `## ${section.title}`, ...sectionLines)
  }
  if (!included) lines.push('', '## 暂无已批准生效条目')
  const text = `${lines.join('\n')}\n`
  const briefHash = sha256(JSON.stringify({ version: BRIEF_VERSION, projectId, text, sources }))
  return {
    ok: true,
    version: BRIEF_VERSION,
    projectId,
    briefHash,
    compiledAt: now,
    text,
    tokens: estimateTokens(text),
    sources,
    stats: { entries: rows.length, included, conflicts },
  }
}

const stale = (brief, reasons) => ({
  ok: false, code: 'STALE', reasons,
  briefHash: typeof brief?.briefHash === 'string' ? brief.briefHash : null,
})

/**
 * 读取/注入前强制重验：上游条目 supersede/archive/invalid/到期、项目撤权、新增可注入条目或文本被改动
 * 一律判 STALE（fail-closed）。
 */
export function verifyProjectBrief(brief, entries, { now = Date.now(), projectId = null, ctx = null } = {}) {
  if (!brief || typeof brief !== 'object') return { ok: false, code: 'MISSING', reasons: ['BRIEF_MISSING'] }
  const pid = typeof brief.projectId === 'string' && brief.projectId ? brief.projectId : null
  if (!pid) return stale(brief, ['BRIEF_PROJECT_MISSING'])
  if (projectId && pid !== projectId) return stale(brief, ['PROJECT_MISMATCH'])
  if (ctx) {
    const visible = Array.isArray(ctx.visibleProjects) && ctx.visibleProjects.includes(pid)
    if (!visible) return stale(brief, ['PROJECT_REVOKED'])
  }
  const rows = Array.isArray(entries) ? entries : []
  const byId = new Map(rows.filter((e) => e && typeof e.id === 'string').map((e) => [e.id, e]))
  const eligibleNow = rows.filter((e) => briefEligible(e, { projectId: pid, now }))
  const eligibleIds = new Set(eligibleNow.map((e) => e.id))
  const declared = Array.isArray(brief.sources) ? brief.sources : []
  const reasons = []
  if (!Array.isArray(brief.sources)) reasons.push('SOURCES_MISSING')
  if (!declared.length) reasons.push('BRIEF_EMPTY')
  for (const source of declared) {
    const id = source?.id
    const cur = byId.get(id)
    if (!cur) { reasons.push(`SOURCE_MISSING:${id}`); continue }
    if (!eligibleIds.has(id)) { reasons.push(`SOURCE_INELIGIBLE:${id}`); continue }
    if (revisionOf(cur) !== source.revision) reasons.push(`SOURCE_REVISION_CHANGED:${id}`)
    if (contentHash(cur) !== source.contentHash) reasons.push(`SOURCE_CONTENT_CHANGED:${id}`)
  }
  const declaredIds = new Set(declared.map((s) => s?.id))
  for (const e of eligibleNow) if (!declaredIds.has(e.id)) reasons.push(`NEW_SOURCE:${e.id}`)
  const recompiled = compileProjectBrief(rows, { projectId: pid, now })
  if (recompiled.briefHash !== brief.briefHash) reasons.push('BRIEF_HASH_MISMATCH')
  if (typeof brief.text !== 'string' || recompiled.text !== brief.text) reasons.push('BRIEF_TEXT_CHANGED')
  if (reasons.length) return stale(brief, reasons)
  return { ok: true, code: 'VALID', briefHash: brief.briefHash, sources: recompiled.sources }
}

const ANCHOR_SOURCE = String.raw`\[([^\[\]\s@]+)@([^\[\]\s@]+)\]`

/**
 * 精炼简报的确定性准入校验器。任何缺失/非法锚点、未知条目、错误 rev8、跨项目引用整份拒收；
 * 含敏感凭据文本同样拒收。返回 ok=false 时不应落盘或生效。
 */
export function validateCompiledBrief(briefText, sourceEntries, { projectId = null } = {}) {
  const text = typeof briefText === 'string' ? briefText : ''
  const rows = Array.isArray(sourceEntries) ? sourceEntries : []
  const fail = (code, errors) => ({ ok: false, code, errors, anchors: [], projectId: null })
  if (!text.trim()) return fail(BRIEF_ANCHOR_INVALID, [{ reason: 'EMPTY_BRIEF' }])
  if (isSensitiveText(text)) return fail(BRIEF_SENSITIVE_CONTENT, [{ reason: 'SENSITIVE_TEXT' }])
  const byId = new Map()
  for (const e of rows) {
    if (!e || typeof e.id !== 'string' || !e.id) continue
    if (byId.has(e.id) && revisionOf(byId.get(e.id)) !== revisionOf(e)) {
      return fail(BRIEF_ANCHOR_INVALID, [{ reason: 'CONFLICTING_SOURCE_ID', entryId: e.id }])
    }
    byId.set(e.id, e)
  }
  const explicitProject = typeof projectId === 'string' && projectId ? projectId : null
  let allowedProject = explicitProject
  if (!allowedProject) {
    const projects = [...new Set([...byId.values()].map((e) => e.projectId ?? null))]
    if (projects.length > 1) return fail(BRIEF_ANCHOR_INVALID, [{ reason: 'CROSS_PROJECT_SOURCE_SET' }])
    allowedProject = projects[0] ?? null
  }
  if (!allowedProject) return fail(BRIEF_ANCHOR_INVALID, [{ reason: 'NO_AUTHORIZED_PROJECT' }])

  const anchors = []
  const errors = []
  const sensitiveSources = []
  let statements = 0
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line || /^#{1,6}\s/.test(line)) continue
    statements += 1
    const lineNo = i + 1
    const found = [...line.matchAll(new RegExp(ANCHOR_SOURCE, 'g'))]
    if (!found.length) { errors.push({ reason: 'MISSING_ANCHOR', line: lineNo }); continue }
    for (const m of found) {
      const id = m[1]
      const rev8 = m[2]
      if (!/^[0-9a-f]{8}$/.test(rev8)) {
        errors.push({ reason: 'INVALID_REV8', line: lineNo, entryId: id })
        continue
      }
      const e = byId.get(id)
      if (!e) { errors.push({ reason: 'UNKNOWN_ENTRY', line: lineNo, entryId: id }); continue }
      if (e.scope === 'global' || e.projectId !== allowedProject) {
        errors.push({ reason: 'CROSS_PROJECT_ENTRY', line: lineNo, entryId: id })
        continue
      }
      if (revisionOf(e).slice(0, 8) !== rev8) {
        errors.push({ reason: 'REVISION_MISMATCH', line: lineNo, entryId: id })
        continue
      }
      if (isSensitiveEntry(e)) {
        sensitiveSources.push({ reason: 'SENSITIVE_SOURCE', line: lineNo, entryId: id })
        continue
      }
      anchors.push({ id, rev8, line: lineNo })
    }
  }
  // 只有被简报实际锚定的条目才参与敏感判定；未引用的项目条目不应误伤整份简报。
  if (sensitiveSources.length) return fail(BRIEF_SENSITIVE_CONTENT, sensitiveSources)
  if (!anchors.length) errors.push({ reason: 'NO_VALID_ANCHOR' })
  if (errors.length) return { ok: false, code: BRIEF_ANCHOR_INVALID, errors, anchors: [], projectId: allowedProject, statements }
  return { ok: true, code: 'OK', anchors, statements, projectId: allowedProject }
}

/**
 * 精炼通道落盘前候选：只有通过校验器才生成待人工确认记录；永远 applied=false，
 * 不写入生效视图，也不被 AMC/CLI 消费。
 */
export function createBriefRefinementCandidate({ text, sourceEntries, projectId, now = Date.now(), requestedBy = 'model' } = {}) {
  const validation = validateCompiledBrief(text, sourceEntries, { projectId })
  if (!validation.ok) {
    return { ok: false, code: validation.code, errors: validation.errors, status: 'rejected', applied: false }
  }
  return {
    ok: true,
    status: 'pending_human_confirmation',
    applied: false,
    requiresHumanConfirmation: true,
    projectId: validation.projectId,
    requestedBy,
    createdAt: now,
    text,
    anchors: validation.anchors,
    sourceIds: [...new Set(validation.anchors.map((a) => a.id))].sort(),
    note: '精炼产物只落为待人工确认候选；不自动写入、不覆盖生效视图。',
  }
}

/**
 * 把通过校验的精炼候选写入独立的 *.pending.json 待审文件；不修改 memory.json / 生效简报。
 * 校验失败时不落盘。返回值仍带 applied=false 与 requiresHumanConfirmation=true。
 */
export function writeBriefRefinementCandidate(directory, options = {}) {
  const candidate = createBriefRefinementCandidate(options)
  if (!candidate.ok) return candidate
  if (typeof directory !== 'string' || !directory) {
    return { ok: false, code: 'INVALID_DIRECTORY', status: 'rejected', applied: false }
  }
  const safePid = String(candidate.projectId).replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 64) || 'project'
  const name = `${safePid}-${candidate.createdAt}-${sha256(candidate.text).slice(0, 12)}.pending.json`
  fs.mkdirSync(directory, { recursive: true })
  const target = path.join(directory, name)
  fs.writeFileSync(target, `${JSON.stringify(candidate, null, 2)}\n`, 'utf8')
  return {
    ok: true,
    status: candidate.status,
    applied: false,
    requiresHumanConfirmation: true,
    path: target,
    candidate,
  }
}
