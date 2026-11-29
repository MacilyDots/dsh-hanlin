// 渲染树 + 交互测试：提议恢复抽屉。不依赖真实浏览器，也不依赖任何第三方包。
// 用最小 React 运行时真实执行 client.js 的组件函数，断言元素树与副作用调用顺序。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

/* ---------- 最小 React 运行时 ---------- */
function createRuntime() {
  const hooks = []
  let cursor = 0
  let rendering = false
  let dirty = false
  let component = null
  let tree = null
  let pendingEffects = []
  let renders = 0

  const createElement = (type, props, ...children) => ({
    type,
    key: props?.key ?? null,
    props: props ?? {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
  })

  function renderNow() {
    let guard = 0
    do {
      dirty = false
      cursor = 0
      pendingEffects = []
      rendering = true
      try { tree = component() } finally { rendering = false }
      renders += 1
      // 依赖未变化的效果不重跑；依赖变化时先清理再执行。
      for (const effect of pendingEffects) {
        const slot = hooks[effect.slot]
        const prev = slot.deps
        const same = Array.isArray(prev) && Array.isArray(effect.deps)
          && prev.length === effect.deps.length && effect.deps.every((d, i) => Object.is(d, prev[i]))
        if (same) continue
        slot.deps = effect.deps
        if (typeof slot.cleanup === 'function') { try { slot.cleanup() } catch {} }
        const out = effect.fn()
        slot.cleanup = typeof out === 'function' ? out : null
      }
    } while (dirty && (guard += 1) < 200)
  }

  const schedule = () => {
    if (rendering) { dirty = true; return }
    renderNow()
  }

  const slotAt = (init) => {
    const i = cursor
    cursor += 1
    if (!hooks[i]) hooks[i] = { value: init, deps: undefined, cleanup: null }
    return hooks[i]
  }

  const React = {
    createElement,
    useState(initial) {
      const slot = slotAt(initial)
      const set = (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (Object.is(value, slot.value)) return
        slot.value = value
        schedule()
      }
      return [slot.value, set]
    },
    useRef(initial) {
      const slot = slotAt({ current: initial })
      return slot.value
    },
    useCallback(fn) { slotAt(undefined); return fn },
    useEffect(fn, deps) {
      const slot = slotAt(undefined)
      pendingEffects.push({ fn, deps, slot: hooks.indexOf(slot) })
    },
    useLayoutEffect(fn, deps) {
      const slot = slotAt(undefined)
      pendingEffects.push({ fn, deps, slot: hooks.indexOf(slot) })
    },
  }

  return {
    React,
    mount(Comp) {
      component = Comp
      hooks.length = 0
      renderNow()
      return { get tree() { return tree }, get renders() { return renders } }
    },
  }
}

/* ---------- 最小浏览器环境 ---------- */
function installEnv() {
  const styleNode = { setAttribute() {}, appendChild() {}, textContent: '' }
  globalThis.document = {
    head: { appendChild() {} },
    body: {},
    documentElement: {},
    getElementById: () => null,
    createElement: () => styleNode,
  }
  globalThis.getComputedStyle = () => ({ overflowY: 'visible' })
  const nativeCalls = []
  const boom = (name) => (...args) => { nativeCalls.push([name, args]); throw new Error(`native ${name} used`) }
  globalThis.prompt = boom('prompt')
  globalThis.confirm = boom('confirm')
  globalThis.alert = boom('alert')
  globalThis.window = { prompt: boom('window.prompt'), confirm: boom('window.confirm') }
  return { nativeCalls }
}

/* ---------- 假后端 ---------- */
function makeBackend(rows) {
  const log = []
  const state = { restoreOk: false, restoreStatus: 400, listCalls: 0 }
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method ?? 'GET'
    const body = options.body ? JSON.parse(options.body) : null
    log.push({ url: String(url), method, body })
    if (String(url).endsWith('/status')) return json({ ok: true, uiEnabled: true, projectRoots: [] })
    if (String(url).includes('/list')) {
      state.listCalls += 1
      return json({ ok: true, total: rows.length, counts: { active: 0, candidate: 0, locked: 0, archived: 1, superseded: 0, invalid: 0 }, entries: rows })
    }
    if (String(url).endsWith('/restore')) {
      if (state.restoreOk) return json({ ok: true, entry: { id: body.id, status: 'candidate' } })
      return json({ ok: false, code: 'REASON_REQUIRED', error: '恢复理由无效' }, state.restoreStatus)
    }
    return json({ ok: false, error: 'unexpected' }, 404)
  }
  return { log, state }
}

/* ---------- 元素树工具 ---------- */
const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return
  fn(node)
  for (const child of node.children ?? []) walk(child, fn)
}
const textOf = (node) => (typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join(''))
const all = (root, pred) => { const out = []; walk(root, (n) => pred(n) && out.push(n)); return out }
const buttons = (root, label) => all(root, (n) => n.type === 'button' && textOf(n).trim() === label)
const inputs = (root) => all(root, (n) => n.type === 'input' || n.type === 'textarea')

/* ---------- 装载 client.js ---------- */
const clientPath = path.resolve('client.js')
const source = fs.readFileSync(clientPath, 'utf8')
assert.match(source, /window\.__ModuleLoader__\.load/, 'client.js 应保留模块加载器入口')
assert.doesNotMatch(source, /globalThis\.prompt|window\.prompt|\bprompt\(/, 'client.js 不得使用原生输入弹窗')
assert.doesNotMatch(source, /\bconfirm\(|\balert\(/, 'client.js 不得使用原生确认/告警弹窗')

let captured = null
const env = installEnv()
globalThis.window.__ModuleLoader__ = { load: (spec) => { captured = spec } }
const runtime = createRuntime()
await import(`${new URL(`file:///${clientPath.replace(/\\/g, '/')}`).href}?t=${Date.now()}`)
assert.ok(captured?.factory, '模块加载器应被调用')

const plugin = captured.factory((id) => {
  assert.equal(id, 'react')
  return runtime.React
})
let Component = null
plugin.apply({
  effect: (fn) => { const dispose = fn(); assert.equal(typeof dispose, 'function') },
  slots: {
    inject: (_name, cb) => cb(),
    register: (_spec, comp) => { Component = comp; return () => {} },
  },
})
assert.equal(typeof Component, 'function', 'apply 应注册对话页签组件')

/* ---------- 场景 ---------- */
const archivedRow = {
  id: 'mem-archived-1', layer: 'M2', kind: 'Fact', type: 'Fact', status: 'archived', lifecycle: 'Archived',
  title: '旧结论', content: '旧结论：缓存命中率不影响检索质量。', verification: 'Unverified', verified: 'unverified',
  locked: false, approval: 'Rejected', approvedBy: null, scope: 'project', projectId: 'project-alpha',
  version: 1, validAt: 1, invalidAt: 2, createdAt: 1, updatedAt: 3, archivedAt: 3, expiredAt: 3,
}
const backend = makeBackend([archivedRow])
const app = runtime.mount(Component)
// 首屏加载是异步的：等 fetch 的 promise 链落地后再断言。
const settle = async (turns = 6) => { for (let i = 0; i < turns; i += 1) await new Promise((r) => setTimeout(r, 0)) }
await settle()

// 1) 初始不显示恢复抽屉
assert.equal(buttons(app.tree, '提议恢复').length, 1, '归档条目应有"提议恢复"按钮')
assert.equal(inputs(app.tree).filter((n) => String(n.props.placeholder ?? '').includes('恢复理由')).length, 0, '未点击时不应出现恢复输入框')

// 2) 点击后出现理由输入 + 两个操作
buttons(app.tree, '提议恢复')[0].props.onClick()
let reasonInput = inputs(app.tree).find((n) => String(n.props.placeholder ?? '').includes('恢复理由'))
assert.ok(reasonInput, '应出现恢复理由输入框')
assert.equal(buttons(app.tree, '确认提议恢复').length, 1)
assert.equal(buttons(app.tree, '取消').length >= 1, true)
assert.equal(buttons(app.tree, '确认提议恢复')[0].props.disabled, true, '理由为空时不可提交')
assert.match(textOf(app.tree), /不会把这条记忆直接改回已生效/, '应提示恢复只产生待审核候选')

// 3) 填入理由后可提交；失败时保留输入并展示错误
reasonInput.props.onChange({ target: { value: '原结论仍然成立，附新证据锚点。' } })
reasonInput = inputs(app.tree).find((n) => String(n.props.placeholder ?? '').includes('恢复理由'))
assert.equal(buttons(app.tree, '确认提议恢复')[0].props.disabled, false)
const listCallsBefore = backend.state.listCalls
await buttons(app.tree, '确认提议恢复')[0].props.onClick()
const restoreCalls = backend.log.filter((x) => x.url.endsWith('/restore'))
assert.equal(restoreCalls.length, 1, '应发起一次恢复请求')
assert.deepEqual(restoreCalls[0].body, { id: archivedRow.id, reason: '原结论仍然成立，附新证据锚点。', confirm: true })
assert.equal(backend.state.listCalls, listCallsBefore, '失败时不应刷新列表')
reasonInput = inputs(app.tree).find((n) => String(n.props.placeholder ?? '').includes('恢复理由'))
assert.ok(reasonInput, '失败后输入框应保留')
assert.equal(reasonInput.props.value, '原结论仍然成立，附新证据锚点。', '失败后理由不得被清空')
assert.match(textOf(app.tree), /提议恢复失败/, '应展示错误')

// 4) 成功：抽屉关闭 + 刷新候选队列
backend.state.restoreOk = true
await buttons(app.tree, '确认提议恢复')[0].props.onClick()
assert.equal(inputs(app.tree).some((n) => String(n.props.placeholder ?? '').includes('恢复理由')), false, '成功后收起抽屉')
assert.equal(backend.state.listCalls, listCallsBefore + 1, '成功后应刷新列表')
assert.equal(buttons(app.tree, '提议恢复').length, 1, '按钮回到未展开状态')

// 5) 取消：清空输入，下次打开是空值
buttons(app.tree, '提议恢复')[0].props.onClick()
inputs(app.tree).find((n) => String(n.props.placeholder ?? '').includes('恢复理由')).props.onChange({ target: { value: '临时输入' } })
buttons(app.tree, '取消')[0].props.onClick()
assert.equal(inputs(app.tree).some((n) => String(n.props.placeholder ?? '').includes('恢复理由')), false, '取消应收起抽屉')
buttons(app.tree, '提议恢复')[0].props.onClick()
assert.equal(inputs(app.tree).find((n) => String(n.props.placeholder ?? '').includes('恢复理由')).props.value, '', '重开应为空值')

// 6) 切换筛选：未提交的输入不跨批次残留
inputs(app.tree).find((n) => String(n.props.placeholder ?? '').includes('恢复理由')).props.onChange({ target: { value: '待丢弃' } })
const tab = all(app.tree, (n) => n.type === 'button' && textOf(n).trim() === '已归档')[0]
assert.ok(tab, '应存在状态筛选页签')
tab.props.onClick()
assert.equal(inputs(app.tree).some((n) => String(n.props.placeholder ?? '').includes('恢复理由')), false, '切换筛选后应收起抽屉')
buttons(app.tree, '提议恢复')[0].props.onClick()
assert.equal(inputs(app.tree).find((n) => String(n.props.placeholder ?? '').includes('恢复理由')).props.value, '', '切换筛选后重开应为空值')

// 7) 全程未触发任何原生弹窗
assert.deepEqual(env.nativeCalls, [], '不得调用 prompt/confirm/alert')

console.log(JSON.stringify({
  test: 'client-restore-ui', status: 'PASS', mode: 'render-tree (no browser)',
  renders: app.renders, checks: 20,
  nativeDialogCalls: env.nativeCalls.length,
  restoreRequests: backend.log.filter((x) => x.url.endsWith('/restore')).length,
}, null, 2))
