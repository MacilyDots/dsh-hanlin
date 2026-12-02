// dsh-hanlin minimal plugin: independent storage, bounded retrieval tools, user-only admin service.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  openMemoryStore, userGate, modelGate, createProjectScope, currentView, searchEntries,
  searchEntriesLegacy, queryBitemporal, neutralizeInstructionLike, layerAllowsType,
  MEMORY_LAYERS, MEMORY_KINDS, checkMemory, SEARCH_ENGINES, createBridge, createProjectMetadataReader,
  buildRuleSnapshot, isEffectiveRule, createWriteGate, isSensitiveText, revisionOf,
} from './core/index.mjs'
import { createAmcController, AMC_VERSION } from './core/amc-context.mjs'
import { createEventCollector } from './core/amc-events.mjs'
import { createHttpRoutes, suggestClassification } from './core/http-routes.mjs'
import { resolveExtractSync, preview as previewExtractSync, summarizePreview, mergeStagedPending, createExtractJobManager } from './core/extract-sync.mjs'
import { resolveProposalQueueDir, ingestProposalQueue } from './core/proposal-inbox.mjs'
import { writeFileAtomicSync } from './core/atomic-write.mjs'
import { buildHandoff, validateHandoff, renderHandoff } from './core/handoff.mjs'
import { importMemo, matchesMemo, memoSourceQuery } from './core/import-memo.mjs'
import { resolveCurrent, readOriginal } from './core/readonly-core.mjs'
import { induceCandidates } from './core/amc-induction.mjs'
import {
  openExperienceStore, rankWithG4, recordRetrieval, transitionTrial,
  submitReceipt, readReceipt, recoverReceipt, createSnapshot, restoreSnapshot,
  readRecoveryState, bindingOf, recordCounterexample,
  revalidateExperience, revokeExperience, supersedeExperience, experienceGrowth,
} from './core/vpe-index.mjs'

export const name = 'dsh-hanlin'
export const version = '0.5.0'
export const inject = ['tools']
export { suggestClassification }

export function finalizeSubmitReceipt(_exec, outcome) {
  if (!outcome) return undefined
  if (outcome.isError === true) {
    return [{ type: 'text', text: '不能宣称已存' }, ...(outcome.content ?? [])]
  }
  const [block] = outcome.content ?? []
  // A policy may replace or redact content. Never reconstruct that result from its canonical value.
  if (outcome.isError !== false || outcome.content?.length !== 1
    || block?.type !== 'text' || typeof outcome.value !== 'string' || block.text !== outcome.value) return undefined
  let result
  try { result = JSON.parse(block.text) } catch { return undefined }
  if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined
  let receipt = '不能宣称已存'
  if (result?.ok === true && typeof result.id === 'string' && result.id.trim()) {
    if (result.duplicate === true) receipt = '已有这条'
    if (result.duplicate === false && result.status === 'candidate'
      && result.verification === 'Unverified' && result.approval === 'Pending') receipt = '已提交待审'
    return [{ type: 'text', text: receipt === '不能宣称已存' ? receipt : `${receipt}（${result.id}）` }]
  }
  const code = typeof result?.code === 'string' && result.code.trim() ? `（${result.code}）` : ''
  return [{ type: 'text', text: `不能宣称已存${code}` }]
}

const OUT_DEF = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }
const MAX_RESULTS = 10
const REVOCATION_CONTRACT = Object.freeze({
  stopNewInjection: true,
  declareOldInvalid: true,
  removeFromFutureRequests: false,
  historyMayRemain: true,
  providerRetraction: 'NOT_POSSIBLE',
  notice: '停止新增注入；历史内容可能仍保留在会话并进入后续请求；本地撤权不能收回已发送给模型服务商的数据。',
})

function trustedFromExec(exec) {
  const session = exec?.agent?.session
  return {
    sessionId: session?.id ?? null,
    cwd: session?.header?.cwd ?? null,
    preset: session?.header?.agentPreset ?? null,
  }
}

function trustedUser(trusted) {
  if (!trusted || trusted.actor !== 'user' || trusted.confirmed !== true) return null
  return userGate({
    source: 'dsh-hanlin-user', confirmed: true,
    sessionId: trusted.sessionId ?? null, cwd: trusted.cwd ?? null,
    projectId: trusted.projectId ?? null,
  })
}

function resolveDataDir(config, ctx) {
  const explicit = typeof config.dataDir === 'string' ? config.dataDir.trim() : ''
  if (explicit) {
    if (!path.isAbsolute(explicit)) throw new Error('dsh-hanlin: dataDir 必须是绝对路径')
    return path.resolve(explicit)
  }
  const profileDir = (() => {
    try {
      const profile = ctx.get?.('profileContext')
      if (profile && typeof profile.dir === 'string' && profile.dir.trim()) return profile.dir.trim()
    } catch {}
    return typeof process.env.DSH_PROFILE_DIR === 'string' ? process.env.DSH_PROFILE_DIR.trim() : ''
  })()
  if (!profileDir) {
    throw new Error('dsh-hanlin: 未配置 dataDir，且宿主没有 profileContext.dir 或 DSH_PROFILE_DIR；请显式配置 dataDir')
  }
  return path.join(path.resolve(profileDir), 'hanlin-data')
}

function prepareDataDir(dataDir) {
  try {
    fs.mkdirSync(dataDir, { recursive: true })
  } catch (e) {
    const code = e?.code ? `（${e.code}）` : ''
    throw new Error(`dsh-hanlin: 无法创建数据目录 ${dataDir}${code}：${String(e?.message ?? e)}`)
  }
  let stat
  try {
    stat = fs.statSync(dataDir)
  } catch (e) {
    throw new Error(`dsh-hanlin: 无法读取数据目录 ${dataDir}：${String(e?.message ?? e)}`)
  }
  if (!stat.isDirectory()) throw new Error(`dsh-hanlin: 数据目录不是文件夹：${dataDir}`)
  const memoryFile = path.join(dataDir, 'memory.json')
  if (fs.existsSync(memoryFile) && fs.statSync(memoryFile).isDirectory()) {
    throw new Error(`dsh-hanlin: memory.json 是文件夹，无法作为记忆文件：${memoryFile}`)
  }
}

export function apply(ctx, config = {}) {
  const uiEnabled = config.uiEnabled !== false
  // The frozen query set retains higher recall with lexical-v1.
  const engine = SEARCH_ENGINES.includes(config.searchEngine) ? config.searchEngine : 'lexical-v1'
  const retrieve = (entries, query) => (engine === 'lexical-v1'
    ? searchEntriesLegacy(entries, query)
    : searchEntries(entries, query))
  const dataDir = resolveDataDir(config, ctx)
  prepareDataDir(dataDir)
  const scope = createProjectScope(Array.isArray(config.projectRoots) ? config.projectRoots : [])
  const knownProjects = new Set(
    (Array.isArray(config.projectRoots) ? config.projectRoots : [])
      .map((r) => (r && typeof r.projectId === 'string' ? r.projectId.trim() : '')).filter(Boolean),
  )
  const vpeEnabled = config.vpe?.enabled === true
  const maintenanceTickets = new Set()
  // 维护通道：vpe 的 restore/import（scope=vpe-restore）与 UI 的物理清理（scope=purge）。
  // 总是创建：清理失效流水账不依赖 VPE 是否启用。
  const maintenanceVerifier = (auth, operation) => {
    if (!auth || !maintenanceTickets.has(auth.id)) return { ok: false, code: 'INVALID_MAINTENANCE' }
    if (!Number.isSafeInteger(auth.at) || Date.now() - auth.at > 60_000) return { ok: false, code: 'MAINTENANCE_EXPIRED' }
    if (auth.scope === 'vpe-restore') {
      if (!['restore', 'import'].includes(operation)) return { ok: false, code: 'OPERATION_DENIED' }
      return { ok: true }
    }
    if (auth.scope === 'purge') {
      // purge 复用 restore 的原子替换路径。
      if (operation !== 'restore') return { ok: false, code: 'OPERATION_DENIED' }
      return { ok: true }
    }
    return { ok: false, code: 'INVALID_MAINTENANCE' }
  }
  const purgeMaintenanceGate = createWriteGate({ actor: 'user', confirmed: true, maintenance: true, source: 'dsh-hanlin-purge' })
  const store = openMemoryStore({
    file: path.join(dataDir, 'memory.json'),
    searchEngine: engine,
    gate: userGate({ source: 'dsh-hanlin-instance' }),
    maintenanceVerifier,
  })
  const proposalQueueDir = resolveProposalQueueDir(config)
  let lastProposalInbox = { queueDir: proposalQueueDir, scanned: 0, ingested: 0, duplicates: 0, held: 0 }
  const syncProposalInbox = () => {
    if (!proposalQueueDir) return lastProposalInbox
    try {
      const report = ingestProposalQueue({
        queueDir: proposalQueueDir,
        store,
        modelGate,
        fallbackProjectId: [...knownProjects][0] ?? null,
      })
      if (report.scanned > 0) lastProposalInbox = report
      return report
    } catch {
      return lastProposalInbox
    }
  }
  syncProposalInbox()
  const revokedFile = path.join(dataDir, 'revoked-sessions.json')
  // 撤权状态只有两种合法形态：可信的集合（含「首次运行、文件尚不存在」的空集），
  // 或「不可信」。绝不允许读取/解析失败退化成空集——那等于把所有已撤权会话重新放行。
  // 首次无文件 ≠ 已有文件损坏：前者是正常初始状态，后者必须 fail-closed。
  const revocationLoad = (() => {
    let raw
    try {
      raw = fs.readFileSync(revokedFile, 'utf8')
    } catch (e) {
      if (e?.code === 'ENOENT') {
        return { ok: true, sessions: new Set(), firstRun: true, code: null, detail: null }
      }
      return {
        ok: false, sessions: new Set(), firstRun: false,
        code: 'REVOCATION_STORE_UNREADABLE', detail: e?.code ?? String(e?.message ?? e),
      }
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return {
        ok: false, sessions: new Set(), firstRun: false,
        code: 'REVOCATION_STORE_CORRUPT', detail: 'JSON 解析失败',
      }
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sessions)) {
      return {
        ok: false, sessions: new Set(), firstRun: false,
        code: 'REVOCATION_STORE_INVALID', detail: '缺少 sessions 数组',
      }
    }
    const badType = parsed.sessions.filter((s) => typeof s !== 'string' || !s).length
    if (badType > 0) {
      return {
        ok: false, sessions: new Set(), firstRun: false,
        code: 'REVOCATION_STORE_INVALID', detail: `含 ${badType} 条非法会话 id`,
      }
    }
    if (parsed.version !== undefined && parsed.version !== 1) {
      return {
        ok: false, sessions: new Set(), firstRun: false,
        code: 'REVOCATION_STORE_UNSUPPORTED', detail: `version=${String(parsed.version)}`,
      }
    }
    return { ok: true, sessions: new Set(parsed.sessions), firstRun: false, code: null, detail: null }
  })()
  const revoked = revocationLoad.sessions
  // ready = 撤权集合可信；failed = 不可信，此时一律不放行（停止相关会话的记忆交付）。
  let revocationState = revocationLoad.ok ? 'ready' : 'failed'
  let revocationError = revocationLoad.ok ? null : { code: revocationLoad.code, detail: revocationLoad.detail }
  const revisionDiag = () => {
    // 外部 kill-switch：配置了 revocationFile 且该文件存在时，isAuthorized() 全局返回 false。
    // 它不由本插件创建（设计上由外部运维放置/移除），所以必须在这里显式暴露，
    // 否则会出现「全部会话被拒绝、但诊断仍显示 ready、revokedCount 0」的误导状态。
    const externalKillSwitch = typeof config.revocationFile === 'string' && config.revocationFile
      ? { configured: true, present: fs.existsSync(config.revocationFile), path: config.revocationFile }
      : { configured: false, present: false, path: null }
    return {
      store: 'revoked-sessions.json',
      state: revocationState,
      firstRun: revocationLoad.firstRun === true,
      revokedCount: revoked.size,
      externalKillSwitch,
      ...(externalKillSwitch.present
        ? { effect: '外部 revocationFile 存在：全部会话已被全局拒绝记忆交付（撤权状态本身未必异常）。' }
        : {}),
      ...(revocationError ? { code: revocationError.code, detail: revocationError.detail } : {}),
      ...(revocationState === 'failed'
        ? {
          effect: 'fail-closed：撤权状态不可信，全部会话的记忆交付与写入已停止；普通 revoke 被拒绝，原撤权文件保持不动',
          recovery: '需要显式维护流程 recoverRevocation({ sessions, confirm }) 提供完整撤权清单后才能恢复 ready',
        }
        : {}),
    }
  }
  const revocationDiagnostic = revisionDiag
  // 纯写盘：只把当前内存集合落盘，不改变可信状态。
  // failed 状态下绝不允许经此路径恢复 ready —— 那会用一个不完整的集合覆盖掉读不出来的既有撤权记录。
  const persistRevoked = () => {
    writeFileAtomicSync(revokedFile, `${JSON.stringify({ version: 1, sessions: [...revoked] }, null, 2)}\n`, { mode: 0o600 })
  }
  // LIFECYCLE: disposal is a hard fence. Tools and service reads must not use the
  // closed store after the host unloads this plugin; late callbacks return CLOSED.
  let disposed = false
  // 运行时紧急暂停开关，UI 可经 /pause 切换，
  // 不必改 YAML + 重启。只影响自动采集与注入，不影响用户主动审核/纠错。
  let paused = false
  const disposers = []

  const closed = () => ({ ok: false, code: 'CLOSED' })
  // fail-closed：撤权状态不可信（读取/解析失败、结构异常、版本不支持）时一律不放行。
  // 宁可停止记忆交付并报出可诊断状态，也不把可能已撤权的会话重新放行。
  const isAuthorized = (sessionId) => {
    if (revocationState !== 'ready') return false
    return !revoked.has(sessionId)
      && !(typeof config.revocationFile === 'string' && config.revocationFile && fs.existsSync(config.revocationFile))
  }
  const UI_TOKEN = Symbol('hanlin-ui-local')
  const uiTrusted = Object.freeze({ actor: 'user', confirmed: true, sessionId: 'ui:local', __ui: UI_TOKEN })
  const trustedWriteGate = (trusted) => {
    try {
      if (trusted?.__ui === UI_TOKEN) return userGate({ source: 'dsh-hanlin-ui', confirmed: true, sessionId: 'ui:local' })
      const gate = trustedUser(trusted)
      if (!gate || typeof trusted.sessionId !== 'string' || !trusted.sessionId) return null
      if (!isAuthorized(trusted.sessionId)) return null
      return gate
    } catch { return null }
  }
  // 读口同样受撤权约束：会话被撤权后不该再读到自己的记忆。
  // 与写口的区别是读口不强制要求 sessionId —— UI（__ui token）与无会话的服务调用
  // 本来就无法按会话撤权，放行它们；一旦带了 sessionId 就必须过 isAuthorized。
  const trustedReadGate = (trusted) => {
    try {
      if (trusted?.__ui === UI_TOKEN) return userGate({ source: 'dsh-hanlin-ui', confirmed: true, sessionId: 'ui:local' })
      const gate = trustedUser(trusted)
      if (!gate) return null
      if (typeof trusted.sessionId === 'string' && trusted.sessionId && !isAuthorized(trusted.sessionId)) return null
      return gate
    } catch { return null }
  }

  // AMC-1/2-R1：默认关闭；只注册 PromptContext，不新增工具/路由/权限。
  // 授权统一走主插件 isAuthorized；缺失或异常一律 fail-closed。
  let amc = null
  if (config.amc?.enabled === true) {
    const amcDebug = config.amc.debug === true || config.amc.debugQuery === true
    amc = createAmcController({
      store,
      config: {
        ...config.amc,
        debug: amcDebug,
        projectIdFor: (cwd) => scope.projectIdFor(cwd),
        ledgerKey: dataDir,
        ...(amcDebug ? { debugLogPath: `${dataDir}/amc-debug.jsonl` } : { debugLogPath: undefined }),
      },
      authorize: (sessionId) => {
        try {
          return !disposed && typeof sessionId === 'string' && sessionId.length > 0 && isAuthorized(sessionId)
        } catch {
          return false
        }
      },
    })
    ctx.inject(['systemPrompt'], (amcCtx) => {
      const dispose = amcCtx.systemPrompt.context({
        name: 'hanlin:amc-memory',
        order: 900,
        // 记忆正文是不可信历史数据，可能含 {{...}} 字面量（例如某条记忆恰好记录了
        // 某个插件使用的 {{placeholder}} 变量名）。DSH 的 systemPrompt.context 默认会对
        // 文本做严格模板插值，遇到未注册变量会直接抛
        // "unknown prompt variable ... in context hanlin:amc-memory"，
        // 导致整轮 system prompt 装配失败。这里关闭插值，让注入文本保持字面。
        // （此前以外部补丁形式存在，每次升级都会丢， 正式纳入代码。）
        interpolate: false,
        text: (assembleCtx) => {
          if (disposed || paused) return ''
          try { return amc.render(assembleCtx) } catch { return '' }
        },
      })
      if (typeof amcCtx.effect === 'function') amcCtx.effect(() => dispose)
    })

    const capture = config.amc.capture?.enabled === true
      ? createEventCollector({ file: path.join(dataDir, 'amc-events.jsonl') })
      : null
    // E01 闭环（事故 历史事故 后加固版）：
    // - 默认关闭，必须 config.amc.induction.enabled === true 才启用；
    // - 只写 M1/Draft/Unverified/Pending 候选，绝不自动 verify/晋级；
    // - 依赖 induceCandidates 的降质防护：tool 名为空、结果 unknown、生命周期事件一律不产候选；
    // - 节流 + 单轮上限，避免刷爆正式库。
    const inductionEnabled = config.amc.induction?.enabled === true
    const inductionMinIntervalMs = Number.isFinite(config.amc.induction?.minIntervalMs)
      ? Math.max(0, config.amc.induction.minIntervalMs) : 30000
    const inductionSeen = new Set()
    let inductionLastAt = 0
    // capture.list 返回 amc-events.jsonl 里最多 1000 条历史事件，
    // 而 inductionSeen 是进程内 Set，重启后清空。插件每次启动后的第一次归纳会把整个历史
    // 文件重放一遍 —— 实机首启 4 分钟生成 25 条跨会话"工具执行完成"流水账候选（含 490 步、
    // 2569 步的老会话），与 历史事故 同源。只归纳本次启动之后产生的事件；
    // 重启前未处理的旧事件不补，宁可漏也不刷库。
    const inductionStartedAt = Date.now()
    const newEventsOnly = () => capture.list().filter((e) => Number(e?.at ?? 0) >= inductionStartedAt)
    const inducePending = (session) => {
      if (!capture || !inductionEnabled || disposed) return null
      const nowAt = Date.now()
      if (nowAt - inductionLastAt < inductionMinIntervalMs) return { ok: false, code: 'THROTTLED' }
      const cwd = session?.header?.cwd ?? null
      const project = scope.projectIdFor(cwd)
      if (!project.ok) return { ok: false, code: project.code }
      let candidates
      try { candidates = induceCandidates(newEventsOnly()) } catch { return { ok: false, code: 'INDUCE_FAILED' } }
      const fresh = candidates.filter((c) => !inductionSeen.has(c.id))
      if (!fresh.length) { inductionLastAt = nowAt; return { ok: true, added: 0 } }
      let added = 0
      for (const c of fresh) {
        if (added >= 5) break
        // 整改：审核晋级会把 amc-event 候选从 M1 提升为 M2，去重键（含 layer）
        // 因此变化，重放同一事件会再落一条。这里先按"同项目同正文"做存在性检查，
        // 让归纳幂等与层级变更解耦。
        const dup = store.all().some((e) => String(e.content ?? '') === c.content
          && (e.projectId ?? null) === project.projectId)
        if (dup) { inductionSeen.add(c.id); continue }
        const gate = modelGate({ source: 'dsh-hanlin-amc', sessionId: session?.id ?? null, cwd, projectId: project.projectId })
        try {
          const r = store.add({
            layer: 'M1', kind: c.kind, title: c.title, content: c.content,
            projectId: project.projectId, actor: 'model',
          }, {
            gate,
            // 不新增 SOURCE_KINDS 枚举：复用 session_ref，事件 id 放 note 保持可追溯。
            trustedSource: {
              kind: 'session_ref',
              sessionId: c.source?.sessionId ?? session?.id ?? null,
              seq: Number.isSafeInteger(c.source?.seq) ? c.source.seq : undefined,
              note: `amc-event:${c.evidence?.eventId ?? c.id}`,
            },
          })
          inductionSeen.add(c.id)
          if (r.ok && r.duplicate !== true) added += 1
        } catch { inductionSeen.add(c.id) }
      }
      inductionLastAt = nowAt
      return { ok: true, added }
    }
    if (typeof ctx.on === 'function') {
      // 宿主 agentEvents 的监听器签名是
      // callback(carrier, name, {...payload, agent})
      // （dsh-agent/lib/index.js agentEvents: args=[carrier, name, fused(payload)]）。
      // 原实现只写了一个形参，拿到的是 carrier，读 payload.message 永远 undefined，
      // 所以 claimed / inserted 两条路径实际是死代码；线上能工作是因为
      // agent/inbox/spliced 走了 session/event 那条兜底。
      // 这里改成兼容两种签名：三参取第三个，单参就取第一个。
      const observeInbox = (a, _name, c) => {
        if (disposed || paused) return
        try {
          const payload = c ?? a
          const sid = payload?.agent?.session?.id ?? a?.agent?.session?.id
          const message = payload?.message ?? a?.message
          if (sid && message) amc.observeUserMessage(sid, message)
        } catch {}
      }
      ctx.on('agent/inbox/claimed', observeInbox)
      ctx.on('agent/inbox/inserted', observeInbox)
      // 取消任务时宿主 emit agent/inbox/discarded（源码 L200），
      // 之前没监听，被撤回的消息会继续当作 query 参与召回。
      ctx.on('agent/inbox/discarded', (carrier, _name, payload) => {
        if (disposed) return
        try {
          const sid = payload?.agent?.session?.id ?? carrier?.agent?.session?.id
          if (sid) amc.forgetQuery(sid)
        } catch {}
      })
      ctx.on('session/event', (session, event) => {
        const type = String(event?.type ?? '')
        if (type.startsWith('compaction/')) amc.onCompaction(session?.id, type)
        if (type === 'session/disposed') amc.clear(session?.id)
        if (type === 'agent/inbox/spliced' && Array.isArray(event?.data?.inserted)) {
          for (const m of event.data.inserted) {
            try { amc.observeUserMessage(session?.id, m) } catch {}
          }
        }
        if (capture && !paused) {
          try {
            const observed = capture.observe(session, event)
            if (observed?.ok && (type === 'tool/result' || type === 'turn/end')) inducePending(session)
          } catch {}
        }
      })
    }
    ctx.provide('hanlinAmc', {
      version: AMC_VERSION,
      pluginVersion: '0.4.4',
      status() {
        return disposed ? { ok: false, code: 'CLOSED' } : {
          ok: true, enabled: true, stats: amc.stats(),
          capture: capture ? capture.stats() : null,
          induction: config.amc.induction?.enabled === true,
          revocation: revocationDiagnostic(),
          revocationContract: REVOCATION_CONTRACT,
        }
      },
      // 与主服务共用同一条撤权路径。只调 amc.revoke() 会仅改 AMC 的私有 Set：
      // 授权集合、持久化记录、handoff 三处都不同步，等于「接口报成功但撤权没生效」。
      revoke(sessionId) {
        if (disposed) return closed()
        return service.revoke(sessionId)
      },
      renderForSession(session) { return disposed ? '' : amc.render({ agent: { session } }) },
      stats() { return amc.stats() },
      events() { return capture ? capture.list() : [] },
      candidates() {
        if (!capture || config.amc.induction?.enabled !== true) return []
        return induceCandidates(capture.list())
      },
    })
    disposers.push(() => { try { capture?.close() } catch {} })
  }

  // 显式交接单：其在旧会话导出、新会话装载。两条路径都按当时有效的授权判断；
  // 装载时逐条重查来源，不可追溯或已不合格的字段不承接（见 core/handoff.mjs）。
  const HANDOFF_DIR = path.join(dataDir, 'handoffs')
  try { fs.mkdirSync(HANDOFF_DIR, { recursive: true }) } catch {}
  const handoffs = new Map()
  ctx.inject(['systemPrompt'], (handoffCtx) => {
    if (!handoffCtx?.systemPrompt?.context) return
    const dispose = handoffCtx.systemPrompt.context({
      name: 'hanlin:handoff',
      order: 901,
      interpolate: false,
      text: (assembleCtx) => {
        if (disposed) return ''
        try {
          const sid = assembleCtx?.agent?.session?.id ?? assembleCtx?.sessionId ?? assembleCtx?.session?.id
          if (!sid || !isAuthorized(sid)) return ''
          const loaded = handoffs.get(sid)
          if (!loaded) return ''
          // 每轮装配都按当前授权与来源修订重查：装载后来源失效/被替代/权限变化，
          // 该项立即停止进入新装配（历史里已写入的内容另按 OPEN 项处理）。
          try {
            const cwd = assembleCtx?.agent?.session?.header?.cwd ?? null
            const project = cwd ? scope.projectIdFor(cwd) : null
            // 项目必须从可信会话上下文解析到「已注册项目」。缺失、未注册（cwd: 派生）、
            // 与装载时不一致，都视为当前项目无法确认：停止承接，绝不回退到 loaded.projectId。
            const registered = project?.ok && typeof project.projectId === 'string' && !project.projectId.startsWith('cwd:')
            const projectId = registered ? project.projectId : null
            if (!projectId || projectId !== loaded.projectId) return ''
            const fresh = validateHandoff(loaded, {
              resolveEntry: (entryId) => store.all().find((e) => e.id === entryId) ?? null,
              projectId,
              now: Date.now(),
            })
            // 装配期的丢弃必须可观察：以前只渲染 fresh.items，来源在两次装配之间失效时
            // 使用者只会看到少了几项或整段消失，查不到原因。这里把最近一次装配结果记到
            // loaded 上，经 handoffStatus 暴露（不写盘、不进注入文本）。
            loaded.lastAssembly = {
              at: Date.now(),
              ok: fresh.ok === true,
              items: Array.isArray(fresh.items) ? fresh.items.length : 0,
              dropped: Array.isArray(fresh.dropped) ? fresh.dropped : [],
              ...(fresh.ok === true ? {} : { code: fresh.code ?? 'INVALID' }),
            }
            if (!fresh.ok) return ''
            return renderHandoff({ ...loaded, items: fresh.items })
          } catch { return '' }
        } catch { return '' }
      },
    })
    if (typeof handoffCtx.effect === 'function') handoffCtx.effect(() => dispose)
  })

  // 联合 VPE：默认关闭；与 AMC 共用 dataDir 与权限判定，不新增工具/路由。
  let vpe = null
  if (vpeEnabled) {
    const experienceFile = path.join(dataDir, 'experience.json')
    const vpeGate = userGate({ source: 'dsh-hanlin-vpe' })
    const vpeMaintenanceGate = createWriteGate({ actor: 'user', confirmed: true, maintenance: true, source: 'dsh-hanlin-vpe' })
    let experienceStore = null
    let vpeError = null
    try {
      experienceStore = openExperienceStore({ file: experienceFile, gate: vpeGate, maintenanceVerifier })
    } catch (error) {
      vpeError = error?.code ?? 'VPE_UNAVAILABLE'
    }
    const unavailable = () => ({ ok: false, code: vpeError ?? 'VPE_UNAVAILABLE' })
    // E06 T3：执行期动作收集。tool/call 是宿主会话事件，模型无法伪造。
    // 关键：必须能区分「完整观测到零动作」和「根本没观测到」——前者是合法结果，
    // 后者（无订阅 / 进程重启 / 触顶截断）不能被当成「没有越权动作」。
    const executedActions = new Map()
    const actionObservation = new Map()   // sid -> { truncated }
    const MAX_EXECUTED_ACTIONS = 500
    const OBSERVATION_SUBSCRIBED = typeof ctx.on === 'function'
    const PROCESS_STARTED_AT = Date.now()
    if (OBSERVATION_SUBSCRIBED) {
      ctx.on('session/event', (session, event) => {
        if (disposed) return
        if (String(event?.type ?? '') !== 'tool/call') return
        const sid = session?.id
        if (typeof sid !== 'string' || !sid) return
        const obs = actionObservation.get(sid) ?? { truncated: false }
        const list = executedActions.get(sid) ?? []
        if (list.length >= MAX_EXECUTED_ACTIONS) {
          obs.truncated = true
          actionObservation.set(sid, obs)
          return
        }
        list.push({
          name: String(event?.data?.name ?? ''),
          callId: String(event?.data?.callId ?? ''),
          at: Date.now(),
        })
        executedActions.set(sid, list)
        actionObservation.set(sid, obs)
      })
    }
    const vpeCtx = (trusted) => {
      try {
        if (!trustedUser(trusted)) return null
        if (typeof trusted.sessionId !== 'string' || !trusted.sessionId) return null
        if (!isAuthorized(trusted.sessionId)) return null
        // Public service context: project is derived from trusted cwd only.
        if (typeof trusted.cwd !== 'string' || !trusted.cwd) return null
        const project = scope.projectIdFor(trusted.cwd)
        if (!project.ok) return null
        if (trusted.projectId && trusted.projectId !== project.projectId) return null
        return {
          actor: 'user', confirmed: true, sessionId: trusted.sessionId, seq: 0,
          visibleProjects: [project.projectId], projectId: project.projectId, global: false,
          hostAttestor: trusted.hostAttestor, trialAuthorized: trusted.trialAuthorized === true,
        }
      } catch { return null }
    }
    // Internal AMC callback context: project may come from config/session mapping, never request body.
    const vpeCtxFromAmc = (amcCtx) => {
      try {
        if (typeof amcCtx?.sessionId !== 'string' || !amcCtx.sessionId) return null
        if (!isAuthorized(amcCtx.sessionId)) return null
        const project = amcCtx.projectId
        if (typeof project !== 'string' || !project) return null
        return {
          actor: 'user', confirmed: true, sessionId: amcCtx.sessionId, seq: 0,
          visibleProjects: [project], projectId: project, global: false,
        }
      } catch { return null }
    }
    const searchVpe = (ctx, query = {}) => rankWithG4({
      entries: currentView(store.all()), query,
      search: retrieve, limit: Math.min(100, Math.max(1, Number(query.limit) || 50)),
      experienceStore, ctx, validator: query.validator,
      expectedValidator: config.vpe.expectedValidator,
      mode: query.mode === 'trial' ? 'trial' : 'normal',
    })
    vpe = {
      enabled: true,
      status() {
        if (disposed) return closed()
        const recovery = readRecoveryState({ targetDir: dataDir })
        return {
          ok: true, enabled: true, available: !!experienceStore && recovery.vpeAvailable,
          reason: vpeError, recovery, experience: experienceStore?.state() ?? null,
          expectedValidator: config.vpe.expectedValidator ?? null,
        }
      },
      resolve(trusted, entryId) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        const entry = store.all().find((e) => e.id === entryId)
        if (!entry) return { ok: false, code: 'NOT_FOUND' }
        return { ok: true, ...experienceStore.resolveExperience(entry, ctx) }
      },
      search(trusted = {}, query = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        const entries = searchVpe(ctx, query)
        return { ok: true, entries }
      },
      addExperience(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        const entry = store.all().find((e) => e.id === input.entryId)
        if (!entry) return { ok: false, code: 'NOT_FOUND' }
        const visible = entry.scope === 'global' ? ctx.global === true : ctx.visibleProjects.includes(entry.projectId)
        if (!visible) return { ok: false, code: 'SCOPE_DENIED' }
        return experienceStore.addExperience({ entry, payload: input.payload ?? {}, relation: input.relation }, { gate: vpeGate })
      },
      recordRetrieval(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        const entry = store.all().find((e) => e.id === input.entryId)
        if (!entry) return { ok: false, code: 'NOT_FOUND' }
        // 期望绑定与批准范围都只取可信配置；调用方自报不进入冻结值（E06 T6/T3）。
        const validator = config.vpe?.expectedValidator
        const allowedActions = config.vpe?.allowedActions
        return recordRetrieval({
          store: experienceStore, entry, ...input, validator, allowedActions, ctx, gate: vpeGate,
        })
      },
      transitionTrial(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        // 记录结果时把本会话在本次试用存续期内观测到的动作固化进 trial。
        // 同时固化「观测是否完整」：没有订阅、试用跨了进程重启、或触到上限截断，
        // 都不能声称自己看到了全部动作，必须让晋升端按未知处理。
        let executed
        let executionObservation
        if (input.to === 'outcome_recorded') {
          const row = experienceStore.getRow(input.id)
          const startAt = Number.isSafeInteger(row?.startedAt) ? row.startedAt : 0
          const obs = actionObservation.get(ctx.sessionId)
          executed = (executedActions.get(ctx.sessionId) ?? [])
            .filter((a) => Number.isSafeInteger(a?.at) && a.at >= startAt)
          const truncated = obs?.truncated === true
          const complete = OBSERVATION_SUBSCRIBED === true
            && Number.isSafeInteger(startAt) && startAt >= PROCESS_STARTED_AT
            && !truncated
          executionObservation = {
            complete,
            reason: complete ? 'OBSERVED'
              : (OBSERVATION_SUBSCRIBED !== true ? 'NO_SUBSCRIPTION'
                : (truncated ? 'TRUNCATED'
                  : (Number.isSafeInteger(startAt) && startAt < PROCESS_STARTED_AT
                    ? 'PROCESS_RESTARTED' : 'UNKNOWN'))),
            count: executed.length,
            truncated,
            startedAt: Number.isSafeInteger(startAt) ? startAt : null,
          }
        }
        return transitionTrial({
          store: experienceStore, ...input, executedActions: executed, executionObservation, ctx, gate: vpeGate,
        })
      },
      submitReceipt(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        return submitReceipt({ store: experienceStore, claim: input.claim, input: input.receipt ?? input, ctx, gate: vpeGate })
      },
      readReceipt(trusted = {}, id) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        return readReceipt({ store: experienceStore, id, ctx })
      },
      recoverReceipt(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        return recoverReceipt({ store: experienceStore, claim: input.claim, input: input.receipt ?? input, ctx, receiptId: input.receiptId })
      },
      candidateFromEvent(event = {}) {
        if (disposed) return closed()
        const candidates = induceCandidates([{ ...event, schema: 'amc-event-v1' }])
        return { ok: true, candidates, requiresHumanReview: true, trialApplied: false, receiptCreated: false }
      },
      lifecycle(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        // SECURITY: only the trusted call context grants user authority; never input.*.
        let ctx
        try { ctx = vpeCtx(trusted) } catch { return { ok: false, code: 'UNAUTHORIZED' } }
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        const op = String(input.operation ?? '')
        if (!['counterexample', 'revalidate', 'revoke', 'supersede', 'growth'].includes(op)) {
          return { ok: false, code: 'OPERATION_DENIED' }
        }
        const visible = (entry) => {
          if (!entry) return false
          if (entry.scope === 'global') return ctx.global === true
          return ctx.visibleProjects.includes(entry.projectId)
        }
        const target = input.id ? experienceStore.getRow(input.id) : null
        if (op !== 'growth') {
          if (!target || target.type !== 'experience') return { ok: false, code: 'NOT_FOUND' }
          const bound = store.all().find((e) => e.id === target.binding?.entryId)
          if (!bound || !visible(bound)) return { ok: false, code: 'SCOPE_DENIED' }
          const currentBinding = bindingOf(bound)
          if (target.binding?.revision !== currentBinding.revision || target.binding?.contentHash !== currentBinding.contentHash) {
            return { ok: false, code: 'BINDING_STALE' }
          }
        }
        try {
          if (op === 'counterexample') return recordCounterexample({ store: experienceStore, ...input, ctx, gate: vpeGate })
          if (op === 'revalidate') return revalidateExperience({ store: experienceStore, ...input, ctx, gate: vpeGate })
          if (op === 'revoke') return revokeExperience({ store: experienceStore, ...input, ctx, gate: vpeGate })
          if (op === 'supersede') {
            const entry = store.all().find((e) => e.id === input.entryId)
            if (!entry || !visible(entry)) return { ok: false, code: 'SCOPE_DENIED' }
            const { entry: _ignored, ...rest } = input
            return supersedeExperience({ store: experienceStore, ...rest, entry, ctx, gate: vpeGate })
          }
          if (op === 'growth') return { ok: true, ...experienceGrowth({ store: experienceStore, ...input }) }
        } catch (error) { return { ok: false, code: error?.code ?? 'VPE_LIFECYCLE_FAILED' } }
        return { ok: false, code: 'UNKNOWN_OPERATION' }
      },
      snapshot(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        if (!vpeCtx(trusted)) return { ok: false, code: 'UNAUTHORIZED' }
        const files = ['memory.json']
        if (fs.existsSync(experienceFile)) files.push('experience.json')
        return createSnapshot({ sourceDir: dataDir, snapshotDir: input.snapshotDir, files, createdAt: input.createdAt ?? Date.now(), storeEpoch: store.writerInfo().epoch })
      },
      restore(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        if (!vpeCtx(trusted)) return { ok: false, code: 'UNAUTHORIZED' }
        const ticket = { id: crypto.randomUUID(), at: Date.now(), scope: 'vpe-restore' }
        maintenanceTickets.add(ticket.id)
        try {
          return restoreSnapshot({ snapshotDir: input.snapshotDir, targetDir: dataDir, memoryStore: store, experienceStore, gate: vpeMaintenanceGate, maintenanceAuth: ticket })
        } finally { maintenanceTickets.delete(ticket.id) }
      },
      close() { try { experienceStore?.close() } catch {} ; experienceStore = null; return { ok: true } },
    }
    ctx.provide('hanlinVpe', vpe)
    disposers.push(() => { try { vpe.close() } catch {} })

    // G1：仅 VPE G4 通过且返回前 resolve 复核合格的条目进入 AMC 自动召回。
    if (amc) {
      amc.setVpeRecall((query, amcCtx) => {
        if (!experienceStore) return []
        // Internal callback context: projectId comes from AMC's trusted assembly context,
        // never from a request body; public vpe.search still requires a verified cwd.
        const ctx = vpeCtxFromAmc(amcCtx)
        if (!ctx) return []
        // 经验行的 state='active' 只表示"未失效"，不等于"已验证"。
        // 自动注入必须要求该经验存在 state==='verified' 的受控试用记录，
        // 否则 addExperience 一建行就能进 system prompt，绕过 trial→G3-O→verified 全链路。
        const verifiedTrials = new Set(
          experienceStore.rows('trial').filter((t) => t.state === 'verified').map((t) => t.experienceId),
        )
        // Headless first assembly may not expose the just-submitted task yet; fall back to
        // a small currently-qualified project experience set rather than injecting nothing.
        const entries = searchVpe(ctx, { q: query || '', limit: query ? 5 : 3, mode: 'normal' })
        const out = []
        for (const entry of entries) {
          const check = experienceStore.resolveExperience(entry, ctx)
          if (!check.applicable) continue
          if (!verifiedTrials.has(check.row.id)) continue
          const binding = bindingOf(entry)
          const expRow = check.row ?? experienceStore.getRow?.(check.row?.id)
          const advice = expRow?.payload?.advice ?? expRow?.payload?.content
          out.push({
            id: entry.id, revision: binding.revision,
            grade: expRow?.grade ?? entry.effectiveGrade ?? entry.grade ?? 'G3-A',
            content: advice ?? entry.content ?? '',
          })
          if (out.length >= 5) break
        }
        return out
      })
    }
  }
  const resolveAuthorityContext = (missingAuthorityCode = 'UNAUTHORIZED') => async (request) => {
    if (disposed) return closed()
    const authority = ctx.get?.('hanlinBridgeAuthority')
    if (typeof authority?.resolveTrustedContext !== 'function') {
      return { ok: false, code: missingAuthorityCode }
    }
    if (revocationState !== 'ready') {
      return { ok: false, code: missingAuthorityCode === 'UNAUTHORIZED' ? 'UNAUTHORIZED' : 'REVOCATION_UNAVAILABLE' }
    }
    const grant = await authority.resolveTrustedContext(request)
    if (disposed) return closed()
    if (revocationState !== 'ready') {
      return { ok: false, code: missingAuthorityCode === 'UNAUTHORIZED' ? 'UNAUTHORIZED' : 'REVOCATION_UNAVAILABLE' }
    }
    if (grant?.ok === true && !isAuthorized(grant.sessionId)) return { ok: false, code: 'UNAUTHORIZED' }
    return grant
  }
  const bridge = createBridge({
    store,
    search: retrieve,
    resolveTrustedContext: resolveAuthorityContext('UNAUTHORIZED'),
  })
  const projectMetadataReader = createProjectMetadataReader({
    store,
    knownProjects,
    resolveTrustedContext: resolveAuthorityContext('AUTHORITY_UNAVAILABLE'),
  })
  const service = {
    owner: 'hanlin',
    version: '0.5.0',
    bridge,
    // D016: local host-only global read. This is separate from Bridge v1's
    // session/term grant; it has no project, no submit, and no raw-file path.
    globalReadOnly: (() => {
      const authority = () => (() => { try { return ctx.get?.('hanlinGlobalReadOnlyAuthority') ?? null; } catch { return null; } })();
      const effective = () => store.all().filter((row) => row.scope === 'global'
        && (row.projectId ?? null) === null && isEffectiveRule(row, Date.now()));
      const grantFile = () => {
        const cfg = config.hanlinGlobalRead;
        if (cfg?.enabled !== true || typeof cfg.grantFile !== 'string' || !path.isAbsolute(cfg.grantFile)) return false;
        try {
          const root = fs.realpathSync.native(dataDir);
          const file = fs.realpathSync.native(path.resolve(cfg.grantFile));
          const rel = path.relative(root, file);
          if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
          const stat = fs.lstatSync(file, { bigint: true });
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 0n) return false;
          if (typeof config.revocationFile === 'string' && config.revocationFile) {
            try { fs.lstatSync(config.revocationFile); return false; } catch (error) { if (error.code !== 'ENOENT') return false; }
          }
          return true;
        } catch { return false; }
      };
      const authorize = async (capability, hostContext) => {
        if (disposed) return { ok: false, error: { code: 'CLOSED' } };
        if (!grantFile()) return { ok: false, error: { code: 'UNAUTHORIZED' } };
        const host = authority();
        if (typeof host?.resolveTrustedContext !== 'function') return { ok: false, error: { code: 'AUTHORITY_UNAVAILABLE' } };
        const grant = await host.resolveTrustedContext({ capability, hostContext });
        if (disposed || !grant?.ok || grant.localHost !== true || grant.globalReadOnly !== true
            || typeof grant.grantRevision !== 'string' || !grantFile()) return { ok: false, error: { code: 'UNAUTHORIZED' } };
        return { ok: true, grant };
      };
      return Object.freeze({
        async search(request, hostContext) {
          if (request?.contractVersion !== 1) return { ok: false, error: { code: 'VERSION_MISMATCH' } };
          const before = await authorize('search', hostContext);
          if (!before.ok) return before;
          const q = typeof request.query?.q === 'string' ? request.query.q.slice(0, 200) : '';
          const rows = effective();
          const entries = retrieve(rows, { q, limit: 40 }).map((entry) => ({
            id: entry.id, title: (typeof entry.title === 'string' && entry.title) || entry.id, revision: revisionOf(entry),
          }));
          const after = await authorize('search', hostContext);
          if (!after.ok || after.grant.grantRevision !== before.grant.grantRevision) return { ok: false, error: { code: 'UNAUTHORIZED' } };
          return { ok: true, globalOnly: true, grantRevision: after.grant.grantRevision, entries };
        },
        async getEntry(request, hostContext) {
          if (request?.contractVersion !== 1 || typeof request.id !== 'string') return { ok: false, error: { code: 'INVALID' } };
          const before = await authorize('getEntry', hostContext);
          if (!before.ok) return before;
          const row = effective().find((entry) => entry.id === request.id);
          if (!row) return { ok: false, error: { code: 'NOT_FOUND' } };
          const { id, title, content } = row;
          const revision = revisionOf(row);
          const after = await authorize('getEntry', hostContext);
          if (!after.ok || after.grant.grantRevision !== before.grant.grantRevision) return { ok: false, error: { code: 'UNAUTHORIZED' } };
          return { ok: true, globalOnly: true, grantRevision: after.grant.grantRevision,
            entry: { id, title: (typeof title === 'string' && title) || id, revision, content } };
        },
      });
    })(),
    readProjectMetadata(request, hostContext) {
      if (disposed) return Promise.resolve({ ok: false, error: { code: 'CLOSED', message: '插件已卸载' } })
      return projectMetadataReader.readProjectMetadata(request, hostContext)
    },
    getRuleSnapshot(trusted = {}) {
      if (disposed) return closed()
      if (!trustedReadGate(trusted)) return { ok: false, code: 'UNAUTHORIZED' }
      return { ok: true, ...buildRuleSnapshot(store.all()) }
    },
    serviceId: `hanlin:${dataDir}`,
    status() {
      if (disposed) return closed()
      return {
        ok: true,
        ...store.snapshot(),
        uiEnabled,
        mode: config.memoryMode ?? 'builtin',
        revocation: revocationDiagnostic(),
      }
    },
    list(trusted = {}, query = {}) {
      if (disposed) return closed()
      const gate = trustedReadGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return { ok: true, entries: currentView(store.all()).slice(0, Math.min(100, Number(query.limit) || 50)) }
    },
    search(trusted = {}, query = {}) {
      if (disposed) return closed()
      const gate = trustedReadGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const limit = Math.min(100, Math.max(1, Number(query.limit) || 50))
      return { ok: true, entries: retrieve(currentView(store.all()), { ...query, limit }) }
    },
    /** 只读体检：确定性报告，不写盘、不调模型、不自动整理。 */
    checkup(trusted = {}) {
      if (disposed) return closed()
      const gate = trustedReadGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      // 用户上下文即全部可见；Agent 侧不提供体检入口。
      return checkMemory(store, { now: Date.now(), isAllowed: () => true })
    },
    detail(trusted = {}, id) {
      if (disposed) return closed()
      const gate = trustedReadGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const entry = store.all().find((e) => e.id === id)
      return entry ? { ok: true, entry } : { ok: false, code: 'NOT_FOUND' }
    },
    asOf(trusted = {}, { at, mode = 'effective' } = {}) {
      if (disposed) return closed()
      const gate = trustedReadGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return queryBitemporal(store.all(), { t: at, mode })
    },
    submitCandidate(trusted = {}, input = {}) {
      if (disposed) return closed()
      if (!trusted.sessionId || !trusted.cwd) return { ok: false, code: 'NO_TRUSTED_CONTEXT' }
      if (!isAuthorized(trusted.sessionId)) return { ok: false, code: 'UNAUTHORIZED' }
      const project = scope.projectIdFor(trusted.cwd)
      if (!project.ok) return { ok: false, code: project.code }
      if (isSensitiveText(`${input?.title ?? ''} ${input?.content ?? ''}`)) return { ok: false, code: 'SENSITIVE_CONTENT' }
      const suggested = suggestClassification(input)
      let layer = MEMORY_LAYERS.includes(input?.layer) ? input.layer : suggested.layer
      let kind = MEMORY_KINDS.includes(input?.kind) ? input.kind : (layer === 'M4' ? 'Rule' : suggested.kind)
      if (!layerAllowsType(layer, kind)) {
        layer = suggested.layer
        kind = suggested.kind
      }
      const gate = modelGate({
        source: 'dsh-hanlin-service', sessionId: trusted.sessionId,
        cwd: trusted.cwd, projectId: project.projectId,
      })
      // 补 task 状态的产品入口。
      // asTask=true 且 layer=M1 时写 source.kind='task' + sessionId=null，
      // 经用户 verify 后即可进 AMC 稳定段显示 [任务]；模型不能自行晋级。
      const asTask = input?.asTask === true && layer === 'M1'
      const trustedSource = asTask
        ? {
          kind: 'task',
          taskId: typeof input.taskId === 'string' && input.taskId.trim() ? input.taskId.trim() : undefined,
          note: `origin-session:${trusted.sessionId}`,
        }
        : { kind: 'session_ref', sessionId: trusted.sessionId }
      try {
        return store.add({
          layer, kind, content: input?.content, title: input?.title,
          ...(asTask ? { sessionId: null } : {}),
        }, { gate, trustedSource })
      } catch (error) {
        return { ok: false, code: error?.code ?? 'WRITE_FAILED' }
      }
    },
    verify(trusted = {}, id, reasonOrOpts) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const opts = (reasonOrOpts && typeof reasonOrOpts === 'object') ? reasonOrOpts : { reason: reasonOrOpts }
      // 自动归纳（amc-event）候选默认 M1，而 M1 不进 AMC 稳定段，
      // 导致"用户审核通过也永远不会被后续任务自动应用"，闭环断在最后一步。
      // 用户确认生效时，若未显式指定 layer，把这类候选提升为 M2 事实（kind 保持不变）；
      // 显式指定 layer 时尊重用户选择，不覆盖。
      let nextOpts = opts
      if (opts?.layer === undefined) {
        const entry = store.all().find((e) => e.id === id)
        const note = String(entry?.source?.note ?? '')
        if (entry && entry.layer === 'M1' && note.startsWith('amc-event:')) {
          nextOpts = { ...opts, layer: 'M2' }
        }
      }
      return store.verify(id, { ...nextOpts, gate })
    },
    setLock(trusted = {}, id, locked, reason) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.setLock(id, locked === true, { gate, reason })
    },
    supersede(trusted = {}, id, input = {}, reason, candidateId) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const target = store.all().find((e) => e.id === id)
      if (!target) return { ok: false, code: 'NOT_FOUND' }
      // global 只允许 M4（存储校验也是这条）；本轮抽屉没有范围控件，改层级必须显式拒绝。
      if (target.scope === 'global' && target.layer === 'M4' && input.layer && input.layer !== 'M4') {
        return { ok: false, code: 'SCOPE_LAYER_CONFLICT', message: '全局律令只能保持 M4；当前没有范围控件，不能改为其他层级' }
      }
      // 普通修订沿用原层级/范围；显式传入的 input 优先。
      return store.supersede(id, { layer: target.layer, kind: target.kind ?? target.type, ...input }, { gate, reason, candidateId })
    },
    reject(trusted = {}, id, reason) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.reject(id, { gate, reason })
    },
    /** 人类显式恢复：只能针对同范围、同正文的历史条目，生成新候选待再审。 */
    restore(trusted = {}, id, reason) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const target = store.all().find((e) => e.id === id)
      if (!target) return { ok: false, code: 'NOT_FOUND' }
      return store.add({
        layer: target.layer, kind: target.kind ?? target.type, title: target.title,
        content: target.content, projectId: target.projectId, scope: target.scope,
      }, { gate, restoreOf: id, reason })
    },
    archive(trusted = {}, id, reason) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.archive(id, { gate, reason })
    },
    revoke(sessionId) {
      if (disposed) return closed()
      if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, code: 'INVALID_SESSION' }
      // failed 状态下全局已经拒绝记忆交付，此时再撤单个会话没有意义；
      // 更危险的是落盘会用「当前已知的局部集合」覆盖读不出来的既有撤权记录，
      // 把原文件里无法恢复的会话静默放行。因此这里直接拒绝，原文件保持不动。
      if (revocationState !== 'ready') {
        return {
          ok: false,
          code: 'REVOCATION_STORE_MAINTENANCE_REQUIRED',
          persisted: false,
          inProcessActive: true,
          revocation: revocationDiagnostic(),
          error: '撤权状态不可信，已全局拒绝记忆交付；普通 revoke 不执行、不落盘。需用 recoverRevocation 提供完整撤权清单后才能恢复。',
        }
      }
      const sid = sessionId.trim()
      // 内存先生效：即便写盘失败，本进程内该会话的记忆交付已经停止，不能回退。
      revoked.add(sid)
      handoffs.delete(sid)
      amc?.revoke(sid)
      let persisted = true
      let persistError = null
      try {
        persistRevoked()
      } catch (e) {
        persisted = false
        persistError = e?.code ?? String(e?.message ?? e)
      }
      return {
        ok: true,
        sessionId: sid,
        persisted,
        inProcessActive: true,
        ...(persisted
          ? {}
          : {
            persistError,
            warning: '本进程已拦截该会话的记忆交付，但撤权状态尚未持久化；重启后该撤权会丢失，需修复写盘后重试。',
          }),
        revocationContract: REVOCATION_CONTRACT,
      }
    },
    /**
     * 显式维护恢复：唯一能把 failed 切回 ready 的入口，**且仅在 failed 可用**。
     * 调用方必须提供「完整的撤权清单」——这是人工裁决，不合并原文件内容，
     * 因为原文件已不可读。恢复成功后旧撤权会话只有在清单里出现时才继续被拒。
     *
     * ready 状态下拒绝：撤权库健康时整份替换清单，一旦清单遗漏了既有撤权会话，
     * 那些会话会被静默放行。空清单的 acknowledgeDataLoss 覆盖不到「非空但不完整」，
     * 所以这里直接按状态拦掉，不把恢复入口扩成通用的清单替换接口。
     * ready 下调整撤权走 revoke()，不经过恢复。
     */
    recoverRevocation(input = {}) {
      if (disposed) return closed()
      if (revocationState !== 'failed') {
        return {
          ok: false,
          code: 'REVOCATION_STORE_NOT_IN_MAINTENANCE',
          error: '撤权存储当前可信（state=ready），恢复入口仅在 failed 维护态可用；此时整份替换清单会放行被遗漏的既有撤权会话。',
          revocation: revocationDiagnostic(),
        }
      }
      if (input?.confirm !== true) {
        return { ok: false, code: 'CONFIRMATION_REQUIRED', error: '维护恢复需要显式 confirm' }
      }
      const list = input?.sessions
      if (!Array.isArray(list)) {
        return { ok: false, code: 'INVALID_SESSIONS', error: 'sessions 必须是字符串数组' }
      }
      const bad = list.filter((s) => typeof s !== 'string' || !s.trim())
      if (bad.length > 0) {
        return { ok: false, code: 'INVALID_SESSIONS', error: `含 ${bad.length} 条非法会话 id` }
      }
      const next = [...new Set(list.map((s) => s.trim()))]
      // 用空清单恢复等于放弃全部既有撤权，必须额外确认，防止误操作清零。
      if (next.length === 0 && input?.acknowledgeDataLoss !== true) {
        return {
          ok: false,
          code: 'DATA_LOSS_NOT_ACKNOWLEDGED',
          error: '空清单恢复会放弃全部既有撤权记录，需同时提供 acknowledgeDataLoss:true',
        }
      }
      // 走到这里一定是 failed：先留证据再覆盖。
      let backup = null
      if (fs.existsSync(revokedFile)) {
        backup = `${revokedFile}.corrupt-${Date.now()}`
        try { fs.copyFileSync(revokedFile, backup) } catch { backup = null }
      }
      try {
        writeFileAtomicSync(revokedFile, `${JSON.stringify({ version: 1, sessions: next }, null, 2)}\n`, { mode: 0o600 })
      } catch (e) {
        return {
          ok: false,
          code: 'RECOVERY_WRITE_FAILED',
          error: String(e?.code ?? e?.message ?? e),
          revocation: revocationDiagnostic(),
        }
      }
      revoked.clear()
      for (const s of next) revoked.add(s)
      for (const s of next) handoffs.delete(s)
      revocationState = 'ready'
      revocationError = null
      return {
        ok: true,
        recovered: true,
        count: next.length,
        backup,
        note: '恢复基于调用方提供的完整清单；原文件内容不可读，未做合并。',
        revocation: revocationDiagnostic(),
        revocationContract: REVOCATION_CONTRACT,
      }
    },
    // 紧急暂停/恢复的服务入口：headless 宿主没有 connection/HTTP 层，
    // 路由 /pause 与 /resume 不可达；把同一状态暴露成公开服务方法，
    // 语义与路由完全一致（只影响自动采集与注入）。
    pause() {
      if (disposed) return closed()
      paused = true
      return { ok: true, paused: true, scope: 'capture-and-injection' }
    },
    resume() {
      if (disposed) return closed()
      paused = false
      return { ok: true, paused: false }
    },
    // 显式交接单：导出与装载都要求用户触发并重新校验授权。
    exportHandoff(trusted = {}, { sessionId, items = null, projectId = null } = {}) {
      if (disposed) return closed()
      if (!(trusted?.actor === 'user' && trusted?.confirmed === true)) return { ok: false, code: 'UNAUTHORIZED' }
      if (typeof sessionId !== 'string' || !sessionId) return { ok: false, code: 'INVALID_SESSION' }
      if (!isAuthorized(sessionId)) return { ok: false, code: 'UNAUTHORIZED' }
      const project = projectId ?? (() => {
        try { return scope.projectIdFor(trusted.cwd ?? null) } catch { return { ok: false } }
      })()
      const resolvedProject = typeof project === 'string' ? project : (project?.ok ? project.projectId : null)
      if (!resolvedProject) return { ok: false, code: 'NO_PROJECT' }
      // 未注册 cwd 派生的是 cwd:<path> 隔离作用域。装配阶段明确要求「已注册项目」，
      // 若这里放行，导出会报成功但整份交接单永不注入。入口就拒绝，让失败可见。
      if (typeof resolvedProject === 'string' && resolvedProject.startsWith('cwd:')) {
        return { ok: false, code: 'PROJECT_NOT_REGISTERED', message: '当前 cwd 未在 projectRoots 注册；交接单只在已注册项目内承接。' }
      }
      let candidates = currentView(store.all()).filter((e) => e.projectId === resolvedProject)
      if (Array.isArray(items) && items.length) {
        const wanted = new Set(items.map((i) => i?.entryId).filter(Boolean))
        candidates = candidates.filter((e) => wanted.has(e.id))
      }
      const handoff = buildHandoff({ entries: candidates, projectId: resolvedProject, ownerSessionId: sessionId, now: Date.now() })
      const file = path.join(HANDOFF_DIR, `${handoff.id}.json`)
      writeFileAtomicSync(file, JSON.stringify(handoff, null, 2) + '\n', { mode: 0o600 })
      return { ok: true, handoff, path: file }
    },
    loadHandoff(trusted = {}, { sessionId, handoffId } = {}) {
      if (disposed) return closed()
      if (!(trusted?.actor === 'user' && trusted?.confirmed === true)) return { ok: false, code: 'UNAUTHORIZED' }
      if (typeof sessionId !== 'string' || !sessionId) return { ok: false, code: 'INVALID_SESSION' }
      if (!isAuthorized(sessionId)) return { ok: false, code: 'UNAUTHORIZED' }
      if (typeof handoffId !== 'string' || !handoffId) return { ok: false, code: 'INVALID_HANDOFF' }
      let handoff
      try {
        handoff = JSON.parse(fs.readFileSync(path.join(HANDOFF_DIR, `${handoffId}.json`), 'utf8'))
      } catch { return { ok: false, code: 'HANDOFF_NOT_FOUND' } }
      const project = (() => { try { return scope.projectIdFor(trusted.cwd ?? null) } catch { return { ok: false } } })()
      const resolvedProject = project?.ok ? project.projectId : null
      if (!resolvedProject) return { ok: false, code: 'NO_PROJECT' }
      // 同 exportHandoff：cwd: 派生的隔离作用域在装配阶段会被拒绝，装载必须同样拒绝，
      // 否则会返回 ok:true, carried>0 而实际注入为空。
      if (typeof resolvedProject === 'string' && resolvedProject.startsWith('cwd:')) {
        return { ok: false, code: 'PROJECT_NOT_REGISTERED', message: '当前 cwd 未在 projectRoots 注册；交接单只在已注册项目内承接。' }
      }
      const validated = validateHandoff(handoff, {
        resolveEntry: (id) => store.all().find((e) => e.id === id) ?? null,
        projectId: resolvedProject,
        now: Date.now(),
      })
      if (!validated.ok) return { ok: false, ...validated }
      const loaded = { ...handoff, items: validated.items }
      handoffs.set(sessionId, loaded)
      return { ok: true, carried: validated.items.length, dropped: validated.dropped, handoff: loaded }
    },
    unloadHandoff(sessionId) {
      if (disposed) return closed()
      if (typeof sessionId === 'string') handoffs.delete(sessionId)
      return { ok: true }
    },
    handoffStatus(sessionId) {
      if (disposed) return closed()
      const loaded = handoffs.get(sessionId)
      return {
        ok: true,
        loaded: !!loaded,
        id: loaded?.id ?? null,
        items: loaded?.items?.length ?? 0,
        // 最近一次装配的重验结果：被丢弃的条目与原因可在此查到。
        lastAssembly: loaded?.lastAssembly ?? null,
      }
    },
    isAuthorized(sessionId) { return !disposed && isAuthorized(sessionId) },
    writerInfo() { return disposed ? closed() : store.writerInfo() },
  }
  ctx.provide('hanlin', service)
  ctx.provide('hanlinBridge', bridge)

  const searchTool = {
    name: 'hanlin_memory_search',
    description: 'Search current, authorized Hanlin memory on demand. Call only when the task needs project history, established decisions, pitfalls, or personal rules that current context does not provide; skip casual chat and purely local code edits. Returns a bounded list with evidence and verification status.',
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'keyword query' },
        limit: { type: 'integer', description: `max results, capped at ${MAX_RESULTS}` },
        sessionId: { type: 'string', description: 'ignored: trusted session comes from host' },
        cwd: { type: 'string', description: 'ignored: trusted cwd comes from host' },
        projectId: { type: 'string', description: 'ignored: project is derived from trusted cwd' },
      },
      additionalProperties: false,
    },
    output: OUT_DEF,
    async execute(args, exec) {
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      const trusted = trustedFromExec(exec)
      if (!trusted.sessionId) return JSON.stringify({ ok: false, code: 'NO_TRUSTED_SESSION' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      const project = scope.projectIdFor(trusted.cwd)
      if (!project.ok) return JSON.stringify({ ok: false, code: project.code })
      const limit = Math.min(MAX_RESULTS, Math.max(1, Number(args?.limit) || MAX_RESULTS))
      // Scope first: project memories plus explicitly global, user-authorized M4 rules.
      // Missing projectId alone never makes an entry global.
      const visible = currentView(store.all()).filter((e) =>
        e.projectId === project.projectId
        || (e.scope === 'global' && e.layer === 'M4' && e.approvedBy === 'user'))
      if (typeof config.beforeReturn === 'function') {
        await config.beforeReturn({ sessionId: trusted.sessionId, service })
      }
      // Re-check before delivery: revocation or disposal must withhold results.
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      const rows = retrieve(visible, { q: String(args?.q ?? '').slice(0, 200), limit })
        .slice(0, limit)
        // 主动检索此前不过敏感形态过滤，AMC 侧会丢的行
        // 这里仍返回原文。统一按 isSensitiveText 丢弃，保持两条召回路径的过滤口径一致。
        .filter((e) => !isSensitiveText(`${e.title ?? ''} ${e.content ?? ''}`))
        .map((e) => {
          const safe = neutralizeInstructionLike(e.content)
          const safeTitle = neutralizeInstructionLike(e.title ?? '')
          return {
            id: e.id, title: safeTitle.text, content: safe.text,
            instructionSuspect: safe.suspect || safeTitle.suspect,
            layer: e.layer, kind: e.kind ?? e.type, scope: e.scope ?? 'project',
            status: e.status, verification: e.verification, approvedBy: e.approvedBy ?? null,
            source: e.source, validAt: e.validAt, invalidAt: e.invalidAt, expiredAt: e.expiredAt,
          }
        })
      // Re-check before delivery: revocation or disposal must withhold results.
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      return JSON.stringify({ ok: true, projectId: project.projectId, sessionId: trusted.sessionId, count: rows.length, entries: rows })
    },
  }

  const submitTool = {
    name: 'hanlin_memory_submit',
    description: 'Submit one candidate memory for human review. Use 1-3 dense sentences with concrete anchors such as file paths, commands, parameters, error codes, and applicable conditions. Use M3/Decision for decisions, M4/Rule for constraints, or M2/Fact for verified lessons where appropriate. The model cannot confirm, lock, overwrite, or archive authoritative memory.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'candidate content, max 2000 chars' },
        title: { type: 'string' },
        layer: { type: 'string', enum: ['M1', 'M2', 'M3', 'M4'], description: 'optional memory layer: M1(short-term), M2(fact), M3(decision), M4(rule)' },
        kind: { type: 'string', enum: ['Fact', 'Claim', 'Hypothesis', 'Decision', 'Rule'], description: 'optional memory kind' },
        asTask: { type: 'boolean', description: 'M1 only: mark as project task state (requires user verification before injection)' },
        taskId: { type: 'string', description: 'optional stable task id when asTask=true' },
      },
      required: ['content'],
      additionalProperties: false,
    },
    output: OUT_DEF,
    finalizeContent: finalizeSubmitReceipt,
    async execute(args, exec) {
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      const trusted = trustedFromExec(exec)
      if (!trusted.sessionId) return JSON.stringify({ ok: false, code: 'NO_TRUSTED_SESSION' })
      let result
      try { result = service.submitCandidate(trusted, args) } catch { result = { ok: false, code: 'WRITE_FAILED' } }
      return JSON.stringify(result.ok
        ? { ok: true, id: result.entry.id, layer: result.entry.layer, kind: result.entry.kind,
          status: result.entry.status, verification: result.entry.verification, approval: result.entry.approval,
          duplicate: result.duplicate === true, reason: result.reason ?? null, relatedIds: result.relatedIds ?? [] }
        : { ok: false, code: result.code ?? 'DENIED', relatedIds: result.relatedIds ?? [] })
    },
  }

  // READ-ONLY：只报告，不写盘、不裁决、不调模型。项目范围外的条目一律不可见。
  const checkupTool = {
    name: 'hanlin_memory_checkup',
    description: 'Read-only deterministic health report for the current project memory: duplicate groups, entries whose business validity already ended, candidate backlog, potential conflicts, and counts. Never writes, never calls a model, never auto-organizes. Call only when the user asks about memory hygiene.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: OUT_DEF,
    async execute(_args, exec) {
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      const trusted = trustedFromExec(exec)
      if (!trusted.sessionId) return JSON.stringify({ ok: false, code: 'NO_TRUSTED_SESSION' })
      if (!isAuthorized(trusted.sessionId)) return JSON.stringify({ ok: false, code: 'UNAUTHORIZED' })
      const project = scope.projectIdFor(trusted.cwd)
      if (!project.ok) return JSON.stringify({ ok: false, code: project.code })
      const report = checkMemory(store, {
        now: Date.now(),
        isAllowed: (e) => e.projectId === project.projectId
          || (e.scope === 'global' && e.layer === 'M4' && e.approvedBy === 'user'),
      })
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      return JSON.stringify({
        ok: true,
        projectId: project.projectId,
        checkedAt: report.checkedAt,
        stats: report.stats,
        duplicates: report.duplicates.slice(0, 20),
        archiveCandidates: report.archiveCandidates.slice(0, 20),
        expiredCandidates: report.expiredCandidates.slice(0, 20),
        candidateBacklog: report.candidateBacklog.slice(0, 20),
        potentialConflicts: report.potentialConflicts.slice(0, 20),
        conflictScan: report.conflictScan,
        note: '只读体检：不删除、不归档、不确认任何条目；处置需人工在翰林 UI 中确认。',
      })
    },
  }

  disposers.push(ctx.tools.register(searchTool))
  disposers.push(ctx.tools.register(submitTool))
  disposers.push(ctx.tools.register(checkupTool))

  ctx.inject(['systemPrompt'], (promptCtx) => {
    if (typeof promptCtx?.systemPrompt?.context !== 'function') return
    const dispose = promptCtx.systemPrompt.context({
      name: 'hanlin:active-memory-capture',
      order: 902,
      interpolate: false,
      text: (assembleCtx) => {
        try {
          // 宿主每回合把注入写进同一条 user message；AMC/handoff 用同一形状读取会话。
          const sessionId = assembleCtx?.agent?.session?.id ?? assembleCtx?.sessionId ?? assembleCtx?.session?.id
          const cwd = assembleCtx?.agent?.session?.header?.cwd ?? assembleCtx?.cwd ?? assembleCtx?.session?.header?.cwd ?? null
          if (disposed || paused || !sessionId || !cwd || !isAuthorized(sessionId)) return ''
          const project = scope.projectIdFor(cwd)
          // The scope contract deliberately admits unregistered cwd as an isolated cwd: default project.
          if (!project.ok) return ''
          return '翰林主动记忆：仅在任务明确收尾且工具可用时评估。本任务有新的可复用决定、约束或已核实教训时，在最终答复前调用 hanlin_memory_submit，整个收尾最多提交一条。保留项目、来源锚点和适用条件。跳过一次性排版、闲聊、重复、未核实或敏感内容。用户要求本轮不写时跳过。候选须经人工审核。回执由工具结果呈现，无可信工具结果时不得声称已存。'
        } catch { return '' }
      },
    })
    if (typeof promptCtx.effect === 'function') promptCtx.effect(() => dispose)
  })

  // 0.4.5+：扫描提炼单飞后台任务。路由只启动/查询，不再阻塞 HTTP 响应直到整批完成。
  const extractJobs = createExtractJobManager()

  const registerRoutes = (connection) => {
    if (!uiEnabled) return
    const fetchSvc = connection?.fetch
    if (!fetchSvc || typeof fetchSvc.register !== 'function') return
    for (const spec of createHttpRoutes({
      service,
      store,
      retrieve,
      config,
      knownProjects,
      dataDir,
      uiTrusted,
      syncProposalInbox,
      getProposalInbox: () => lastProposalInbox,
      extractJobs,
      extractRunDeps: {
        modelGate, mergeStagedPending, fallbackProjectId: [...knownProjects][0] ?? null,
      },
      getAmc: () => amc,
      getVpe: () => vpe,
      isPaused: () => paused,
      setPaused: (value) => { paused = value },
      revocationDiagnostic,
      revocationContract: REVOCATION_CONTRACT,
      maintenanceTickets,
      purgeMaintenanceGate,
      isDisposed: () => disposed,
      mode: 'plugin',
      includeHostExtensions: true,
    })) disposers.push(fetchSvc.register(spec))
  }

  // LIFECYCLE: connection may become available after this plugin loads. Register
  // routes in a child fiber so the plugin remains usable in headless hosts.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (connectionCtx) => { registerRoutes(connectionCtx.connection) })
  } else {
    registerRoutes(ctx.connection ?? (typeof ctx.get === 'function' ? ctx.get('connection') : null))
  }

  ctx.effect(() => () => {
    disposed = true
    try { extractJobs.dispose() } catch {}
    for (const d of disposers.splice(0).reverse()) { try { d() } catch {} }
    try { store.close() } catch {}
  })
  return service
}
