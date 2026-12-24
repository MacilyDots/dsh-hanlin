// Phase 1 路由级离线测试：真实加载 index.mjs 的 /extract-sync/run 与 /extract-sync/status，
// 子进程是一个只读离线假服务（不调用任何模型/网络），验证 202/409/进度/合并/锁释放。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-046-routes-'))
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const waitFor = async (fn, label, tries = 200) => {
  for (let i = 0; i < tries; i += 1) {
    if (fn()) return
    await tick(10)
  }
  throw new Error('waitFor timeout: ' + label)
}
try {
  const serviceData = path.join(root, 'service-data')
  const library = path.join(root, 'lib')
  const dataDir = path.join(root, 'hanlin-data')
  fs.mkdirSync(serviceData, { recursive: true }); fs.mkdirSync(library, { recursive: true })
  const configFile = path.join(root, 'config.json'); fs.writeFileSync(configFile, '{}')
  const script = path.join(root, 'fake_extract_service.py')
  fs.writeFileSync(script, [
    'import json, sys, time',
    'from pathlib import Path',
    'args = sys.argv[1:]',
    'def opt(name):',
    '    return args[args.index(name) + 1]',
    'root = Path(opt("--data-root"))',
    'stage = Path(opt("--library-root"))',
    'counter = root / "spawn-count.txt"',
    'count = int(counter.read_text()) if counter.exists() else 0',
    'counter.write_text(str(count + 1))',
    'def emit(completed, window_id, status):',
    '    sys.stderr.write(json.dumps(dict(event="window_progress", completed=completed, total=3, window_id=window_id, status=status)) + "\\n")',
    '    sys.stderr.flush()',
    'emit(1, "win-001", "processed")',
    '(root / "ready").write_text("1")',
    'gate = root / "gate"',
    'deadline = time.time() + 10',
    'while not gate.exists() and time.time() < deadline:',
    '    time.sleep(0.02)',
    'if not gate.exists():',
    '    sys.stderr.write(json.dumps(dict(code="FAKE_TIMEOUT", message="fake gate timeout")) + "\\n")',
    '    sys.exit(4)',
    '(stage / "hanlin-data").mkdir(parents=True, exist_ok=True)',
    'entry = dict(layer="M2", kind="Claim", title="后台离线候选", content=json.dumps(dict(summary="后台离线候选"), ensure_ascii=False), projectId="hanlin-research", source=dict(kind="session_ref", sessionId="11111111-1111-4111-8111-111111111111", seq=2))',
    '(stage / "hanlin-data" / "memory.json").write_text(json.dumps(dict(entries=[entry]), ensure_ascii=False), encoding="utf-8")',
    'emit(2, "win-002", "duplicate_skipped")',
    'emit(3, "win-003", "processed")',
    'receipt = dict(status="completed", run_id="run-fake", plan_id=opt("--plan"), summary=dict(pending_inserted=99, duplicate_at_write=1, gate_blocked=2, processed=2, duplicate_skipped=1), actual_cost_usd=0.000321, windows=[])',
    'sys.stdout.write(json.dumps(receipt) + "\\n")',
    'sys.stdout.flush()',
  ].join('\n') + '\n')

  const routes = new Map()
  const cleanups = []
  const connection = { fetch: { register(spec) { routes.set(spec.path, spec); return () => routes.delete(spec.path) } } }
  const fakePrompt = { systemPrompt: { context: () => () => {} } }
  const ctx = {
    connection,
    get(name) {
      if (name === 'connection') return connection
      if (name === 'profileContext') return { dir: path.join(root, 'profile') }
      return undefined
    },
    provide() {},
    on() {},
    tools: { register() { return () => {} } },
    inject(deps, cb) {
      if (deps.includes('connection')) cb({ connection })
      else if (deps.includes('systemPrompt')) cb(fakePrompt)
    },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose) },
  }
  const python = process.env.HANLIN_TEST_PYTHON || 'python'
  const pluginConfig = {
    dataDir, uiEnabled: true, projectRoots: [], amc: { enabled: false },
    extractSync: {
      enabled: true, python, entry: script, dataRoot: serviceData, config: configFile,
      project: 'hanlin-research', libraryRoot: library, timeoutPreviewMs: 5000, timeoutRunMs: 10000,
    },
  }
  apply(ctx, pluginConfig)
  assert.ok(routes.has('/api/dsh-hanlin/extract-sync/run'))
  assert.ok(routes.has('/api/dsh-hanlin/extract-sync/status'))
  const call = async (method, routePath, body) => {
    const spec = routes.get('/api/dsh-hanlin/extract-sync/' + routePath)
    assert.ok(spec, 'route not registered: ' + routePath)
    const request = { url: spec.path, method, signal: new AbortController().signal, json: async () => body }
    const response = await spec.fetch(request)
    return { status: response.status, json: await response.json() }
  }
  const planId = 'plan-' + 'a'.repeat(32)
  const body = { planId, confirm: true }

  try {
    const idle = await call('GET', 'status')
    assert.equal(idle.status, 200); assert.deepEqual(idle.json, { ok: true, job: { status: 'idle' } })

    const started = await call('POST', 'run', body)
    assert.equal(started.status, 202, '后台启动返回 202')
    assert.equal(started.json.ok, true)
    const job = started.json.job
    assert.equal(job.status, 'running')
    assert.equal(typeof job.jobId, 'string'); assert.ok(job.jobId.length > 0)
    assert.equal(job.planId, planId)
    assert.equal(typeof job.startedAt, 'number')
    assert.equal(job.totalWindows, 0)
    assert.equal(job.completedWindows, 0)
    assert.equal(job.currentWindow, null)
    assert.equal(job.lastEventAt, job.startedAt)

    await waitFor(() => fs.existsSync(path.join(serviceData, 'ready')), 'fake service ready')
    await waitFor(() => routes.size >= 2, 'routes ready')
    let running = await call('GET', 'status')
    for (let i = 0; i < 100 && running?.json?.job?.completedWindows !== 1; i += 1) {
      await tick(20)
      running = await call('GET', 'status')
    }
    assert.equal(running.status, 200)
    assert.equal(running.json.job.jobId, job.jobId)
    assert.equal(running.json.job.status, 'running')
    assert.equal(running.json.job.totalWindows, 3)
    assert.equal(running.json.job.completedWindows, 1)
    assert.equal(running.json.job.currentWindow, 'win-001')
    assert.equal(running.json.job.lastEventAt >= job.startedAt, true)

    // 单飞：运行中再次 POST run 必须 409 EXTRACT_SYNC_BUSY，并带当前 job；不启动第二个子进程。
    const busy = await call('POST', 'run', body)
    assert.equal(busy.status, 409)
    assert.equal(busy.json.ok, false)
    assert.equal(busy.json.code, 'EXTRACT_SYNC_BUSY')
    assert.equal(busy.json.job.jobId, job.jobId)
    assert.equal(busy.json.job.status, 'running')
    // 参数校验优先于 busy：非法 planId / 缺 confirm 返回 400，不算冲突。
    const badPlan = await call('POST', 'run', { planId: 'bad', confirm: true })
    assert.equal(badPlan.status, 400); assert.equal(badPlan.json.code, 'INVALID_ARGUMENT')
    const noConfirm = await call('POST', 'run', { planId })
    assert.equal(noConfirm.status, 400); assert.equal(noConfirm.json.code, 'CONFIRMATION_REQUIRED')
    assert.equal(fs.readFileSync(path.join(serviceData, 'spawn-count.txt'), 'utf8'), '1', '并发请求不得启动第二个子进程')

    // 放行假服务：输出剩余进度、staging Pending 与 stdout 最终 JSON；等任务完成。
    fs.writeFileSync(path.join(serviceData, 'gate'), 'go')
    let done = null
    for (let i = 0; i < 200; i += 1) {
      await tick(20)
      const status = await call('GET', 'status')
      if (status.json.job?.status !== 'running') { done = status.json.job; break }
    }
    assert.ok(done, '任务应在假服务完成后收敛')
    assert.equal(done.status, 'completed')
    assert.equal(done.jobId, job.jobId)
    assert.equal(done.totalWindows, 3)
    assert.equal(done.completedWindows, 3)
    assert.equal(done.currentWindow, null)
    assert.equal(typeof done.finishedAt, 'number')
    assert.equal(done.error, undefined)
    assert.equal(done.run.status, 'completed')
    assert.deepEqual(done.run.ui_merge, { inserted: 1, duplicates: 0, held: 0 })
    assert.equal(done.run.summary.pending_inserted, 1, 'UI 入队数必须取活库实际新增')
    assert.equal(done.run.summary.gate_blocked, 2)
    assert.equal(done.run.summary.duplicate_at_write, 1)
    assert.equal(done.run.actual_cost_usd, 0.000321)
    // 活库确实收到 Pending-only 候选。
    const live = JSON.parse(fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8'))
    const inserted = live.entries.find((e) => e.title === '后台离线候选')
    assert.ok(inserted, '合并后的候选必须写入活库')
    assert.equal(inserted.status, 'candidate')
    assert.equal(inserted.approval, 'Pending')
    assert.equal(inserted.verification, 'Unverified')
    // 空闲时 status 返回最近一次任务。
    const last = await call('GET', 'status')
    assert.equal(last.json.job.jobId, job.jobId)

    // 锁已释放：移除旧 gate/ready 后再次启动应得到新 job 并新建子进程；第二次运行可能命中 duplicate。
    fs.rmSync(path.join(serviceData, 'gate')); fs.rmSync(path.join(serviceData, 'ready'))
    const again = await call('POST', 'run', body)
    assert.equal(again.status, 202)
    assert.notEqual(again.json.job.jobId, job.jobId)
    for (let i = 0; i < 200; i += 1) {
      await tick(20)
      if (fs.existsSync(path.join(serviceData, 'ready'))) break
    }
    assert.equal(fs.readFileSync(path.join(serviceData, 'spawn-count.txt'), 'utf8'), '2')
    fs.writeFileSync(path.join(serviceData, 'gate'), 'go')
    let secondDone = null
    for (let i = 0; i < 200; i += 1) {
      await tick(20)
      const status = await call('GET', 'status')
      if (status.json.job?.status !== 'running') { secondDone = status.json.job; break }
    }
    assert.equal(secondDone?.status, 'completed')
    assert.equal(secondDone.jobId, again.json.job.jobId)
    assert.equal(typeof secondDone.run.ui_merge?.duplicates, 'number')

    console.log(JSON.stringify({ test: 'extract-sync-routes', status: 'PASS', http: [202, 409, 200], remoteCalls: 0, spawns: 2 }))
  } finally {
    for (const dispose of cleanups.splice(0).reverse()) { try { dispose() } catch {} }
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
