// 0.4.5 candidate bridge to the local hanlin-service extract-sync CLI.
// No network is used here; preview is always $0 and run is only reachable
// after an explicit confirm from the second UI step.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export const EXTRACT_PROVIDERS = Object.freeze(['dsh', 'antigravity', 'codex', 'chatgpt_official', 'chatgpt_incremental'])

function unavailable(error, code = 'EXTRACT_SYNC_UNAVAILABLE') {
  return Object.assign(new Error(error), { code })
}

export function resolveExtractSync(config) {
  const raw = config?.extractSync
  if (!raw || raw.enabled !== true) throw unavailable('扫描 Agent 对话服务未配置，原有翰林院功能不受影响')
  const keys = ['python', 'entry', 'dataRoot', 'config', 'libraryRoot', 'project']
  for (const key of keys) if (typeof raw[key] !== 'string' || !raw[key].trim()) throw unavailable(`扫描服务配置缺少 ${key}`)
  for (const key of ['entry', 'dataRoot', 'config', 'libraryRoot']) {
    if (!path.isAbsolute(raw[key])) throw unavailable(`扫描服务 ${key} 必须是绝对路径`)
    if (!fs.existsSync(raw[key])) throw unavailable(`扫描服务 ${key} 不存在`)
  }
  if (!fs.statSync(raw.entry).isFile() || !fs.statSync(raw.config).isFile() || !fs.statSync(raw.dataRoot).isDirectory() || !fs.statSync(raw.libraryRoot).isDirectory()) {
    throw unavailable('扫描服务入口、配置、数据根或目标库不可用')
  }
  if (!/^[a-z0-9](?:[a-z0-9_]|-){0,63}$/.test(raw.project)) throw unavailable('扫描服务 project 无效')
  const library = fs.realpathSync.native(raw.libraryRoot)
  if (path.basename(raw.libraryRoot).toLowerCase() === 'hanlin-data') throw unavailable('libraryRoot 应为包含 hanlin-data 的目标库根')
  return {
    python: raw.python,
    entry: raw.entry,
    dataRoot: raw.dataRoot,
    config: raw.config,
    project: raw.project,
    libraryRoot: library,
    timeoutPreviewMs: Number.isSafeInteger(raw.timeoutPreviewMs) && raw.timeoutPreviewMs >= 1000 ? raw.timeoutPreviewMs : 900000,
    timeoutRunMs: Number.isSafeInteger(raw.timeoutRunMs) && raw.timeoutRunMs >= 1000 ? raw.timeoutRunMs : 1800000,
  }
}

function positiveNumber(value, label, integer = false) {
  if (value === undefined || value === null || value === '') return undefined
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0 || (integer && !Number.isSafeInteger(number))) {
    throw unavailable(`${label} 必须为正${integer ? '整数' : '数'}`, 'INVALID_ARGUMENT')
  }
  return number
}

export function normalizePreviewRequest(body = {}) {
  let providers
  if (Array.isArray(body.providers) && body.providers.length) {
    providers = [...new Set(body.providers)]
    if (providers.some((name) => !EXTRACT_PROVIDERS.includes(name))) throw unavailable('选择了未授权来源；Dot 不进入自动提炼', 'INVALID_ARGUMENT')
  }
  return {
    providers,
    maxUsd: positiveNumber(body.maxUsd, '最大费用'),
    maxWindows: positiveNumber(body.maxWindows, '最大窗口数', true),
  }
}

export function buildPreviewArgs(options, body = {}) {
  const request = normalizePreviewRequest(body)
  const args = ['-I', '-B', options.entry, '--data-root', options.dataRoot, '--config', options.config,
    '--project', options.project, 'extract-sync', 'preview']
  for (const provider of request.providers ?? []) args.push('--provider', provider)
  return { args, request }
}

export function buildRunArgs(options, body = {}, stagingRoot) {
  if (body?.confirm !== true) throw unavailable('必须先查看免费预估并显式确认提炼', 'CONFIRMATION_REQUIRED')
  if (typeof body.planId !== 'string' || !/^plan-[a-f0-9]{32}$/.test(body.planId)) throw unavailable('plan_id 无效', 'INVALID_ARGUMENT')
  const maxUsd = positiveNumber(body.maxUsd, '最大费用')
  const maxWindows = positiveNumber(body.maxWindows, '最大窗口数', true)
  const args = ['-I', '-B', options.entry, '--data-root', options.dataRoot, '--config', options.config,
    '--project', options.project, 'extract-sync', 'run', '--plan', body.planId, '--confirm', '--library-root', stagingRoot]
  if (maxUsd !== undefined) args.push('--max-usd', String(maxUsd))
  if (maxWindows !== undefined) args.push('--max-windows', String(maxWindows))
  return args
}

/**
 * 解析服务端 stderr 的脱敏进度行。只接受固定事件与白名单字段；
 * 非 JSON 日志、任意正文/路径/密钥均被忽略，返回 null。
 */
export function parseProgressLine(line) {
  if (typeof line !== 'string') return null
  const text = line.trim()
  if (!text.startsWith('{')) return null
  let parsed
  try { parsed = JSON.parse(text) } catch { return null }
  if (!parsed || parsed.event !== 'window_progress') return null
  const { completed, total, window_id: windowId, status } = parsed
  if (!Number.isSafeInteger(completed) || completed < 0) return null
  if (!Number.isSafeInteger(total) || total < 0) return null
  if (typeof windowId !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(windowId)) return null
  if (typeof status !== 'string' || !/^[a-z][a-z_]{0,39}$/.test(status)) return null
  return { event: 'window_progress', completed, total, window_id: windowId, status }
}

export function runCommand(command, args, { timeoutMs = 900000, cwd, env, spawnImpl = spawn, maxBytes = 64 * 1024 * 1024, signal, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(unavailable('已取消免费预估', 'EXTRACT_SYNC_CANCELLED')); return }
    let child
    try { child = spawnImpl(command, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { reject(unavailable(String(e?.message ?? e))); return }
    let stdout = Buffer.alloc(0)
    let stderr = Buffer.alloc(0)
    let progressBuffer = Buffer.alloc(0)
    let settled = false
    let timer
    let onAbort
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      if (error) reject(error); else resolve(value)
    }
    const append = (buffer, chunk) => Buffer.concat([buffer, Buffer.from(chunk)]).subarray(-maxBytes)
    const emitProgress = (line) => {
      if (typeof onProgress !== 'function') return
      const parsed = parseProgressLine(line)
      if (!parsed) return
      try { onProgress(parsed) } catch {}
    }
    const drainProgress = (final = false) => {
      let idx
      while ((idx = progressBuffer.indexOf(0x0a)) >= 0) {
        const line = progressBuffer.subarray(0, idx).toString('utf8').trim()
        progressBuffer = progressBuffer.subarray(idx + 1)
        emitProgress(line)
      }
      if (progressBuffer.length > 64 * 1024) progressBuffer = progressBuffer.subarray(-64 * 1024)
      if (final && progressBuffer.length) {
        emitProgress(progressBuffer.toString('utf8').trim())
        progressBuffer = Buffer.alloc(0)
      }
    }
    child.stdout?.on('data', (chunk) => { stdout = append(stdout, chunk) })
    child.stderr?.on('data', (chunk) => {
      stderr = append(stderr, chunk)
      progressBuffer = Buffer.concat([progressBuffer, Buffer.from(chunk)])
      drainProgress()
    })
    child.on('error', (e) => finish(unavailable(`无法启动扫描服务：${String(e?.message ?? e)}`)))
    child.on('close', (code, signal) => {
      drainProgress(true)
      if (signal) { finish(unavailable(`扫描服务被终止：${signal}`, 'EXTRACT_SYNC_CANCELLED')); return }
      if (code !== 0) {
        let detail = ''
        const errorLines = stderr.toString('utf8').trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean).reverse()
        for (const line of errorLines) {
          try {
            const parsed = JSON.parse(line)
            if (parsed && (parsed.message || parsed.error || parsed.code)) { detail = parsed.message || parsed.error || parsed.code || ''; break }
          } catch {}
        }
        finish(unavailable(`扫描服务返回失败${detail ? `：${detail}` : ''}`))
        return
      }
      try { finish(null, JSON.parse(stdout.toString('utf8').trim().split('\n').at(-1))) }
      catch { finish(unavailable('扫描服务返回了无法解析的响应')) }
    })
    timer = setTimeout(() => { try { child.kill() } catch {}; finish(unavailable('扫描服务超时，未执行确认提炼或未确认完成', 'EXTRACT_SYNC_TIMEOUT')) }, timeoutMs)
    onAbort = () => { try { child.kill() } catch {}; finish(unavailable('已取消免费预估', 'EXTRACT_SYNC_CANCELLED')) }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

export async function preview(options, body = {}, deps = {}) {
  const { args, request } = buildPreviewArgs(options, body)
  const result = await runCommand(options.python, args, { cwd: options.libraryRoot, env: deps.env ?? process.env, timeoutMs: options.timeoutPreviewMs, spawnImpl: deps.spawnImpl, signal: deps.signal })
  return { result, request }
}

export function summarizePreview(result) {
  const counts = {}
  for (const [provider, value] of Object.entries(result?.discovery?.authorized_provider_counts ?? {})) counts[provider] = value
  const discovered = Object.values(counts).reduce((sum, value) => sum + value, 0)
  const exclusion = {}
  for (const entry of result?.discovery?.entries ?? []) {
    for (const [reason, value] of Object.entries(entry.skipped ?? {})) exclusion[reason] = (exclusion[reason] ?? 0) + value
  }
  return {
    planId: result.plan_id,
    discovered,
    sources: counts,
    excluded: exclusion,
    dotExcluded: result?.discovery?.dot_extraction_eligible === false,
    windowization: result.windowization,
    dedupe: { memory: result.dedupe?.memory ?? [], skippedWindows: result.dedupe?.skipped_windows ?? 0, reasons: result.dedupe?.reasons ?? {} },
    routing: result.routing,
    estimate: result.estimate,
    batching: result.batching,
    createdAt: result.created_at,
    modelCalls: 0,
    costUsd: 0,
  }
}

export function mergeStagedPending(store, modelGate, entries, fallbackProjectId = null) {
  const report = { inserted: 0, duplicates: 0, held: 0, details: [] }
  for (const staged of entries) {
    const source = staged?.source
    if (!source || source.kind !== 'session_ref') { report.held += 1; report.details.push({ status: 'held', code: 'INVALID_STAGED_SOURCE' }); continue }
    // 上游写入 staging 时已校验 Pending 归属；优先透传其项目，缺省才落到当前库已注册的首个项目。
    const stagedProject = typeof staged?.projectId === 'string' && staged.projectId.trim() ? staged.projectId.trim() : null
    const fallbackProject = typeof fallbackProjectId === 'string' && fallbackProjectId.trim() ? fallbackProjectId.trim() : null
    const projectId = stagedProject ?? fallbackProject
    if (!projectId) { report.held += 1; report.details.push({ status: 'held', code: 'PROJECT_UNRESOLVED' }); continue }
    const gate = modelGate({ source: 'hanlin-service', projectId, sessionId: source.sessionId })
    const added = store.add({ layer: staged.layer, kind: staged.kind, title: staged.title, content: staged.content },
      { gate, trustedSource: source })
    if (!added?.ok) { report.held += 1; report.details.push({ status: 'held', code: added?.code ?? 'ADD_FAILED' }); continue }
    if (added.duplicate || added.entry?.status !== 'candidate' || added.entry?.approval !== 'Pending') {
      report.duplicates += 1; report.details.push({ status: 'duplicate', id: added.entry?.id }); continue
    }
    report.inserted += 1; report.details.push({ status: 'Pending', id: added.entry.id })
  }
  return report
}

export async function runConfirmed(options, body, deps = {}) {
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-extract-'))
  try {
    const args = buildRunArgs(options, body, stagingRoot)
    let result
    try {
      result = await runCommand(options.python, args, {
        cwd: options.libraryRoot, env: deps.env ?? process.env, timeoutMs: options.timeoutRunMs,
        spawnImpl: deps.spawnImpl, signal: deps.signal, onProgress: deps.onProgress,
      })
    } catch (e) {
      try { fs.rmSync(stagingRoot, { recursive: true, force: true }) } catch {}
      throw e
    }
    const stagedFile = path.join(stagingRoot, 'hanlin-data', 'memory.json')
    let entries = []
    if (fs.existsSync(stagedFile)) entries = JSON.parse(fs.readFileSync(stagedFile, 'utf8')).entries ?? []
    if (typeof deps.mergeStagedPending !== 'function' || typeof deps.modelGate !== 'function' || !deps.store) {
      const error = unavailable('候选活库的 Pending 合并门禁不可用，staging 已保留供恢复', 'EXTRACT_SYNC_MERGE_UNAVAILABLE')
      error.stagingRoot = stagingRoot
      throw error
    }
    let merge
    try {
      merge = deps.mergeStagedPending(deps.store, deps.modelGate, entries, deps.fallbackProjectId ?? null)
    } catch (e) {
      e.stagingRoot = stagingRoot
      throw e
    }
    try { fs.rmSync(stagingRoot, { recursive: true, force: true }) } catch {}
    return { result, merge, entries, stagingRoot }
  } catch (e) { throw e }
}

/**
 * 单飞后台提炼任务管理器：
 * - 启动前校验 confirm/planId/费用/窗口上限（由 buildRunArgs 统一执行），再检查运行中任务；
 * - 同一时刻最多一个任务；冲突抛 EXTRACT_SYNC_BUSY 并带当前 job；
 * - 任务在后台执行 runJob（默认 runConfirmed），结束后校正 ui_merge 统计并更新状态；
 * - 只暴露启动/查询/等待/卸载清理，不持久化 job，不触碰生产目录。
 */
export function createExtractJobManager({
  runJob = runConfirmed, now = Date.now,
  makeId = () => `extract-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
} = {}) {
  let active = null
  let activeController = null
  let activePromise = null
  let last = null
  let disposed = false
  const copy = (job) => (job ? { ...job } : null)
  const isProgress = (progress) => progress && progress.event === 'window_progress'

  function start(options, body, runDeps = {}) {
    if (disposed) throw unavailable('插件已卸载，不能启动后台提炼', 'EXTRACT_SYNC_UNAVAILABLE')
    // 先做参数合法性校验（confirm/planId/maxUsd/maxWindows），再判断是否运行中。
    buildRunArgs(options, body, path.join(os.tmpdir(), 'hanlin-extract-validation'))
    if (active) {
      const error = unavailable('已有提炼任务运行中，请等待完成或查看进度', 'EXTRACT_SYNC_BUSY')
      error.job = copy(active)
      throw error
    }
    const startedAt = now()
    const job = {
      jobId: makeId(), planId: body.planId, status: 'running', startedAt,
      totalWindows: 0, completedWindows: 0, currentWindow: null, lastEventAt: startedAt,
    }
    const controller = new AbortController()
    active = job
    activeController = controller
    activePromise = Promise.resolve().then(async () => {
      try {
        const receipt = await runJob(options, body, {
          ...runDeps,
          jobId: job.jobId,
          signal: controller.signal,
          onProgress: (progress) => {
            if (active !== job || job.status !== 'running' || !isProgress(progress)) return
            if (Number.isSafeInteger(progress.total) && progress.total >= 0) job.totalWindows = progress.total
            if (Number.isSafeInteger(progress.completed) && progress.completed >= job.completedWindows) {
              job.completedWindows = progress.completed
            }
            if (typeof progress.window_id === 'string') job.currentWindow = progress.window_id
            job.lastEventAt = now()
          },
        })
        const result = receipt?.result
        const merge = receipt?.merge
        if (!result || typeof result !== 'object' || !merge || typeof merge !== 'object') {
          throw unavailable('扫描服务返回了无法识别的执行结果', 'EXTRACT_SYNC_INVALID_RESULT')
        }
        if (!result.summary || typeof result.summary !== 'object') result.summary = {}
        // 与既有 routes 返回口径一致：待审入队数取活库实际新增，另附校正后的 ui_merge。
        result.summary.pending_inserted = merge.inserted
        result.summary.duplicate_at_write = (Number(result.summary.duplicate_at_write) || 0) + merge.duplicates
        result.summary.gate_blocked = (Number(result.summary.gate_blocked) || 0) + merge.held
        result.ui_merge = { inserted: merge.inserted, duplicates: merge.duplicates, held: merge.held }
        const finishedAt = now()
        job.finishedAt = finishedAt
        job.lastEventAt = Math.max(job.lastEventAt ?? startedAt, finishedAt)
        job.currentWindow = null
        job.run = result
        if (result.status === 'completed' || result.status === 'partial') {
          job.status = result.status
        } else {
          job.status = 'failed'
          job.error = { code: 'EXTRACT_SYNC_RUN_FAILED', message: '提炼执行失败；失败窗口不推进水位线。' }
        }
      } catch (e) {
        const finishedAt = now()
        job.status = 'failed'
        job.finishedAt = finishedAt
        job.lastEventAt = Math.max(job.lastEventAt ?? startedAt, finishedAt)
        job.currentWindow = null
        job.error = disposed
          ? { code: 'EXTRACT_SYNC_DISPOSED', message: '插件已卸载，后台提炼已终止' }
          : { code: e?.code ?? 'EXTRACT_SYNC_FAILED', message: String(e?.message ?? e) }
      } finally {
        if (active === job) { active = null; activeController = null }
        last = copy(job)
      }
      return copy(job)
    })
    return copy(job)
  }

  function status() {
    return copy(active) ?? copy(last) ?? { status: 'idle' }
  }

  function waitForIdle() {
    return activePromise ?? Promise.resolve(copy(last) ?? { status: 'idle' })
  }

  function dispose() {
    disposed = true
    if (activeController) { try { activeController.abort() } catch {} }
    return waitForIdle()
  }

  return { start, status, waitForIdle, dispose }
}
