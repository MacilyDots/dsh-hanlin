// dsh-hanlin minimal plugin: independent storage, bounded retrieval tools, user-only admin service.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  openMemoryStore, userGate, modelGate, createProjectScope, currentView, searchEntries,
  searchEntriesLegacy, queryBitemporal, neutralizeInstructionLike, layerAllowsType,
  MEMORY_LAYERS, MEMORY_KINDS, checkMemory, SEARCH_ENGINES, createBridge, buildRuleSnapshot,
  createWriteGate,
} from './core/index.mjs'
import { createAmcController, AMC_VERSION } from './core/amc-context.mjs'
import { createEventCollector } from './core/amc-events.mjs'
import { induceCandidates } from './core/amc-induction.mjs'
import {
  openExperienceStore, rankWithG4, recordRetrieval, transitionTrial,
  submitReceipt, readReceipt, recoverReceipt, createSnapshot, restoreSnapshot,
  readRecoveryState, bindingOf, addExperienceCandidate, recordCounterexample,
  revalidateExperience, revokeExperience, supersedeExperience, experienceGrowth,
} from './core/vpe-index.mjs'

export const name = 'dsh-hanlin'
export const version = '0.3.0-rc.1'
export const inject = ['tools']

const OUT_DEF = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }
const MAX_RESULTS = 10

export function suggestClassification(entry = {}) {
  const text = `${entry.title ?? ''} ${entry.content ?? ''}`
  const note = String(entry.source?.note ?? '')
  if (/target=user/i.test(note) || /(禁止|必须|永远不要|切勿|严禁|规则|约定|偏好|规范|纪律|不得)/.test(text)) {
    return { layer: 'M4', kind: 'Rule', reason: '含规则/约束语义或源自 USER.md' }
  }
  if (/(决定|裁决|选用|方案|架构|弃用|替代|切换|采用|结论)/.test(text)) {
    return { layer: 'M3', kind: 'Decision', reason: '含决策/方案语义' }
  }
  if (/(待办|进度|下一步|当前任务|临时|正在)/.test(text)) {
    return { layer: 'M1', kind: 'Claim', reason: '含短期任务/进度语义' }
  }
  return { layer: 'M2', kind: 'Fact', reason: '项目事实/技术根因' }
}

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
  const vpeEnabled = config.vpe?.enabled === true
  const maintenanceTickets = new Set()
  const maintenanceVerifier = vpeEnabled
    ? (auth, operation) => {
      if (!auth || auth.scope !== 'vpe-restore' || !maintenanceTickets.has(auth.id)) return { ok: false, code: 'INVALID_MAINTENANCE' }
      if (!['restore', 'import'].includes(operation)) return { ok: false, code: 'OPERATION_DENIED' }
      if (!Number.isSafeInteger(auth.at) || Date.now() - auth.at > 60_000) return { ok: false, code: 'MAINTENANCE_EXPIRED' }
      return { ok: true }
    }
    : null
  const store = openMemoryStore({
    file: path.join(dataDir, 'memory.json'),
    searchEngine: engine,
    gate: userGate({ source: 'dsh-hanlin-instance' }),
    maintenanceVerifier,
  })
  const revoked = new Set()
  // LIFECYCLE: disposal is a hard fence. Tools and service reads must not use the
  // closed store after the host unloads this plugin; late callbacks return CLOSED.
  let disposed = false
  const disposers = []

  const closed = () => ({ ok: false, code: 'CLOSED' })
  const isAuthorized = (sessionId) => !revoked.has(sessionId)
    && !(typeof config.revocationFile === 'string' && config.revocationFile && fs.existsSync(config.revocationFile))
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

  // AMC-1/2-R1：默认关闭；只注册 PromptContext，不新增工具/路由/权限。
  // 授权统一走主插件 isAuthorized；缺失或异常一律 fail-closed。
  let amc = null
  if (config.amc?.enabled === true) {
    amc = createAmcController({
      store,
      config: { ...config.amc, projectIdFor: (cwd) => scope.projectIdFor(cwd), ledgerKey: dataDir },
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
        text: (assembleCtx) => {
          if (disposed) return ''
          try { return amc.render(assembleCtx) } catch { return '' }
        },
      })
      if (typeof amcCtx.effect === 'function') amcCtx.effect(() => dispose)
    })
    const capture = config.amc.capture?.enabled === true
      ? createEventCollector({ file: path.join(dataDir, 'amc-events.jsonl') })
      : null
    if (typeof ctx.on === 'function') {
      ctx.on('session/event', (session, event) => {
        const type = String(event?.type ?? '')
        if (type.startsWith('compaction/')) amc.onCompaction(session?.id, type)
        if (capture) {
          try { capture.observe(session, event) } catch {}
        }
      })
    }
    ctx.provide('hanlinAmc', {
      version: AMC_VERSION,
      pluginVersion: '0.3.0-rc.1',
      status() {
        return disposed ? { ok: false, code: 'CLOSED' } : {
          ok: true, enabled: true, stats: amc.stats(),
          capture: capture ? capture.stats() : null,
          induction: config.amc.induction?.enabled === true,
          revocationContract: {
            stopNewInjection: true,
            declareOldInvalid: true,
            removeFromFutureRequests: false,
            historyMayRemain: true,
            providerRetraction: 'NOT_POSSIBLE',
            notice: '停止新增注入；历史内容可能仍保留在会话并进入后续请求；本地撤权不能收回已发送给模型服务商的数据。',
          },
        }
      },
      revoke(sessionId) { return amc.revoke(sessionId) },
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
        return recordRetrieval({ store: experienceStore, entry, ...input, ctx, gate: vpeGate })
      },
      transitionTrial(trusted = {}, input = {}) {
        if (disposed) return closed()
        if (!experienceStore) return unavailable()
        const ctx = vpeCtx(trusted)
        if (!ctx) return { ok: false, code: 'UNAUTHORIZED' }
        return transitionTrial({ store: experienceStore, ...input, ctx, gate: vpeGate })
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
        // Headless first assembly may not expose the just-submitted task yet; fall back to
        // a small currently-qualified project experience set rather than injecting nothing.
        const entries = searchVpe(ctx, { q: query || '', limit: query ? 5 : 3, mode: 'normal' })
        const out = []
        for (const entry of entries) {
          const check = experienceStore.resolveExperience(entry, ctx)
          if (!check.applicable) continue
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
  const bridge = createBridge({
    store,
    search: retrieve,
    resolveTrustedContext: async (request) => {
      if (disposed) return closed()
      const authority = ctx.get?.('hanlinBridgeAuthority')
      if (typeof authority?.resolveTrustedContext !== 'function') return { ok: false, code: 'UNAUTHORIZED' }
      const grant = await authority.resolveTrustedContext(request)
      if (disposed) return closed()
      if (grant?.ok === true && !isAuthorized(grant.sessionId)) return { ok: false, code: 'UNAUTHORIZED' }
      return grant
    },
  })
  const service = {
    owner: 'hanlin',
    version: '0.3.0-rc.1',
    bridge,
    getRuleSnapshot(trusted = {}) {
      if (disposed) return closed()
      if (!trustedUser(trusted)) return { ok: false, code: 'UNAUTHORIZED' }
      return { ok: true, ...buildRuleSnapshot(store.all()) }
    },
    serviceId: `hanlin:${dataDir}`,
    status() {
      if (disposed) return closed()
      return { ok: true, ...store.snapshot(), uiEnabled, mode: config.memoryMode ?? 'builtin' }
    },
    list(trusted = {}, query = {}) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return { ok: true, entries: currentView(store.all()).slice(0, Math.min(100, Number(query.limit) || 50)) }
    },
    search(trusted = {}, query = {}) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const limit = Math.min(100, Math.max(1, Number(query.limit) || 50))
      return { ok: true, entries: retrieve(currentView(store.all()), { ...query, limit }) }
    },
    /** 只读体检：确定性报告，不写盘、不调模型、不自动整理。 */
    checkup(trusted = {}) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      // 用户上下文即全部可见；Agent 侧不提供体检入口。
      return checkMemory(store, { now: Date.now(), isAllowed: () => true })
    },
    detail(trusted = {}, id) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const entry = store.all().find((e) => e.id === id)
      return entry ? { ok: true, entry } : { ok: false, code: 'NOT_FOUND' }
    },
    asOf(trusted = {}, { at, mode = 'effective' } = {}) {
      if (disposed) return closed()
      const gate = trustedUser(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return queryBitemporal(store.all(), { t: at, mode })
    },
    submitCandidate(trusted = {}, input = {}) {
      if (disposed) return closed()
      if (!trusted.sessionId || !trusted.cwd) return { ok: false, code: 'NO_TRUSTED_CONTEXT' }
      if (!isAuthorized(trusted.sessionId)) return { ok: false, code: 'UNAUTHORIZED' }
      const project = scope.projectIdFor(trusted.cwd)
      if (!project.ok) return { ok: false, code: project.code }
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
      try {
        return store.add({ layer, kind, content: input?.content, title: input?.title }, {
          gate, trustedSource: { kind: 'session_ref', sessionId: trusted.sessionId },
        })
      } catch (error) {
        return { ok: false, code: error?.code ?? 'WRITE_FAILED' }
      }
    },
    verify(trusted = {}, id, reasonOrOpts) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      const opts = (reasonOrOpts && typeof reasonOrOpts === 'object') ? reasonOrOpts : { reason: reasonOrOpts }
      return store.verify(id, { ...opts, gate })
    },
    setLock(trusted = {}, id, locked, reason) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.setLock(id, locked === true, { gate, reason })
    },
    supersede(trusted = {}, id, input = {}, reason) {
      if (disposed) return closed()
      const gate = trustedWriteGate(trusted)
      if (!gate) return { ok: false, code: 'UNAUTHORIZED' }
      return store.supersede(id, { layer: 'M2', kind: 'Fact', ...input }, { gate, reason })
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
      if (typeof sessionId === 'string' && sessionId) revoked.add(sessionId)
      return { ok: true }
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
    description: 'Submit one candidate memory. Source-lean format: 1-3 high-density sentences with the conclusion/rule plus hard anchors (file path, command, parameter, error code, numeric limit); no greetings or process filler, and do not drop anchors for brevity. Fill layer when clear: M0 底档, M1 随记, M2 实录, M3 决议, M4 律令. Fill kind when clear: 事实(Fact), 决策(Decision), 主张(Claim), 假设(Hypothesis). M4 is fixed as 律令 and does not take a separate kind. Model cannot confirm, lock, overwrite or archive authoritative memory.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'candidate content, max 2000 chars' },
        title: { type: 'string' },
        layer: { type: 'string', enum: ['M1', 'M2', 'M3', 'M4'], description: 'optional memory layer: M1(short-term), M2(fact), M3(decision), M4(rule)' },
        kind: { type: 'string', enum: ['Fact', 'Claim', 'Hypothesis', 'Decision', 'Rule'], description: 'optional memory kind' },
      },
      required: ['content'],
      additionalProperties: false,
    },
    output: OUT_DEF,
    async execute(args, exec) {
      if (disposed) return JSON.stringify({ ok: false, code: 'CLOSED' })
      const trusted = trustedFromExec(exec)
      if (!trusted.sessionId) return JSON.stringify({ ok: false, code: 'NO_TRUSTED_SESSION' })
      const result = service.submitCandidate(trusted, args)
      return JSON.stringify(result.ok
        ? { ok: true, id: result.entry.id, layer: result.entry.layer, kind: result.entry.kind,
          status: result.entry.status, verification: result.entry.verification,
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

  const registerRoutes = (connection) => {
    if (!uiEnabled) return
    const fetchSvc = connection?.fetch
    if (!fetchSvc || typeof fetchSvc.register !== 'function') return
    const json = (payload, status = 200) => new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
    const readBody = async (request) => { try { return await request.json() } catch { return null } }
    const fromStore = (r) => {
      if (r?.ok) return json(r)
      const code = String(r?.code ?? '')
      if (code === 'NOT_FOUND') return json(r, 404)
      if (['LOCKED', 'REASON_REQUIRED', 'CAPACITY', 'LOCK_HELD', 'LOCK_LOST', 'COMMIT_UNCERTAIN'].includes(code)) return json(r, 409)
      if (['ACTOR_DENIED', 'UNAUTHORIZED', 'CONFIRMATION_REQUIRED', 'MAINTENANCE_REQUIRED'].includes(code)) return json(r, 403)
      return json(r, 400)
    }
    const route = (routePath, methods, handler) => {
      disposers.push(fetchSvc.register({
        path: `/api/dsh-hanlin${routePath}`,
        methods,
        requestBody: 'buffered',
        fetch: async (request) => {
          if (disposed) return json({ ok: false, code: 'CLOSED', error: '插件已卸载' }, 503)
          try { return await handler(request) } catch (e) {
            return json({ ok: false, code: e?.code ?? 'ERROR', error: String(e?.message ?? e) }, 400)
          }
        },
      }))
    }
    const requireConfirm = (body) => (body?.confirm === true ? null : json({ ok: false, code: 'CONFIRMATION_REQUIRED', error: '写操作需要显式 confirm' }, 400))

    route('/status', ['GET'], async () => {
      const snap = service.status()
      if (!snap?.ok) return fromStore(snap)
      const projectRoots = Array.isArray(config.projectRoots) ? config.projectRoots : []
      return json({ ...snap, projectRoots })
    })

    route('/list', ['GET'], async (request) => {
      const u = new URL(request.url, 'http://localhost')
      const q = (u.searchParams.get('q') ?? '').trim()
      const status = u.searchParams.get('status') ?? 'all'
      const layer = u.searchParams.get('layer') ?? ''
      const limitRaw = Number(u.searchParams.get('limit'))
      const limit = Math.min(200, Math.max(1, Number.isSafeInteger(limitRaw) && limitRaw > 0 ? limitRaw : 100))

      let filtered = store.all()
      if (status === 'locked') filtered = filtered.filter((e) => e.locked === true)
      else if (status && status !== 'all') filtered = filtered.filter((e) => e.status === status)
      if (layer) filtered = filtered.filter((e) => e.layer === layer)

      let entries
      if (q) {
        entries = retrieve(filtered, { q, limit })
      } else {
        entries = filtered.slice().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, limit)
      }
      return json({
        ok: true,
        total: filtered.length,
        counts: store.snapshot().counts,
        entries: entries.map((e) => ({ ...e, suggested: suggestClassification(e) })),
      })
    })

    route('/entry', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const gate = userGate({ source: 'dsh-hanlin-ui', confirmed: true })
      const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined
      const suggested = suggestClassification({ title, content: body.content })
      let layer = MEMORY_LAYERS.includes(body.layer) ? body.layer : suggested.layer
      let kind = MEMORY_KINDS.includes(body.kind) ? body.kind : (layer === 'M4' ? 'Rule' : suggested.kind)
      if (!layerAllowsType(layer, kind)) {
        layer = suggested.layer
        kind = suggested.kind
      }
      const entryInput = {
        layer,
        kind,
        title,
        content: body.content,
        projectId: typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : undefined,
        scope: body.scope === 'global' && layer === 'M4' ? 'global' : 'project',
      }
      return fromStore(store.add(entryInput, { gate }))
    })

    route('/verify', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      return fromStore(service.verify(uiTrusted, body.id, {
        reason: body.reason,
        title: body.title,
        content: body.content,
        layer: body.layer,
        kind: body.kind,
        scope: body.scope,
      }))
    })

    route('/verify-batch', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      const items = Array.isArray(body?.items) ? body.items.slice(0, 100) : []
      if (items.length === 0) return json({ ok: false, error: '缺少待确认列表' }, 400)
      const results = []
      let succeeded = 0
      let failed = 0
      for (const item of items) {
        const id = typeof item === 'string' ? item : item?.id
        if (typeof id !== 'string' || !id) {
          failed += 1
          results.push({ id: id ?? null, ok: false, code: 'INVALID' })
          continue
        }
        const r = service.verify(uiTrusted, id, {
          reason: typeof item === 'object' ? (item.reason ?? body.reason ?? 'ui batch verify') : (body.reason ?? 'ui batch verify'),
          title: typeof item === 'object' ? item.title : undefined,
          content: typeof item === 'object' ? item.content : undefined,
          layer: typeof item === 'object' ? item.layer : undefined,
          kind: typeof item === 'object' ? item.kind : undefined,
          scope: typeof item === 'object' ? item.scope : undefined,
        })
        if (r?.ok) succeeded += 1
        else failed += 1
        results.push({ id, ok: Boolean(r?.ok), code: r?.code ?? null })
      }
      return json({ ok: true, succeeded, failed, results })
    })

    route('/lock', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      return fromStore(service.setLock(uiTrusted, body.id, body.locked === true, body.reason))
    })

    route('/supersede', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      if (typeof body?.content !== 'string' || !body.content.trim()) return json({ ok: false, error: '缺少新内容' }, 400)
      return fromStore(service.supersede(uiTrusted, body.id, {
        layer: body.layer ?? 'M2',
        kind: body.kind ?? 'Fact',
        title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined,
        content: body.content,
        projectId: typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : undefined,
        scope: body.scope === 'global' ? 'global' : 'project',
      }, body.reason))
    })

    route('/checkup', ['GET'], async () => {
      // 只读：不写盘、不调模型、不自动整理；与 /status 同为无副作用读取。
      const report = service.checkup(uiTrusted)
      if (!report?.ok) return fromStore(report)
      return json(report)
    })

    route('/reject', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      return fromStore(service.reject(uiTrusted, body.id, body.reason ?? 'ui reject'))
    })

    route('/restore', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason : 'ui restore'
      return fromStore(service.restore(uiTrusted, body.id, reason))
    })

    route('/archive', ['POST'], async (request) => {
      const body = await readBody(request)
      const denied = requireConfirm(body)
      if (denied) return denied
      if (typeof body?.id !== 'string' || !body.id) return json({ ok: false, error: '缺少 id' }, 400)
      return fromStore(service.archive(uiTrusted, body.id, body.reason))
    })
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
    for (const d of disposers.splice(0).reverse()) { try { d() } catch {} }
    try { store.close() } catch {}
  })
  return service
}



