// Real-time acceptance for the production defaults (30s startup, 25s SSE grace).
// Kept outside the fast *.test.mjs runner; run explicitly before a release.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const harness = path.join(here, 'helpers', 'ui-harness.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-stage1-default-timers-'))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const raw = (port, pathname, headers) => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port, path: pathname, headers }, (res) => {
    const chunks = []; res.on('data', (chunk) => chunks.push(chunk))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
  })
  req.on('error', reject)
})
const spawn = (dataDir) => new Promise((resolve, reject) => {
  const child = fork(harness, [JSON.stringify({ start: { dataDir } })], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  let out = ''; let err = ''
  child.stderr.on('data', (chunk) => { err += chunk })
  child.stdout.on('data', (chunk) => {
    out += chunk
    const m = /^READY (.+)$/m.exec(out)
    if (m) resolve({ child, ready: { ...JSON.parse(m[1]), at: Date.now() }, exit: new Promise((done) => child.on('exit', (code) => done({ code, at: Date.now(), stderr: err }))) })
  })
  child.on('exit', (code) => { if (!/^READY /m.test(out)) reject(new Error(`early exit ${code}: ${err}`)) })
})
const children = []
try {
  const startupDir = path.join(root, 'startup')
  const a = await spawn(startupDir)
  children.push(a.child)
  const aExit = await a.exit
  assert.equal(aExit.code, 0, aExit.stderr)
  const startupMs = aExit.at - a.ready.at
  assert.ok(startupMs >= 28_500 && startupMs <= 34_000, `default startup lifetime out of range: ${startupMs}`)
  assert.equal(fs.existsSync(path.join(startupDir, 'memory.json.lock')), false)

  const graceDir = path.join(root, 'grace')
  const b = await spawn(graceDir)
  children.push(b.child)
  const token = new URL(b.ready.url).searchParams.get('token')
  const host = `127.0.0.1:${b.ready.port}`
  const auth = await raw(b.ready.port, `/?token=${encodeURIComponent(token)}`, { Host: host })
  assert.equal(auth.status, 200)
  const cookie = auth.headers['set-cookie'][0].split(';')[0]
  await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: b.ready.port, path: '/api/events', headers: { Host: host, Cookie: cookie } }, (res) => {
      res.once('data', () => { res.destroy(); req.destroy(); resolve() })
    })
    req.on('error', (error) => { if (error?.code !== 'ECONNRESET') reject(error) })
  })
  const disconnectedAt = Date.now()
  const bExit = await b.exit
  assert.equal(bExit.code, 0, bExit.stderr)
  const graceMs = bExit.at - disconnectedAt
  assert.ok(graceMs >= 23_000 && graceMs <= 29_000, `default grace lifetime out of range: ${graceMs}`)
  assert.equal(fs.existsSync(path.join(graceDir, 'memory.json.lock')), false)
  console.log(JSON.stringify({
    test: 'stage1-production-default-timers', status: 'PASS',
    startupNoSseMs: startupMs, configuredStartupMs: 30_000,
    sseFinalDisconnectExitMs: graceMs, configuredGraceMs: 25_000,
    residualNodeProcesses: 0, residualMemoryLocks: 0,
  }, null, 2))
} finally {
  for (const child of children) { try { if (child.exitCode === null) child.kill() } catch {} }
  fs.rmSync(root, { recursive: true, force: true })
}
