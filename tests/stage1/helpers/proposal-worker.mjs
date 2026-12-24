import { openMemoryStore } from '../../../core/memory-store.mjs'
import { modelGate, userGate } from '../../../core/policy.mjs'
import { ingestProposalQueue } from '../../../core/proposal-inbox.mjs'

const [file, queueDir, workerId] = process.argv.slice(2)
const store = openMemoryStore({ file, gate: userGate({ source: `proposal-worker-${workerId}` }) })
try {
  await new Promise((resolve) => process.once('message', resolve))
  const report = ingestProposalQueue({ queueDir, store, modelGate, fallbackProjectId: 'project-dsh' })
  process.send?.({ type: 'done', report })
} catch (error) {
  process.send?.({ type: 'done', error: { code: error?.code ?? 'ERROR', message: String(error?.stack ?? error) } })
  process.exitCode = 1
} finally {
  try { store.close() } catch {}
}
