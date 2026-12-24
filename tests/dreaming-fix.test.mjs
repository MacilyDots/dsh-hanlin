import assert from 'node:assert/strict'
import {
  AMC_TOPIC_INDEX_BUDGET, AMC_TOPIC_INDEX_GUIDANCE, buildAmcSnapshot, createAmcController, eligible,
} from '../core/amc-context.mjs'
import { estimateTokens } from '../core/context-compiler.mjs'
import { searchEntries } from '../core/memory-model.mjs'
import { revisionOf } from '../core/bridge.mjs'
import { briefEligible, compileProjectBrief, verifyProjectBrief } from '../core/project-brief.mjs'

const NOW = 2_000_000_000_000
const pid = 'proj-fix'
const baseCtx = { visibleProjects: [pid], projectId: pid, global: false }
const ctxGlobal = { ...baseCtx, global: true }
const mk = (id, extra = {}) => ({
  id, logicalId: id, layer: 'M2', kind: 'Fact', type: 'Fact', scope: 'project', projectId: pid,
  title: `主题 ${id}`, content: `内容 ${id}`,
  status: 'active', lifecycle: 'Active', verification: 'Verified', verified: 'verified',
  approval: 'Approved', approvedBy: 'user', actor: 'user', locked: false,
  source: { kind: 'project_fact', projectId: pid, ref: `fix/${id}` },
  validAt: 100, invalidAt: null, archivedAt: null, createdAt: 100, expiredAt: null, updatedAt: 100,
  ...extra,
})
const anchor = (e) => `[${e.id}@${revisionOf(e).slice(0, 8)}]`

// ===== FIX 1：开启 projectBrief 时全局 M4 律令不得被吞掉 =====
const globalRule = mk('global-rule', {
  layer: 'M4', kind: 'Rule', type: 'Rule', scope: 'global', projectId: null,
  title: '全局律令', content: '全局硬性规则：任何项目都不得绕过安全审查。',
  source: { kind: 'rule', ref: 'global' },
})
const projRule = mk('p-rule', { layer: 'M4', kind: 'Rule', type: 'Rule', title: '项目规则', content: '项目内先读安全说明再执行。' })
const projDec = mk('p-dec', { layer: 'M3', kind: 'Decision', type: 'Decision', title: '项目决议', content: '发布前必须完成隔离回归。' })
const projFact = mk('p-fact', { title: '项目事实', content: '隔离工作区使用独立数据目录。' })
const projRows = [projRule, projDec, projFact]
const projBrief = compileProjectBrief(projRows, { projectId: pid, now: NOW })
assert.equal(projBrief.sources.some((s) => s.id === 'global-rule'), false, '全局 M4 不属于项目简报 sources')
assert.equal(eligible(globalRule, ctxGlobal, NOW), true)
assert.equal(eligible(globalRule, baseCtx, NOW), false)

const withGlobalSnap = buildAmcSnapshot({
  entries: [globalRule, ...projRows], ctx: ctxGlobal, query: '', now: NOW, stableBudget: 200,
  projectBrief: { enabled: true, brief: projBrief },
})
assert.equal(withGlobalSnap.projectBrief.applied, true)
assert.equal(withGlobalSnap.projectBrief.globalRules, 1)
assert.equal(withGlobalSnap.stable.mode, 'project-brief+global-m4')
assert.equal(withGlobalSnap.stable.ids[0], 'global-rule', '全局 M4 必须排在最前')
assert.ok(withGlobalSnap.text.includes(globalRule.content), '全局 M4 正文必须保留在 P0')
assert.match(withGlobalSnap.text, /\[规则 global-rule rev=[0-9a-f]{8}\]/)
assert.ok(withGlobalSnap.text.includes(anchor(projFact)), '项目简报仍须注入并带锚点')
assert.ok(withGlobalSnap.text.includes('## 律令(M4)'))
assert.ok(withGlobalSnap.text.indexOf('global-rule') < withGlobalSnap.text.indexOf('# 项目现行简报'), '全局 M4 在项目简报之前')
assert.ok(withGlobalSnap.stable.topicKeys.includes('M4|Rule||全局律令'), '全局 M4 主题键并入稳定段')
assert.ok(withGlobalSnap.stable.topicKeys.includes('M2|Fact|proj-fix|项目事实'))
assert.ok(withGlobalSnap.stable.hits.some((h) => h.id === 'global-rule'))
assert.ok(withGlobalSnap.stable.hits.some((h) => h.id === 'p-fact'))
assert.ok(withGlobalSnap.stable.tokens <= 200)
assert.ok(withGlobalSnap.stable.ids.includes('p-rule') && withGlobalSnap.stable.ids.includes('p-dec'))
assert.equal(verifyProjectBrief(projBrief, [globalRule, ...projRows], { now: NOW, projectId: pid, ctx: ctxGlobal }).ok, true)

// P0 预算紧张时仍优先全局 M4，剩余预算才给简报。
const tightGlobal = buildAmcSnapshot({
  entries: [globalRule, ...projRows], ctx: ctxGlobal, query: '', now: NOW, stableBudget: 80,
  projectBrief: { enabled: true, brief: projBrief },
})
assert.equal(tightGlobal.stable.ids[0], 'global-rule')
assert.ok(tightGlobal.text.includes(globalRule.content))
assert.ok(tightGlobal.stable.tokens <= 80)
assert.equal(tightGlobal.projectBrief.applied, true)

// ctx.global=false 时全局 M4 不可见，不得注入；简报模式正常为 project-brief。
const noGlobalSnap = buildAmcSnapshot({
  entries: [globalRule, ...projRows], ctx: baseCtx, query: '', now: NOW,
  projectBrief: { enabled: true, brief: projBrief },
})
assert.equal(noGlobalSnap.text.includes(globalRule.content), false)
assert.equal(noGlobalSnap.stable.mode, 'project-brief')

// ===== FIX 2：briefEligible 与 continuityScope / taskStateScope 对齐 =====
const sessionM2 = mk('src-session', { source: { kind: 'session', sessionId: 's1' }, title: '会话态', content: '会话态 M2 不入简报。' })
const subagentM2 = mk('src-subagent', { source: { kind: 'subagent', sessionId: 's1' }, title: '子代理', content: '子代理 M2 不入简报。' })
const sessionRefM2 = mk('src-sessionref', { source: { kind: 'session_ref', sessionId: 's1' }, title: '可入简报', content: 'session_ref M2 应可入简报。' })
const taskOk = mk('task-ok', {
  layer: 'M1', kind: 'Claim', type: 'Claim', title: '任务正常', content: '任务态 M1 可入简报。',
  source: { kind: 'task', projectId: pid, taskId: 't-ok' },
})
const taskWithSession = mk('task-session', {
  layer: 'M1', kind: 'Claim', type: 'Claim', title: '带会话任务', content: '带 sessionId 的 M1 不入简报。',
  sessionId: 'sess-1', source: { kind: 'task', projectId: pid, taskId: 't-s' },
})
const taskUnverified = mk('task-unverified', {
  layer: 'M1', kind: 'Claim', type: 'Claim', title: '未核验任务', content: '未核验 M1 不入简报。',
  verification: 'Unverified', verified: 'unverified', approval: 'Pending',
  source: { kind: 'task', projectId: pid, taskId: 't-u' },
})
const taskNotApproved = mk('task-notapproved', {
  layer: 'M1', kind: 'Claim', type: 'Claim', title: '未人审任务', content: 'approvedBy 非 user 的 M1 不入简报。',
  approvedBy: 'model', approval: 'Pending', source: { kind: 'task', projectId: pid, taskId: 't-a' },
})
const taskLegacy = mk('task-legacy', {
  layer: 'M1', kind: 'Claim', type: 'Claim', title: '遗留核验任务', content: '缺 verification 的 M1 不入简报。',
  verification: undefined, verified: 'verified', approvedBy: 'user',
  source: { kind: 'task', projectId: pid, taskId: 't-l' },
})
const eligRows = [sessionM2, subagentM2, sessionRefM2, taskOk, taskWithSession, taskUnverified, taskNotApproved, taskLegacy]
assert.equal(briefEligible(sessionM2, { projectId: pid, now: NOW }), false, 'source.kind=session 必须排除')
assert.equal(briefEligible(subagentM2, { projectId: pid, now: NOW }), false, 'source.kind=subagent 必须排除')
assert.equal(briefEligible(sessionRefM2, { projectId: pid, now: NOW }), true, 'session_ref 携带 sessionId 的 M2 仍按原口径允许')
assert.equal(briefEligible(taskOk, { projectId: pid, now: NOW }), true)
assert.equal(briefEligible(taskWithSession, { projectId: pid, now: NOW }), false, 'M1 带 sessionId 必须拦截')
assert.equal(briefEligible(taskUnverified, { projectId: pid, now: NOW }), false, 'M1 非 Verified 必须拦截')
assert.equal(briefEligible(taskNotApproved, { projectId: pid, now: NOW }), false, 'M1 approvedBy 非 user 必须拦截')
assert.equal(briefEligible(taskLegacy, { projectId: pid, now: NOW }), false, 'M1 缺 verification 不得用 legacy verified 兜底')
const eligBrief = compileProjectBrief(eligRows, { projectId: pid, now: NOW })
assert.deepEqual(eligBrief.sources.map((s) => s.id).sort(), ['src-sessionref', 'task-ok'])
assert.equal(eligBrief.text.includes('会话态 M2 不入简报'), false)
assert.equal(eligBrief.text.includes('子代理 M2 不入简报'), false)
assert.equal(eligBrief.text.includes('带 sessionId 的 M1 不入简报'), false)
assert.equal(eligBrief.text.includes('未核验 M1 不入简报'), false)
assert.equal(eligBrief.text.includes('approvedBy 非 user 的 M1 不入简报'), false)
assert.equal(eligBrief.text.includes('缺 verification 的 M1 不入简报'), false)
assert.ok(eligBrief.text.includes('session_ref M2 应可入简报'))
assert.ok(eligBrief.text.includes('任务态 M1 可入简报'))

// ===== FIX 3：冲突组被压制旧条目不得从 P1 或主题目录漏入 =====
const conflictNew = mk('conf-new', { title: '端口冲突主题', content: '端口冲突新结论：代理监听 18765。', updatedAt: 200 })
const conflictOld = mk('conf-old', { title: '端口冲突主题', content: '端口冲突旧结论：代理监听 9999。', updatedAt: 100 })
const conflictRule = mk('c-rule', { layer: 'M4', kind: 'Rule', type: 'Rule', title: '冲突组规则', content: '先看新结论。' })
const conflictRows = [conflictRule, conflictOld, conflictNew]
const conflictQuery = '端口冲突主题的结论是什么'
// 先证实若不加屏蔽，旧条目本身确实会被检索命中（score/coverage 达召回门槛）。
const oldHit = searchEntries([conflictOld], { q: conflictQuery, limit: 20 })[0]
assert.ok(oldHit && oldHit.id === 'conf-old' && Number(oldHit.score) >= 2 && Number(oldHit.coverage) >= 0.2,
  '测试前提：旧冲突条目在没有同题屏蔽时本可被召回')
const conflictBrief = compileProjectBrief(conflictRows, { projectId: pid, now: NOW })
assert.ok(conflictBrief.text.includes('[冲突未决×2] 端口冲突新结论'))
assert.equal(conflictBrief.text.includes('端口冲突旧结论'), false)
assert.deepEqual(conflictBrief.sources.map((s) => s.id).sort(), ['c-rule', 'conf-new', 'conf-old'])
const briefConflictSnap = buildAmcSnapshot({
  entries: conflictRows, ctx: baseCtx, query: conflictQuery, now: NOW,
  projectBrief: { enabled: true, brief: conflictBrief }, topicIndex: { enabled: true, budget: 160 },
})
assert.equal(briefConflictSnap.projectBrief.applied, true)
assert.ok(briefConflictSnap.stable.ids.includes('conf-new'))
assert.equal(briefConflictSnap.stable.ids.includes('conf-old'), false)
assert.ok(briefConflictSnap.stable.suppressedIds.includes('conf-old'), '被压制旧条目须标记为 suppressed')
assert.ok(briefConflictSnap.stable.topicKeys.includes('M2|Fact|proj-fix|端口冲突主题'))
const recallIds = briefConflictSnap.recall.hits.map((h) => h.id)
assert.equal(recallIds.includes('conf-old'), false, '旧冲突条目不得从 P1 召回段漏入')
assert.equal(recallIds.includes('conf-new'), false, '已注入新条目不得重复进 P1')
assert.equal(briefConflictSnap.topicIndex.ids.includes('conf-old'), false, '旧冲突条目不得从主题目录漏入')
assert.equal(briefConflictSnap.topicIndex.ids.includes('conf-new'), false, '已注入新条目不得进主题目录')
assert.equal(briefConflictSnap.text.includes('端口冲突旧结论'), false)
assert.equal(briefConflictSnap.text.includes('代理监听 9999'), false)
assert.ok(briefConflictSnap.text.includes('端口冲突新结论'))

// 非简报稳定列表模式同样用 topicKeys 屏蔽冲突旧条目，目录不得漏入。
const plainConflictSnap = buildAmcSnapshot({
  entries: conflictRows, ctx: baseCtx, query: conflictQuery, now: NOW, topicIndex: { enabled: true, budget: 160 },
})
assert.ok(plainConflictSnap.stable.ids.includes('conf-new'))
assert.equal(plainConflictSnap.recall.hits.some((h) => h.id === 'conf-old' || h.id === 'conf-new'), false)
assert.equal(plainConflictSnap.topicIndex.ids.includes('conf-old'), false)
assert.equal(plainConflictSnap.text.includes('端口冲突旧结论'), false)

// ===== FIX 4a：引导语与 160 token 目录配额解耦 =====
const p0Only = [projRule, projDec, projFact]
const baseNoDir = buildAmcSnapshot({ entries: p0Only, ctx: baseCtx, query: '', now: NOW })
assert.deepEqual(baseNoDir.stable.ids.toSorted(), ['p-dec', 'p-fact', 'p-rule'], 'P0 已注入所有条目，无额外目录条目')
const guidanceOnly = buildAmcSnapshot({ entries: p0Only, ctx: baseCtx, query: '', now: NOW, topicIndex: { enabled: true, budget: 160 } })
assert.equal(guidanceOnly.topicIndex.guidanceApplied, true, '无额外目录条目时引导语仍须生效')
assert.equal(guidanceOnly.topicIndex.directoryApplied, false)
assert.equal(guidanceOnly.topicIndex.count, 0)
assert.deepEqual(guidanceOnly.topicIndex.ids, [])
assert.equal(guidanceOnly.topicIndex.directoryTokens, 0)
assert.equal(guidanceOnly.topicIndex.applied, true)
assert.ok(guidanceOnly.topicIndex.guidanceTokens > 0)
assert.equal(guidanceOnly.topicIndex.tokens, guidanceOnly.topicIndex.guidanceTokens)
assert.ok(guidanceOnly.text.startsWith(`${baseNoDir.text}\n`), '引导语只追加在尾部')
assert.ok(guidanceOnly.text.includes(`[AMC 引导] ${AMC_TOPIC_INDEX_GUIDANCE}`))
assert.equal(guidanceOnly.text.includes('AMC 项目档案目录'), false)
assert.equal(guidanceOnly.fingerprint, buildAmcSnapshot({ entries: p0Only, ctx: baseCtx, query: '', now: NOW, topicIndex: { enabled: true, budget: 160 } }).fingerprint)

const extras = Array.from({ length: 20 }, (_, i) => mk(`fix-dir-${String(i).padStart(2, '0')}`, {
  title: `目录条目主题标题编号 ${i}`, content: `额外条目正文 ${i}。`,
  source: { kind: 'session', sessionId: `s-${i}` },
}))
const dirBudgetSnap = buildAmcSnapshot({
  entries: [...p0Only, ...extras], ctx: baseCtx, query: '', now: NOW, topicIndex: { enabled: true, budget: 110 },
})
assert.equal(dirBudgetSnap.topicIndex.guidanceApplied, true)
assert.equal(dirBudgetSnap.topicIndex.directoryApplied, true)
assert.ok(dirBudgetSnap.topicIndex.directoryTokens <= 110)
assert.ok(dirBudgetSnap.topicIndex.directoryTokens > 110 - dirBudgetSnap.topicIndex.guidanceTokens,
  '目录预算不受引导语固定开销挤占')
assert.equal(dirBudgetSnap.topicIndex.tokens, dirBudgetSnap.topicIndex.guidanceTokens + dirBudgetSnap.topicIndex.directoryTokens)
assert.equal(dirBudgetSnap.topicIndex.lines[0], `[AMC 引导] ${AMC_TOPIC_INDEX_GUIDANCE}`)
assert.ok(dirBudgetSnap.topicIndex.lines[1].startsWith('[AMC 项目档案目录 v1'))
assert.ok(dirBudgetSnap.topicIndex.count > 0 && dirBudgetSnap.topicIndex.count < extras.length)
assert.ok(dirBudgetSnap.tokens <= 1512)

// ===== FIX 4b：loadBrief / 显式 brief 更新后缓存立即失效 =====
const cacheRows = [
  mk('bf-rule', { layer: 'M4', kind: 'Rule', type: 'Rule', title: '缓存规则', content: '必须按最新简报注入。' }),
  mk('bf-fact', { title: '缓存事实', content: '本地调试代理监听 18765。' }),
]
const cacheBrief = compileProjectBrief(cacheRows, { projectId: pid, now: NOW })
const staleCacheBrief = compileProjectBrief(
  cacheRows.map((r) => (r.id === 'bf-fact' ? { ...r, content: '简报外部已更新。' } : r)),
  { projectId: pid, now: NOW },
)
assert.notEqual(cacheBrief.briefHash, staleCacheBrief.briefHash)
const factRev8 = revisionOf(cacheRows[1]).slice(0, 8)
const cacheSession = { id: 'sess-fix-cache', header: { cwd: 'synthetic' }, deriveMessages: () => [{ role: 'user', content: '本地调试代理监听哪个端口？' }] }

let briefMode = 'valid'
let loadCalls = 0
const cacheStore = { all: () => cacheRows }
const loaderController = createAmcController({
  store: cacheStore, now: () => NOW,
  config: {
    projectId: pid,
    projectBrief: {
      enabled: true,
      loadBrief: () => {
        loadCalls += 1
        return briefMode === 'valid' ? cacheBrief : briefMode === 'stale' ? staleCacheBrief : null
      },
    },
  },
  authorize: () => true,
})
const firstBriefText = loaderController.render({ agent: { session: cacheSession } })
assert.ok(firstBriefText.includes('## 关键事实(M2)'))
assert.ok(firstBriefText.includes(`[bf-fact@${factRev8}]`))
assert.equal(loadCalls, 1)
assert.equal(loaderController.stats().cacheMisses, 1)
const repeatBriefText = loaderController.render({ agent: { session: cacheSession } })
assert.equal(repeatBriefText, firstBriefText)
assert.equal(loadCalls, 2, '同一 briefHash 的缓存命中前也须重新读取 loadBrief 以核对哈希')
assert.equal(loaderController.stats().cacheHits, 1)
briefMode = 'stale'
const updatedText = loaderController.render({ agent: { session: cacheSession } })
assert.notEqual(updatedText, firstBriefText, 'loadBrief 更新后不得复用旧简报缓存')
assert.equal(updatedText.includes('## 关键事实(M2)'), false, 'STALE 更新后应回退原 P0，不再出现简报章节')
assert.equal(updatedText.includes(`[bf-fact@${factRev8}]`), false)
assert.ok(updatedText.includes('本地调试代理监听 18765。'), '回退稳定列表仍包含原始事实')
assert.equal(loaderController.stats().cacheMisses, 2)
assert.equal(loaderController.stats().cacheHits, 1)
briefMode = 'none'
const noneText = loaderController.render({ agent: { session: cacheSession } })
assert.equal(noneText.includes('## 关键事实(M2)'), false)
assert.ok(noneText.includes('本地调试代理监听 18765。'))
assert.equal(loaderController.stats().cacheMisses, 3)

// 显式 brief 属性更新同样破缓存。
const explicitStore = { all: () => cacheRows }
const explicitConfig = { projectId: pid, projectBrief: { enabled: true, brief: cacheBrief } }
const explicitController = createAmcController({
  store: explicitStore, now: () => NOW, config: explicitConfig, authorize: () => true,
})
const explicitFirst = explicitController.render({ agent: { session: cacheSession } })
assert.ok(explicitFirst.includes('## 关键事实(M2)'))
explicitConfig.projectBrief.brief = staleCacheBrief
const explicitSecond = explicitController.render({ agent: { session: cacheSession } })
assert.notEqual(explicitSecond, explicitFirst)
assert.equal(explicitSecond.includes('## 关键事实(M2)'), false)
assert.equal(explicitSecond.includes(`[bf-fact@${factRev8}]`), false)
assert.ok(explicitSecond.includes('本地调试代理监听 18765。'))
assert.equal(explicitController.stats().cacheMisses, 2)
assert.equal(explicitController.stats().cacheHits, 0)

console.log(JSON.stringify({ test: 'dreaming-fix', status: 'PASS', fixes: ['global-m4', 'briefEligible', 'conflict-suppress', 'guidance-decouple', 'loadBrief-cache'] }))
