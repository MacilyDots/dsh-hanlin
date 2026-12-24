import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const harnessPath = path.join(here, 'helpers', 'ui-harness.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-stage1-real-extract-'))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const waitFor = async (check, label, timeoutMs = 6000) => {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (check()) return
    await delay(15)
  }
  throw new Error('timeout: ' + label)
}
const raw = (port, { method = 'GET', pathname = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
  const req = http.request({
    host: '127.0.0.1', port, method, path: pathname,
    headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}), ...headers },
  }, (res) => {
    const chunks = []
    res.on('data', (chunk) => chunks.push(chunk))
    res.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      let json = null
      try { json = JSON.parse(text) } catch {}
      resolve({ status: res.statusCode, headers: res.headers, json })
    })
  })
  req.on('error', reject)
  if (payload) req.write(payload)
  req.end()
})
let child
try {
  const fake = path.join(root, 'fake')
  const serviceDir = path.join(fake, 'service')
  const libraryDir = path.join(fake, 'library')
  fs.mkdirSync(serviceDir, { recursive: true })
  fs.mkdirSync(libraryDir, { recursive: true })
  const configFile = path.join(fake, 'config.json'); fs.writeFileSync(configFile, '{}')
  const fakeEntry = path.join(fake, 'fake_extract.py')
  fs.writeFileSync(fakeEntry, [
    'import json, sys, time',
    'from pathlib import Path',
    'args = sys.argv[1:]',
    'def opt(name): return args[args.index(name) + 1]',
    'root = Path(opt("--data-root"))',
    'stage = Path(opt("--library-root"))',
    '(root / "child-ready").write_text(str(__import__("os").getpid()))',
    'gate = root / "child-gate"',
    'deadline = time.time() + 15',
    'while not gate.exists() and time.time() < deadline: time.sleep(0.02)',
    'if not gate.exists(): sys.exit(4)',
    'stderr_line = dict(event="window_progress", completed=1, total=1, window_id="offline-1", status="processed")',
    'sys.stderr.write(json.dumps(stderr_line) + chr(10)); sys.stderr.flush()',
    '(stage / "hanlin-data").mkdir(parents=True, exist_ok=True)',
    'entry = dict(layer="M2", kind="Claim", title="独立台离线子进程候选", content=json.dumps(dict(summary="独立台离线子进程候选"), ensure_ascii=False), projectId="project-dsh", source=dict(kind="session_ref", sessionId="22222222-2222-4222-8222-222222222222", seq=1))',
    '(stage / "hanlin-data" / "memory.json").write_text(json.dumps(dict(entries=[entry]), ensure_ascii=False), encoding="utf-8")',
    'receipt = dict(status="completed", run_id="standalone-offline-fake", plan_id=opt("--plan"), summary=dict(pending_inserted=99, duplicate_at_write=0, gate_blocked=0, processed=1), actual_cost_usd=0.0, windows=[])',
    'sys.stdout.write(json.dumps(receipt) + chr(10)); sys.stdout.flush()',
  ].join('\n') + '\n')
  const dataDir = path.join(root, 'data')
  const start = {
    dataDir, projectRoots: [{ projectId: 'project-dsh', root }],
    extractSync: {
      enabled: true, python: process.env.HANLIN_TEST_PYTHON || 'python', entry: fakeEntry,
      dataRoot: serviceDir, config: configFile, project: 'project-dsh', libraryRoot: libraryDir,
      timeoutPreviewMs: 5000, timeoutRunMs: 15000,
    },
    heartbeatMs: 40, graceMs: 150, startupMs: 2500,
  }
  const startup = await new Promise((resolve, reject) => {
    child = fork(harnessPath, [JSON.stringify({ start })], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    let out = ''; let err = ''
    child.stderr.on('data', (chunk) => { err += chunk })
    child.stdout.on('data', (chunk) => {
      out += chunk
      const match = /^READY (.+)$/m.exec(out)
      if (match) resolve({ ...JSON.parse(match[1]), stderr: () => err })
    })
    child.on('exit', (code) => { if (!/^READY /m.test(out)) reject(new Error(`harness exited ${code}: ${err}`)) })
  })
  const exitPromise = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal, at: Date.now() })))
  const u = new URL(startup.url)
  const cookieRes = await raw(startup.port, {
    pathname: `/?token=${encodeURIComponent(u.searchParams.get('token'))}`,
    headers: { Host: `127.0.0.1:${startup.port}` },
  })
  const session = {
    host: `127.0.0.1:${startup.port}`, origin: startup.origin,
    cookie: cookieRes.headers['set-cookie'][0].split(';')[0],
  }
  const sse = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: startup.port, path: '/api/events', headers: { Host: session.host, Cookie: session.cookie } }, (res) => {
      res.once('data', () => resolve({ res, req }))
    })
    req.on('error', (error) => { if (error?.code !== 'ECONNRESET') reject(error) })
  })
  const started = await raw(startup.port, {
    method: 'POST', pathname: '/api/dsh-hanlin/extract-sync/run',
    headers: { Host: session.host, Cookie: session.cookie, Origin: session.origin },
    body: { planId: 'plan-' + 'c'.repeat(32), confirm: true },
  })
  assert.equal(started.status, 202, JSON.stringify(started.json))
  let childStatus = null
  for (let i = 0; i < 200 && !fs.existsSync(path.join(serviceDir, 'child-ready')); i += 1) {
    await delay(20)
    if (i % 10 === 0) childStatus = await raw(startup.port, { pathname: '/api/dsh-hanlin/extract-sync/status', headers: { Host: session.host, Cookie: session.cookie } })
  }
  assert.equal(fs.existsSync(path.join(serviceDir, 'child-ready')), true, JSON.stringify({ status: childStatus?.json, backend: startup.stderr() }))
  const pythonPid = Number(fs.readFileSync(path.join(serviceDir, 'child-ready'), 'utf8'))
  assert.ok(pythonPid > 0)
  sse.res.destroy(); sse.req.destroy()
  const closeAt = Date.now()
  await delay(360)
  assert.equal(child.exitCode, null, 'Node backend must stay alive while actual Python child is running past SSE grace')
  try { process.kill(pythonPid, 0); assert.ok(true, 'fake child still alive while gated') } catch { assert.fail('fake child exited before gate') }
  assert.equal(fs.existsSync(path.join(dataDir, 'memory.json')), false, 'merge must not happen before child completion')
  fs.writeFileSync(path.join(serviceDir, 'child-gate'), 'go')
  const exited = await Promise.race([exitPromise, delay(5000).then(() => { throw new Error('deferred subprocess exit timeout') })])
  assert.equal(exited.code, 0, startup.stderr())
  assert.ok(exited.at - closeAt >= 340)
  const live = JSON.parse(fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8'))
  assert.equal(live.entries.length, 1)
  assert.equal(live.entries[0].title, '独立台离线子进程候选')
  assert.equal(live.entries[0].status, 'candidate')
  assert.equal(live.entries[0].approval, 'Pending')
  assert.equal(live.entries[0].verification, 'Unverified')
  const receiptDir = path.join(dataDir, 'extract-sync-receipts')
  const receipts = fs.readdirSync(receiptDir).filter((name) => name.endsWith('.json'))
  assert.equal(receipts.length, 1)
  const receipt = JSON.parse(fs.readFileSync(path.join(receiptDir, receipts[0]), 'utf8'))
  assert.equal(receipt.status, 'completed')
  assert.equal(receipt.merge.inserted, 1)
  assert.equal(fs.existsSync(path.join(dataDir, 'memory.json.lock')), false)
  assert.equal(fs.readdirSync(dataDir).some((name) => name.endsWith('.tmp')), false)
  console.log(JSON.stringify({
    test: 'stage1-standalone-real-extract-subprocess', status: 'PASS',
    fakeSubprocessPid: pythonPid, modelCalls: 0, networkCalls: 0,
    backendStayedAlivePastGrace: true, mergedPendingBeforeExit: true,
    receiptPersistedBeforeExit: true, residualNodeProcesses: 0, residualMemoryLocks: 0,
  }, null, 2))
} finally {
  try { if (child?.exitCode === null) child.kill() } catch {}
  fs.rmSync(root, { recursive: true, force: true })
}
