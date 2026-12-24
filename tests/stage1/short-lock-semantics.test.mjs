import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openMemoryStore } from '../../core/memory-store.mjs'
import { userGate, modelGate } from '../../core/policy.mjs'
import { sleepSync } from '../../core/file-lock.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-stage1-short-semantics-'))
const stores = []
try {
  // Atomics.wait replacement is a real blocking sleep, not a CPU spin loop.
  const t0 = performance.now()
  sleepSync(18)
  assert.ok(performance.now() - t0 >= 12)

  // Short mode releases after every transaction; exclusive mode holds one token.
  const modeFile = path.join(root, 'modes', 'memory.json')
  fs.mkdirSync(path.dirname(modeFile), { recursive: true })
  const gate = userGate({ projectId: 'p-short' })
  const shortStore = openMemoryStore({ file: modeFile, gate })
  stores.push(shortStore)
  assert.equal(shortStore.writerInfo().lockMode, 'short')
  assert.equal(shortStore.writerInfo().activeLock, false)
  assert.equal(shortStore.add({ layer: 'M2', kind: 'Fact', title: 'short', content: 'short transaction' }, { gate }).ok, true)
  assert.equal(shortStore.writerInfo().activeLock, false)
  assert.equal(shortStore.writerInfo().token, null)
  assert.equal(fs.existsSync(modeFile + '.lock'), false)
  const exclusiveFile = path.join(root, 'exclusive', 'memory.json')
  fs.mkdirSync(path.dirname(exclusiveFile), { recursive: true })
  const exclusive = openMemoryStore({ file: exclusiveFile, gate, lockMode: 'exclusive' })
  stores.push(exclusive)
  assert.equal(exclusive.writerInfo().activeLock, true)
  assert.equal(typeof exclusive.writerInfo().token, 'string')
  assert.equal(fs.existsSync(exclusiveFile + '.lock'), true)
  assert.equal(exclusive.close().ok, true)
  assert.equal(fs.existsSync(exclusiveFile + '.lock'), false)

  // Every lock-free read entry point notices an external commit and drops stale caches.
  const file = path.join(root, 'reads', 'memory.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const reader = openMemoryStore({ file, gate })
  const writer = openMemoryStore({ file, gate })
  stores.push(reader, writer)
  reader.all(); reader.search({ q: 'seed' })
  const readOps = [
    (flag) => reader.all().length,
    (flag) => reader.list().length,
    (flag) => reader.search({ q: flag }).length,
    (flag) => reader.snapshot().epoch,
    (flag) => { reader.conflicts(); return reader.snapshot().entries },
    (flag) => reader.rebuildIndex().entries,
  ]
  for (let i = 0; i < readOps.length; i += 1) {
    const marker = `refresh-marker-${i}`
    assert.equal(writer.add({ layer: 'M2', kind: 'Fact', title: `refresh-${i}`, content: marker }, { gate }).ok, true)
    const result = readOps[i](marker)
    assert.ok(i === 2 ? result === 1 : result >= i + 1, `read path ${i} did not refresh`)
    if (i !== 2) assert.equal(reader.all().some((entry) => entry.content.includes(marker)), true)
  }

  // A transient tmp from a concurrent writer is invisible to reads; only writers fail closed.
  const orphan = `${file}.live-writer.tmp`
  fs.writeFileSync(orphan, '{"partial":true}')
  for (const read of [
    () => reader.all(), () => reader.list(), () => reader.search({ q: 'refresh' }),
    () => reader.snapshot(), () => reader.conflicts(), () => reader.rebuildIndex(),
  ]) assert.doesNotThrow(read)
  const epochBeforeDenied = reader.writerInfo().epoch
  const denied = reader.verify(reader.all()[0].id, { gate: modelGate() })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'ACTOR_DENIED')
  assert.equal(reader.writerInfo().epoch, epochBeforeDenied, 'pure policy denial must not acquire a lock or advance epoch')
  assert.throws(() => reader.add({ layer: 'M2', kind: 'Fact', title: 'blocked', content: 'must not write' }, { gate }), (error) => error?.code === 'ORPHAN_TMP')
  fs.rmSync(orphan)
  assert.equal(reader.add({ layer: 'M2', kind: 'Fact', title: 'after-orphan', content: 'writer works after real orphan cleanup' }, { gate }).ok, true)

  // Windows rename/read sharing violations are retried without exposing a false orphan.
  const retryFile = path.join(root, 'retry', 'memory.json')
  fs.mkdirSync(path.dirname(retryFile), { recursive: true })
  let remainingEperm = 0
  const fsRetry = {
    ...fs,
    readFileSync(target, ...args) {
      if (remainingEperm > 0 && path.resolve(String(target)) === path.resolve(retryFile)) {
        remainingEperm -= 1
        throw Object.assign(new Error('injected sharing violation'), { code: remainingEperm % 2 ? 'EPERM' : 'EBUSY' })
      }
      return fs.readFileSync(target, ...args)
    },
  }
  const retryReader = openMemoryStore({ file: retryFile, gate, fsImpl: fsRetry })
  const retryWriter = openMemoryStore({ file: retryFile, gate })
  stores.push(retryReader, retryWriter)
  retryReader.all()
  retryWriter.add({ layer: 'M2', kind: 'Fact', title: 'retry', content: 'windows-read-retry' }, { gate })
  remainingEperm = 4
  assert.equal(retryReader.all().length, 1)
  assert.equal(remainingEperm, 0)

  // mtimeMs+size alone can collide on Windows; epoch file size breaks the tie.
  const comboFile = path.join(root, 'combo', 'memory.json')
  fs.mkdirSync(path.dirname(comboFile), { recursive: true })
  const comboWriter = openMemoryStore({ file: comboFile, gate })
  comboWriter.add({ layer: 'M2', kind: 'Fact', title: 'combo', content: 'alpha' }, { gate })
  const fixed = new Date('2026-01-02T03:04:05.000Z')
  fs.utimesSync(comboFile, fixed, fixed)
  const comboReader = openMemoryStore({ file: comboFile, gate })
  stores.push(comboReader, comboWriter)
  assert.equal(comboReader.all()[0].content, 'alpha')
  const beforeStat = fs.statSync(comboFile)
  const raw = fs.readFileSync(comboFile, 'utf8')
  assert.ok(raw.includes('alpha'))
  fs.writeFileSync(comboFile, raw.replace('alpha', 'omega'))
  fs.utimesSync(comboFile, fixed, fixed)
  const afterStat = fs.statSync(comboFile)
  assert.equal(afterStat.size, beforeStat.size)
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs)
  const epochRaw = fs.readFileSync(comboFile + '.epoch', 'utf8')
  const maxEpoch = Math.max(...epochRaw.trim().split(/\r?\n/).map((line) => JSON.parse(line).epoch))
  fs.appendFileSync(comboFile + '.epoch', JSON.stringify({ epoch: maxEpoch + 1, at: Date.now() }) + '\n')
  assert.equal(comboReader.search({ q: 'omega' }).length, 1, 'epoch size change must force reload even when mtime+size match')
  assert.equal(comboReader.all()[0].content, 'omega')

  console.log(JSON.stringify({
    test: 'stage1-short-lock-semantics', status: 'PASS',
    defaultLockMode: 'short', exclusiveCompatibility: true, refreshedReadEntries: 6,
    transientTmpReadIgnored: true, policyDenialEpochUnchanged: true, writeOrphanStillFailClosed: true,
    windowsSharingRetries: 4, combinedFingerprintTieBreaker: true, atomicsWaitSleep: true,
  }, null, 2))
} finally {
  for (const store of stores.reverse()) { try { store.close() } catch {} }
  fs.rmSync(root, { recursive: true, force: true })
}
