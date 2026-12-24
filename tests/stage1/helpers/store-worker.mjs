import { openMemoryStore } from '../../../core/memory-store.mjs'
import { userGate } from '../../../core/policy.mjs'

const [file, workerId, countRaw] = process.argv.slice(2)
const count = Number(countRaw)
const gate = userGate({ source: `stage1-worker-${workerId}`, projectId: 'project-alpha' })
const store = openMemoryStore({ file, gate })
const report = {
  workerId, writes: 0, reads: 0, errors: [], staleMisses: 0,
  epochs: [], lockMode: store.writerInfo().lockMode,
}

try {
  await new Promise((resolve) => process.once('message', resolve))
  for (let i = 0; i < count; i += 1) {
    // Populate every read cache before the competing writer commits.
    store.all()
    store.snapshot()
    store.list({ status: 'all' })
    store.search({ q: `worker-${workerId}-record-${i}` })
    store.conflicts()
    store.rebuildIndex()
    report.reads += 1
    const title = `short-lock-${workerId}-${i}`
    const content = `worker-${workerId}-record-${i}-${(i * 2654435761 + Number(workerId) * 97) >>> 0}`
    const result = store.add({ layer: 'M2', kind: 'Fact', title, content, projectId: 'project-alpha' }, { gate })
    if (!result?.ok) {
      report.errors.push({ phase: 'add', index: i, code: result?.code ?? 'UNKNOWN', message: result?.message ?? null })
      continue
    }
    report.writes += 1
    report.epochs.push(store.writerInfo().epoch)
    if (!store.all().some((entry) => entry.id === result.entry.id && entry.title === title)) report.staleMisses += 1
    // Exercise cache invalidation after a competing commit too.
    if (i % 4 === 0) store.search({ q: 'worker' })
  }
  process.send?.({ type: 'done', report })
} catch (error) {
  process.send?.({ type: 'done', report: { ...report, errors: [...report.errors, { phase: 'fatal', code: error?.code ?? 'ERROR', message: String(error?.stack ?? error) }] } })
  process.exitCode = 1
} finally {
  try { store.close() } catch {}
}
