#!/usr/bin/env node
// Standalone, on-demand Hanlin review console. Pure Node/ESM, loopback only.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  openMemoryStore, userGate, modelGate, createWriteGate, searchEntries, searchEntriesLegacy,
  SEARCH_ENGINES,
} from '../core/index.mjs'
import { createReviewService } from '../core/review-service.mjs'
import { createHttpRoutes } from '../core/http-routes.mjs'
import { resolveProposalQueueDir, ingestProposalQueue } from '../core/proposal-inbox.mjs'
import { createExtractJobManager, runConfirmed, mergeStagedPending } from '../core/extract-sync.mjs'
import { writeFileAtomicSync } from '../core/atomic-write.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const STANDALONE_DEFAULTS = Object.freeze({
  heartbeatMs: 15_000,
  graceMs: 25_000,
  startupMs: 30_000,
  maxBodyBytes: 4 * 1024 * 1024,
})
const COOKIE_NAME = 'hanlin_ui_session'
const HTML = fs.readFileSync(path.join(ROOT, 'assets', 'standalone', 'index.html'))
const STATIC = new Map([
  ['/static/client.js', { file: path.join(ROOT, 'client.js'), type: 'text/javascript; charset=utf-8' }],
  ['/static/react.production.min.js', { file: path.join(ROOT, 'assets', 'standalone', 'react.production.min.js'), type: 'text/javascript; charset=utf-8' }],
  ['/static/react-dom.production.min.js', { file: path.join(ROOT, 'assets', 'standalone', 'react-dom.production.min.js'), type: 'text/javascript; charset=utf-8' }],
  ['/static/shim.js', { file: path.join(ROOT, 'assets', 'standalone', 'shim.js'), type: 'text/javascript; charset=utf-8' }],
])
const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
})

function timingSafeText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function cookieToken(req) {
  const raw = req.headers.cookie
  if (typeof raw !== 'string') return null
  for (const piece of raw.split(';')) {
    const idx = piece.indexOf('=')
    if (idx < 0) continue
    if (piece.slice(0, idx).trim() === COOKIE_NAME) return piece.slice(idx + 1).trim()
  }
  return null
}

function send(res, status, body, headers = {}, method = 'GET') {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8')
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Length': payload.length, ...headers })
  if (method === 'HEAD') res.end()
  else res.end(payload)
}

function jsonResponse(res, payload, status = 200) {
  send(res, status, JSON.stringify(payload), {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
  })
}

function readNodeBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(Object.assign(new Error('请求正文过大'), { code: 'BODY_TOO_LARGE' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export function findEdge(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return null
  const candidates = [
    env.HANLIN_EDGE_PATH,
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean)
  return candidates.find((candidate) => { try { return fs.statSync(candidate).isFile() } catch { return false } }) ?? null
}

function launchEdge(url, { env = process.env, platform = process.platform, spawnImpl = spawn } = {}) {
  const edge = findEdge(env, platform)
  if (!edge) return false
  try {
    const child = spawnImpl(edge, [`--app=${url}`, '--no-first-run', '--no-default-browser-check'], {
      detached: true, stdio: 'ignore', windowsHide: false, shell: false,
    })
    child.on?.('error', () => {})
    child.unref()
    return true
  } catch { return false }
}

export async function startStandaloneUi(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''))
  if (!options.dataDir || !path.isAbsolute(String(options.dataDir))) throw new Error('hanlin-ui: 必须提供绝对路径 dataDir')
  fs.mkdirSync(dataDir, { recursive: true })
  const searchEngine = SEARCH_ENGINES.includes(options.searchEngine) ? options.searchEngine : 'lexical-v1'
  const retrieve = (entries, query) => (searchEngine === 'lexical-v1'
    ? searchEntriesLegacy(entries, query) : searchEntries(entries, query))
  const maintenanceTickets = new Set()
  const maintenanceVerifier = (auth, operation) => {
    if (!auth || !maintenanceTickets.has(auth.id)) return { ok: false, code: 'INVALID_MAINTENANCE' }
    if (!Number.isSafeInteger(auth.at) || Date.now() - auth.at > 60_000) return { ok: false, code: 'MAINTENANCE_EXPIRED' }
    return auth.scope === 'purge' && operation === 'restore'
      ? { ok: true } : { ok: false, code: 'OPERATION_DENIED' }
  }
  const purgeMaintenanceGate = createWriteGate({ actor: 'user', confirmed: true, maintenance: true, source: 'hanlin-ui-standalone-purge' })
  const store = openMemoryStore({
    file: path.join(dataDir, 'memory.json'), lockMode: 'short', searchEngine,
    gate: userGate({ source: 'hanlin-ui-standalone-instance' }), maintenanceVerifier,
  })
  const knownProjects = new Set()
  for (const root of Array.isArray(options.projectRoots) ? options.projectRoots : []) {
    const id = typeof root === 'string' ? root : root?.projectId
    if (typeof id === 'string' && id.trim()) knownProjects.add(id.trim())
  }
  for (const id of Array.isArray(options.projects) ? options.projects : []) {
    if (typeof id === 'string' && id.trim()) knownProjects.add(id.trim())
  }
  for (const entry of store.all()) if (entry.projectId) knownProjects.add(entry.projectId)
  const config = {
    ...(options.config ?? {}),
    ...(options.extractSync ? { extractSync: options.extractSync } : {}),
    ...(options.proposalQueueDir ? { proposalQueueDir: options.proposalQueueDir } : {}),
    projectRoots: options.projectRoots ?? options.config?.projectRoots ?? [],
    searchEngine,
  }
  const proposalQueueDir = typeof options.proposalQueueDir === 'string' && path.isAbsolute(options.proposalQueueDir)
    ? path.resolve(options.proposalQueueDir)
    : resolveProposalQueueDir(config)
  let lastProposalInbox = { queueDir: proposalQueueDir, scanned: 0, ingested: 0, duplicates: 0, held: 0 }
  const syncProposalInbox = () => {
    if (!proposalQueueDir) return lastProposalInbox
    try {
      const report = ingestProposalQueue({
        queueDir: proposalQueueDir, store, modelGate, fallbackProjectId: [...knownProjects][0] ?? null,
      })
      if (report.scanned > 0) lastProposalInbox = report
      return report
    } catch { return lastProposalInbox }
  }
  syncProposalInbox()

  const fallbackProjectId = () => [...knownProjects][0] ?? null
  const injectedRunJob = typeof options.runExtractJob === 'function' ? options.runExtractJob : runConfirmed
  const persistReceipt = options.persistJobReceipt !== false
  const jobRunner = async (jobOptions, body, deps = {}) => {
    const receipt = await injectedRunJob(jobOptions, body, deps)
    if (persistReceipt) {
      const dir = path.join(dataDir, 'extract-sync-receipts')
      const record = {
        schemaVersion: 1, jobId: deps.jobId ?? null, planId: body?.planId ?? null,
        finishedAt: new Date().toISOString(),
        status: receipt?.result?.status ?? 'unknown',
        summary: receipt?.result?.summary ?? {},
        merge: receipt?.merge ?? null,
      }
      writeFileAtomicSync(path.join(dir, `${String(deps.jobId ?? crypto.randomUUID())}.json`),
        JSON.stringify(record, null, 2) + '\n', { mode: 0o600, fsync: true })
    }
    return receipt
  }
  const extractJobs = createExtractJobManager({ runJob: jobRunner })
  const service = createReviewService({ store })
  const uiTrusted = Object.freeze({ actor: 'user', confirmed: true, sessionId: 'ui:standalone' })
  const routes = createHttpRoutes({
    service, store, retrieve, config, knownProjects, dataDir, uiTrusted,
    syncProposalInbox, getProposalInbox: () => lastProposalInbox, extractJobs,
    extractRunDeps: {
      modelGate, mergeStagedPending, fallbackProjectId: fallbackProjectId(),
    },
    maintenanceTickets, purgeMaintenanceGate, mode: 'standalone', includeHostExtensions: false,
  })
  const apiRoutes = new Map(routes.map((spec) => [spec.path, spec]))

  const heartbeatMs = Number.isFinite(options.heartbeatMs) ? Math.max(1, options.heartbeatMs) : STANDALONE_DEFAULTS.heartbeatMs
  const graceMs = Number.isFinite(options.graceMs) ? Math.max(0, options.graceMs) : STANDALONE_DEFAULTS.graceMs
  const startupMs = Number.isFinite(options.startupMs) ? Math.max(0, options.startupMs) : STANDALONE_DEFAULTS.startupMs
  const maxBodyBytes = Number.isFinite(options.maxBodyBytes) ? options.maxBodyBytes : STANDALONE_DEFAULTS.maxBodyBytes
  let startupToken = crypto.randomBytes(32).toString('base64url')
  const sessionToken = crypto.randomBytes(32).toString('base64url')
  let port = 0
  let expectedHost = ''
  let expectedOrigin = ''
  let startupTimer = null
  let graceTimer = null
  let shuttingDown = false
  let exitPending = false
  let exitReason = null
  let resolveExit
  const exitPromise = new Promise((resolve) => { resolveExit = resolve })
  const sse = new Map()

  const clearStartupTimer = () => { if (startupTimer) { clearTimeout(startupTimer); startupTimer = null } }
  const clearGraceTimer = () => { if (graceTimer) { clearTimeout(graceTimer); graceTimer = null } }
  const removeSse = (res) => {
    const connection = sse.get(res)
    if (!connection) return
    clearInterval(connection.heartbeat)
    sse.delete(res)
    if (!shuttingDown && sse.size === 0) scheduleGrace()
  }
  const waitForExtractThenExit = async (reason) => {
    if (!exitPending || shuttingDown) return
    try { await extractJobs.waitForIdle() } catch {}
    if (!exitPending || shuttingDown) return
    if (sse.size > 0) { exitPending = false; return }
    if (extractJobs.status().status === 'running') return waitForExtractThenExit(reason)
    shutdown(reason)
  }
  const requestExit = (reason) => {
    if (shuttingDown) return
    if (sse.size > 0) return
    if (extractJobs.status().status === 'running') {
      exitPending = true
      waitForExtractThenExit(reason)
      return
    }
    shutdown(reason)
  }
  function scheduleGrace() {
    clearGraceTimer()
    if (shuttingDown || sse.size > 0) return
    graceTimer = setTimeout(() => { graceTimer = null; requestExit('sse-grace-expired') }, graceMs)
    graceTimer.unref?.()
  }
  function shutdown(reason) {
    if (shuttingDown) return exitPromise
    shuttingDown = true
    exitReason = reason
    exitPending = false
    clearStartupTimer()
    clearGraceTimer()
    for (const [res, connection] of sse) {
      clearInterval(connection.heartbeat)
      try { res.end() } catch {}
    }
    sse.clear()
    const finish = () => {
      try { service.close() } catch {}
      try { store.close() } catch {}
      const result = { exited: true, reason, exitCode: 0, residualLock: fs.existsSync(path.join(dataDir, 'memory.json.lock')) }
      resolveExit(result)
      if (options.exitProcess === true) setImmediate(() => process.exit(0))
    }
    try {
      server.close(finish)
      server.closeAllConnections?.()
    } catch { finish() }
    return exitPromise
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET'
    try {
      if (req.headers.host !== expectedHost) {
        jsonResponse(res, { ok: false, code: 'INVALID_HOST' }, 403)
        return
      }
      const incoming = new URL(req.url || '/', `http://${expectedHost}`)
      if (method === 'GET' && incoming.pathname === '/') {
        const supplied = incoming.searchParams.get('token')
        if (supplied !== null) {
          if (!startupToken || !timingSafeText(supplied, startupToken)) {
            jsonResponse(res, { ok: false, code: 'INVALID_OR_REPLAYED_TOKEN' }, 401)
            return
          }
          startupToken = null
          send(res, 200, HTML, {
            'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
            'Set-Cookie': `${COOKIE_NAME}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`,
          })
          return
        }
        if (!timingSafeText(cookieToken(req), sessionToken)) {
          jsonResponse(res, { ok: false, code: 'SESSION_REQUIRED' }, 401)
          return
        }
        send(res, 200, HTML, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        return
      }
      if (!timingSafeText(cookieToken(req), sessionToken)) {
        jsonResponse(res, { ok: false, code: 'SESSION_REQUIRED' }, 401)
        return
      }
      if (incoming.pathname === '/api/events') {
        if (method !== 'GET') { jsonResponse(res, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405); return }
        res.writeHead(200, {
          ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, no-transform', Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        })
        res.flushHeaders?.()
        res.write(': connected\n\n')
        clearStartupTimer()
        clearGraceTimer()
        exitPending = false
        const heartbeat = setInterval(() => {
          try { res.write(': heartbeat\n\n') } catch { removeSse(res) }
        }, heartbeatMs)
        heartbeat.unref?.()
        sse.set(res, { heartbeat })
        res.on('close', () => removeSse(res))
        req.on('close', () => removeSse(res))
        return
      }
      if (STATIC.has(incoming.pathname)) {
        if (!['GET', 'HEAD'].includes(method)) { jsonResponse(res, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405); return }
        const asset = STATIC.get(incoming.pathname)
        send(res, 200, fs.readFileSync(asset.file), {
          'Content-Type': asset.type, 'Cache-Control': 'no-store',
        }, method)
        return
      }
      const spec = apiRoutes.get(incoming.pathname)
      if (!spec) { jsonResponse(res, { ok: false, code: 'NOT_FOUND' }, 404); return }
      if (!spec.methods.includes(method)) {
        send(res, 405, JSON.stringify({ ok: false, code: 'METHOD_NOT_ALLOWED' }), {
          'Content-Type': 'application/json; charset=utf-8', Allow: spec.methods.join(', '),
        })
        return
      }
      if (method === 'POST' && req.headers.origin !== expectedOrigin) {
        jsonResponse(res, { ok: false, code: 'INVALID_ORIGIN' }, 403)
        return
      }
      const body = ['GET', 'HEAD'].includes(method) ? undefined : await readNodeBody(req, maxBodyBytes)
      const controller = new AbortController()
      res.on('close', () => { if (!res.writableEnded) controller.abort() })
      const headers = {}
      if (typeof req.headers['content-type'] === 'string') headers['content-type'] = req.headers['content-type']
      const request = new Request(`http://${expectedHost}${incoming.pathname}${incoming.search}`, {
        method, headers, body, signal: controller.signal,
      })
      const response = await spec.fetch(request)
      send(res, response.status, Buffer.from(await response.arrayBuffer()), {
        'Content-Type': response.headers.get('content-type') || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      }, method)
    } catch (error) {
      if (!res.headersSent) jsonResponse(res, {
        ok: false, code: error?.code ?? 'INTERNAL_ERROR', error: String(error?.message ?? error),
      }, error?.code === 'BODY_TOO_LARGE' ? 413 : 500)
      else { try { res.end() } catch {} }
    }
  })
  server.keepAliveTimeout = 5000

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  port = server.address().port
  expectedHost = `127.0.0.1:${port}`
  expectedOrigin = `http://${expectedHost}`
  const url = `${expectedOrigin}/?token=${startupToken}`
  startupTimer = setTimeout(() => { startupTimer = null; requestExit('startup-no-sse') }, startupMs)
  startupTimer.unref?.()
  let browserLaunched = false
  if (options.launchBrowser !== false) {
    browserLaunched = launchEdge(url, { env: options.env, platform: options.platform, spawnImpl: options.spawnImpl })
  }
  return {
    url, origin: expectedOrigin, port, dataDir, store, service, extractJobs, routes,
    browserLaunched,
    waitForExit: () => exitPromise,
    close: () => shutdown('manual'),
    state: () => ({ activeSse: sse.size, exitPending, shuttingDown, exitReason, graceMs, startupMs, heartbeatMs }),
  }
}

function parseArgs(argv) {
  const cli = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') cli.help = true
    else if (arg === '--no-browser') cli.noBrowser = true
    else if (['--data-dir', '--config', '--proposal-queue', '--search-engine'].includes(arg)) {
      if (!argv[i + 1]) throw new Error(`缺少参数值：${arg}`)
      cli[arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i]
    } else throw new Error(`未知参数：${arg}`)
  }
  return cli
}

async function main() {
  const cli = parseArgs(process.argv.slice(2))
  if (cli.help) {
    console.log('用法: node tools/hanlin-ui.mjs --data-dir <绝对路径> [--proposal-queue <绝对路径>] [--config <json>] [--no-browser]')
    return
  }
  const fileConfig = cli.config ? JSON.parse(fs.readFileSync(path.resolve(cli.config), 'utf8')) : {}
  const dataDir = cli.dataDir || process.env.HANLIN_UI_DATA_DIR || fileConfig.dataDir
  if (!dataDir || !path.isAbsolute(String(dataDir))) {
    throw new Error('请用 --data-dir、HANLIN_UI_DATA_DIR 或配置文件 dataDir 指向包含 memory.json 的绝对路径')
  }
  const controller = await startStandaloneUi({
    config: fileConfig,
    extractSync: fileConfig.extractSync,
    projectRoots: fileConfig.projectRoots,
    projects: fileConfig.projects,
    dataDir,
    proposalQueueDir: cli.proposalQueue || process.env.HANLIN_UI_PROPOSAL_QUEUE || fileConfig.proposalQueueDir,
    searchEngine: cli.searchEngine || fileConfig.searchEngine,
    launchBrowser: cli.noBrowser !== true,
    exitProcess: true,
  })
  if (controller.browserLaunched) console.log(`翰林独立审阅台已启动：${controller.origin}/`)
  else console.log(`未自动拉起 Edge；请在本机浏览器打开一次性启动地址：${controller.url}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`hanlin-ui: ${String(error?.message ?? error)}`); process.exitCode = 1 })
}
