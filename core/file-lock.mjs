// Cross-process writer lock with claim-directory takeover and persistent monotonic epoch.
// Threat model: cooperative writers; a process able to delete/forge lock files outside
// this protocol is outside the guarantee.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'

// Block without burning a CPU core. Atomics.wait is available on Node main threads
// and makes short lock contention cheap beside synchronous file I/O.
const sleeper = new Int32Array(new SharedArrayBuffer(4))
export const sleepSync = (ms) => Atomics.wait(sleeper, 0, 0, Math.max(0, ms))
const sleep = sleepSync

export function canonicalDir(dir, fsImpl = fs) {
  const abs = path.resolve(dir)
  return typeof fsImpl.realpathSync?.native === 'function'
    ? fsImpl.realpathSync.native(abs)
    : fsImpl.realpathSync(abs)
}

export function canonicalPath(file, fsImpl = fs, { mkdir = true } = {}) {
  const abs = path.resolve(file)
  const dir = path.dirname(abs)
  if (mkdir) fsImpl.mkdirSync(dir, { recursive: true })
  return path.join(canonicalDir(dir, fsImpl), path.basename(abs))
}

export function canonicalKey(file, fsImpl = fs) {
  const canonical = canonicalPath(file, fsImpl)
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e?.code === 'EPERM' }
}

function readJson(file, fsImpl) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let text
    try {
      text = fsImpl.readFileSync(file, 'utf8')
    } catch (e) {
      if (e?.code === 'ENOENT') return null
      if (['EPERM', 'EBUSY', 'EACCES'].includes(e?.code) && attempt < 11) { sleepSync(5); continue }
      throw Object.assign(new Error('写入锁状态不可读，拒绝接管'), { code: 'LOCK_UNKNOWN' })
    }
    try {
      // open('wx') publishes the directory entry just before the owner finishes
      // writing its JSON. A short, bounded retry avoids misclassifying that live
      // writer as corruption while keeping genuinely bad lock state fail-closed.
      if (text.trim()) return JSON.parse(text)
      if (attempt < 11) { sleepSync(5); continue }
    } catch {
      if (attempt < 11) { sleepSync(5); continue }
    }
    throw Object.assign(new Error('写入锁状态不可读，拒绝接管'), { code: 'LOCK_UNKNOWN' })
  }
  return null
}

function writeLock(lockPath, rec, fsImpl) {
  const fd = fsImpl.openSync(lockPath, 'r+')
  try {
    if (typeof fsImpl.ftruncateSync === 'function') fsImpl.ftruncateSync(fd, 0)
    fsImpl.writeFileSync(fd, JSON.stringify(rec), 'utf8')
    if (typeof fsImpl.fsyncSync === 'function') fsImpl.fsyncSync(fd)
  } finally { fsImpl.closeSync(fd) }
}

export function readEpochFile(epochPath, fsImpl) {
  try {
    const text = fsImpl.readFileSync(epochPath, 'utf8')
    let max = 0
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const value = JSON.parse(line)
        if (Number.isSafeInteger(value?.epoch) && value.epoch > max) max = value.epoch
      } catch {}
    }
    // INVARIANT: an unreadable/corrupt epoch must fail closed; guessing would allow
    // an old writer to take over with a lower fencing token.
    if (text.trim() && max === 0) throw Object.assign(new Error('Epoch 记录损坏，拒绝接管'), { code: 'EPOCH_UNKNOWN' })
    return max
  } catch (e) {
    if (e?.code === 'ENOENT') return 0
    throw Object.assign(new Error('Epoch 记录不可读，拒绝接管'), { code: 'EPOCH_UNKNOWN' })
  }
}

function nextEpoch(canonical, fsImpl) {
  const epochPath = `${canonical}.epoch`
  const current = readEpochFile(epochPath, fsImpl)
  const next = Math.max(current + 1, Date.now())
  // Append-only log: a partial tail is ignored by readEpoch; no rename-replace.
  const fd = fsImpl.openSync(epochPath, 'a', 0o600)
  try {
    fsImpl.writeFileSync(fd, JSON.stringify({ epoch: next, at: Date.now() }) + '\n', 'utf8')
    if (typeof fsImpl.fsyncSync === 'function') fsImpl.fsyncSync(fd)
  } finally { fsImpl.closeSync(fd) }
  return next
}

export function acquireWriterLock({ file, fsImpl = fs, attempts = 20, intervalMs = 25 } = {}) {
  const canonical = canonicalPath(file, fsImpl)
  const lockPath = `${canonical}.lock`
  const claimDir = `${lockPath}.claim`
  const token = crypto.randomUUID()
  const hostname = os.hostname()
  let released = false

  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    try {
      const fd = fsImpl.openSync(lockPath, 'wx', 0o600)
      try {
        fsImpl.writeFileSync(fd, JSON.stringify({ token, pid: process.pid, hostname, epoch: 0, file: canonical }), 'utf8')
      } finally { fsImpl.closeSync(fd) }
      const epoch = nextEpoch(canonical, fsImpl)
      writeLock(lockPath, { token, pid: process.pid, hostname, epoch, file: canonical }, fsImpl)
      return {
        token, epoch, lockPath, canonical, pid: process.pid,
        assert() {
          if (released) throw Object.assign(new Error('写入锁已释放'), { code: 'LOCK_RELEASED' })
          const cur = readJson(lockPath, fsImpl)
          if (!cur || cur.token !== token || cur.epoch !== epoch) {
            throw Object.assign(new Error('写入权已失效，停止提交'), { code: 'LOCK_LOST' })
          }
        },
        release() {
          if (released) return
          const cur = readJson(lockPath, fsImpl)
          if (!cur) { released = true; return }
          if (cur.token !== token || cur.epoch !== epoch) {
            throw Object.assign(new Error('当前锁属于新写者，旧实例不得释放'), { code: 'LOCK_NOT_OWNED' })
          }
          try { fsImpl.unlinkSync(lockPath) } finally { released = true }
        },
      }
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e
    }

    const cur = readJson(lockPath, fsImpl)
    if (cur && cur.hostname === hostname && !pidAlive(cur.pid)) {
      const claimPath = path.join(claimDir, 'claim.json')
      let claimed = false
      try {
        fsImpl.mkdirSync(claimDir)
        try {
          const fd = fsImpl.openSync(claimPath, 'wx', 0o600)
          try { fsImpl.writeFileSync(fd, JSON.stringify({ token, pid: process.pid, hostname }), 'utf8') } finally { fsImpl.closeSync(fd) }
          claimed = true
        } catch (e) {
          // Another claimer won the empty claim directory; do not touch it.
          if (e?.code !== 'EEXIST') throw e
          claimed = false
        }
      } catch (e) {
        if (e?.code !== 'EEXIST') throw e
        const claim = readJson(claimPath, fsImpl)
        if (!claim) {
          // Crash between mkdir and claim.json write: take over the empty claim atomically.
          try {
            const fd = fsImpl.openSync(claimPath, 'wx', 0o600)
            try { fsImpl.writeFileSync(fd, JSON.stringify({ token, pid: process.pid, hostname }), 'utf8') } finally { fsImpl.closeSync(fd) }
            claimed = true
          } catch (claimError) { if (claimError?.code !== 'EEXIST') throw claimError }
        } else if (claim.hostname === hostname && !pidAlive(claim.pid)) {
          const stale = `${claimDir}.stale.${crypto.randomUUID()}`
          try {
            fsImpl.renameSync(claimDir, stale)
            try { fsImpl.rmSync(stale, { recursive: true, force: true }) } catch {}
            fsImpl.mkdirSync(claimDir)
            const fd = fsImpl.openSync(claimPath, 'wx', 0o600)
            try { fsImpl.writeFileSync(fd, JSON.stringify({ token, pid: process.pid, hostname }), 'utf8') } finally { fsImpl.closeSync(fd) }
            claimed = true
          } catch (e) { if (e?.code !== 'EEXIST') throw e }
        }
      }
      if (claimed) {
        try {
          const owner = readJson(claimPath, fsImpl)
          if (!owner || owner.token !== token) throw Object.assign(new Error('接管声明已失效'), { code: 'CLAIM_LOST' })
          const again = readJson(lockPath, fsImpl)
          if (again && again.token === cur.token && again.pid === cur.pid) {
            const stale = `${lockPath}.stale.${crypto.randomUUID()}`
            try {
              fsImpl.renameSync(lockPath, stale)
              try { fsImpl.unlinkSync(stale) } catch {}
            } catch (renameError) {
              if (!['ENOENT', 'EEXIST'].includes(renameError?.code)) throw renameError
            }
          }
        } finally {
          const owner = readJson(claimPath, fsImpl)
          if (owner && owner.token === token) {
            try { fsImpl.rmSync(claimDir, { recursive: true, force: true }) } catch (e) { if (e?.code !== 'ENOENT') throw e }
          }
        }
        continue
      }
    }
    if (attempt < attempts) { sleep(intervalMs); continue }
    throw Object.assign(new Error('记忆空间已有活跃写者'), { code: 'LOCK_HELD' })
  }
  throw Object.assign(new Error('无法获取写入锁'), { code: 'LOCK_HELD' })
}
