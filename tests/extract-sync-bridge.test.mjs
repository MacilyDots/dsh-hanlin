// 0.4.5 后端契约测试：spawn 离线桩，禁止任何真实模型/网络请求。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import {
  resolveExtractSync, buildPreviewArgs, buildRunArgs, summarizePreview,
  runCommand, preview, runConfirmed, mergeStagedPending,
} from '../core/extract-sync.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-045-bridge-'))
const file = (name, text = 'fixture') => { const p = path.join(root, name); fs.writeFileSync(p, text); return p }
const entry = file('hanlin-entry.py'); const config = file('config.json', '{}'); const dataDir = path.join(root, 'data'); const library = path.join(root, 'lib')
fs.mkdirSync(dataDir); fs.mkdirSync(library)
const base = { extractSync: { enabled: true, python: process.execPath, entry, dataRoot: dataDir, config, project: 'hanlin-research', libraryRoot: library, timeoutPreviewMs: 5000, timeoutRunMs: 5000 } }
const options = resolveExtractSync(base)

function fakeSpawn(handler) {
  const calls = []
  const spawnImpl = (command, args, opts) => {
    calls.push({ command, args, opts })
    const child = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter()
    child.kill = () => handler.killed = true
    queueMicrotask(() => handler(child, args, opts))
    return child
  }
  return { calls, spawnImpl }
}

try {
  assert.throws(() => resolveExtractSync({}), { code: 'EXTRACT_SYNC_UNAVAILABLE' })
  assert.throws(() => resolveExtractSync({ extractSync: { ...base.extractSync, enabled: false } }), { code: 'EXTRACT_SYNC_UNAVAILABLE' })
  assert.throws(() => resolveExtractSync({ extractSync: { ...base.extractSync, entry: path.join(root, 'missing.py') } }), { code: 'EXTRACT_SYNC_UNAVAILABLE' })

  const previewBuild = buildPreviewArgs(options, { providers: ['dsh', 'chatgpt_official'], maxUsd: 3 })
  assert.ok(previewBuild.args.includes('preview')); assert.ok(!previewBuild.args.includes('--confirm')); assert.ok(!previewBuild.args.includes('run'))
  assert.deepEqual(previewBuild.request.providers, ['dsh', 'chatgpt_official'])
  assert.throws(() => buildPreviewArgs(options, { providers: ['dot'] }), { code: 'INVALID_ARGUMENT' })
  assert.throws(() => buildRunArgs(options, { planId: 'plan-' + 'a'.repeat(32) }, path.join(root, 'stage')), { code: 'CONFIRMATION_REQUIRED' })
  assert.throws(() => buildRunArgs(options, { planId: 'bad', confirm: true }, path.join(root, 'stage')), { code: 'INVALID_ARGUMENT' })
  const runArgs = buildRunArgs(options, { planId: 'plan-' + 'b'.repeat(32), confirm: true, maxUsd: 0.02, maxWindows: 2 }, path.join(root, 'stage'))
  for (const key of ['run', '--confirm', '--max-usd', '--max-windows']) assert.ok(runArgs.includes(key))
  assert.ok(runArgs.some((value) => value.includes('stage')))

  // preview 通过伪 spawn 返回冻结摘要；仅调用 preview，模型调用数仍为 0。
  let capturedPreview = []
  const fakePreview = fakeSpawn((child, args) => {
    assert.ok(args.includes('preview')); assert.ok(!args.includes('--confirm'))
    const result = {
      plan_id: 'plan-' + 'c'.repeat(32), created_at: '2026-12-22T00:00:00Z',
      discovery: { authorized_provider_counts: { dsh: 2, antigravity: 1 }, entries: [{ skipped: { unprovable_workspace: 2 } }], dot_extraction_eligible: false },
      windowization: { total_windows: 3, dedupe_skipped_windows: 1, net_windows: 2 },
      dedupe: { memory: [{ entries: 7 }], skipped_windows: 1, reasons: { source_anchor: 1 } },
      routing: { tiers: { simple: { windows: 1, model_id: 'deepseek/deepseek-flash', total_tokens: 1000, estimated_usd: 0.002 }, complex: { windows: 1, model_id: 'google/models/gemini-4-neon', total_tokens: 3000, estimated_usd: 0.02 } } },
      estimate: { total_tokens: 4000, estimated_usd: 0.022 }, batching: { suggested_max_windows: 1 }, windows: [{ source_id: 'must-not-leak-into-ui-summary' }],
    }
    child.stdout.emit('data', Buffer.from(JSON.stringify(result) + '\n'))
    child.emit('close', 0, null)
  })
  const { result } = await preview(options, { providers: ['dsh'] }, { spawnImpl: fakePreview.spawnImpl, env: {} })
  const summary = summarizePreview(result)
  assert.equal(summary.modelCalls, 0); assert.equal(summary.costUsd, 0); assert.equal(summary.discovered, 3)
  assert.equal(summary.windowization.net_windows, 2); assert.equal(summary.dotExcluded, true)
  assert.equal(summary.excluded.unprovable_workspace, 2); assert.equal('windows' in summary, false)

  // 预览专属取消：已中止不启动；进行中中止会终止对应子进程，仅影响该次 preview。
  const alreadyAborted = new AbortController(); alreadyAborted.abort()
  let cancelledSpawns = 0
  await assert.rejects(preview(options, {}, { signal: alreadyAborted.signal, env: {}, spawnImpl: () => { cancelledSpawns += 1 } }), { code: 'EXTRACT_SYNC_CANCELLED' })
  assert.equal(cancelledSpawns, 0)
  const hangingHandler = () => {}
  const hangingPreview = fakeSpawn(hangingHandler)
  const pendingAbort = new AbortController()
  const pending = assert.rejects(preview(options, {}, { spawnImpl: hangingPreview.spawnImpl, env: {}, signal: pendingAbort.signal }), { code: 'EXTRACT_SYNC_CANCELLED' })
  await new Promise((resolve) => setImmediate(resolve))
  pendingAbort.abort()
  await pending
  assert.equal(hangingPreview.calls.length, 1)
  assert.equal(hangingHandler.killed, true, '取消调用对应子进程的 kill')

  // 未确认时 runConfirmed 在 spawn 前就拒绝，离线桩一次也不执行。
  let spawnCount = 0
  await assert.rejects(runConfirmed(options, { planId: 'plan-' + 'b'.repeat(32) }, { spawnImpl: () => { spawnCount += 1 } }), { code: 'CONFIRMATION_REQUIRED' })
  assert.equal(spawnCount, 0)

  // 确认时只向 staging 写一次，随后通过候选活库同一 modelGate 合并，并清理临时目录。
  let stagingSeen = null; let gateCalls = 0
  const stagedEntry = { layer: 'M2', kind: 'Claim', title: '隔离候选项', content: '{"summary":"隔离" }', projectId: 'hanlin-research', source: { kind: 'session_ref', sessionId: '11111111-1111-4111-8111-111111111111', seq: 2 } }
  const fakeRun = fakeSpawn((child, args) => {
    stagingSeen = args[args.indexOf('--library-root') + 1]
    fs.mkdirSync(path.join(stagingSeen, 'hanlin-data'), { recursive: true })
    fs.writeFileSync(path.join(stagingSeen, 'hanlin-data', 'memory.json'), JSON.stringify({ entries: [stagedEntry] }))
    child.stdout.emit('data', Buffer.from(JSON.stringify({ status: 'completed', summary: { pending_inserted: 1 } }) + '\n'))
    child.emit('close', 0, null)
  })
  const store = { add(input, opts) { assert.equal(input.content, stagedEntry.content); assert.equal(opts.trustedSource.sessionId, stagedEntry.source.sessionId); return { ok: true, entry: { id: 'mem-live-1', status: 'candidate', approval: 'Pending' } } } }
  const receipt = await runConfirmed(options, { planId: 'plan-' + 'b'.repeat(32), confirm: true, maxWindows: 1 }, {
    spawnImpl: fakeRun.spawnImpl, env: {}, store,
    modelGate(args) { gateCalls += 1; assert.equal(args.projectId, 'hanlin-research'); assert.equal(args.source, 'hanlin-service'); return { kind: 'model', projectId: args.projectId } },
    mergeStagedPending,
  })
  assert.equal(receipt.merge.inserted, 1); assert.equal(gateCalls, 1); assert.ok(stagingSeen); assert.equal(fs.existsSync(stagingSeen), false)

  const merged = mergeStagedPending({ add: (_entry, opts) => opts.gate === 'allow' ? { ok: true, entry: { id: 'm1', status: 'candidate', approval: 'Pending' } } : { ok: false, code: 'LOCKED' } }, () => 'allow', [stagedEntry, { layer: 'M2', kind: 'Claim', source: { kind: 'manual' } }])
  assert.deepEqual([merged.inserted, merged.duplicates, merged.held], [1, 0, 1])
  // 项目归属：候选自带值优先；缺省透传当前库项目；两者都没有时不能硬编码或静默入队。
  const seenProjects = []
  const projectGate = (args) => ({ projectId: args.projectId })
  const projectStore = { add(input, opts) { seenProjects.push(opts.gate.projectId); return { ok: true, entry: { id: 'mem-' + seenProjects.length, status: 'candidate', approval: 'Pending' } } } }
  const fallbackEntry = { layer: 'M2', kind: 'Claim', title: '回退项目', content: '{}', source: stagedEntry.source }
  const inherited = mergeStagedPending(projectStore, projectGate, [stagedEntry, fallbackEntry], 'project-dsh')
  assert.deepEqual(seenProjects, ['hanlin-research', 'project-dsh'])
  assert.equal(inherited.inserted, 2)
  const missingProject = mergeStagedPending(projectStore, projectGate, [fallbackEntry], null)
  assert.deepEqual([missingProject.inserted, missingProject.held, missingProject.details[0].code], [0, 1, 'PROJECT_UNRESOLVED'])

  // 真实子进程超时：仅 node 空转，不是模型；必须杀死并明确返回超时码。
  await assert.rejects(runCommand(process.execPath, ['-e', 'setTimeout(()=>{}, 5000)'], { timeoutMs: 50, env: {} }), { code: 'EXTRACT_SYNC_TIMEOUT' })
  // 真实子进程取消：捕获 PID，AbortSignal 后该进程确实退出。
  let previewPid = null
  const abortReal = new AbortController()
  const realPending = assert.rejects(runCommand(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], {
    timeoutMs: 10000, env: {}, signal: abortReal.signal,
    spawnImpl: (...args) => { const child = spawn(...args); previewPid = child.pid; return child },
  }), { code: 'EXTRACT_SYNC_CANCELLED' })
  await new Promise((resolve) => setTimeout(resolve, 120))
  abortReal.abort()
  await realPending
  let exited = false
  for (let i = 0; i < 30 && !exited; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    try { process.kill(previewPid, 0) } catch (e) { if (e.code === 'ESRCH') exited = true }
  }
  assert.equal(exited, true, '取消后预览子进程必须终止')
  console.log(JSON.stringify({ test: 'extract-sync-bridge', status: 'PASS', checks: 27, remoteCalls: 0 }))
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
