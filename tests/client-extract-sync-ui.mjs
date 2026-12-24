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
      return {
        get tree() { return tree }, get renders() { return renders },
        unmount() {
          for (const slot of hooks) {
            if (typeof slot.cleanup === 'function') { try { slot.cleanup() } catch {} ; slot.cleanup = null }
          }
        },
      }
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

/* 0.4.5 用户点击链路：免费预估 → 显式确认 → 待审列表刷新 → 不可用降级。 */
const tempDir = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || '.', 'hanlin-045-ui-'))
const previewPayload = {
  ok: true, planId: 'plan-' + 'a'.repeat(32), discovered: 5,
  sources: { dsh: 3, antigravity: 1, chatgpt_official: 1 }, excluded: { outside_or_mixed_workspace: 2, unprovable_workspace: 1 }, dotExcluded: true,
  windowization: { total_windows: 5, dedupe_skipped_windows: 1, net_windows: 4 },
  routing: { tiers: {
    simple: { windows: 2, model_id: 'deepseek/deepseek-flash', total_tokens: 3000, estimated_usd: 0.004 },
    complex: { windows: 2, model_id: 'google/models/gemini-4-neon', total_tokens: 8000, estimated_usd: 0.05 },
  } },
  estimate: { total_tokens: 11000, estimated_usd: 0.054, disclaimer: '预留估算。' },
  batching: { suggested_max_windows: 2, suggested_max_usd: 0.03, note: '按冻结顺序。' },
}
const state = { unavailable: false, holdPreview: false, previewSignal: null, previewCalls: 0, runCalls: 0, listCalls: [], log: [], job: null, statusCalls: 0 }
const stored = new Map()
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, String(value)),
} })
const pendingRow = {
  id: 'mem-extract-pending', layer: 'M2', kind: 'Claim', type: 'Claim', status: 'candidate', lifecycle: 'Draft',
  title: '隔离待审记录', content: '{"summary":"隔离待审记录","evidence":[{"quote":"逐字证据"}]}',
  suggested: { layer: 'M4', kind: 'Rule', reason: '含跨任务强约束/禁止语义或源自 USER.md' },
  verification: 'Unverified', verified: 'unverified', locked: false, approval: 'Pending', approvedBy: null,
  scope: 'project', projectId: 'hanlin-service', source: { kind: 'session_ref', sessionId: '11111111-1111-4111-8111-111111111111', seq: 2 },
  version: 1, validAt: 1, invalidAt: null, createdAt: 1, updatedAt: 1, archivedAt: null, expiredAt: null, actor: 'model',
}
const jsonResponse = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
globalThis.fetch = async (url, options = {}) => {
  const pathname = String(url)
  const method = options.method ?? 'GET'
  const body = options.body ? JSON.parse(options.body) : null
  state.log.push({ url: pathname, method, body })
  if (pathname.endsWith('/extract-sync/status')) {
    state.statusCalls += 1
    return jsonResponse({ ok: true, job: state.job ?? { status: 'idle' } })
  }
  if (pathname.endsWith('/status')) return jsonResponse({ ok: true, uiEnabled: true, projectRoots: [] })
  if (pathname.includes('/list')) {
    const status = new URL('http://x' + pathname).searchParams.get('status')
    state.listCalls.push(status)
    const rows = status === 'candidate' ? [pendingRow] : []
    return jsonResponse({ ok: true, total: rows.length, counts: { active: 0, candidate: rows.length, locked: 0, archived: 0, superseded: 0, invalid: 0 }, entries: rows })
  }
  if (pathname.endsWith('/extract-sync/preview')) {
    state.previewCalls += 1
    if (state.unavailable) return jsonResponse({ ok: false, code: 'EXTRACT_SYNC_UNAVAILABLE', error: '扫描服务不可用：配置缺失' }, 503)
    if (state.holdPreview) {
      return new Promise((resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        if (options.signal?.aborted) { abort(); return }
        state.previewSignal = options.signal
        options.signal?.addEventListener('abort', abort, { once: true })
        state.finishPreview = () => resolve(jsonResponse(previewPayload))
      })
    }
    return jsonResponse({ ...previewPayload, planId: body?.providers?.length ? previewPayload.planId : 'no-source' })
  }
  if (pathname.endsWith('/extract-sync/run')) {
    state.runCalls += 1
    assert.equal(body?.confirm, true, 'run 请求必须显式 confirm')
    state.job = {
      jobId: 'job-bg-1', planId: body.planId, status: 'running', startedAt: Date.now(),
      totalWindows: 4, completedWindows: 0, currentWindow: null, lastEventAt: Date.now(),
    }
    return jsonResponse({ ok: true, job: state.job }, 202)
  }
  return jsonResponse({ ok: false, error: 'unexpected ' + pathname }, 404)
}
installEnv()
let captured = null
globalThis.window.__ModuleLoader__ = { load: (spec) => { captured = spec } }
const runtime = createRuntime()
await import(`${new URL(`file:///${clientPath.replace(/\\/g, '/')}`).href}?extract=${Date.now()}`)
assert.ok(captured?.factory)
const plugin = captured.factory((id) => { assert.equal(id, 'react'); return runtime.React })
let Component = null
plugin.apply({
  effect: (fn) => { const dispose = fn(); assert.equal(typeof dispose, 'function') },
  slots: { inject: (_name, cb) => cb(), register: (_spec, comp) => { Component = comp; return () => {} } },
}, { dataDir: tempDir, projectRoots: [], uiEnabled: true })
assert.equal(typeof Component, 'function')
let app = runtime.mount(Component)
const settle = async (turns = 20) => { for (let i = 0; i < turns; i += 1) await new Promise((r) => setTimeout(r, 0)) }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
await settle()
try {
  const header = all(app.tree, (n) => n.props?.['data-hanlin-header'] === '1')[0]
  const headerLabels = all(header, (n) => n.type === 'button').map((n) => textOf(n).trim())
  assert.deepEqual(headerLabels.slice(0, 4), ['新建记忆', '导入备忘', '扫描 Agent 对话', '刷新'])
  assert.equal(buttons(app.tree, '扫描 Agent 对话').length, 1)

  // 打开只展示弹窗；没有缓存也不自动扫描，必须手动点开始。
  buttons(app.tree, '扫描 Agent 对话')[0].props.onClick()
  await settle()
  assert.equal(state.previewCalls, 0, '打开弹窗不得自动执行预览')
  assert.equal(buttons(app.tree, '开始免费预估').length, 1)
  assert.equal(buttons(app.tree, '确认提炼').length, 0)
  await buttons(app.tree, '开始免费预估')[0].props.onClick()
  await settle()
  assert.equal(state.previewCalls, 1)
  assert.equal(state.runCalls, 0, '免费预估阶段绝不能调用 run/模型')
  const uiPreviewBody = state.log.find((x) => x.url.endsWith('/extract-sync/preview')).body
  assert.equal(uiPreviewBody.providers.includes('dot'), false)
  assert.equal(uiPreviewBody.providers.includes('codex'), true, 'UI 应包含已授权 Codex 来源选项')
  assert.equal(uiPreviewBody.routeMode, undefined, 'UI 日常预览不启用 all_simple')
  assert.equal(uiPreviewBody.route_mode, undefined)
  const previewText = textOf(app.tree)
  for (const expected of ['免费预估已冻结', '净待提炼 4 窗', 'deepseek/deepseek-flash', 'google/models/gemini-4-neon', '合计预估', '分批建议', '确认提炼', '待审核']) assert.match(previewText, new RegExp(expected))
  assert.equal(buttons(app.tree, '确认提炼').length, 1)
  assert.equal(JSON.parse(stored.get('hanlin.dsh.last-free-preview.v1')).planId, previewPayload.planId, '最近一次摘要应写入浏览器缓存')
  await settle()
  assert.equal(state.runCalls, 0, '仅渲染确认按钮也不能自动提炼')

  // 关闭后重新挂载（近似刷新页面）：新弹窗从缓存即时恢复，不自动发 preview。
  buttons(app.tree, '关闭')[0].props.onClick()
  await settle(2)
  app = runtime.mount(Component)
  await settle()
  buttons(app.tree, '扫描 Agent 对话')[0].props.onClick()
  await settle()
  assert.equal(state.previewCalls, 1, '恢复最近一次免费结果不得重新扫描')
  assert.match(textOf(app.tree), /显示最近一次免费预估/)
  assert.equal(buttons(app.tree, '重新扫描预估').length, 1)
  assert.ok(textOf(app.tree).includes(previewPayload.planId))

  // 第二段：确认后立即返回 running job；可收起继续使用；状态条轮询并完成后自动刷新待审。
  await buttons(app.tree, '确认提炼')[0].props.onClick()
  await settle()
  assert.equal(state.runCalls, 1)
  const runRequest = state.log.find((x) => x.url.endsWith('/extract-sync/run'))
  assert.deepEqual(runRequest.body, { planId: previewPayload.planId, confirm: true })
  assert.equal(state.listCalls.includes('candidate'), false, '任务刚启动时尚未完成，不应提前刷新待审')
  assert.match(textOf(app.tree), /后台提炼中：已完成 0\/4/)
  assert.equal(buttons(app.tree, '确认提炼')[0].props.disabled, true, '运行中确认按钮必须禁用')
  assert.equal(buttons(app.tree, '重新扫描预估')[0].props.disabled, true, '运行中重新预估必须禁用')
  assert.equal(buttons(app.tree, '后台运行').length, 1, '运行中弹窗应可收起为后台运行')
  // 收起后原复核页面可操作，状态条可见并可点击重开。
  buttons(app.tree, '后台运行')[0].props.onClick()
  await settle(2)
  assert.equal(buttons(app.tree, '确认提炼').length, 0, '收起后弹窗关闭但后台任务继续')
  const barButton = () => all(app.tree, (n) => n.props?.['data-sync-open'] === '1')[0]
  assert.ok(barButton(), '后台运行中应显示状态条')
  assert.match(textOf(barButton()), /后台提炼中：0\/4 窗/)
  assert.match(textOf(barButton()), /已耗时 \d+s/)
  assert.match(textOf(barButton()), /查看详情/)
  assert.equal(buttons(app.tree, '扫描 Agent 对话').length, 1)
  // 运行中重开弹窗：预估/确认仍禁用。
  barButton().props.onClick()
  await settle(2)
  assert.equal(buttons(app.tree, '确认提炼')[0].props.disabled, true)
  assert.equal(buttons(app.tree, '重新扫描预估')[0].props.disabled, true)
  assert.equal(state.runCalls, 1, '重开弹窗不得重复提交')
  // 点击遮罩也可收起（不再锁死界面）。
  const dialog = all(app.tree, (n) => n.props?.role === 'dialog')[0]
  dialog.props.onMouseDown({ target: dialog, currentTarget: dialog })
  await settle(2)
  assert.equal(buttons(app.tree, '确认提炼').length, 0, '点击遮罩应收起弹窗')
  assert.ok(barButton())
  // 真实刷新语义：卸载重挂后首次 GET /extract-sync/status 恢复 running 任务与状态条。
  const statusCallsBeforeRefresh = state.statusCalls
  app.unmount()
  app = runtime.mount(Component)
  await settle(15)
  assert.ok(state.statusCalls > statusCallsBeforeRefresh, '首次加载必须查询后台状态')
  assert.ok(barButton(), '刷新后应恢复后台运行状态条')
  assert.match(textOf(barButton()), /后台提炼中：0\/4 窗/)
  // 轮询：模拟进度 2/4，2 秒内自动更新状态条与弹窗文案。
  state.job = { ...state.job, completedWindows: 2, currentWindow: 'win-0002', lastEventAt: Date.now() }
  const statusCallsAfterRefresh = state.statusCalls
  await sleep(2150)
  await settle(10)
  assert.ok(state.statusCalls > statusCallsAfterRefresh, '运行中应每 2 秒轮询 /extract-sync/status')
  assert.match(textOf(barButton()), /后台提炼中：2\/4 窗/)
  barButton().props.onClick()
  await settle(2)
  assert.match(textOf(app.tree), /后台提炼中：已完成 2\/4 个冻结窗口/)
  assert.equal(buttons(app.tree, '后台运行').length, 1, '进度刷新后弹窗仍可收起')
  buttons(app.tree, '后台运行')[0].props.onClick()
  await settle(2)
  // 完成后：状态条给出完成提示（新增待审/门禁拦截/实际费用），并自动 load candidate。
  state.job = {
    ...state.job, status: 'completed', completedWindows: 4, currentWindow: null, finishedAt: Date.now(),
    run: { status: 'completed', summary: { pending_inserted: 1, gate_blocked: 2, duplicate_skipped: 1, duplicate_at_write: 0, processed: 4 }, actual_cost_usd: 0.000321 },
  }
  await sleep(2150)
  await settle(30)
  assert.ok(state.listCalls.includes('candidate'), '运行→completed 必须自动刷新待审核队列')
  const doneText = textOf(app.tree)
  for (const expected of ['后台提炼完成', '新增待审 1', '门禁拦截 2', '实际费用 $0.000321', '隔离待审记录']) assert.match(doneText, new RegExp(expected.replace(/[$]/g, '\\$')))
  assert.equal(buttons(app.tree, '关闭提示').length, 1, '完成提示可手动关闭')
  // 结束后停轮询。
  const statusCallsDone = state.statusCalls
  await sleep(2200)
  await settle(5)
  assert.equal(state.statusCalls, statusCallsDone, 'completed 后必须停止轮询')
  // 完成提示可手动关闭。
  buttons(app.tree, '关闭提示')[0].props.onClick()
  await settle(2)
  assert.equal(buttons(app.tree, '关闭提示').length, 0)
  assert.equal(all(app.tree, (n) => n.props?.['data-sync-open'] === '1').length, 0)
  // 即使后端 suggested 为 M4，默认下拉框也必须保留候选原层级 M2，不能越权自动切到 M4 律令。
  const cardSelects = all(app.tree, (n) => n.type === 'select' && String(n.props.className || '').includes('hl-select sm'))
  assert.ok(cardSelects.length >= 1, '应渲染待审归类下拉框')
  assert.equal(cardSelects[0].props.value, 'M2', '默认归类下拉框不得因启发式建议自动升为 M4 律令')
  // 打开弹窗继续做上限校验等后续断言。
  buttons(app.tree, '扫描 Agent 对话')[0].props.onClick()
  await settle(2)

  // 上限填 0 不得被当成“未设置”而放开：预估和确认都停止发起。
  inputs(app.tree).find((n) => n.props.name === 'sync-max-usd').props.onChange({ target: { value: '0' } })
  const previewCallsAtInvalid = state.previewCalls
  buttons(app.tree, '重新扫描预估')[0].props.onClick()
  await settle(2)
  assert.equal(state.previewCalls, previewCallsAtInvalid)
  assert.match(textOf(app.tree), /费用上限必须为正数/)
  await buttons(app.tree, '确认提炼')[0].props.onClick()
  await settle(2)
  assert.equal(state.runCalls, 1, '非法费用上限不得发起 run')
  inputs(app.tree).find((n) => n.props.name === 'sync-max-usd').props.onChange({ target: { value: '' } })

  // 预览执行中可立即取消并关闭；原生 AbortSignal 取消 fetch，旧结果不能覆盖缓存。
  state.holdPreview = true
  buttons(app.tree, '重新扫描预估')[0].props.onClick()
  await settle(2)
  assert.equal(state.previewSignal?.aborted, false)
  assert.equal(buttons(app.tree, '取消并关闭').length, 1)
  assert.equal(buttons(app.tree, '确认提炼')[0].props.disabled, true, '预估进行中不得确认')
  assert.equal(buttons(app.tree, '关闭').length, 0, '预估时关闭动作应明确为取消')
  buttons(app.tree, '取消并关闭')[0].props.onClick()
  await settle(3)
  assert.equal(state.previewSignal.aborted, true, '前端立即中止请求')
  assert.equal(buttons(app.tree, '确认提炼').length, 0, '取消后弹窗立即消失')
  assert.equal(buttons(app.tree, '扫描 Agent 对话').length, 1)
  const afterCancelCalls = state.previewCalls
  state.holdPreview = false
  buttons(app.tree, '扫描 Agent 对话')[0].props.onClick()
  await settle(2)
  assert.equal(state.previewCalls, afterCancelCalls, '重新打开不自动重试')
  assert.match(textOf(app.tree), /重新扫描预估/)
  assert.equal(JSON.parse(stored.get('hanlin.dsh.last-free-preview.v1')).planId, previewPayload.planId)

  // 服务不可用时只提示按钮不可用，弹窗关闭后原页面与刷新仍可用。
  state.unavailable = true
  buttons(app.tree, '重新扫描预估')[0].props.onClick()
  await settle()
  assert.match(textOf(app.tree), /扫描服务不可用：配置缺失/)
  assert.equal(state.runCalls, 1, '不可用时不得再次 run')
  assert.equal(buttons(app.tree, '关闭').length, 1)
  buttons(app.tree, '关闭')[0].props.onClick()
  await settle(2)
  assert.equal(buttons(app.tree, '刷新').length, 1, '原复核刷新入口保留')
  assert.equal(buttons(app.tree, '导入备忘').length, 1, '原导入入口保留')
  assert.equal(buttons(app.tree, '确认提炼').length, 0, '关闭后确认按钮消失')
  console.log(JSON.stringify({ test: 'client-extract-sync-ui', status: 'PASS', previewCalls: state.previewCalls, runCalls: state.runCalls, headerLabels: headerLabels.slice(0, 4) }))
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}
