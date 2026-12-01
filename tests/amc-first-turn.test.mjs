import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.mjs'
import { openMemoryStore, userGate } from '../core/index.mjs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-amc-first-turn-'))

try {
  // 1) 构造与真实 wiretap 一致的 15k+ 混装 user message
  const bloatedPrefix = 'Codex 桌面版的进程名是什么？\n'
    + '<system-reminder>\n' + 'AGENTS.md 记忆 论文 邮箱 预设 '.repeat(220) + '\n</system-reminder>\n'
    + '<system-reminder>\n' + 'skill-catalog 技能列表 '.repeat(450) + '\n</system-reminder>\n'
    + 'Time sampled while preparing turn 1: 2026-12-01T02:30:00+08:00\nElapsed since last turn: 12s'
  assert.ok(bloatedPrefix.length > 12000)

  const dataDir = path.join(tmpRoot, 'data')
  const projectDir = path.join(tmpRoot, 'proj')
  fs.mkdirSync(projectDir, { recursive: true })

  // 预置两条不同主题的已审核记忆
  const seedGate = userGate({ source: 'test-seed', confirmed: true })
  const seedStore = openMemoryStore({
    file: path.join(dataDir, 'memory.json'),
    gate: seedGate,
  })
  const r0 = seedStore.add({
    layer: 'M4', kind: 'Rule', title: '安全规则',
    content: '永远不要把未脱敏凭据或私密密钥写入公开仓库与日志输出。',
    projectId: 'proj-ft', actor: 'user',
    source: { kind: 'rule', projectId: 'proj-ft', ref: 'seed-rule' },
  })
  assert.equal(r0.ok, true)
  assert.equal(seedStore.verify(r0.entry.id, { gate: seedGate }).ok, true)
  const r1 = seedStore.add({
    layer: 'M2', kind: 'Fact', title: 'Codex 桌面版进程名',
    content: 'Codex 桌面版在 Windows 上的主进程名是 ChatGPT.exe。',
    projectId: 'proj-ft', actor: 'user',
    source: { kind: 'project_fact', projectId: 'proj-ft', ref: 'seed-codex' },
  })
  assert.equal(r1.ok, true)
  assert.equal(seedStore.verify(r1.entry.id, { gate: seedGate }).ok, true)
  const r2 = seedStore.add({
    layer: 'M2', kind: 'Fact', title: '端口监听规则',
    content: '本地调试代理默认监听 127.0.0.1:18765，错误码 LOCK_HELD 表示写锁占用。',
    projectId: 'proj-ft', actor: 'user',
    source: { kind: 'project_fact', projectId: 'proj-ft', ref: 'seed-lock' },
  })
  assert.equal(r2.ok, true)
  assert.equal(seedStore.verify(r2.entry.id, { gate: seedGate }).ok, true)
  seedStore.close()

  // 模拟 DSH 宿主事件总线与 systemPrompt.context 注册面
  const listeners = new Map()
  let promptContextDef = null
  const services = new Map()
  const mockCtx = {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
      return () => {}
    },
    emit(name, ...args) {
      for (const fn of listeners.get(name) ?? []) fn(...args)
    },
    inject(deps, fn) {
      if (deps.includes('systemPrompt')) {
        fn({
          systemPrompt: {
            context(def) { if (def.name === 'hanlin:amc-memory' || promptContextDef === null) promptContextDef = def; return () => {} },
          },
          effect() {},
        })
      }
      if (deps.includes('connection')) {
        fn({ connection: { fetch: { register() { return () => {} } } } })
      }
    },
    tools: { register() { return () => {} } },
    effect() {},
    provide(name, svc) { services.set(name, svc) },
    get() { return null },
  }

  apply(mockCtx, {
    dataDir,
    uiEnabled: false,
    projectRoots: [{ root: projectDir, projectId: 'proj-ft' }],
    amc: { enabled: true, stableBudget: 60 },
  })
  assert.ok(promptContextDef, '必须注册 systemPrompt.context')

  // 场景 A：新会话首轮真实时序 — session.deriveMessages() 为空，先触发 agent/inbox/claimed
  const session = {
    id: 'sess-first-turn',
    header: { cwd: projectDir },
    deriveMessages: () => [],
  }
  mockCtx.emit('agent/inbox/claimed', {
    agent: { session },
    message: { role: 'user', content: [{ type: 'text', text: bloatedPrefix }] },
  })
  const firstTurnText = promptContextDef.text({ agent: { session } })
  assert.match(firstTurnText, /ChatGPT\.exe/, '首轮必须命中 Codex 桌面版进程名记忆')
  assert.match(firstTurnText, /\[AMC 任务记忆 v1 hits=1/, '首轮召回段必须非空')

  // 场景 B：多轮不滞后 — deriveMessages() 仍只有第 1 轮消息，第 2 轮 claimed 问端口监听
  session.deriveMessages = () => [{ role: 'user', content: [{ type: 'text', text: 'Codex 桌面版的进程名是什么？' }] }]
  mockCtx.emit('agent/inbox/claimed', {
    agent: { session },
    message: { role: 'user', content: '本地调试代理默认监听哪个端口？' },
  })
  const secondTurnText = promptContextDef.text({ agent: { session } })
  assert.match(secondTurnText, /127\.0\.0\.1:18765/, '第 2 轮必须立即按新问题召回，不能滞后')

  // 场景 C：D-PM18-06 短 query 拦截（"装好了"/"好的" 拦截；"LOCK_HELD" 放行）
  mockCtx.emit('agent/inbox/claimed', {
    agent: { session },
    message: { role: 'user', content: '装好了' },
  })
  const shortText = promptContextDef.text({ agent: { session } })
  assert.doesNotMatch(shortText, /\[AMC 任务记忆 v1/, '3 字短闲聊不应触发任务召回')

  mockCtx.emit('agent/inbox/claimed', {
    agent: { session },
    message: { role: 'user', content: '好的' },
  })
  assert.doesNotMatch(promptContextDef.text({ agent: { session } }), /\[AMC 任务记忆 v1/, '2 字短闲聊不应触发任务召回')

  mockCtx.emit('agent/inbox/claimed', {
    agent: { session },
    message: { role: 'user', content: 'LOCK_HELD' },
  })
  const codeText = promptContextDef.text({ agent: { session } })
  assert.match(codeText, /LOCK_HELD/, '4+ 字符标识符应豁免短 query 拦截并正常命中')

  // 场景 D：默认不落盘 amc-debug.jsonl
  assert.equal(fs.existsSync(path.join(dataDir, 'amc-debug.jsonl')), false, '默认不得落盘 amc-debug.jsonl')

  console.log('PASS AMC-first-turn-claimed')
  console.log('PASS AMC-multi-turn-no-lag')
  console.log('PASS AMC-short-query-guard')
  console.log('PASS AMC-no-default-debug-log')
  console.log(JSON.stringify({ test: 'amc-first-turn', status: 'PASS' }))
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
