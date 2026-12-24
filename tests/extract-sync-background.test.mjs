// Phase 1 离线测试：单飞后台任务、stderr 进度解析、失败/超时/dispose 清理。零模型、零网络。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import {
  resolveExtractSync, runCommand, parseProgressLine, createExtractJobManager, mergeStagedPending,
} from '../core/extract-sync.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-046-bg-'))
const file = (name, text = 'fixture') => { const p = path.join(root, name); fs.writeFileSync(p, text); return p }
const entry = file('hanlin-entry.py'); const config = file('config.json', '{}'); const dataDir = path.join(root, 'data'); const library = path.join(root, 'lib')
fs.mkdirSync(dataDir); fs.mkdirSync(library)
const base = { extractSync: { enabled: true, python: process.execPath, entry, dataRoot: dataDir, config, project: 'hanlin-research', libraryRoot: library, timeoutPreviewMs: 5000, timeoutRunMs: 5000 } }
const options = resolveExtractSync(base)
const planId = 'plan-' + 'a'.repeat(32)
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const waitFor = async (fn, label, tries = 80) => {
  for (let i = 0; i < tries; i += 1) {
    if (fn()) return
    await tick(5)
  }
  throw new Error('waitFor timeout: ' + label)
}

function fakeSpawn(handler) {
  const calls = []
  const spawnImpl = (command, args, opts) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter()
    child.killed = false
    child.kill = () => { child.killed = true; handler.killed = true }
    calls.push({ command, args, opts, child })
    queueMicrotask(() => handler(child, args, opts))
    return child
  }
  return { calls, spawnImpl }
}
const progressLine = (completed, total, windowId, status) => JSON.stringify({ event: 'window_progress', completed, total, window_id: windowId, status })

try {
  // 1) 脱敏解析器：只接受固定字段；非 JSON、额外正文/密钥字段、非法格式一律不进入 UI 状态。
  const parsed = parseProgressLine(`{"event":"window_progress","completed":3,"total":13,"window_id":"win-03","status":"processed","content":"SECRET","path":"C:\\\\secret"}`)
  assert.deepEqual(parsed, { event: 'window_progress', completed: 3, total: 13, window_id: 'win-03', status: 'processed' })
  for (const bad of ['plain log line', '{bad json', '{"event":"other","completed":1,"total":2,"window_id":"w","status":"processed"}',
    '{"event":"window_progress","completed":-1,"total":2,"window_id":"w","status":"processed"}',
    '{"event":"window_progress","completed":1,"total":2,"window_id":"w with space","status":"processed"}',
    '{"event":"window_progress","completed":1,"total":2,"window_id":"w","status":"PROCESSED"}']) {
    assert.equal(parseProgressLine(bad), null, '必须忽略非法进度行：' + bad)
  }

  // 2) runCommand 按行解析 stderr（跨 chunk 拼接），忽略普通日志，保留 stdout 最终 JSON。
  const seen = []
  const progressFake = fakeSpawn((child) => {
    child.stderr.emit('data', Buffer.from('python warning: not-json\n' + progressLine(1, 3, 'win-1', 'processed') + '\n{"event":"window_progress","comp'))
    child.stderr.emit('data', Buffer.from('leted":2,"total":3,"window_id":"win-2","status":"duplicate_skipped","secret":"LEAK"}\n'))
    child.stdout.emit('data', Buffer.from(JSON.stringify({ status: 'completed', summary: { processed: 2 } }) + '\n'))
    child.emit('close', 0, null)
  })
  const commandResult = await runCommand('py', [], { spawnImpl: progressFake.spawnImpl, env: {}, timeoutMs: 5000, onProgress: (p) => seen.push(p) })
  assert.equal(commandResult.status, 'completed')
  assert.deepEqual(seen, [
    { event: 'window_progress', completed: 1, total: 3, window_id: 'win-1', status: 'processed' },
    { event: 'window_progress', completed: 2, total: 3, window_id: 'win-2', status: 'duplicate_skipped' },
  ])
  assert.equal(JSON.stringify(seen).includes('LEAK'), false, '额外字段不得透传')

  // 失败时错误详情从最后一条 JSON 错误行提取，不被后面的进度行遮蔽。
  const failFake = fakeSpawn((child) => {
    child.stderr.emit('data', Buffer.from(progressLine(1, 2, 'win-1', 'failed') + '\n{"message":"service boom","code":"X"}\n' + progressLine(2, 2, 'win-2', 'failed') + '\n'))
    child.emit('close', 3, null)
  })
  await assert.rejects(runCommand('py', [], { spawnImpl: failFake.spawnImpl, env: {}, timeoutMs: 5000 }),
    (e) => /service boom/.test(e.message) && e.code === 'EXTRACT_SYNC_UNAVAILABLE')

  // 3) 单飞：运行中再次 start 抛 EXTRACT_SYNC_BUSY 且不启动第二个 job；参数非法先于 busy 校验。
  let clock = 1000
  let runs = 0
  const releases = []
  const manager = createExtractJobManager({
    now: () => clock,
    makeId: () => 'job-' + (runs + 1),
    runJob: async (_options, _body, _deps) => {
      runs += 1
      await new Promise((resolve) => releases.push(resolve))
      return {
        result: { status: 'completed', summary: { pending_inserted: 9, duplicate_at_write: 1, gate_blocked: 2, processed: 2 }, actual_cost_usd: 0.01 },
        merge: { inserted: 2, duplicates: 1, held: 3, details: [] },
      }
    },
  })
  assert.deepEqual(manager.status(), { status: 'idle' })
  const firstJob = manager.start(options, { planId, confirm: true })
  assert.equal(firstJob.status, 'running')
  assert.equal(firstJob.jobId, 'job-1')
  assert.equal(firstJob.planId, planId)
  assert.equal(firstJob.startedAt, 1000)
  assert.equal(firstJob.totalWindows, 0)
  assert.equal(firstJob.completedWindows, 0)
  assert.equal(firstJob.currentWindow, null)
  assert.equal(firstJob.lastEventAt, 1000)
  await tick(5)
  assert.equal(runs, 1)
  assert.throws(() => manager.start(options, { planId, confirm: true }), (e) => {
    return e.code === 'EXTRACT_SYNC_BUSY' && e.job?.jobId === 'job-1' && e.job?.status === 'running'
  })
  assert.equal(runs, 1, '并发 start 不得启动第二个任务')
  assert.throws(() => manager.start(options, { planId: 'bad', confirm: true }), { code: 'INVALID_ARGUMENT' })
  assert.throws(() => manager.start(options, { planId, confirm: false }), { code: 'CONFIRMATION_REQUIRED' })
  assert.throws(() => manager.start(options, { planId, confirm: true, maxWindows: 0 }), { code: 'INVALID_ARGUMENT' })
  assert.equal(runs, 1)
  // 无进度事件（旧版服务）时仍显示运行中：total/completed 保持 0/null，startedAt/lastEventAt 可用于已耗时回退。
  clock = 2500
  const legacyStatus = manager.status()
  assert.equal(legacyStatus.status, 'running'); assert.equal(legacyStatus.totalWindows, 0); assert.equal(legacyStatus.completedWindows, 0)
  releases.shift()()
  const firstDone = await manager.waitForIdle()
  assert.equal(firstDone.status, 'completed')
  assert.equal(firstDone.finishedAt, 2500)
  assert.equal(firstDone.lastEventAt, 2500)
  assert.equal(firstDone.currentWindow, null)
  assert.deepEqual(firstDone.run.ui_merge, { inserted: 2, duplicates: 1, held: 3 })
  assert.equal(firstDone.run.summary.pending_inserted, 2)
  assert.equal(firstDone.run.summary.duplicate_at_write, 2)
  assert.equal(firstDone.run.summary.gate_blocked, 5)
  assert.equal(manager.status().jobId, 'job-1')
  // 完成后锁释放：可再次启动，jobId 递增。
  const secondJob = manager.start(options, { planId, confirm: true })
  assert.equal(secondJob.jobId, 'job-2')
  await tick(5)
  releases.shift()()
  const secondDone = await manager.waitForIdle()
  assert.equal(secondDone.status, 'completed')
  assert.equal(runs, 2)

  // 4) 真实 runConfirmed + 活库合并闭环：stderr 进度实时更新，完成后 ui_merge 校正并清理 staging。
  const stagedEntry = { layer: 'M2', kind: 'Claim', title: '后台离线候选', content: '{"summary":"后台离线候选"}', projectId: 'hanlin-research', source: { kind: 'session_ref', sessionId: '11111111-1111-4111-8111-111111111111', seq: 2 } }
  const mergedInputs = []
  const store = { add(input, opts) { mergedInputs.push({ input, opts }); return { ok: true, entry: { id: 'mem-bg-1', status: 'candidate', approval: 'Pending' } } } }
  const gate = (args) => ({ kind: 'model', projectId: args.projectId, source: args.source, sessionId: args.sessionId })
  let bgChild = null; let bgStage = null
  const bgFake = fakeSpawn((child, args) => {
    bgChild = child
    bgStage = args[args.indexOf('--library-root') + 1]
    child.stderr.emit('data', Buffer.from(progressLine(1, 3, 'win-1', 'processed') + '\n'))
  })
  const bgManager = createExtractJobManager()
  const bgJob = bgManager.start(options, { planId, confirm: true }, {
    spawnImpl: bgFake.spawnImpl, env: {}, store, modelGate: gate, mergeStagedPending, fallbackProjectId: 'proj-fallback',
  })
  assert.equal(bgJob.status, 'running')
  await waitFor(() => bgManager.status().completedWindows === 1, 'first progress')
  assert.equal(bgManager.status().totalWindows, 3)
  assert.equal(bgManager.status().currentWindow, 'win-1')
  assert.equal(bgManager.status().status, 'running')
  bgChild.stderr.emit('data', Buffer.from(progressLine(2, 3, 'win-2', 'duplicate_skipped') + '\n'))
  await waitFor(() => bgManager.status().completedWindows === 2 && bgManager.status().currentWindow === 'win-2', 'second progress')
  assert.ok(bgManager.status().lastEventAt >= bgManager.status().startedAt)
  fs.mkdirSync(path.join(bgStage, 'hanlin-data'), { recursive: true })
  fs.writeFileSync(path.join(bgStage, 'hanlin-data', 'memory.json'), JSON.stringify({ entries: [stagedEntry] }))
  bgChild.stderr.emit('data', Buffer.from(progressLine(3, 3, 'win-3', 'processed') + '\n'))
  bgChild.stdout.emit('data', Buffer.from(JSON.stringify({
    status: 'completed', summary: { pending_inserted: 99, duplicate_at_write: 1, gate_blocked: 2, processed: 2 }, actual_cost_usd: 0.00042, windows: [{ status: 'processed' }],
  }) + '\n'))
  bgChild.emit('close', 0, null)
  const bgDone = await bgManager.waitForIdle()
  assert.equal(bgDone.status, 'completed')
  assert.equal(bgDone.completedWindows, 3)
  assert.equal(bgDone.totalWindows, 3)
  assert.equal(bgDone.currentWindow, null)
  assert.equal(typeof bgDone.finishedAt, 'number')
  assert.deepEqual(bgDone.run.ui_merge, { inserted: 1, duplicates: 0, held: 0 })
  assert.equal(bgDone.run.summary.pending_inserted, 1)
  assert.equal(bgDone.run.summary.duplicate_at_write, 1)
  assert.equal(bgDone.run.summary.gate_blocked, 2)
  assert.equal(bgDone.run.actual_cost_usd, 0.00042)
  assert.equal(mergedInputs.length, 1)
  assert.equal(mergedInputs[0].input.content, stagedEntry.content)
  assert.equal(fs.existsSync(bgStage), false, '成功合并后 staging 必须清理')
  assert.equal(bgManager.status().jobId, bgJob.jobId)

  // 5) 子进程失败：状态 failed、不合并活库、staging 清理。
  let failedStage = null
  const failedFake = fakeSpawn((child, args) => {
    failedStage = args[args.indexOf('--library-root') + 1]
    child.stderr.emit('data', Buffer.from(progressLine(1, 2, 'win-x', 'failed') + '\n{"code":"FAIL_X","message":"offline failure"}\n'))
    child.emit('close', 1, null)
  })
  let failedMerges = 0
  const failManager = createExtractJobManager()
  failManager.start(options, { planId, confirm: true }, {
    spawnImpl: failedFake.spawnImpl, env: {}, store: { add() { failedMerges += 1; return { ok: true, entry: { id: 'bad' } } } },
    modelGate: gate, mergeStagedPending,
  })
  const failedDone = await failManager.waitForIdle()
  assert.equal(failedDone.status, 'failed')
  assert.equal(failedDone.run, undefined)
  assert.match(failedDone.error?.message ?? '', /offline failure/)
  assert.equal(failedMerges, 0, '失败任务不得污染活库')
  assert.equal(typeof failedDone.finishedAt, 'number')
  assert.equal(fs.existsSync(failedStage), false, '失败后 staging 必须清理')

  // 6) 子进程超时：状态 failed，未合并活库。
  let timeoutStage = null
  const timeoutFake = fakeSpawn((_child, args) => { timeoutStage = args[args.indexOf('--library-root') + 1] })
  const timeoutManager = createExtractJobManager()
  timeoutManager.start({ ...options, timeoutRunMs: 80 }, { planId, confirm: true }, {
    spawnImpl: timeoutFake.spawnImpl, env: {}, store: { add() { failedMerges += 1; return { ok: true, entry: { id: 'bad' } } } },
    modelGate: gate, mergeStagedPending,
  })
  const timeoutDone = await timeoutManager.waitForIdle()
  assert.equal(timeoutDone.status, 'failed')
  assert.equal(timeoutDone.error?.code, 'EXTRACT_SYNC_TIMEOUT')
  assert.equal(failedMerges, 0, '超时任务不得污染活库')
  assert.equal(timeoutFake.calls[0].child.killed, true, '超时必须终止子进程')
  assert.equal(fs.existsSync(timeoutStage), false, '超时后 staging 必须清理')

  // 7) dispose：终止仍在运行的子进程、状态落 failed(EXTRACT_SYNC_DISPOSED)、清理 staging。
  let disposeStage = null; let disposeChild = null
  const disposeFake = fakeSpawn((child, args) => { disposeChild = child; disposeStage = args[args.indexOf('--library-root') + 1] })
  const disposeManager = createExtractJobManager()
  disposeManager.start(options, { planId, confirm: true }, {
    spawnImpl: disposeFake.spawnImpl, env: {}, store, modelGate: gate, mergeStagedPending,
  })
  await waitFor(() => disposeChild !== null, 'dispose spawn')
  const disposedPromise = disposeManager.dispose()
  const disposedDone = await disposedPromise
  assert.equal(disposeFake.calls[0].child === disposeChild, true)
  assert.equal(disposeFake.calls[0].child.listenerCount('error') > 0, true)
  assert.equal(disposeChild.killed, true, 'dispose 必须终止仍在运行的子进程')
  assert.equal(disposedDone.status, 'failed')
  assert.equal(disposedDone.error?.code, 'EXTRACT_SYNC_DISPOSED')
  assert.equal(bgManager.status().status, 'completed')
  assert.equal(fs.existsSync(disposeStage), false, 'dispose 后 staging 必须清理')
  assert.throws(() => disposeManager.start(options, { planId, confirm: true }), (e) => e.code === 'EXTRACT_SYNC_UNAVAILABLE')

  // 显式验证 dispose 调用了 kill：fakeSpawn 的 handler 对象记录 killed（通过外部引用检查）。
  console.log(JSON.stringify({
    test: 'extract-sync-background', status: 'PASS',
    checks: ['parse', 'chunked-progress', 'single-flight', 'live-progress-merge', 'failed', 'timeout', 'dispose', 'legacy-fallback'],
    remoteCalls: 0,
  }))
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
