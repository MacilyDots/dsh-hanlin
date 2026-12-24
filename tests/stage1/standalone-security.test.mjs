import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { startStandaloneUi, STANDALONE_DEFAULTS } from '../../tools/hanlin-ui.mjs'
import { SHARED_REVIEW_ROUTES } from '../../core/http-routes.mjs'

const candidateRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const raw = (port, { method = 'GET', pathname = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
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
      resolve({ status: res.statusCode, headers: res.headers, buffer, text: buffer.toString('utf8'), json })
    })
  })
  req.on('error', reject)
  if (payload) req.write(payload)
  req.end()
})
const exchange = async (controller) => {
  const u = new URL(controller.url)
  const token = u.searchParams.get('token')
  const host = `127.0.0.1:${controller.port}`
  const response = await raw(controller.port, { pathname: `/?token=${encodeURIComponent(token)}`, headers: { Host: host } })
  assert.equal(response.status, 200)
  const setCookie = response.headers['set-cookie']?.[0] ?? ''
  assert.match(setCookie, /^hanlin_ui_session=[A-Za-z0-9_-]+;/)
  assert.match(setCookie, /HttpOnly/i)
  assert.match(setCookie, /SameSite=Strict/i)
  assert.equal(response.text.includes(token), false, 'HTML must not echo the startup token')
  return { token, host, origin: `http://${host}`, cookie: setCookie.split(';')[0] }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-stage1-security-'))
let controller
let autoController
try {
  assert.deepEqual(STANDALONE_DEFAULTS, { heartbeatMs: 15_000, graceMs: 25_000, startupMs: 30_000, maxBodyBytes: 4 * 1024 * 1024 })
  controller = await startStandaloneUi({
    dataDir: path.join(root, 'data'), projects: ['project-dsh'], launchBrowser: false,
    heartbeatMs: 60_000, graceMs: 60_000, startupMs: 60_000,
  })
  assert.equal(controller.origin, `http://127.0.0.1:${controller.port}`)
  assert.equal(controller.routes.length, 21)
  assert.deepEqual(controller.routes.map((route) => route.path.replace('/api/dsh-hanlin', '')).sort(), [...SHARED_REVIEW_ROUTES].sort())
  const before = await exchangeCandidateInvalidToken()
  async function exchangeCandidateInvalidToken() {
    const u = new URL(controller.url)
    const bad = await raw(controller.port, { pathname: '/?token=invalid', headers: { Host: `127.0.0.1:${controller.port}` } })
    assert.equal(bad.status, 401)
    return u
  }
  await raw(controller.port, { pathname: `/?token=${before.searchParams.get('token')}`, headers: { Host: `evil.example:${controller.port}` } })
    .then((r) => assert.equal(r.status, 403))
  const session = await exchange(controller)
  const replay = await raw(controller.port, {
    pathname: `/?token=${encodeURIComponent(session.token)}`, headers: { Host: session.host, Cookie: session.cookie },
  })
  assert.equal(replay.status, 401, 'one-time token stays consumed even with a valid session cookie')
  const auth = { Host: session.host, Cookie: session.cookie }
  assert.equal((await raw(controller.port, { pathname: '/', headers: { Host: session.host } })).status, 401)
  const shell = await raw(controller.port, { pathname: '/', headers: auth })
  assert.equal(shell.status, 200)
  assert.equal(shell.headers['x-frame-options'], 'DENY')
  assert.match(shell.headers['content-security-policy'], /script-src 'self'/)
  assert.ok(shell.text.indexOf('/static/react.production.min.js') < shell.text.indexOf('/static/react-dom.production.min.js'))
  assert.ok(shell.text.indexOf('/static/shim.js') < shell.text.indexOf('/static/client.js'))
  const shim = fs.readFileSync(path.join(candidateRoot, 'assets', 'standalone', 'shim.js'), 'utf8')
  assert.match(shim, /history\.replaceState/)
  assert.match(shim, /new window\.EventSource\('\/api\/events'/)
  assert.match(shim, /beforeunload/)
  assert.match(shim, /extractRunning/)
  assert.match(shim, /ReactDOM\.createRoot/)
  const originalClient = fs.readFileSync(path.join(candidateRoot, 'client.js'))
  const servedClient = await raw(controller.port, { pathname: '/static/client.js', headers: auth })
  assert.equal(servedClient.status, 200)
  assert.equal(crypto.createHash('sha256').update(servedClient.buffer).digest('hex'), crypto.createHash('sha256').update(originalClient).digest('hex'))
  assert.equal(fs.existsSync(path.join(candidateRoot, 'assets', 'standalone', 'client.js')), false, 'no duplicate client.js')
  assert.equal((await raw(controller.port, { pathname: '/static/../package.json', headers: auth })).status, 404)
  assert.equal((await raw(controller.port, { pathname: '/static/THIRD-PARTY-NOTICES.md', headers: auth })).status, 404)
  assert.equal((await raw(controller.port, { pathname: '/api/events', headers: { Host: 'localhost:' + controller.port, Cookie: session.cookie } })).status, 403)

  const status = await raw(controller.port, { pathname: '/api/dsh-hanlin/status', headers: auth })
  assert.equal(status.status, 200)
  assert.equal(status.json.ok, true)
  assert.equal(status.json.epoch, 0)
  for (const route of ['/amc-status', '/vpe-status']) {
    const response = await raw(controller.port, { pathname: '/api/dsh-hanlin' + route, headers: auth })
    assert.equal(response.status, 409)
    assert.deepEqual(response.json, { ok: false, code: 'STANDALONE_HOST_ONLY' })
  }
  for (const route of ['/pause', '/resume']) {
    const response = await raw(controller.port, {
      method: 'POST', pathname: '/api/dsh-hanlin' + route, headers: { ...auth, Origin: session.origin }, body: { confirm: true },
    })
    assert.equal(response.status, 409)
    assert.deepEqual(response.json, { ok: false, code: 'STANDALONE_HOST_ONLY' })
  }
  const checkup = await raw(controller.port, { pathname: '/api/dsh-hanlin/checkup', headers: auth })
  assert.equal(checkup.status, 200)
  assert.equal(checkup.json.ok, true)
  const extractIdle = await raw(controller.port, { pathname: '/api/dsh-hanlin/extract-sync/status', headers: auth })
  assert.deepEqual(extractIdle.json, { ok: true, job: { status: 'idle' } })

  const postRoutes = controller.routes.filter((route) => route.methods.includes('POST'))
  assert.ok(postRoutes.length >= 8)
  for (const route of postRoutes) {
    for (const Origin of [undefined, 'null', 'http://localhost:' + controller.port, 'http://127.0.0.1:' + (controller.port + 1)]) {
      const headers = { ...auth, ...(Origin === undefined ? {} : { Origin }) }
      const response = await raw(controller.port, { method: 'POST', pathname: route.path, headers, body: {} })
      assert.equal(response.status, 403, `${route.path} origin=${Origin}`)
      assert.equal(response.json.code, 'INVALID_ORIGIN')
    }
  }
  assert.equal(controller.store.all().length, 0)
  const created = await raw(controller.port, {
    method: 'POST', pathname: '/api/dsh-hanlin/entry',
    headers: { ...auth, Origin: session.origin },
    body: { confirm: true, projectId: 'project-dsh', layer: 'M2', kind: 'Fact', title: '独立台写入', content: 'standalone-security-entry' },
  })
  assert.equal(created.status, 200)
  assert.equal(created.json.ok, true)
  assert.equal(controller.store.all().length, 1)
  assert.equal(controller.store.all()[0].approvedBy, 'user')
  const wrongHost = await raw(controller.port, { pathname: '/api/dsh-hanlin/status', headers: { Host: 'evil.example', Cookie: session.cookie } })
  assert.equal(wrongHost.status, 403)
  assert.equal(wrongHost.json.code, 'INVALID_HOST')

  // Startup, /status and /list each absorb queued proposals into Pending only.
  const queueDir = path.join(root, 'queue')
  fs.mkdirSync(queueDir, { recursive: true })
  const seedProposal = (i) => {
    const id = `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`
    fs.writeFileSync(path.join(queueDir, `prop-${id}.json`), JSON.stringify({
      schema_version: 1, proposal_id: `prop-${id}`, status: 'queued', agent_name: 'codex',
      project_id: 'project-dsh', layer: 'M2', kind: 'Fact', title: `吸收提案 ${i}`,
      content: `standalone-auto-ingest-${i}`,
      source: { kind: 'manual', projectId: 'project-dsh', ref: `external-agent/codex/${i}` },
    }))
  }
  seedProposal(1)
  autoController = await startStandaloneUi({
    dataDir: path.join(root, 'auto-data'), projects: ['project-dsh'], proposalQueueDir: queueDir,
    launchBrowser: false, heartbeatMs: 60_000, graceMs: 60_000, startupMs: 60_000,
  })
  assert.equal(autoController.store.all().length, 1, 'startup must absorb queued proposal')
  const autoSession = await exchange(autoController)
  seedProposal(2)
  const autoStatus = await raw(autoController.port, {
    pathname: '/api/dsh-hanlin/status', headers: { Host: autoSession.host, Cookie: autoSession.cookie },
  })
  assert.equal(autoStatus.status, 200)
  assert.equal(autoController.store.all().length, 2, '/status must absorb queued proposal')
  seedProposal(3)
  const autoList = await raw(autoController.port, {
    pathname: '/api/dsh-hanlin/list', headers: { Host: autoSession.host, Cookie: autoSession.cookie },
  })
  assert.equal(autoList.status, 200)
  const autoRows = autoController.store.all()
  assert.equal(autoRows.length, 3, '/list must absorb queued proposal')
  assert.equal(autoRows.every((row) => row.status === 'candidate' && row.approval === 'Pending' && row.verification === 'Unverified' && row.approvedBy === null), true)
  console.log(JSON.stringify({
    test: 'stage1-standalone-security', status: 'PASS', tokenReplayRejected: true,
    hostRejected: true, originRejectedForEveryPost: postRoutes.length, cookieHttpOnlySameSiteStrict: true,
    sharedRouteContract: 21, staticClientReused: true, diagnosticsDegraded: true,
    proposalAutoIngest: { startup: 1, status: 1, list: 1, pendingOnly: true },
  }, null, 2))
} finally {
  try { await controller?.close() } catch {}
  try { await autoController?.close() } catch {}
  fs.rmSync(root, { recursive: true, force: true })
}
