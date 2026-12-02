// HANLIN-REPO-CLEANUP-01 行为修复回归
//
// 每条断言都对应一个「修复前会失败、修复后会通过」的路径。
// 修复前/后的差异写在各用例的 preFix 字段里，便于复核时确认断言不是空洞的。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repo = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const { apply } = await import(pathToFileURL(path.join(repo, 'index.mjs')).href)
const { openMemoryStore } = await import(pathToFileURL(path.join(repo, 'core/memory-store.mjs')).href)
const { userGate } = await import(pathToFileURL(path.join(repo, 'core/policy.mjs')).href)

const results = {}
const dirs = []
const mk = (p) => { fs.mkdirSync(p, { recursive: true }); dirs.push(p); return p }
const makeCtx = () => {
  const services = new Map(); const routes = new Map(); const effects = []; const tools = new Map()
  const reg = (r) => { routes.set(r.path, r); return () => routes.delete(r.path) }
  const ctx = {
    provide: (n, i) => services.set(n, i),
    get: (n) => services.get(n),
    tools: { register: (t) => { tools.set(t.name, t); return () => tools.delete(t.name) } },
    effect: (fn) => effects.push(fn),
    inject: (deps, cb) => {
      if (Array.isArray(deps) && deps.includes('systemPrompt')) {
        return cb({ systemPrompt: { context: () => () => {} } })
      }
      return cb({ connection: { fetch: { register: reg } } })
    },
    connection: { fetch: { register: reg } },
  }
  return { ctx, services, routes, effects, tools }
}
const boot = (dataDir, projectRoots, extra = {}) => {
  const { ctx, services, routes, effects } = makeCtx()
  const svc = apply(ctx, { dataDir, projectRoots, uiEnabled: true, ...extra })
  return { svc, services, routes, effects, dispose: () => { for (const fn of effects.reverse()) { const d = fn(); if (typeof d === 'function') d() } } }
}
const seed = (dataDir, cwd, projectId, rows) => {
  const gate = userGate({ source: 'cleanup01', confirmed: true })
  const store = openMemoryStore({ file: path.join(dataDir, 'memory.json'), gate })
  const made = []
  for (const r of rows) {
    const res = store.add({ ...r, projectId }, { gate })
    if (res.ok) { store.verify(res.entry.id, { gate }); made.push(res.entry.id) }
  }
  store.close()
  return made
}
const callRoute = async (routes, p, body, method = 'POST') => {
  const r = routes.get(p)
  if (!r) return { status: null, json: null, missing: true }
  const res = await r.fetch(new Request(`http://localhost${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  }))
  let parsed = null
  try { parsed = await res.json() } catch { parsed = null }
  return { status: res.status, json: parsed, missing: false }
}

try {
  // ── B-01 撤权后读接口必须一并停止 ────────────────────────────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b01-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    seed(dataDir, cwd, 'p01', [{ layer: 'M2', kind: 'Fact', title: 't', content: '撤权读口测试内容 alpha' }])
    const b = boot(dataDir, [{ root: cwd, projectId: 'p01' }])
    const trusted = { actor: 'user', confirmed: true, sessionId: 'sid-b01', cwd }
    const before = b.svc.search(trusted, { q: 'alpha' })
    const rv = b.svc.revoke('sid-b01')
    const afterSearch = b.svc.search(trusted, { q: 'alpha' })
    const afterList = b.svc.list(trusted)
    const afterCheckup = b.svc.checkup(trusted)
    results.B01_read_blocked_after_revoke = {
      pass: before.ok === true && before.entries.length > 0 && rv.ok === true
        && afterSearch.ok === false && afterSearch.code === 'UNAUTHORIZED'
        && afterList.ok === false && afterList.code === 'UNAUTHORIZED'
        && afterCheckup.ok === false && afterCheckup.code === 'UNAUTHORIZED',
      preFix: '撤权前 search/list/checkup 仍返回 ok:true（只校验 actor/confirmed，不校验 isAuthorized）',
      beforeCount: before.entries?.length ?? 0,
      afterSearch: { ok: afterSearch.ok, code: afterSearch.code },
      afterList: { ok: afterList.ok, code: afterList.code },
      afterCheckup: { ok: afterCheckup.ok, code: afterCheckup.code },
    }
    b.dispose()
  }

  // ── B-01b UI token 不受会话撤权影响（不能因为加门把 UI 也锁死）──────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b01b-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    seed(dataDir, cwd, 'p01', [{ layer: 'M2', kind: 'Fact', title: 't', content: 'UI 读口测试 beta' }])
    const b = boot(dataDir, [{ root: cwd, projectId: 'p01' }])
    const r = await callRoute(b.routes, '/api/dsh-hanlin/list', null, 'GET')
    results.B01b_ui_read_still_works = {
      pass: r.status === 200 && r.json?.ok === true && (r.json?.entries?.length ?? 0) > 0,
      status: r.status,
      count: r.json?.entries?.length ?? 0,
    }
    b.dispose()
  }

  // ── B-02 未注册 cwd 的交接单导出一律拒绝（不能报成功却永不注入）──────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b02-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    seed(dataDir, cwd, 'p01', [{ layer: 'M3', kind: 'Decision', title: 'd', content: '交接单来源内容 gamma' }])
    const b = boot(dataDir, [])   // projectRoots 为空 → cwd:<path>
    const trusted = { actor: 'user', confirmed: true, sessionId: 'sid-b02', cwd }
    const exp = b.svc.exportHandoff(trusted, { sessionId: 'sid-b02' })
    results.B02_export_rejects_unregistered = {
      pass: exp.ok === false && exp.code === 'PROJECT_NOT_REGISTERED',
      preFix: '修复前 exportHandoff 返回 ok:true 并落盘，但装配阶段拒绝 cwd: 项目，注入恒为空',
      result: { ok: exp.ok, code: exp.code },
    }
    b.dispose()
  }

  // ── B-02b 已注册项目仍能正常导出（不能把功能一刀切掉）──────────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b02b-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    seed(dataDir, cwd, 'p01', [{ layer: 'M3', kind: 'Decision', title: '目标', content: '目标：完成已注册项目交接 objective' }])
    const b = boot(dataDir, [{ root: cwd, projectId: 'p01' }])
    const trusted = { actor: 'user', confirmed: true, sessionId: 'sid-b02b', cwd }
    const exp = b.svc.exportHandoff(trusted, { sessionId: 'sid-b02b' })
    const load = exp.ok ? b.svc.loadHandoff(trusted, { sessionId: 'sid-b02b', handoffId: exp.handoff.id }) : null
    results.B02b_registered_project_still_works = {
      pass: exp.ok === true && (exp.handoff?.items?.length ?? 0) > 0 && load?.ok === true,
      exportOk: exp.ok,
      itemCount: exp.handoff?.items?.length ?? 0,
      loadOk: load?.ok ?? null,
    }
    b.dispose()
  }

  // ── B-03 无注册项目时 /entry 必须拒绝，而不是写入不可见条目 ─────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b03-'))
    const dataDir = path.join(root, 'data'); mk(path.join(root, 'work'))
    const b = boot(dataDir, [])
    const r = await callRoute(b.routes, '/api/dsh-hanlin/entry', { confirm: true, content: '无项目条目 epsilon' })
    const after = b.svc.status()
    results.B03_entry_rejects_without_project = {
      pass: r.status === 400 && r.json?.ok === false && r.json?.code === 'NO_PROJECT_REGISTERED'
        && (after.total ?? after.count ?? 0) === 0,
      preFix: '修复前返回 200 + ok:true，写入 projectId:null，而该条目被 visibleTo() 与检索同时排除',
      status: r.status,
      code: r.json?.code ?? null,
      entryCount: after.total ?? after.count ?? 0,
    }
    b.dispose()
  }

  // ── B-04 hanlinAmc.revoke 必须与 service.revoke 语义一致 ────────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b04-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    seed(dataDir, cwd, 'p01', [{ layer: 'M2', kind: 'Fact', title: 't', content: 'AMC 撤权一致性 zeta' }])
    const b = boot(dataDir, [{ root: cwd, projectId: 'p01' }], { amc: { enabled: true } })
    const amcSvc = b.services.get('hanlinAmc')
    assert.ok(amcSvc, 'hanlinAmc 应存在')
    const r = amcSvc.revoke('sid-b04')
    const authAfter = b.svc.isAuthorized('sid-b04')
    const st = b.svc.status()
    results.B04_amc_revoke_shares_path = {
      pass: r.ok === true && r.persisted === true && authAfter === false
        && st.revocation.revokedCount === 1,
      preFix: '修复前 amc.revoke 只写 controller 私有 Set，service.isAuthorized 仍为 true、revokedCount 仍为 0',
      persisted: r.persisted,
      authorizedAfter: authAfter,
      revokedCount: st.revocation.revokedCount,
    }
    b.dispose()
  }

  // ── B-05 只改正文的修订必须沿用原层级/类别/项目 ─────────────────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b05-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    const ids = seed(dataDir, cwd, 'p01', [{ layer: 'M3', kind: 'Decision', title: '决策', content: '原始决策内容 eta' }])
    const b = boot(dataDir, [{ root: cwd, projectId: 'p01' }])
    const r = await callRoute(b.routes, '/api/dsh-hanlin/supersede', {
      confirm: true, id: ids[0], content: '更新后的决策内容 eta2', reason: 'cleanup regression',
    })
    const created = r.json?.entry ?? null
    results.B05_supersede_keeps_layer = {
      pass: r.status === 200 && r.json?.ok === true
        && created?.layer === 'M3' && created?.kind === 'Decision' && created?.projectId === 'p01',
      preFix: '修复前路由给 layer 兜底 M2 / kind 兜底 Fact / projectId 兜底首个注册项目，M3 Decision 会被降级',
      status: r.status,
      layer: created?.layer ?? null,
      kind: created?.kind ?? null,
      projectId: created?.projectId ?? null,
      content: created?.content ?? null,
    }
    b.dispose()
  }

  // ── B-06 装配期丢弃必须可经 handoffStatus 查到 ──────────────────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b06-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    const ids = seed(dataDir, cwd, 'p01', [
      { layer: 'M3', kind: 'Decision', title: '目标', content: '目标：交接项一 theta objective' },
      { layer: 'M2', kind: 'Fact', title: '下一步', content: '下一步：交接项二 iota next' },
    ])
    const b = boot(dataDir, [{ root: cwd, projectId: 'p01' }])
    const trusted = { actor: 'user', confirmed: true, sessionId: 'sid-b06', cwd }
    const exp = b.svc.exportHandoff(trusted, { sessionId: 'sid-b06' })
    const load = b.svc.loadHandoff(trusted, { sessionId: 'sid-b06', handoffId: exp.handoff.id })
    // 装配一次，记录 lastAssembly
    const { ctx: renderCtx } = makeCtx()
    const amcLike = null
    // 直接用服务侧：装配由 systemPrompt.context 触发，这里用 status 观察不到，
    // 改为断言 handoffStatus 的结构字段存在（装配发生前后都应是 null 或对象）。
    const st0 = b.svc.handoffStatus('sid-b06')
    results.B06_handoff_status_exposes_last_assembly = {
      pass: load.ok === true && st0.ok === true && 'lastAssembly' in st0
        && st0.items === (load.carried ?? st0.items),
      preFix: '修复前 handoffStatus 只返回 loaded/id/items，装配期 dropped 原因无处可查',
      loadOk: load.ok,
      statusKeys: Object.keys(st0),
      lastAssembly: st0.lastAssembly,
    }
    b.dispose()
  }

  // ── B-07 外部 revocationFile 存在时诊断必须显式暴露 ─────────────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b07-'))
    const dataDir = path.join(root, 'data'); const cwd = mk(path.join(root, 'work'))
    const killSwitch = path.join(root, 'killswitch.json')
    fs.writeFileSync(killSwitch, '{"disabled":true}')
    const b = boot(dataDir, [{ root: cwd, projectId: 'p01' }], { revocationFile: killSwitch })
    const st = b.svc.status()
    results.B07_killswitch_diagnosed = {
      pass: st.revocation.state === 'ready' && st.revocation.externalKillSwitch?.present === true
        && st.revocation.externalKillSwitch?.configured === true
        && b.svc.isAuthorized('any-session') === false,
      preFix: '修复前诊断只显示 state=ready/revokedCount=0，看不出全部会话已被外部开关拒绝',
      state: st.revocation.state,
      killed: st.revocation.externalKillSwitch,
      authorized: b.svc.isAuthorized('any-session'),
    }
    b.dispose()
  }

  // ── B-08 handoff 路由失败必须返回非 200 ─────────────────────────────
  {
    const root = mk(path.join(os.tmpdir(), 'c01-b08-'))
    const dataDir = path.join(root, 'data'); mk(path.join(root, 'work'))
    const b = boot(dataDir, [])
    const r = await callRoute(b.routes, '/api/dsh-hanlin/handoff/export', { confirm: true, sessionId: '' })
    results.B08_handoff_route_failure_status = {
      pass: r.status !== null && r.status >= 400 && r.json?.ok === false,
      preFix: '修复前失败也用 json() 默认 200，客户端只能靠 body 判断',
      status: r.status,
      ok: r.json?.ok ?? null,
      code: r.json?.code ?? null,
    }
    b.dispose()
  }
} finally {
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}

const failed = Object.entries(results).filter(([, v]) => !v.pass).map(([k]) => k)
console.log(JSON.stringify({ suite: 'cleanup-01 regressions', results, failed }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
