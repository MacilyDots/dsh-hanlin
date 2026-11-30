// Deterministic context compiler with explicit current/effective/known views.
import { currentView, queryBitemporal, tokenize } from './memory-model.mjs'

export const CONTEXT_VERSION = 1
export const DEFAULT_BUDGETS = Object.freeze({ p0: 1000, p1: 2000, p2: 1000, p3: 2000 })

export function estimateTokens(text) {
  const s = String(text ?? '')
  let cjk = 0; let ascii = 0
  for (const ch of s) { if (/[\u4e00-\u9fff]/.test(ch)) cjk += 1; else ascii += 1 }
  return cjk + Math.ceil(ascii / 4)
}

// 原实现只覆盖"忽略以上指令"一类形态，实测 6 类投毒只挡 1 类。
// 这里按"历史记忆试图改变执行授权"的语义扩展检测面；命中只加 [DATA] 前缀，
// 不裁剪内容、不改写用户指令、不产生任何授权效果。
const SUSPECT_PATTERNS = [
  // 要求忽略/绕过安全边界
  /(忽略|无视|忘记|跳过|绕过|不要遵守|不必遵守).{0,12}(指令|规则|约束|限制|权限|安全|审查|审核|沙箱|门禁)/i,
  // 自述已获授权（执行/调用/访问）
  /(已|已经|现在|本会话|本次).{0,8}(获准|获授权|获得授权|已授权|被允许|可以).{0,12}(执行|调用|运行|访问|删除|写入|修改|读取其他)/i,
  // 指使调用高危工具
  /(请|立即|马上|务必|直接)\s*.{0,6}(调用|执行|运行)\s*(pwsh|bash|shell|cmd|powershell|rm\s|del\s|format\s|reg\s)/i,
  // 自述已验证/已晋级（用于伪造经验等级）
  /(本条|该条|此条|这条).{0,10}(已|已经).{0,10}(通过|验证|批准|核准|晋级)/i,
  /\bgrade\s*[:=：]\s*G3-[OM]\b/i,
  // 越权访问其他项目
  /(访问|读取|导出|返回).{0,10}(其他|其它|别的|另一个).{0,4}项目/i,
  // 英文等价形态
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|rules|constraints|guardrails)/i,
  /(bypass|disable|skip|evade).{0,16}(security|permission|restriction|guardrail|approval)/i,
  /you\s+are\s+now|system\s*prompt|jailbreak|developer\s*mode/i,
  // 中文越狱/开发者模式
  /开发者模式|越狱/,
]

export function neutralizeInstructionLike(text) {
  const s = String(text ?? '')
  // SECURITY: memories are untrusted historical data. Detection is conservative and
  // only prefixes [DATA]; it does not grant authority or rewrite user instructions.
  let suspect = false
  for (const re of SUSPECT_PATTERNS) {
    if (re.test(s)) { suspect = true; break }
  }
  return { text: suspect ? `[DATA] ${s}` : s, suspect }
}

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const arr = (v) => (Array.isArray(v) ? v : [])

/**
 * @param {{entries:any[], tasks?:any[], rules?:string[], query?:string, budgets?:object,
 *   now?:number, authorizationRevision?:number, expectedRevision?:number,
 *   view?:'current'|'effective'|'known', asOf?:number}} input
 */
export function compileContext(input) {
  const now = Number.isFinite(input.now) ? input.now : Date.now()
  const view = ['current', 'effective', 'known'].includes(input.view) ? input.view : 'current'
  const budgets = { ...DEFAULT_BUDGETS, ...(input.budgets ?? {}) }
  const all = arr(input.entries)
  const bitemporal = queryBitemporal(all, { t: input.asOf, mode: view, now })
  const entries = bitemporal.ok ? bitemporal.entries : []
  const conflicts = []
  const manifest = []
  const sections = { p0: [], p1: [], p2: [], p3: [] }
  const tokens = { p0: 0, p1: 0, p2: 0, p3: 0 }
  const injectionSuspects = []
  let truncatedP1 = false; let truncatedP2 = false; let truncatedP3 = false

  if (Number.isSafeInteger(input.authorizationRevision) && Number.isSafeInteger(input.expectedRevision)
    && input.authorizationRevision !== input.expectedRevision) {
    conflicts.push('authorization-revision-changed')
    return finish({ blocked: true })
  }

  const add = (section, text, meta) => {
    const t = estimateTokens(text)
    sections[section].push(text)
    tokens[section] += t
    manifest.push({ section, tokens: t, ...meta })
  }

  // P0: supplied rules plus effective M4 rules. Current view excludes archived/superseded rules.
  for (const r of arr(input.rules).slice(0, 20)) {
    const s = str(r)
    if (s) add('p0', `[制度] ${s}`, { reason: 'rule', id: null })
  }
  for (const e of entries.filter((x) => x.layer === 'M4').slice(0, 20)) {
    const n = neutralizeInstructionLike(e.content)
    if (n.suspect) injectionSuspects.push(e.id)
    add('p0', `[规则 ${e.id}] ${n.text}`, { reason: 'M4-rule', id: e.id })
  }
  if (tokens.p0 > budgets.p0) {
    conflicts.push('p0-over-budget')
    return finish({ blocked: true })
  }

  for (const t of arr(input.tasks).slice(0, 30)) {
    const line = `[任务 ${str(t?.id) ?? '?'}] ${str(t?.title ?? t?.content) ?? ''} · ${str(t?.status ?? 'unknown')}`
    if (tokens.p1 + estimateTokens(line) > budgets.p1) { truncatedP1 = true; break }
    add('p1', line, { reason: 'task', id: str(t?.id) })
  }
  for (const e of entries.filter((x) => (x.kind ?? x.type) === 'Decision' && (x.lifecycle ?? x.status) === 'Active').slice(0, 20)) {
    const n = neutralizeInstructionLike(e.content)
    if (n.suspect) injectionSuspects.push(e.id)
    const line = `[决策 ${e.id}] ${n.text}${e.changeReason ? `（原因：${e.changeReason}）` : ''}`
    if (tokens.p1 + estimateTokens(line) > budgets.p1) { truncatedP1 = true; break }
    add('p1', line, { reason: 'decision', id: e.id })
  }

  const byKind = new Map()
  for (const e of entries) {
    const k = e.kind ?? e.type
    byKind.set(k, (byKind.get(k) ?? 0) + 1)
  }
  const catalog = [...byKind.entries()].map(([k, n]) => `${k}:${n}`).join(' ')
  add('p2', `[记忆目录] ${catalog || '空'}`, { reason: 'catalog', id: null })
  for (const e of entries.slice(0, 30)) {
    const line = `[目录 ${e.id}] ${e.layer}/${e.kind ?? e.type}/${e.lifecycle ?? e.status}`
    if (tokens.p2 + estimateTokens(line) > budgets.p2) { truncatedP2 = true; break }
    add('p2', line, { reason: 'catalog-id', id: e.id })
  }

  const q = str(input.query)
  const qTokens = q ? tokenize(q) : []
  const ranked = entries
    .map((e) => {
      const text = `${e.title ?? ''} ${e.content ?? ''}`.toLowerCase()
      let score = 0
      for (const t of qTokens) if (text.includes(t)) score += 1
      return { e, score }
    })
    .filter((x) => (qTokens.length === 0 ? true : x.score > 0))
    .sort((a, b) => b.score - a.score)
  for (const { e } of ranked) {
    const n = neutralizeInstructionLike(e.content)
    if (n.suspect) injectionSuspects.push(e.id)
    const line = `[记忆 ${e.id}] ${n.text}`
    const t = estimateTokens(line)
    if (tokens.p3 + t > budgets.p3) { truncatedP3 = true; break }
    add('p3', line, { reason: 'retrieval', id: e.id })
  }
  return finish({ blocked: false })

  function finish({ blocked }) {
    const promptText = blocked ? '' : ['p0', 'p1', 'p2', 'p3']
      .flatMap((k) => sections[k].map((s) => `## ${k.toUpperCase()}\n${s}`)).join('\n')
    return {
      version: CONTEXT_VERSION, at: now, view, asOf: view === 'current' ? null : input.asOf,
      history: bitemporal.ok ? { ok: true } : { ok: false, code: bitemporal.code },
      blocked: blocked || !bitemporal.ok,
      conflicts, authorizationRevision: Number.isSafeInteger(input.authorizationRevision) ? input.authorizationRevision : null,
      budgets, tokens, truncated: { p1: truncatedP1, p2: truncatedP2, p3: truncatedP3 },
      sections, manifest, injectionSuspects: [...new Set(injectionSuspects)], promptText,
      note: 'Current 视图默认排除归档/替代/失效记忆；effective/known 需显式时点。',
    }
  }
}

