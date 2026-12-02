// Shared atomic file write with Windows transient rename retries.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

function syncSleep(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {}
}

/**
 * Atomically write UTF-8 text via exclusive temp file + rename.
 * Supports optional beforeRename hook (e.g. lock.assert()) and fsImpl injection.
 *
 * The beforeRename hook runs **before every rename attempt**, not once before the
 * retry loop. Windows transient rename failures (EPERM/EBUSY/EACCES) can stretch
 * the window between the lock check and the commit; re-validating on each attempt
 * keeps "we still hold the writer lock" true at the moment of every commit. If the
 * hook throws — the lock was taken over or released — the temp file is removed and
 * the error propagates, so the target file keeps its previous complete content.
 */
export function writeFileAtomicSync(
  file,
  content,
  {
    fsImpl = fs,
    mode = 0o600,
    fsync = false,
    retries = 5,
    retryDelayMs = 10,
    beforeRename = null,
    cleanupOnError = true,
  } = {},
) {
  const dir = path.dirname(file)
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  fsImpl.mkdirSync(dir, { recursive: true })
  try {
    const fd = fsImpl.openSync(tmp, 'wx', mode)
    try {
      fsImpl.writeFileSync(fd, content, 'utf8')
      if (fsync && typeof fsImpl.fsyncSync === 'function') fsImpl.fsyncSync(fd)
    } finally {
      fsImpl.closeSync(fd)
    }
    let lastErr
    for (let i = 0; i <= retries; i += 1) {
      // Re-validate immediately before each commit attempt: a retry may have
      // outlived our lock, and committing then would overwrite another writer.
      if (typeof beforeRename === 'function') beforeRename()
      try {
        fsImpl.renameSync(tmp, file)
        return
      } catch (e) {
        lastErr = e
        if (!RETRY_CODES.has(e?.code) || i === retries) throw e
        syncSleep(retryDelayMs * (i + 1))
      }
    }
    throw lastErr
  } catch (e) {
    if (cleanupOnError) {
      try { fsImpl.unlinkSync(tmp) } catch {}
    }
    throw e
  }
}
