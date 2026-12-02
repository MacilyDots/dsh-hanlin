// 原子写重验锁专项测试（故障注入）
// 验证：重试期间一旦失去写者锁，目标文件保持原样，且保留故障停机语义。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeFileAtomicSync } from '../core/atomic-write.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-aw-'))
const results = {}
const mkFakeFs = (renamePlan) => {
  let n = 0
  return {
    mkdirSync: fs.mkdirSync,
    openSync: fs.openSync,
    writeFileSync: fs.writeFileSync,
    closeSync: fs.closeSync,
    unlinkSync: fs.unlinkSync,
    renameSync: (a, b) => {
      n += 1
      const plan = renamePlan[n]
      if (plan === 'EPERM' || plan === 'EBUSY' || plan === 'EACCES') {
        const e = new Error(plan); e.code = plan; throw e
      }
      return fs.renameSync(a, b)
    },
  }
}

// T1：锁始终有效 + 首轮 EPERM + 二轮成功 → 应写入成功，beforeRename 被调用 2 次
{
  const target = path.join(dir, 't1.json')
  fs.writeFileSync(target, 'OLD', 'utf8')
  let before = 0
  writeFileAtomicSync(target, 'NEW', {
    fsImpl: mkFakeFs({ 1: 'EPERM', 2: 'ok' }),
    retryDelayMs: 1,
    beforeRename: () => { before += 1 },
  })
  results.T1_retry_success = {
    pass: fs.readFileSync(target, 'utf8') === 'NEW' && before === 2,
    content: fs.readFileSync(target, 'utf8'),
    beforeRenameCalls: before,
  }
}

// T2：首轮 EPERM 后锁丢失 → 第二次 beforeRename 抛错 → 目标文件必须保持 OLD，临时文件被清理
{
  const target = path.join(dir, 't2.json')
  fs.writeFileSync(target, 'OLD', 'utf8')
  let before = 0
  let lockHeld = true
  let caught = null
  try {
    writeFileAtomicSync(target, 'NEW', {
      fsImpl: mkFakeFs({ 1: 'EPERM', 2: 'ok' }),
      retryDelayMs: 1,
      beforeRename: () => {
        before += 1
        if (before === 2) lockHeld = false // 第二次尝试前锁已被接管
        if (!lockHeld) {
          const e = new Error('写入锁已释放'); e.code = 'LOCK_RELEASED'; throw e
        }
      },
    })
  } catch (e) { caught = e?.code ?? String(e) }
  const leftovers = fs.readdirSync(dir).filter((f) => f.startsWith('t2.json.') && f.endsWith('.tmp'))
  results.T2_lock_lost_mid_retry = {
    pass: fs.readFileSync(target, 'utf8') === 'OLD' && caught === 'LOCK_RELEASED' && leftovers.length === 0,
    content: fs.readFileSync(target, 'utf8'),
    error: caught,
    tempLeftovers: leftovers.length,
    beforeRenameCalls: before,
  }
}

// T3：一直 EPerm 直到耗尽重试 → 目标不变，临时文件清理
{
  const target = path.join(dir, 't3.json')
  fs.writeFileSync(target, 'OLD', 'utf8')
  let caught = null
  const plan = {}
  for (let i = 1; i <= 20; i += 1) plan[i] = 'EPERM'
  try {
    writeFileAtomicSync(target, 'NEW', { fsImpl: mkFakeFs(plan), retries: 3, retryDelayMs: 1 })
  } catch (e) { caught = e?.code ?? String(e) }
  const leftovers = fs.readdirSync(dir).filter((f) => f.startsWith('t3.json.') && f.endsWith('.tmp'))
  results.T3_exhausted_retries = {
    pass: fs.readFileSync(target, 'utf8') === 'OLD' && caught === 'EPERM' && leftovers.length === 0,
    content: fs.readFileSync(target, 'utf8'),
    error: caught,
    tempLeftovers: leftovers.length,
  }
}

// T4：非重试错误（ENOSPC）应立即失败，不消耗重试
{
  const target = path.join(dir, 't4.json')
  fs.writeFileSync(target, 'OLD', 'utf8')
  let caught = null
  let renameCalls = 0
  const fs4 = {
    mkdirSync: fs.mkdirSync, openSync: fs.openSync, writeFileSync: fs.writeFileSync,
    closeSync: fs.closeSync, unlinkSync: fs.unlinkSync,
    renameSync: () => { renameCalls += 1; const e = new Error('ENOSPC'); e.code = 'ENOSPC'; throw e },
  }
  try { writeFileAtomicSync(target, 'NEW', { fsImpl: fs4, retries: 5, retryDelayMs: 1 }) } catch (e) { caught = e?.code }
  results.T4_non_retryable = {
    pass: caught === 'ENOSPC' && renameCalls === 1 && fs.readFileSync(target, 'utf8') === 'OLD',
    error: caught, renameCalls, content: fs.readFileSync(target, 'utf8'),
  }
}

// T5：cleanupOnError=false 时保留临时文件（ORPHAN_TMP 故障停机契约）
{
  const target = path.join(dir, 't5.json')
  fs.writeFileSync(target, 'OLD', 'utf8')
  const plan = {}; for (let i = 1; i <= 20; i += 1) plan[i] = 'EPERM'
  let caught = null
  try { writeFileAtomicSync(target, 'NEW', { fsImpl: mkFakeFs(plan), retries: 1, retryDelayMs: 1, cleanupOnError: false }) } catch (e) { caught = e?.code }
  const leftovers = fs.readdirSync(dir).filter((f) => f.startsWith('t5.json.') && f.endsWith('.tmp'))
  results.T5_orphan_tmp_kept = {
    pass: caught === 'EPERM' && leftovers.length === 1 && fs.readFileSync(target, 'utf8') === 'OLD',
    error: caught, tempLeftovers: leftovers.length,
  }
}

fs.rmSync(dir, { recursive: true, force: true })
const failed = Object.entries(results).filter(([, v]) => !v.pass).map(([k]) => k)
console.log(JSON.stringify({ suite: 'atomic-write lock revalidation', results, failed }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)

