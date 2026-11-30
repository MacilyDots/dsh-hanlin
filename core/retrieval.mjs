// @ts-check
// RATIONALE：检索算法独立成模块，旧 lexical-v1 原样保留以便 A/B 与回退。
// 两条硬约束：1) 调用方必须先做权限过滤，本模块不跨授权缓存任何词项统计；
// 2) 权威状态（verified/locked/active）只做排序微调，不参与是否过召回门槛。

export const RETRIEVAL_VERSION = 2
export const SEARCH_ENGINES = Object.freeze(['lexical-v1', 'bm25-v2'])

const BM25_K1 = 1.2
const BM25_B = 0.75
// 中文 bigram 比单字更有区分度；单字权重压低避免长条目靠常见字刷分。
const CJK_BIGRAM_WEIGHT = 1.5
const CJK_UNIGRAM_WEIGHT = 1

const ASCII_TERM = /[a-z0-9_][a-z0-9_.\-/:\\]*/g
const CJK_RUN = /[\u4e00-\u9fff]+/g
const STOPWORDS = new Set(['的', '了', '是', '在', '和', '与', '有', '不', '吗', '呢', '怎么', '什么', '哪个', '如何', '多少', '个', '这', '那',
  'the', 'a', 'an', 'is', 'of', 'to', 'and', 'or', 'in', 'on'])

function isCjk(t) { return /[\u4e00-\u9fff]/.test(t) }

/**
 * 词频统计：ASCII 词与中文 unigram/bigram 各计出现次数。
 * 返回 { tf: Map<token, 加权词频>, len: 原始词次总数 }。
 * 词频必须是"出现次数"而不是去重集合，否则 BM25 的 tf 饱和项退化成常数。
 */
export function termStats(text) {
  const s = String(text ?? '').toLowerCase()
  const tf = new Map()
  let len = 0
  const add = (t, times, weight) => {
    if (!t || STOPWORDS.has(t)) return
    tf.set(t, (tf.get(t) ?? 0) + times * weight)
  }
  for (const w of s.match(ASCII_TERM) ?? []) { add(w, 1, 1); len += 1 }
  for (const run of s.match(CJK_RUN) ?? []) {
    len += run.length
    for (let i = 0; i < run.length; i += 1) {
      add(run[i], 1, CJK_UNIGRAM_WEIGHT)
      if (i + 1 < run.length) add(run.slice(i, i + 2), 1, CJK_BIGRAM_WEIGHT)
    }
    if (run.length === 1) continue
  }
  // 兼容旧 tokenize 的英文词项拆分，下划线标识符保留整体，同时拆分组件。
  for (const w of s.match(/[a-z0-9_][a-z0-9_-]*/g) ?? []) {
    if (!tf.has(w) && !STOPWORDS.has(w)) { tf.set(w, 1); len += 1 }
  }
  return { tf, len }
}

/** 查询词项：保留权重（bigram 更高），用于覆盖率分母。 */
export function queryTerms(text) {
  const { tf } = termStats(text)
  const out = new Map()
  for (const [t, v] of tf) out.set(t, isCjk(t) && [...t].length >= 2 ? CJK_BIGRAM_WEIGHT : Math.min(v, 1))
  return out
}

const docText = (e) => `${e?.title ?? ''} ${e?.content ?? ''}`
const docMeta = (e) => `${e?.layer ?? ''} ${e?.kind ?? e?.type ?? ''} ${e?.projectId ?? ''}`

/**
 * 建语料统计。entries 必须是调用方已按授权过滤后的集合。
 * @param {any[]} entries
 */
export function buildSearchIndex(entries) {
  const rows = Array.isArray(entries) ? entries.filter(Boolean) : []
  const postings = new Map()
  const exactPostings = new Map()
  const docLens = new Int32Array(rows.length)
  let totalLen = 0
  for (let i = 0; i < rows.length; i += 1) {
    const text = `${docText(rows[i])} ${docMeta(rows[i])}`
    const lower = `${docText(rows[i])}`.toLowerCase()
    for (const { re } of EXACT_PATTERNS) {
      for (const match of lower.match(new RegExp(re.source, 'gi')) ?? []) {
        const lit = match.trim().toLowerCase()
        if (lit.length < 3) continue
        if (!exactPostings.has(lit)) exactPostings.set(lit, new Set())
        exactPostings.get(lit).add(i)
      }
    }
    const { tf, len } = termStats(text)
    docLens[i] = len || 1
    totalLen += docLens[i]
    for (const [t, v] of tf) {
      let list = postings.get(t)
      if (!list) { list = []; postings.set(t, list) }
      list.push([i, v])
    }
  }
  return {
    version: RETRIEVAL_VERSION,
    entryCount: rows.length,
    avgdl: rows.length ? totalLen / rows.length : 0,
    docLens, postings, exactPostings,
    entries: rows,
  }
}

const idf = (df, n) => Math.log(1 + (n - df + 0.5) / (df + 0.5))

const EXACT_PATTERNS = [
  // 路径 / 文件名 / 扩展名。原 `[\\/][^\s]{2,}` 会把
  // 2026/03/12 这类斜杠日期当路径（boost=6），排序被日期格式主导。
  // 现在要求盘符前缀、已知扩展名、或以 / 开头且含字母的 ASCII 路径片段。
  { re: /[A-Za-z]:\\[^\s]{2,}|\.(?:mjs|js|json|ts|tsx|yml|yaml|md|ps1|cmd|sh|exe|dll|log|txt)\b|(?:^|\s)\/(?=[A-Za-z0-9_.\-]*[A-Za-z])[A-Za-z0-9_.\-]{2,}/i, boost: 6 },
  // 错误码 / 常量：HTTP_500、LOCK_HELD、EPERM
  { re: /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\bE[A-Z]{3,}\b/, boost: 5 },
  // CLI 参数 / 命令片段
  { re: /--[a-z][a-z0-9-]*|\b(?:node|npm|pnpm|git|gh|pwsh)\b/i, boost: 3 },
  // 带分隔符或驼峰的代码标识符
  { re: /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[a-z][a-z0-9]*(?:\.[a-z0-9]+)+\b|\b[a-z]+[A-Z][a-zA-Z0-9]+\b/, boost: 3 },
]

/** 查询里出现的精确字面量（路径/错误码/命令/标识符），命中原文则加权。 */
function exactLiterals(q) {
  const seen = new Set()
  const out = []
  for (const { re, boost } of EXACT_PATTERNS) {
    for (const m of String(q ?? '').match(new RegExp(re.source, 'gi')) ?? []) {
      const lit = m.trim().toLowerCase()
      if (lit.length < 3 || seen.has(lit)) continue
      seen.add(lit)
      out.push({ lit, boost })
    }
  }
  return out
}

/**
 * BM25 风格检索。门槛基于纯相关度，权威权重只影响先后。
 * @param {ReturnType<typeof buildSearchIndex>} index
 * @param {{q?:string, limit?:number, minQueryCoverage?:number, scoreFloorRatio?:number, authorityWeighting?:boolean}} query
 */
export function searchWithIndex(index, query = {}) {
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50))
  const q = typeof query.q === 'string' ? query.q.trim() : ''
  const entries = index.entries
  if (!entries.length) return []
  const n = index.entryCount
  if (!q) {
    return entries.slice()
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, limit)
      .map((e) => ({ ...e, score: 0, engine: 'bm25-v2' }))
  }
  const qTerms = queryTerms(q)
  const qCount = qTerms.size
  if (qCount === 0) return []
  const hits = new Map() // docIdx -> { raw, matched:Set }
  const avgdl = index.avgdl || 1
  for (const [t, qw] of qTerms) {
    const list = index.postings.get(t)
    if (!list) continue
    const w = idf(list.length, n) * qw
    for (const [docIdx, tfRaw] of list) {
      const dl = index.docLens[docIdx] || 1
      const denom = tfRaw + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / avgdl)
      const contrib = (w * tfRaw * (BM25_K1 + 1)) / (denom || 1)
      let cur = hits.get(docIdx)
      if (!cur) { cur = { raw: 0, matched: new Set() }; hits.set(docIdx, cur) }
      cur.raw += contrib
      cur.matched.add(t)
    }
  }
  // 精确字面量：命中原文直接加权（不受分词结果限制）。
  const literals = exactLiterals(q)
  const literalHits = new Map()
  for (const { lit, boost } of literals) {
    for (const docIdx of index.exactPostings.get(lit) ?? []) {
      literalHits.set(docIdx, (literalHits.get(docIdx) ?? 0) + boost)
    }
  }
  // 门槛只看相关度，与权威状态无关。
  // 原来的"至少命中 min(2, 查询词数) 个不同词项"会把
  // ① 精确标识符（LOCK_HELD 只贡献 1 个词项）与 ② 中文长查询里只重合一个真词的情况
  // 一起挡掉，造成关键记忆漏召回。改为区分度门槛：
  // - strongMatched = 命中的中文 bigram / 长度≥3 的 ASCII 词数；
  // - 无区分度命中时，只要求覆盖率 ≥ NO_STRONG_MIN_COVERAGE（默认 0.2），
  // 单字堆出来的"凑数命中"在长查询里覆盖率天然很低，仍被挡住。
  const strongTerms = new Set()
  for (const t of qTerms.keys()) {
    if (isCjk(t) ? [...t].length >= 2 : t.length >= 3) strongTerms.add(t)
  }
  const noStrongMinCoverage = Number.isFinite(query.noStrongMinCoverage) ? query.noStrongMinCoverage : 0.2
  const minCoverage = Number.isFinite(query.minQueryCoverage) ? query.minQueryCoverage : 0
  const scored = []
  for (const [docIdx, hit] of hits) {
    const coverage = hit.matched.size / qCount
    const boost = literalHits.get(docIdx) ?? 0
    let strongMatched = 0
    for (const t of hit.matched) if (strongTerms.has(t)) strongMatched += 1
    // 精确字面量（路径/错误码/标识符）命中可豁免词项门槛。
    if (boost === 0) {
      if (strongMatched === 0 && coverage < noStrongMinCoverage) continue
      if (minCoverage > 0 && coverage < minCoverage) continue
    }
    const raw = hit.raw + boost
    if (raw <= 0) continue
    scored.push({ docIdx, raw, coverage, exact: boost > 0 })
  }
  const seenDocs = new Set(scored.map((s) => s.docIdx))
  for (const [docIdx, boost] of literalHits) {
    if (seenDocs.has(docIdx)) continue
    scored.push({ docIdx, raw: boost, coverage: 1, exact: true })
  }
  if (!scored.length) return []
  scored.sort((a, b) => b.raw - a.raw)
  const top = scored[0].raw
  const floorRatio = Number.isFinite(query.scoreFloorRatio) ? query.scoreFloorRatio : 0.05
  const authority = query.authorityWeighting !== false
  const rows = []
  for (const s of scored) {
    if (floorRatio > 0 && s.raw < top * floorRatio) continue
    const e = entries[s.docIdx]
    let score = s.raw
    if (authority) {
      // 上限约 1.10×：永远不能把低相关度条目抬过高出它一个门槛的条目。
      const factor = 1
        + (e.status === 'active' ? 0.02 : 0)
        + (e.verified === 'verified' ? 0.05 : 0)
        + (e.locked === true ? 0.03 : 0)
      score *= factor
    }
    rows.push({
      ...e,
      score: Number(score.toFixed(6)),
      relevance: Number(s.raw.toFixed(6)),
      coverage: Number(s.coverage.toFixed(3)),
      exactMatch: s.exact === true,
      engine: 'bm25-v2',
    })
  }
  rows.sort((a, b) => (b.score - a.score) || ((b.updatedAt ?? 0) - (a.updatedAt ?? 0)))
  return rows.slice(0, limit)
}

/** 一次性检索（便于小集合或测试）。大集合请复用 buildSearchIndex 的结果。 */
export function searchBm25(entries, query = {}) {
  return searchWithIndex(buildSearchIndex(entries), query)
}
