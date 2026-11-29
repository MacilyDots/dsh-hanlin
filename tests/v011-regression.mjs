// v0.1.1 regression: profile defaults, UI gate, persistence, CLI lock behavior.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const cordisPath = process.env.DSH_CORDIS_PATH
if (!cordisPath) throw new Error('set DSH_CORDIS_PATH to @deepseek-ai/cordis/lib/index.js')
const { Context } = await import(pathToFileURL(cordisPath).href)
const plugin = await import(pathToFileURL(path.resolve('index.mjs')).href)
const { openMemoryStore, userGate } = await import(pathToFileURL(path.resolve('core/index.mjs')).href)
const { acquireWriterLock } = await import(pathToFileURL(path.resolve('core/file-lock.mjs')).href)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-v011-'))
const prevProfile = process.env.DSH_PROFILE_DIR
const routes = new Map()
const makeCtx = (profileDir) => {
  const ctx = new Context()
  if (profileDir) ctx.provide('profileContext', { dir: profileDir })
  ctx.provide('tools', { register() { return () => {} } })
  ctx.provide('connection', { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } })
  return ctx
}
const apply = async (config, profileDir) => {
  const ctx = makeCtx(profileDir)
  const fiber = await ctx.plugin(plugin, config)
  return { ctx, fiber, service: ctx.get('hanlin') }
}
const trusted = (cwd) => ({ actor: 'user', confirmed: true, sessionId: 'v011-session', cwd })

// 0. Official host profileContext.dir is the primary source when env is absent.
const profileC = path.join(tmp, 'profile-context')
fs.mkdirSync(profileC, { recursive: true })
delete process.env.DSH_PROFILE_DIR
const fromContext = await apply({ projectRoots: [] }, profileC)
assert.ok(fs.existsSync(path.join(profileC, 'hanlin-data')), 'profileContext.dir default data dir')
await fromContext.fiber.dispose()

// 1. First install with no explicit dataDir uses the profile directory.
const profileA = path.join(tmp, 'profile-a')
const profileB = path.join(tmp, 'profile-b')
fs.mkdirSync(profileA, { recursive: true })
fs.mkdirSync(profileB, { recursive: true })
process.env.DSH_PROFILE_DIR = profileA
routes.clear()
const a = await apply({ projectRoots: [] })
assert.equal(a.service.status().uiEnabled, true)
assert.ok(fs.existsSync(path.join(profileA, 'hanlin-data'))), 'profile A data dir should exist'
assert.ok(routes.has('/api/dsh-hanlin/status'), 'UI routes should exist when enabled')
const aRoutes = new Map(routes)

// 2. Two profiles keep separate stores.
process.env.DSH_PROFILE_DIR = profileB
const b = await apply({ projectRoots: [] })
assert.ok(fs.existsSync(path.join(profileB, 'hanlin-data'))), 'profile B data dir should exist'
const sub = a.service.submitCandidate(trusted(tmp), { content: 'profile A only' })
assert.equal(sub.ok, true)
a.service.verify(trusted(tmp), sub.entry.id)
assert.equal(a.service.list(trusted(tmp)).entries.length, 1)

// Management routes remain trusted-write only: confirm is required.
const call = async (pathname, body) => {
  const route = aRoutes.get('/api/dsh-hanlin' + pathname)
  assert.ok(route, 'missing route ' + pathname)
  const res = await route.fetch(new Request('http://local/api/dsh-hanlin' + pathname, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
  }))
  return { status: res.status, body: await res.json() }
}
const unconfirmed = await call('/verify-batch', { items: [] })
assert.equal(unconfirmed.status, 400)
assert.equal(unconfirmed.body.code, 'CONFIRMATION_REQUIRED')
const candidate2 = a.service.submitCandidate(trusted(tmp), { content: 'route batch candidate' })
const batch = await call('/verify-batch', { items: [candidate2.entry.id], confirm: true })
assert.equal(batch.body.ok, true)
assert.equal(batch.body.succeeded, 1)
const lockRes = await call('/lock', { id: candidate2.entry.id, locked: true, confirm: true })
assert.equal(lockRes.body.ok, true)
const archiveLocked = await call('/archive', { id: candidate2.entry.id, confirm: true })
assert.equal(archiveLocked.status, 409)
assert.equal(archiveLocked.body.code, 'LOCKED')
assert.equal(b.service.list(trusted(tmp)).entries.length, 0)
await a.fiber.dispose()
await b.fiber.dispose()

// 3. Explicit existing dataDir is reused; no migration into profile default.
const explicit = path.join(tmp, 'explicit-data')
fs.mkdirSync(explicit, { recursive: true })
process.env.DSH_PROFILE_DIR = profileA
const c = await apply({ dataDir: explicit, projectRoots: [] })
const sub2 = c.service.submitCandidate(trusted(tmp), { content: 'explicit data survives' })
assert.equal(sub2.ok, true)
c.service.verify(trusted(tmp), sub2.entry.id)
await c.fiber.dispose()
const c2 = await apply({ dataDir: explicit, projectRoots: [] })
assert.equal(c2.service.list(trusted(tmp)).entries.filter((e) => e.content === 'explicit data survives').length, 1)
assert.equal(c2.service.search(trusted(tmp), { q: 'survives' }).entries.length, 1)
assert.equal(fs.existsSync(path.join(profileA, 'hanlin-data', 'memory.json')), true)
assert.equal(fs.existsSync(path.join(explicit, 'memory.json')), true)
await c2.fiber.dispose()

// 4. uiEnabled false removes management routes but keeps core tools.
routes.clear()
const off = await apply({ dataDir: explicit, uiEnabled: false })
assert.equal(off.service.status().uiEnabled, false)
assert.equal(routes.size, 0, 'disabled UI must not expose management routes')
assert.equal(typeof off.service.search, 'function')
await off.fiber.dispose()

// 5. Missing dataDir and missing profile context fail closed.
delete process.env.DSH_PROFILE_DIR
await assert.rejects(() => apply({}), /DSH_PROFILE_DIR|未配置 dataDir/)

// 5b. A file at the dataDir path fails with an explicit diagnostic.
const conflict = path.join(tmp, 'not-a-dir')
fs.writeFileSync(conflict, 'x')
await assert.rejects(() => apply({ dataDir: conflict }), /无法创建数据目录|不是文件夹/)

// 6. CLI refuses to fall back to cwd.
const cli = path.resolve('tools/manage.mjs')
const cwd = path.join(tmp, 'cli-cwd')
fs.mkdirSync(cwd, { recursive: true })
const noDir = spawnSync(process.execPath, [cli, 'status'], { cwd, encoding: 'utf8' })
assert.equal(noDir.status, 2)
assert.match(noDir.stdout, /缺少 --data-dir/)
assert.equal(fs.existsSync(path.join(cwd, 'hanlin-data')), false)
assert.equal(fs.existsSync(path.join(cwd, 'hanlin-data', 'memory.json')), false)
const missing = path.join(tmp, 'missing-cli')
const readOnlyMissing = spawnSync(process.execPath, [cli, 'status', '--data-dir', missing], { cwd, encoding: 'utf8' })
assert.equal(readOnlyMissing.status, 1)
assert.match(readOnlyMissing.stdout, /数据目录不存在/)
assert.equal(fs.existsSync(missing), false)
const inline = spawnSync(process.execPath, [cli, 'status', '--data-dir=' + explicit], { cwd, encoding: 'utf8' })
assert.equal(inline.status, 0)
assert.match(inline.stdout, /\"ok\": true/)

// 7. A live writer lock becomes a friendly LOCK_HELD hint, not a raw failure.
const lockedDir = path.join(tmp, 'locked-data')
fs.mkdirSync(lockedDir, { recursive: true })
const gate = userGate({ source: 'v011-test', confirmed: true })
const seed = openMemoryStore({ file: path.join(lockedDir, 'memory.json'), gate })
const seeded = seed.add({ layer: 'M2', kind: 'Fact', content: 'lock target' }, { gate })
seed.close()
const lock = acquireWriterLock({ file: path.join(lockedDir, 'memory.json') })
const locked = spawnSync(process.execPath, [cli, 'verify', '--data-dir', lockedDir, '--id', seeded.entry.id, '--confirm'], { cwd, encoding: 'utf8' })
lock.release()
assert.match(locked.stdout, /LOCK_HELD/)
assert.match(locked.stdout, /翰林/)
assert.match(locked.stdout, /完全退出 DSH/)

// 8. Client contract: disabled UI message and no automatic management calls.
const client = fs.readFileSync('client.js', 'utf8')
assert.match(client, /uiEnabled/)
assert.match(client, /管理界面已关闭|管理界面暂不可用/)
assert.match(client, /核心记忆工具不受影响/)

process.env.DSH_PROFILE_DIR = prevProfile
console.log(JSON.stringify({
  test: 'v0.1.1-regression',
  status: 'PASS',
  profileIsolation: true,
  explicitDataDir: true,
  uiGate: true,
  missingProfileFailsClosed: true,
  cliNoCwdFallback: true,
  cliLockHint: true,
  clientDisabledState: true,
}, null, 2))
