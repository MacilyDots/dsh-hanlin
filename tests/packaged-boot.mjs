// 打包产物启动验证：从 node_modules 里已安装的包加载插件，确认 files 清单没漏文件。
// 用法：node tests/packaged-boot.mjs <已安装的 dsh-hanlin 目录>
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const installDir = process.argv[2]
if (!installDir) throw new Error('usage: node tests/packaged-boot.mjs <installed dsh-hanlin dir>')
const manifest = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8'))
assert.equal(manifest.name, 'dsh-hanlin')

const plugin = await import(pathToFileURL(path.join(installDir, 'index.mjs')).href)
const bridgeModule = await import(pathToFileURL(path.join(installDir, 'core', 'bridge.mjs')).href)
assert.equal(typeof bridgeModule.createBridge, 'function', '打包产物应导出 createBridge')

const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-pack-')), 'data')
const cwd = path.dirname(dataDir)
const tools = new Map()
const routes = new Map()
const services = new Map()
const effects = []
const ctx = {
  provide: (n, i) => services.set(n, i),
  get: (n) => services.get(n),
  tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  effect: (fn) => { effects.push(fn) },
  inject: (_deps, cb) => cb({ connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } } }),
  connection: { fetch: { register: (r) => { routes.set(r.path, r); return () => routes.delete(r.path) } } },
}
try {
  const service = plugin.apply(ctx, { dataDir, projectRoots: [{ root: cwd, projectId: 'project-alpha' }] })
  assert.equal(service.status().ok, true, '插件应从打包产物正常启动')
  assert.deepEqual([...tools.keys()].sort(), ['hanlin_memory_checkup', 'hanlin_memory_search', 'hanlin_memory_submit'])
  assert.ok(routes.has('/api/dsh-hanlin/status'))
  assert.ok(routes.has('/api/dsh-hanlin/checkup'))
  assert.ok(routes.has('/api/dsh-hanlin/reject'))
  assert.ok(routes.has('/api/dsh-hanlin/restore'))
  assert.equal(typeof services.get('hanlinBridge')?.getCapabilities, 'function', '应注册 bridge 服务')

  const exec = { agent: { session: { id: 'pack-session', header: { cwd } } } }
  const submitted = JSON.parse(await tools.get('hanlin_memory_submit').execute({ content: '打包产物冒烟：候选必须经人审。', layer: 'M2', kind: 'Fact' }, exec))
  assert.equal(submitted.ok, true)
  assert.equal(submitted.status, 'candidate')
  const trusted = { actor: 'user', confirmed: true, sessionId: 'pack-session', cwd }
  assert.equal(service.verify(trusted, submitted.id).ok, true)
  const found = JSON.parse(await tools.get('hanlin_memory_search').execute({ q: '打包产物冒烟' }, exec))
  assert.equal(found.count, 1)
  const health = JSON.parse(await tools.get('hanlin_memory_checkup').execute({}, exec))
  assert.equal(health.ok, true)

  console.log(JSON.stringify({
    test: 'packaged-boot', status: 'PASS',
    package: `${manifest.name}@${manifest.version}`,
    tools: [...tools.keys()].length, routes: [...routes.keys()].length,
    bridgeService: true, candidateGate: true, checkup: true,
  }, null, 2))
} finally {
  for (const fn of effects.reverse()) { try { const d = fn(); if (typeof d === 'function') d() } catch {} }
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true })
}
