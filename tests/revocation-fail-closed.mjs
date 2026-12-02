// 撤权状态回归：fail-closed、持久化、重启、幂等、写盘失败可报告、维护恢复
//
// 验收口径（对应独立审核两轮发现）：
//   · 首次无文件 = 正常的空撤权集合，放行
//   · 已有文件损坏/不可读/结构异常/版本不支持 = fail-closed，全部会话停止记忆交付
//   · failed 状态下普通 revoke = 拒绝（不落盘、不改状态、原文件字节不变）
//   · failed 状态下重启 = 仍 failed、仍全局拒绝
//   · 只有 recoverRevocation（显式维护、带完整清单）才能回到 ready
//   · 恢复后旧撤权会话只有在清单里出现时才继续被拒
//   · ready 状态下写盘失败 = 本进程已拦截但未持久化，必须明确报告
//   · 重复撤权幂等；重启后撤权仍生效
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { apply } from '../index.mjs'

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
const bootDir = (root) => {
  const dataDir = path.join(root, 'data')
  const cwd = path.join(root, 'r')
  fs.mkdirSync(cwd, { recursive: true })
  return { dataDir, cwd }
}
// 子进程重启探针：返回 status().revocation 与若干会话的授权结果
const probeRestart = (dataDir, cwd, sids) => {
  const probe = `
    const { apply } = await import(process.argv[1]);
    const dataDir = process.argv[2], cwd = process.argv[3];
    const sids = JSON.parse(process.argv[4]);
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
    const auth = {};
    for (const sid of sids) auth[sid] = s.isAuthorized(sid);
    console.log(JSON.stringify({
      revocationState: st.revocation.state,
      revocationCode: st.revocation.code ?? null,
      revokedCount: st.revocation.revokedCount,
      auth,
      hasRevokeRoute: routes.has('/api/dsh-hanlin/revoke'),
      hasRecoverRoute: routes.has('/api/dsh-hanlin/revoke-recover'),
    }));
  `
  const sub = spawnSync(process.execPath, ['--input-type=module', '-e', probe, indexUrl, dataDir, cwd, JSON.stringify(sids)], { encoding: 'utf8' })
  try { return JSON.parse((sub.stdout ?? '').trim()) } catch { return { parseError: (sub.stdout ?? '') + (sub.stderr ?? '') } }
}

try {
  // R1 首次无文件 → 正常空集，放行
  {
    const { dataDir, cwd } = bootDir(mkdir())
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    results.R1_first_run = {
      pass: st.revocation.state === 'ready' && st.revocation.firstRun === true
        && st.revocation.revokedCount === 0 && b.svc.isAuthorized('s-x') === true,
      revocation: st.revocation,
    }
    b.dispose()
  }

  // R2 文件损坏（非法 JSON）→ fail-closed
  {
    const { dataDir, cwd } = bootDir(mkdir())
    writeRevoked(dataDir, '{ this is not json')
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    results.R2_corrupt_json = {
      pass: st.revocation.state === 'failed'
        && st.revocation.code === 'REVOCATION_STORE_CORRUPT'
        && b.svc.isAuthorized('s-any') === false,
      revocation: st.revocation,
    }
    b.dispose()
  }

  // R3 结构异常（sessions 不是数组）→ fail-closed
  {
    const { dataDir, cwd } = bootDir(mkdir())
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
    const { dataDir, cwd } = bootDir(mkdir())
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

  // R5 读写失败（路径被目录占位）→ 启动 fail-closed；普通 revoke 被拒且不改状态
  {
    const { dataDir, cwd } = bootDir(mkdir())
    fs.mkdirSync(revFile(dataDir), { recursive: true })
    const b = boot(dataDir, cwd)
    const st = b.svc.status()
    const rv = b.svc.revoke('s-blocked')
    const after = b.svc.status()
    results.R5_io_failure = {
      pass: st.revocation.state === 'failed'
        && st.revocation.code === 'REVOCATION_STORE_UNREADABLE'
        && b.svc.isAuthorized('s-any') === false
        && rv.ok === false && rv.code === 'REVOCATION_STORE_MAINTENANCE_REQUIRED'
        && after.revocation.state === 'failed'
        && b.svc.isAuthorized('s-blocked') === false,
      bootState: st.revocation,
      revokeResult: rv,
      stateAfterRevoke: after.revocation.state,
    }
    b.dispose()
  }

  // R6 撤权后同会话被拒、其他会话放行；重复撤权幂等
  {
    const { dataDir, cwd } = bootDir(mkdir())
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
    }
    b.dispose()
  }

  // R7 failed 状态下普通 revoke 不得解锁（核心回归）
  {
    const { dataDir, cwd } = bootDir(mkdir())
    const damaged = '{"version":1,"sessions":["s-old-revoked-1","s-old-revoked-2"] BROKEN'
    writeRevoked(dataDir, damaged)
    const bytesBefore = fs.readFileSync(revFile(dataDir))
    const b = boot(dataDir, cwd)
    const st0 = b.svc.status()
    const rv = b.svc.revoke('s-current')
    const st1 = b.svc.status()
    const bytesAfter = fs.readFileSync(revFile(dataDir))
    results.R7_failed_revoke_blocked = {
      pass: st0.revocation.state === 'failed'
        && rv.ok === false && rv.code === 'REVOCATION_STORE_MAINTENANCE_REQUIRED'
        && st1.revocation.state === 'failed'
        && b.svc.isAuthorized('s-current') === false
        && b.svc.isAuthorized('s-old-revoked-1') === false
        && Buffer.compare(bytesBefore, bytesAfter) === 0,
      stateBefore: st0.revocation.state,
      revokeResult: { ok: rv.ok, code: rv.code },
      stateAfter: st1.revocation.state,
      fileUnchanged: Buffer.compare(bytesBefore, bytesAfter) === 0,
      authorizedCurrent: b.svc.isAuthorized('s-current'),
    }
    // R7b：重启后仍拒绝
    b.dispose()
    const restarted = probeRestart(dataDir, cwd, ['s-current', 's-old-revoked-1'])
    results.R7b_failed_restart_still_blocked = {
      pass: restarted.revocationState === 'failed'
        && restarted.auth?.['s-current'] === false
        && restarted.auth?.['s-old-revoked-1'] === false
        && restarted.hasRevokeRoute === true
        && restarted.hasRecoverRoute === true,
      probe: restarted,
    }
  }

  // R8 ready 状态下写盘失败 → 本进程已拦截但未持久化，必须报告
  {
    const { dataDir, cwd } = bootDir(mkdir())
    writeRevoked(dataDir, '{"version":1,"sessions":[]}')
    const b = boot(dataDir, cwd)
    // 启动时文件合法（ready）；随后把目标路径换成目录，使原子写 rename 失败
    fs.rmSync(revFile(dataDir), { force: true })
    fs.mkdirSync(revFile(dataDir), { recursive: true })
    const rv = b.svc.revoke('s-writefail')
    results.R8_ready_persist_failure = {
      pass: rv.ok === true && rv.persisted === false && rv.inProcessActive === true
        && typeof rv.persistError === 'string' && typeof rv.warning === 'string'
        && b.svc.isAuthorized('s-writefail') === false,
      revokeResult: rv,
    }
    b.dispose()
  }

  // R9 维护恢复：门禁 + 完整清单 + 旧会话仍被拒
  {
    const { dataDir, cwd } = bootDir(mkdir())
    const damaged = '{"version":1,"sessions":["s-old-a","s-old-b"] BROKEN'
    writeRevoked(dataDir, damaged)
    const b = boot(dataDir, cwd)

    const noConfirm = b.svc.recoverRevocation({ sessions: ['s-old-a'] })
    const badShape = b.svc.recoverRevocation({ confirm: true, sessions: 'nope' })
    const badItem = b.svc.recoverRevocation({ confirm: true, sessions: ['ok', 42] })
    const emptyNoAck = b.svc.recoverRevocation({ confirm: true, sessions: [] })
    const stateAfterDenied = b.svc.status().revocation.state

    // 经核验恢复：提供完整清单（含两个旧会话 + 一个新会话）
    const ok = b.svc.recoverRevocation({ confirm: true, sessions: ['s-old-a', 's-old-b', 's-new'] })
    const st = b.svc.status()
    const backups = fs.readdirSync(dataDir).filter((f) => f.startsWith('revoked-sessions.json.corrupt-'))
    const saved = JSON.parse(fs.readFileSync(revFile(dataDir), 'utf8'))

    results.R9_verified_recovery = {
      pass: noConfirm.ok === false && noConfirm.code === 'CONFIRMATION_REQUIRED'
        && badShape.ok === false && badShape.code === 'INVALID_SESSIONS'
        && badItem.ok === false && badItem.code === 'INVALID_SESSIONS'
        && emptyNoAck.ok === false && emptyNoAck.code === 'DATA_LOSS_NOT_ACKNOWLEDGED'
        && stateAfterDenied === 'failed'
        && ok.ok === true && ok.recovered === true && ok.count === 3
        && st.revocation.state === 'ready' && st.revocation.revokedCount === 3
        && b.svc.isAuthorized('s-old-a') === false
        && b.svc.isAuthorized('s-old-b') === false
        && b.svc.isAuthorized('s-new') === false
        && b.svc.isAuthorized('s-untouched') === true
        && backups.length === 1
        && Array.isArray(ok.backup) === false && typeof ok.backup === 'string'
        && saved.sessions.length === 3,
      gates: {
        noConfirm: noConfirm.code,
        badShape: badShape.code,
        badItem: badItem.code,
        emptyNoAck: emptyNoAck.code,
        stateAfterDenied,
      },
      recovery: { ok: ok.ok, count: ok.count, backup: typeof ok.backup, note: ok.note },
      stateAfter: st.revocation,
      authorizedOld: { a: b.svc.isAuthorized('s-old-a'), b: b.svc.isAuthorized('s-old-b') },
      authorizedUntouched: b.svc.isAuthorized('s-untouched'),
      backups: backups.length,
    }

    // R9b：恢复后重启，旧会话仍被拒
    b.dispose()
    const restarted = probeRestart(dataDir, cwd, ['s-old-a', 's-old-b', 's-untouched'])
    results.R9b_recovery_persists = {
      pass: restarted.revocationState === 'ready'
        && restarted.revokedCount === 3
        && restarted.auth?.['s-old-a'] === false
        && restarted.auth?.['s-old-b'] === false
        && restarted.auth?.['s-untouched'] === true,
      probe: restarted,
    }
  }

  // R10 恢复时清单不含旧会话 → 该会话被放行（证明"只有清单里才继续拒"）
  {
    const { dataDir, cwd } = bootDir(mkdir())
    writeRevoked(dataDir, '{ broken again')
    const b = boot(dataDir, cwd)
    const ok = b.svc.recoverRevocation({ confirm: true, sessions: ['s-only-this'] })
    results.R10_recovery_scope = {
      pass: ok.ok === true
        && b.svc.isAuthorized('s-only-this') === false
        && b.svc.isAuthorized('s-old-revoked-1') === true,
      authorizedOnlyThis: b.svc.isAuthorized('s-only-this'),
      authorizedOld: b.svc.isAuthorized('s-old-revoked-1'),
      note: '恢复只认清单内容；原文件不可读，无法合并。语义由人工裁决，非自动推断。',
    }
    b.dispose()
  }

  // R11 空清单 + acknowledgeDataLoss → 允许显式清零（仅 failed 态）
  {
    const { dataDir, cwd } = bootDir(mkdir())
    writeRevoked(dataDir, '{ broken zero')
    const b = boot(dataDir, cwd)
    const ok = b.svc.recoverRevocation({ confirm: true, sessions: [], acknowledgeDataLoss: true })
    results.R11_explicit_clear = {
      pass: ok.ok === true && b.svc.status().revocation.state === 'ready'
        && b.svc.status().revocation.revokedCount === 0
        && b.svc.isAuthorized('s-anything') === true,
      revocation: b.svc.status().revocation,
    }
    b.dispose()
  }

  // R12 ready 状态下恢复入口必须被拒（防止用不完整清单替换掉既有撤权）
  {
    const { dataDir, cwd } = bootDir(mkdir())
    writeRevoked(dataDir, '{"version":1,"sessions":["s-existing-1","s-existing-2"]}')
    const bytesBefore = fs.readFileSync(revFile(dataDir))
    const b = boot(dataDir, cwd)
    const st0 = b.svc.status()

    // 非空但不完整的清单：只列了第一条，第二条会被"恢复"掉
    const partial = b.svc.recoverRevocation({ confirm: true, sessions: ['s-existing-1'] })
    // 空清单 + 显式承认数据丢失：也不能绕过维护态门禁
    const cleared = b.svc.recoverRevocation({ confirm: true, sessions: [], acknowledgeDataLoss: true })
    // 形状/确认门禁在维护态之外同样不生效为"通过"
    const noConfirm = b.svc.recoverRevocation({ sessions: ['s-existing-1'] })

    const bytesAfter = fs.readFileSync(revFile(dataDir))
    const st1 = b.svc.status()

    // 产品入口同样要拦：POST /revoke-recover 在 ready 下应返回 409
    let routeStatus = null
    let routeCode = null
    const recoverRoute = b.routes.get('/api/dsh-hanlin/revoke-recover')
    if (recoverRoute) {
      const res = await recoverRoute.fetch(new Request('http://localhost/api/dsh-hanlin/revoke-recover', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true, sessions: ['s-existing-1'] }),
      }))
      routeStatus = res.status
      try { routeCode = (await res.json())?.code ?? null } catch { routeCode = null }
    }

    results.R12_ready_recovery_blocked = {
      pass: st0.revocation.state === 'ready' && st0.revocation.revokedCount === 2
        && partial.ok === false && partial.code === 'REVOCATION_STORE_NOT_IN_MAINTENANCE'
        && cleared.ok === false && cleared.code === 'REVOCATION_STORE_NOT_IN_MAINTENANCE'
        && noConfirm.ok === false && noConfirm.code === 'REVOCATION_STORE_NOT_IN_MAINTENANCE'
        && routeStatus === 409 && routeCode === 'REVOCATION_STORE_NOT_IN_MAINTENANCE'
        && st1.revocation.state === 'ready' && st1.revocation.revokedCount === 2
        && b.svc.isAuthorized('s-existing-1') === false
        && b.svc.isAuthorized('s-existing-2') === false
        && b.svc.isAuthorized('s-untouched') === true
        && Buffer.compare(bytesBefore, bytesAfter) === 0,
      stateBefore: st0.revocation,
      partial: { ok: partial.ok, code: partial.code },
      cleared: { ok: cleared.ok, code: cleared.code },
      noConfirm: { ok: noConfirm.ok, code: noConfirm.code },
      productRoute: { status: routeStatus, code: routeCode },
      stateAfter: st1.revocation,
      authorizedExisting1: b.svc.isAuthorized('s-existing-1'),
      authorizedExisting2: b.svc.isAuthorized('s-existing-2'),
      fileUnchanged: Buffer.compare(bytesBefore, bytesAfter) === 0,
    }
    b.dispose()
  }
} finally {
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}

const failed = Object.entries(results).filter(([, v]) => !v.pass).map(([k]) => k)
console.log(JSON.stringify({ suite: 'revocation fail-closed & maintenance recovery', results, failed }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
