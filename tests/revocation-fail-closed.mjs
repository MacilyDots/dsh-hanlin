// 撤权状态回归：fail-closed、持久化、重启、幂等、写盘失败可报告
//
// 验收口径（对应独立审核三项发现之一）：
//   · 首次无文件 = 正常的空撤权集合，放行
//   · 已有文件损坏/不可读/结构异常/版本不支持 = fail-closed，停止记忆交付并给出可诊断状态
//   · 写盘失败 = 本进程已拦截但未持久化，必须明确报告
//   · 重复撤权幂等
//   · 重启后撤权仍生效
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const indexUrl = new URL('../index.mjs', import.meta.url).href
const results = {}
const dirs = []
const mkdir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-rev-'))
  dirs.push(d)
  return d
}
const makeCtx = () => {
  const routes = new Map()
  const services = new Map()
  const effects = []
  const reg = (r) => { routes.set(r.path, r); return () => routes.delete(r.path) }
  return {
    routes, services, effects,
    ctx: {
      provide: (n, i) => services.set(n, i),
      get: (n) => services.get(n),
      tools: { register: () => () => {} },
      effect: (fn) => effects.push(fn),
      inject: (_d, cb) => cb({ connection: { fetch: { register: reg } } }),
      connection: { fetch: { register: reg } },
    },
  }
}
const boot = (dataDir, cwd) => {
  const { ctx, routes, effects } = makeCtx()
  const svc = apply(ctx, { dataDir, projectRoots: [{ root: cwd, projectId: 'p-rev' }] })
  return {
    svc, routes,
    dispose: () => { for (const fn of effects.reverse()) { const d = fn(); if (typeof d === 'function') d() } },
  }
}
const writeRevoked = (dataDir, payload) => {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'revoked-sessions.json'), payload, 'utf8')
}
const revFile = (dataDir) => path.join(dataDir, 'revoked-sessions.json')

try {
  // R1 首次无文件 → 正常空集，放行
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    results.R1_first_run = {
      pass: st.revocation.state === 'ready' && st.revocation.firstRun === true
        && st.revocation.revokedCount === 0 && b.svc.isAuthorized('s-x') === true,
      revocation: st.revocation,
      authorized: b.svc.isAuthorized('s-x'),
    }
    b.dispose()
  }

  // R2 文件损坏（非法 JSON）→ fail-closed
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    writeRevoked(dataDir, '{ this is not json')
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    results.R2_corrupt_json = {
      pass: st.revocation.state === 'failed'
        && st.revocation.code === 'REVOCATION_STORE_CORRUPT'
        && b.svc.isAuthorized('s-any') === false,
      revocation: st.revocation,
      authorized: b.svc.isAuthorized('s-any'),
    }
    b.dispose()
  }

  // R3 结构异常（sessions 不是数组）→ fail-closed
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    writeRevoked(dataDir, '{"version":1,"sessions":"nope"}')
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    results.R3_invalid_shape = {
      pass: st.revocation.state === 'failed'
        && st.revocation.code === 'REVOCATION_STORE_INVALID'
        && b.svc.isAuthorized('s-any') === false,
      revocation: st.revocation,
    }
    b.dispose()
  }

  // R4 版本不支持 → fail-closed
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    writeRevoked(dataDir, '{"version":99,"sessions":[]}')
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    results.R4_unsupported_version = {
      pass: st.revocation.state === 'failed'
        && st.revocation.code === 'REVOCATION_STORE_UNSUPPORTED'
        && b.svc.isAuthorized('s-any') === false,
      revocation: st.revocation,
    }
    b.dispose()
  }

  // R5 读写失败（路径被目录占位）→ 读取 fail-closed；revoke 写盘失败可报告
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(revFile(dataDir), { recursive: true }) // 用目录占位，制造读写异常
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    const rv = b.svc.revoke('s-blocked')
    results.R5_io_failure = {
      pass: st.revocation.state === 'failed'
        && b.svc.isAuthorized('s-any') === false
        && rv.ok === true && rv.persisted === false && rv.inProcessActive === true
        && typeof rv.persistError === 'string' && typeof rv.warning === 'string'
        && b.svc.isAuthorized('s-blocked') === false,
      bootState: st.revocation,
      revokeResult: rv,
    }
    b.dispose()
  }

  // R6 撤权后同会话被拒、其他会话放行；重复撤权幂等
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    const b = boot(dataDir, cwd)
    const rv1 = b.svc.revoke('s-1')
    const rv2 = b.svc.revoke('s-1')
    const rv3 = b.svc.revoke('s-1')
    const saved = JSON.parse(fs.readFileSync(revFile(dataDir), 'utf8'))
    results.R6_idempotent = {
      pass: rv1.persisted === true && rv2.ok === true && rv3.ok === true
        && b.svc.isAuthorized('s-1') === false
        && b.svc.isAuthorized('s-2') === true
        && saved.sessions.length === 1 && saved.sessions[0] === 's-1',
      persistedFile: saved,
      authorizedRevoked: b.svc.isAuthorized('s-1'),
      authorizedOther: b.svc.isAuthorized('s-2'),
    }
    b.dispose()
  }

  // R7 从 failed 状态 revoke → 备份损坏文件并恢复 ready
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    writeRevoked(dataDir, '{ broken')
    const b = boot(dataDir, cwd)
    const before = b.svc.status().revocation.state
    const rv = b.svc.revoke('s-recover')
    const after = b.svc.status().revocation
    const backups = fs.readdirSync(dataDir).filter((f) => f.startsWith('revoked-sessions.json.corrupt-'))
    results.R7_recover_from_failed = {
      pass: before === 'failed' && rv.persisted === true && after.state === 'ready'
        && after.revokedCount === 1 && backups.length === 1
        && b.svc.isAuthorized('s-recover') === false,
      stateBefore: before, stateAfter: after.state, backups: backups.length,
    }
    b.dispose()
  }

  // R8 重启后撤权仍生效（子进程重新 apply，检查新装配）
  {
    const root = mkdir(); const dataDir = path.join(root, 'data'); const cwd = path.join(root, 'r')
    fs.mkdirSync(cwd, { recursive: true })
    const b = boot(dataDir, cwd)
    b.svc.revoke('s-persist')
    b.dispose()
    const probe = `
      const { apply } = await import(process.argv[1]);
      const dataDir = process.argv[2], cwd = process.argv[3];
      const routes = new Map(), services = new Map(), effects = [];
      const reg = (r) => { routes.set(r.path, r); return () => {} };
      const ctx = {
        provide: (n, i) => services.set(n, i), get: (n) => services.get(n),
        tools: { register: () => () => {} }, effect: (fn) => effects.push(fn),
        inject: (_d, cb) => cb({ connection: { fetch: { register: reg } } }),
        connection: { fetch: { register: reg } },
      };
      const s = apply(ctx, { dataDir, projectRoots: [{ root: cwd, projectId: 'p-rev' }] });
      const st = s.status();
      console.log(JSON.stringify({
        revocationState: st.revocation.state,
        revokedCount: st.revocation.revokedCount,
        authorizedPersist: s.isAuthorized('s-persist'),
        authorizedFresh: s.isAuthorized('s-fresh'),
        hasRevokeRoute: routes.has('/api/dsh-hanlin/revoke'),
      }));
    `
    const sub = spawnSync(process.execPath, ['--input-type=module', '-e', probe, indexUrl, dataDir, cwd], { encoding: 'utf8' })
    let parsed = null
    try { parsed = JSON.parse((sub.stdout ?? '').trim()) } catch { parsed = { error: (sub.stdout ?? '') + (sub.stderr ?? '') } }
    results.R8_restart_persists = {
      pass: parsed.revocationState === 'ready' && parsed.revokedCount === 1
        && parsed.authorizedPersist === false && parsed.authorizedFresh === true
        && parsed.hasRevokeRoute === true,
      probe: parsed,
    }
  }
} finally {
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}

const failed = Object.entries(results).filter(([, v]) => !v.pass).map(([k]) => k)
console.log(JSON.stringify({ suite: 'revocation fail-closed & persistence', results, failed }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
