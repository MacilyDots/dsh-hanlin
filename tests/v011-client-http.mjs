import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const source = fs.readFileSync(path.resolve('client.js'), 'utf8')
let loaded
const sandbox = {
  window: { __ModuleLoader__: { load(mod) { loaded = mod } } },
  document: { head: { appendChild() {} }, createElement() { return {} }, getElementById() { return null } },
  console,
  setTimeout,
  clearTimeout,
}
vm.runInNewContext(source, sandbox, { filename: 'client.js' })
assert.ok(loaded, 'client module loader called')
const plugin = loaded.factory(() => ({ createElement() {}, useState() {}, useEffect() {}, useCallback() {}, useRef() {}, useLayoutEffect() {} }))
assert.equal(plugin.uiNoticeFor(403, {}).kind, 'forbidden')
assert.match(plugin.uiNoticeFor(403, {}).title, /权限拒绝/)
assert.equal(plugin.uiNoticeFor(404, {}).kind, 'unavailable')
assert.match(plugin.uiNoticeFor(404, {}).detail, /不是权限拒绝/)
assert.equal(plugin.uiNoticeFor(null, { uiEnabled: false }).kind, 'disabled')
assert.match(plugin.uiNoticeFor(null, { uiEnabled: false }).detail, /uiEnabled: false/)
assert.equal(plugin.uiNoticeFor(null, { uiEnabled: true }).kind, 'enabled')
console.log(JSON.stringify({ test: 'v0.1.1-client-http', status: 'PASS', cases: ['403', '404', 'disabled', 'enabled'] }, null, 2))
