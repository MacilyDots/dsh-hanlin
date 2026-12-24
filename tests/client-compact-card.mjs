// Render-tree test for the compact memory card. No browser, no vendor bundle,
// no real memory: synthetic rows plus a synthetic two-line measurement.
// Verifies DOM structure, expand/collapse, detail, and unchanged write requests.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const LINE = 20
const CLAMP = 2
const view = { charsPerLine: 60 }
const observers = []

/* ---------- minimal React runtime with nested function components ---------- */
function createRuntime() {
  const rootStore = { hooks: [], cursor: 0 }
  const fnStores = new Map()
  let activeStore = rootStore
  let rendering = false
  let dirty = false
  let component = null
  let tree = null
  let pendingEffects = []
  let renders = 0

  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => {
    const common = { key: props?.key ?? null, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) }
    if (typeof type === 'function') {
      const key = `${type.name}:${props?.content ?? props?.key ?? common.children.length}`
      let store = fnStores.get(key)
      if (!store) fnStores.set(key, (store = { hooks: [], cursor: 0 }))
      const previous = activeStore
      activeStore = store
      let rendered
      try { rendered = type(props) } finally { activeStore = previous }
      return { ...common, type: 'component', component: type, children: [rendered] }
    }
    return { ...common, type }
  }
  const hookAt = (init) => {
    const store = activeStore
    const i = store.cursor
    store.cursor += 1
    if (!store.hooks[i]) store.hooks[i] = { value: init, deps: undefined, cleanup: null }
    return store.hooks[i]
  }
  const schedule = () => {
    if (rendering) { dirty = true; return }
    renderNow()
  }
  const React = {
    Fragment,
    createElement,
    useState(initial) {
      const slot = hookAt(initial)
      const set = (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (Object.is(value, slot.value)) return
        slot.value = value
        schedule()
      }
      return [slot.value, set]
    },
    useRef(initial) { return hookAt({ current: initial }).value },
    useCallback(fn) { hookAt(undefined); return fn },
    useEffect(fn, deps) { pendingEffects.push({ fn, deps, slot: hookAt(undefined), store: activeStore, index: activeStore.cursor - 1 }) },
    useLayoutEffect(fn, deps) { pendingEffects.push({ fn, deps, slot: hookAt(undefined), store: activeStore, index: activeStore.cursor - 1 }) },
  }

  function renderNow() {
    let guard = 0
    do {
      dirty = false
      rootStore.cursor = 0
      for (const store of fnStores.values()) store.cursor = 0
      pendingEffects = []
      rendering = true
      try { tree = component() } finally { rendering = false }
      renders += 1
      assignRefs(tree)
      const effects = pendingEffects
      for (const effect of effects) {
        const prev = effect.slot.deps
        const same = Array.isArray(prev) && Array.isArray(effect.deps)
          && prev.length === effect.deps.length && prev.every((d, i) => Object.is(d, effect.deps[i]))
        if (same) continue
        effect.slot.deps = effect.deps
        if (typeof effect.slot.cleanup === 'function') { try { effect.slot.cleanup() } catch {} }
        const out = effect.fn()
        effect.slot.cleanup = typeof out === 'function' ? out : null
      }
    } while (dirty && (guard += 1) < 200)
  }

  return {
    React,
    mount(Comp) { component = Comp; renderNow(); return { get tree() { return tree }, get renders() { return renders } } },
  }
}

/* ---------- synthetic measurement and minimal browser globals ---------- */
const textOf = (node) => (typeof node === 'string' || typeof node === 'number' ? String(node) : (node?.children ?? []).map(textOf).join(''))
const lineCount = (text) => Math.max(1, text.split('\n').reduce((total, segment) => total + Math.max(1, Math.ceil(segment.length / view.charsPerLine)), 0))
const measureOf = (text, state) => ({
  get scrollHeight() { return lineCount(text) * LINE },
  get clientHeight() { return (state.clamped ? CLAMP : lineCount(text)) * LINE },
  querySelector: () => null,
  parentElement: null,
})
const measureNodes = new Map()
const fakeDom = (node) => {
  const text = textOf(node)
  let entry = measureNodes.get(text)
  if (!entry) {
    entry = { state: { clamped: false }, dom: null }
    entry.dom = measureOf(text, entry.state)
    measureNodes.set(text, entry)
  }
  entry.state.clamped = typeof node.props?.className === 'string' && node.props.className.includes('hl-preview')
  return entry.dom
}
function assignRefs(node) {
  if (!node || typeof node !== 'object') return
  if (node.props?.ref) node.props.ref.current = fakeDom(node)
  for (const child of node.children ?? []) assignRefs(child)
}
const resizeAll = () => { for (const observer of [...observers]) observer.cb() }

globalThis.document = {
  head: { appendChild() {} }, body: {}, documentElement: {},
  getElementById: () => null, createElement: () => ({ setAttribute() {}, appendChild() {}, textContent: '' }),
}
globalThis.getComputedStyle = () => ({ overflowY: 'visible' })
globalThis.ResizeObserver = class {
  constructor(cb) { this.cb = cb; observers.push(this) }
  observe() {}
  disconnect() { const i = observers.indexOf(this); if (i >= 0) observers.splice(i, 1) }
}
globalThis.window = {}
globalThis.prompt = globalThis.confirm = globalThis.alert = () => { throw new Error('native dialog used') }

/* ---------- synthetic fixtures ---------- */
const T0 = 1765000000000
const LONG = [
  '【合成长正文】检索范围必须按项目隔离，跨项目不得回退到父目录，也不得把全局律令之外的条目带入当前会话。',
  '失败时的边界：当 cwd 未注册时，只使用它自己的隔离作用域；注册表按最长前缀匹配，命中后再校验条目所属项目与授权范围。',
  '如果条目属于其他项目、已经归档或业务有效期结束，则一律不进入命中集合；命中集合为空时注入空快照而不是放宽范围。',
].join('')
const PREFIX = '短正文前缀条目在窄屏需要换行后才能展开读全，这一句故意写得足够长，中文在窄面板里会折成三行以上，但总字符数低于旧版一百八十字符的截断阈值。'
const STRUCTURED = JSON.stringify({ summary: '结构化提炼的可读摘要', evidence: [{ quote: '完整引文只在详情呈现' }], decision_maker: 'human' })
const rows = [
  { id: 'mem-syn-short', layer: 'M2', kind: 'Fact', status: 'candidate', approval: 'Pending', verification: 'Unverified', projectId: 'proj-synthetic-a', title: '短条目', content: '短条目：只有一个句子的候选', actor: 'model', version: 1, locked: false, validAt: T0, invalidAt: null, createdAt: T0, updatedAt: T0, suggested: { layer: 'M2', kind: 'Fact', reason: 'synthetic' } },
  { id: 'mem-syn-long', layer: 'M3', kind: 'Decision', status: 'active', approval: 'Approved', verification: 'Verified', projectId: 'proj-synthetic-a', title: '检索范围必须按项目隔离', content: LONG, actor: 'user', version: 3, locked: false, validAt: T0, invalidAt: T0 + 86400000 * 400, createdAt: T0, updatedAt: T0 + 1000, rev: 'bbbb2222' },
  { id: 'mem-syn-narrow', layer: 'M2', kind: 'Fact', status: 'candidate', approval: 'Pending', verification: 'Unverified', projectId: 'proj-synthetic-a', title: PREFIX, content: PREFIX, actor: 'model', version: 1, locked: false, validAt: T0, invalidAt: null, createdAt: T0, updatedAt: T0 + 2000, suggested: { layer: 'M2', kind: 'Fact', reason: 'synthetic' } },
  { id: 'mem-syn-locked', layer: 'M2', kind: 'Fact', status: 'active', approval: 'Approved', verification: 'Verified', projectId: 'proj-synthetic-a', title: '已锁定条目', content: '已锁定条目的正文仍然完整可读。', actor: 'user', version: 2, locked: true, validAt: T0, invalidAt: null, createdAt: T0, updatedAt: T0 + 3000, rev: 'cccc3333' },
  { id: 'mem-syn-rejected', layer: 'M2', kind: 'Fact', status: 'candidate', approval: 'Rejected', verification: 'Unverified', projectId: 'proj-synthetic-a', title: '被拒绝候选', content: '被拒绝候选保留状态徽标。', actor: 'model', version: 1, locked: false, validAt: T0, invalidAt: null, createdAt: T0, updatedAt: T0 + 4000, suggested: { layer: 'M2', kind: 'Fact', reason: 'synthetic' } },
  { id: 'mem-syn-archived', layer: 'M2', kind: 'Fact', status: 'archived', approval: 'NotRequired', verification: 'Unverified', projectId: 'proj-synthetic-a', title: '归档条目', content: '归档条目仍可提议恢复。', actor: 'user', version: 1, locked: false, validAt: T0, invalidAt: null, archivedAt: T0, createdAt: T0, updatedAt: T0 + 5000, rev: 'dddd4444' },
  { id: 'mem-syn-tiny', layer: 'M2', kind: 'Fact', status: 'active', approval: 'NotRequired', verification: 'Unverified', projectId: 'proj-synthetic-a', title: '极短记录', content: '很短的一条记录。', actor: 'user', version: 1, locked: false, validAt: T0, invalidAt: null, createdAt: T0, updatedAt: T0 + 6000 },
  { id: 'mem-syn-structured', layer: 'M2', kind: 'Claim', status: 'candidate', approval: 'Pending', verification: 'Unverified', projectId: 'proj-synthetic-a', title: '结构化提炼', content: STRUCTURED, actor: 'model', version: 1, locked: false, validAt: T0, invalidAt: null, createdAt: T0, updatedAt: T0 + 6500 },
  { id: 'mem-syn-source', layer: 'M2', kind: 'Fact', status: 'candidate', approval: 'Pending', verification: 'Unverified', projectId: 'proj-synthetic-a', title: '来源原文候选', content: '候选记忆摘要。', actor: 'model', version: 1, locked: false, validAt: T0, invalidAt: null, createdAt: T0, updatedAt: T0 + 7000, source: { kind: 'project_fact', ref: 'hanlin-memo:source-1', versionId: 'v1', projectId: 'proj-synthetic-a', note: 'synthetic-source' } },
]
const originalMarkdown = '# Synthetic source\n\n完整来源原文：这段文字只用于定向 UI 测试。'
const posts = []
const reads = []
const json = (body) => ({ ok: true, status: 200, json: async () => body })
globalThis.fetch = async (url, options = {}) => {
  const tail = String(url).replace(/^.*\/api\/dsh-hanlin/, '')
  if (options.method === 'POST') {
    posts.push({ path: tail.split('?')[0], body: JSON.parse(options.body || '{}') })
    return json({ ok: true })
  }
  reads.push(String(url))
  if (tail.startsWith('/expand?')) return json({ ok: true, id: 'mem-syn-source', source: rows.find((r) => r.id === 'mem-syn-source').source, markdown: originalMarkdown })
  if (tail.startsWith('/status')) return json({ ok: true, uiEnabled: true, projectRoots: [{ projectId: 'proj-synthetic-a', root: '/synthetic/a' }] })
  if (tail.startsWith('/list')) return json({ ok: true, total: rows.length, counts: {}, entries: rows })
  return json({ ok: false })
}

/* ---------- load client.js through a stub module loader ---------- */
const clientPath = path.resolve('client.js')
let captured = null
globalThis.window.__ModuleLoader__ = { load: (spec) => { captured = spec } }
const runtime = createRuntime()
await import(`${new URL(`file:///${clientPath.replace(/\\/g, '/')}`).href}?t=${Date.now()}`)
assert.ok(captured?.factory)
const plugin = captured.factory((id) => { assert.equal(id, 'react'); return runtime.React })
let View = null
plugin.apply({
  effect: (fn) => { const dispose = fn(); assert.equal(typeof dispose, 'function') },
  slots: { inject: (_name, cb) => cb(), register: (_spec, comp) => { View = comp; return () => {} } },
})
assert.equal(typeof View, 'function')

/* ---------- DOM-tree helpers ---------- */
const walk = (node, fn) => { if (!node || typeof node !== 'object') return; fn(node); for (const child of node.children ?? []) walk(child, fn) }
const all = (root, pred) => { const out = []; walk(root, (n) => pred(n) && out.push(n)); return out }
const withClass = (root, name) => all(root, (n) => typeof n.props?.className === 'string' && n.props.className.split(' ').includes(name))
const byId = (root, id) => all(root, (n) => n.key === id)[0]
const buttons = (root, label) => all(root, (n) => n.type === 'button' && textOf(n).trim() === label)
const bodyText = (card) => textOf(withClass(card, 'hl-card-body')[0].children[0])

const app = runtime.mount(View)
const settle = async (turns = 8) => { for (let i = 0; i < turns; i += 1) await new Promise((r) => setTimeout(r, 0)) }
await settle()

const cards = () => withClass(app.tree, 'hl-card')
assert.equal(cards().length, rows.length, 'all synthetic rows render')
const card = (id) => {
  const index = rows.findIndex((r) => r.id === id)
  assert.ok(index >= 0 && cards()[index], `synthetic row must render: ${id}`)
  return cards()[index]
}
const preview = (id) => withClass(card(id), 'hl-preview')[0]
const toggleButtons = (id) => all(card(id), (n) => n.type === 'button' && /^(展开全文|收起)$/.test(textOf(n).trim()))

// Wide viewport: ordinary short and tiny bodies have no action line; long body clamps.
assert.equal(toggleButtons('mem-syn-short').length, 0)
assert.equal(toggleButtons('mem-syn-tiny').length, 0)
assert.ok(preview('mem-syn-long'), 'long preview is CSS-clamped')
assert.equal(textOf(preview('mem-syn-long')), LONG, 'folded DOM holds the full verbatim body')
assert.equal(toggleButtons('mem-syn-long').length, 1, 'clipped body exposes exactly one toggle')
assert.equal(toggleButtons('mem-syn-narrow').length, 0, 'short CJK body is not clipped at wide simulation')

// Structured extraction is readable on the card; detail keeps every original character.
const structuredCard = () => card('mem-syn-structured')
assert.equal(textOf(preview('mem-syn-structured')), '结构化提炼的可读摘要')
assert.ok(!textOf(preview('mem-syn-structured')).includes('{'), 'card does not expose raw JSON')
buttons(structuredCard(), '详情')[0].props.onClick()
assert.equal(textOf(withClass(structuredCard(), 'hl-detail-body')[0]), STRUCTURED, 'detail retains complete structured JSON')
buttons(structuredCard(), '隐藏详情')[0].props.onClick()

// Expand/collapse keeps the original string byte-for-byte.
buttons(card('mem-syn-long'), '展开全文')[0].props.onClick()
assert.equal(withClass(card('mem-syn-long'), 'hl-preview').length, 0, 'expanded body drops the clamp class')
assert.equal(bodyText(card('mem-syn-long')), LONG, 'expanded body is the source string')
assert.equal(buttons(card('mem-syn-long'), '收起').length, 1, 'expanded body keeps a collapse action')
buttons(card('mem-syn-long'), '收起')[0].props.onClick()
assert.ok(preview('mem-syn-long'), 'collapse restores the clamp')
assert.equal(textOf(preview('mem-syn-long')), LONG)

// Narrow viewport: a short CJK body past two lines gains a toggle after resize.
view.charsPerLine = 16
resizeAll()
assert.equal(toggleButtons('mem-syn-narrow').length, 1, 'resize reveals a toggle for short CJK body')
assert.equal(textOf(preview('mem-syn-narrow')), PREFIX, 'clipped CJK DOM still holds the whole body')
buttons(card('mem-syn-narrow'), '展开全文')[0].props.onClick()
assert.equal(bodyText(card('mem-syn-narrow')), PREFIX)
view.charsPerLine = 60
resizeAll()

// Detail keeps the full original body and the metadata moved out of the card.
buttons(card('mem-syn-long'), '详情')[0].props.onClick()
const detailBody = withClass(card('mem-syn-long'), 'hl-detail-body')[0]
assert.equal(textOf(detailBody), LONG, 'detail shows the exact original body')
const detailJson = JSON.parse(textOf(all(card('mem-syn-long'), (n) => typeof n.props?.className === 'string' && n.props.className.includes('hl-detail'))[1]))
assert.deepEqual([detailJson.id, detailJson.actor, detailJson.rev, detailJson.version], ['mem-syn-long', 'user', 'bbbb2222', 3])
assert.notEqual(detailJson.updatedAt, '-')
buttons(card('mem-syn-long'), '隐藏详情')[0].props.onClick()
assert.equal(withClass(card('mem-syn-long'), 'hl-detail-body').length, 0)

// Original-source expansion stays available and checks the selected source identity.
buttons(card('mem-syn-source'), '查看来源原文')[0].props.onClick()
await settle()
const originalDrawer = withClass(card('mem-syn-source'), 'hl-drawer').find((node) => node.props['aria-label'] === '来源原文 v1')
assert.ok(originalDrawer, JSON.stringify({ reads, error: textOf(all(app.tree, (n) => String(n.props?.className ?? '').includes('hl-error'))[0] ?? ''), text: textOf(card('mem-syn-source')) }))
assert.ok(textOf(originalDrawer).includes(originalMarkdown))
assert.ok(reads.some((url) => url.includes('/expand?') && url.includes('sourceId=source-1') && url.includes('version=v1')))

// Status and metadata preserved on the card.
assert.ok(textOf(card('mem-syn-rejected')).includes('已拒绝'))
assert.ok(textOf(card('mem-syn-locked')).includes('已锁定'))
assert.ok(textOf(card('mem-syn-long')).includes('有效至 '))
assert.ok(textOf(card('mem-syn-short')).includes('v1'))
assert.equal(all(app.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('hl-time')).length, 0)
assert.ok(!textOf(app.tree).includes('更新于 '))

// Approval, lock, edit and batch still issue exactly one confirmed write each.
buttons(card('mem-syn-short'), '确认生效')[0].props.onClick()
await settle()
assert.deepEqual(posts.pop(), { path: '/verify', body: { id: 'mem-syn-short', layer: 'M2', kind: 'Fact', scope: 'project', reason: 'ui verify', confirm: true } })
assert.equal(posts.length, 0, 'no second confirmation request')

const freshCard = () => withClass(app.tree, 'hl-card')[rows.findIndex((r) => r.id === 'mem-syn-locked')]
buttons(freshCard(), '解锁')[0].props.onClick()
await settle()
assert.deepEqual(posts.pop(), { path: '/lock', body: { id: 'mem-syn-locked', locked: false, reason: 'ui unlock', confirm: true } })

const candidateCard = () => withClass(app.tree, 'hl-card')[rows.findIndex((r) => r.id === 'mem-syn-narrow')]
buttons(candidateCard(), '编辑')[0].props.onClick()
const editor = all(candidateCard(), (n) => n.type === 'textarea')[0]
assert.equal(editor.props.value, PREFIX, 'edit drawer loads the verbatim body')
buttons(candidateCard(), '保存并确认生效')[0].props.onClick()
await settle()
assert.equal(posts.at(-1).path, '/verify')
assert.equal(posts.at(-1).body.confirm, true)
assert.equal(posts.filter((p) => p.path === '/verify').length, 1)
posts.length = 0

const checkbox = all(card('mem-syn-short'), (n) => n.type === 'input' && n.props.type === 'checkbox')[0]
checkbox.props.onChange({ target: { checked: true } })
await settle()
buttons(app.tree, '批量处理 (1)')[0].props.onClick()
all(app.tree, (node) => node.props?.role === 'menuitem' && textOf(node) === '确认生效')[0].props.onClick()
await settle()
assert.equal(posts.filter((p) => p.path === '/batch').length, 1)
assert.equal(posts.find((p) => p.path === '/batch').body.confirm, true)

console.log(JSON.stringify({ test: 'client-compact-card', status: 'PASS', mode: 'render-tree with synthetic two-line measurement (no real browser layout)', renders: app.renders, rows: rows.length }, null, 2))
