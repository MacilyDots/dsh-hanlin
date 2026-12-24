import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const harnessPath = path.join(here, 'helpers', 'ui-harness.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-stage1-lifecycle-'))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const raw = (port, { method = 'GET', pathname = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
  const req = http.request({
    host: '127.0.0.1', port, method, path: pathname,
    headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}), ...headers },
  }, (res) => {
    const chunks = []
    res.on('data', (chunk) => chunks.push(chunk))
    res.on('end', () => {
      const buffer = Buffer.concat(chunks)
      let json = null
      try { json = JSON.parse(buffer.toString('utf8')) } catch {}
      resolve({ status: res.statusCode, headers: res.headers, text: buffer.toString('utf8'), json })
    })
  })
  req.on('error', reject)
  if (payload) req.write(payload)
  req.end()
})
const spawnHarness = (payload) => new Promise((resolve, reject) => {
  const startedAt = Date.now()
  const child = fork(harnessPath, [JSON.stringify(payload)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  let stdout = ''
  let stderr = ''
  let ready = null
  let exited = null
  const exitPromise = new Promise((resolveExit) => {
    child.on('exit', (code, signal) => {
      exited = { at: Date.now(), elapsed: Date.now() - startedAt, code, signal }
      resolveExit(exited)
    })
  })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdout.on('data', (chunk) => {
    stdout += chunk
    const match = /^READY (.+)$/m.exec(stdout)
    if (match && !ready) {
      ready = JSON.parse(match[1])
      resolve({ child, ready, exitPromise, output: () => ({ stdout, stderr }) })
    }
  })
  child.on('error', reject)
  child.on('exit', (code) => {
    if (!ready) reject(new Error(`harness exited before READY (${code}): ${stderr || stdout}`))
  })
})
const waitFor = async (check, label, timeoutMs = 3000) => {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const value = check()
    if (value) return value
    await delay(8)
  }
  throw new Error('timeout: ' + label)
}
const exchange = async (server) => {
  const u = new URL(server.ready.url)
  const host = `127.0.0.1:${server.ready.port}`
  const res = await raw(server.ready.port, { pathname: `/?token=${encodeURIComponent(u.searchParams.get('token'))}`, headers: { Host: host } })
  assert.equal(res.status, 200)
  return { host, origin: server.ready.origin, cookie: res.headers['set-cookie'][0].split(';')[0] }
}
const openSse = (port, session) => new Promise((resolve, reject) => {
  let text = ''
  const req = http.get({
    host: '127.0.0.1', port, path: '/api/events',
    headers: { Host: session.host, Cookie: session.cookie, Accept: 'text/event-stream' },
  }, (res) => {
    res.setEncoding('utf8')
    res.on('data', (chunk) => { text += chunk })
    resolve({
      status: res.statusCode, headers: res.headers, text: () => text,
      waitFor: (needle, timeoutMs = 1500) => waitFor(() => text.includes(needle), needle, timeoutMs),
      close: () => { res.destroy(); req.destroy() },
    })
  })
  req.on('error', (error) => { if (error?.code !== 'ECONNRESET') reject(error) })
})
const pidAlive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const noResidual = (server, dataDir) => {
  assert.equal(pidAlive(server.ready.pid), false, 'child Node process must be gone')
  assert.equal(fs.existsSync(path.join(dataDir, 'memory.json.lock')), false, 'no residual memory lock')
  assert.equal(fs.existsSync(path.join(dataDir, 'memory.json.tmp')), false)
}

const children = []
const metrics = {}
try {
  // 1. Live SSE stays alive past grace, reconnect cancels the timer, final disconnect exits.
  {
    const dataDir = path.join(root, 'sse-data')
    const server = await spawnHarness({ start: { dataDir, heartbeatMs: 40, graceMs: 300, startupMs: 1800 } })
    children.push(server.child)
    const session = await exchange(server)
    const first = await openSse(server.ready.port, session)
    assert.equal(first.status, 200)
    assert.match(first.headers['content-type'], /^text\/event-stream/)
    await first.waitFor(': connected')
    assert.equal(first.text().startsWith(': connected\n\n'), true, 'first SSE bytes must be connected comment')
    await first.waitFor(': heartbeat')
    await delay(430)
    assert.equal(server.child.exitCode, null, 'active SSE connection must keep server alive beyond grace')
    first.close()
    await delay(110)
    const second = await openSse(server.ready.port, session)
    await second.waitFor(': connected')
    await second.waitFor(': heartbeat')
    second.close()
    const disconnectedAt = Date.now()
    const exited = await Promise.race([server.exitPromise, delay(1800).then(() => { throw new Error('grace exit timeout') })])
    const afterDisconnect = exited.at - disconnectedAt
    assert.equal(exited.code, 0, server.output().stderr)
    assert.ok(afterDisconnect >= 230, `grace too short: ${afterDisconnect}`)
    assert.ok(afterDisconnect < 1200, `grace too long: ${afterDisconnect}`)
    noResidual(server, dataDir)
    metrics.exitAfterDisconnectMs = afterDisconnect
  }

  // 2. No SSE ever arrives: startup fallback exits the backend and leaves nothing behind.
  {
    const dataDir = path.join(root, 'startup-data')
    const server = await spawnHarness({ start: { dataDir, heartbeatMs: 40, graceMs: 1000, startupMs: 320 } })
    children.push(server.child)
    const exited = await Promise.race([server.exitPromise, delay(1800).then(() => { throw new Error('startup exit timeout') })])
    assert.equal(exited.code, 0, server.output().stderr)
    assert.ok(exited.elapsed >= 250 && exited.elapsed < 1200, `unexpected startup lifetime ${exited.elapsed}`)
    noResidual(server, dataDir)
    metrics.exitWithoutSseMs = exited.elapsed
  }

  // 3. Grace expires while a fake extraction is running; exit waits for merge receipt persistence.
  {
    const dataDir = path.join(root, 'job-data')
    const fake = path.join(root, 'fake-extract')
    for (const name of ['service', 'library']) fs.mkdirSync(path.join(fake, name), { recursive: true })
    const entry = path.join(fake, 'fake.py'); fs.writeFileSync(entry, '# offline fake\n')
    const cfg = path.join(fake, 'config.json'); fs.writeFileSync(cfg, '{}')
    const extractSync = {
      enabled: true, python: process.execPath, entry, dataRoot: path.join(fake, 'service'), config: cfg,
      project: 'project-dsh', libraryRoot: path.join(fake, 'library'), timeoutPreviewMs: 5000, timeoutRunMs: 10000,
    }
    const server = await spawnHarness({
      start: { dataDir, projectRoots: [{ projectId: 'project-dsh', root: root }], extractSync, heartbeatMs: 40, graceMs: 150, startupMs: 1800 },
      fakeJobDelayMs: 900,
    })
    children.push(server.child)
    const session = await exchange(server)
    const stream = await openSse(server.ready.port, session)
    await stream.waitFor(': connected')
    const started = await raw(server.ready.port, {
      method: 'POST', pathname: '/api/dsh-hanlin/extract-sync/run',
      headers: { Host: session.host, Cookie: session.cookie, Origin: session.origin },
      body: { planId: 'plan-' + 'b'.repeat(32), confirm: true },
    })
    assert.equal(started.status, 202, JSON.stringify(started.json))
    assert.equal(started.json.job.status, 'running')
    const jobStartedAt = Date.now()
    stream.close()
    await delay(360)
    assert.equal(server.child.exitCode, null, 'backend must remain alive while extraction is running past grace')
    const exited = await Promise.race([server.exitPromise, delay(2500).then(() => { throw new Error('deferred exit timeout') })])
    assert.equal(exited.code, 0, server.output().stderr)
    const waited = exited.at - jobStartedAt
    assert.ok(waited >= 820, `exited before fake extraction/receipt completed: ${waited}ms`)
    const receiptDir = path.join(dataDir, 'extract-sync-receipts')
    const receipts = fs.existsSync(receiptDir) ? fs.readdirSync(receiptDir).filter((name) => name.endsWith('.json')) : []
    assert.equal(receipts.length, 1, 'completion receipt must be persisted before exit')
    const receipt = JSON.parse(fs.readFileSync(path.join(receiptDir, receipts[0]), 'utf8'))
    assert.equal(receipt.status, 'completed')
    assert.deepEqual(receipt.merge, { inserted: 1, duplicates: 0, held: 0, details: [] })
    assert.equal(fs.readdirSync(receiptDir).some((name) => name.endsWith('.tmp')), false)
    noResidual(server, dataDir)
    metrics.exitAfterJobStartMs = waited
  }
  console.log(JSON.stringify({
    test: 'stage1-standalone-lifecycle', status: 'PASS',
    sseConnectedAndHeartbeat: true, reconnectCancelledGrace: true,
    finalDisconnectExitMs: metrics.exitAfterDisconnectMs,
    noSseStartupExitMs: metrics.exitWithoutSseMs,
    extractDeferredExitMs: metrics.exitAfterJobStartMs,
    receiptPersistedBeforeExit: true, residualNodeProcesses: 0, residualMemoryLocks: 0,
  }, null, 2))
} finally {
  for (const child of children) { try { if (child.exitCode === null) child.kill() } catch {} }
  fs.rmSync(root, { recursive: true, force: true })
}
