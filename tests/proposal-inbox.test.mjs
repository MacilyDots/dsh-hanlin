import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openMemoryStore, userGate, modelGate } from '../core/index.mjs'
import { resolveProposalQueueDir, ingestProposalQueue } from '../core/proposal-inbox.mjs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-proposal-inbox-'))
try {
  const dataDir = path.join(tmpRoot, 'hanlin-data')
  const queueDir = path.join(tmpRoot, 'memory-proposals')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(queueDir, { recursive: true })

  // 1. resolveProposalQueueDir prefers explicit config and falls back to extractSync.dataRoot
  assert.equal(resolveProposalQueueDir({}), null)
  assert.equal(resolveProposalQueueDir({ proposalQueueDir: queueDir }), path.resolve(queueDir))
  assert.equal(
    resolveProposalQueueDir({ extractSync: { dataRoot: tmpRoot } }),
    path.join(path.resolve(tmpRoot), 'memory-proposals'),
  )

  const store = openMemoryStore({
    file: path.join(dataDir, 'memory.json'),
    gate: userGate({ source: 'test', confirmed: true }),
  })
  try {
    // Seed a locked active rule to test conflict holding
    const seed = store.add(
      { layer: 'M4', kind: 'Rule', title: '禁止修改基线', content: '生产基线目录受保护，禁止直接修改。', projectId: 'project-dsh' },
      { gate: userGate({ source: 'test', confirmed: true }) },
    )
    assert.equal(seed.ok, true)
    assert.equal(store.verify(seed.entry.id, { reason: 'seed' }).ok, true)
    assert.equal(store.setLock(seed.entry.id, true, { reason: 'lock' }).ok, true)

    // Write 3 queued proposals: 1 valid new, 1 duplicate of existing active, 1 invalid layer/kind
    const writeProp = (name, obj) => fs.writeFileSync(path.join(queueDir, name), JSON.stringify(obj, null, 2))
    writeProp('prop-0001.json', {
      schema_version: 1,
      proposal_id: 'prop-0001',
      status: 'queued',
      agent_name: 'codex',
      project_id: 'hanlin-service',
      layer: 'M2',
      kind: 'Fact',
      title: '外部 Agent 共享记忆测试',
      content: 'Codex 提交的候选应经由 modelGate 变为 Pending 待审，绝不自动生效。',
      source: { kind: 'manual', projectId: 'hanlin-service', ref: 'external-agent/codex', note: 'external_agent=codex' },
    })
    writeProp('prop-0002.json', {
      schema_version: 1,
      proposal_id: 'prop-0002',
      status: 'queued',
      agent_name: 'antigravity',
      project_id: 'project-dsh',
      layer: 'M4',
      kind: 'Rule',
      title: '重复基线规则',
      content: '生产基线目录受保护，禁止直接修改。',
      source: { kind: 'manual', projectId: 'project-dsh', ref: 'external-agent/antigravity' },
    })
    writeProp('prop-0003.json', {
      schema_version: 1,
      proposal_id: 'prop-0003',
      status: 'queued',
      agent_name: 'codex',
      project_id: 'project-dsh',
      layer: 'M4',
      kind: 'Fact',
      title: '非法层级组合',
      content: 'M4 不允许 Fact，应进入 held 目录。',
      source: { kind: 'manual', projectId: 'project-dsh', ref: 'external-agent/codex' },
    })

    const report = ingestProposalQueue({ queueDir, store, modelGate, fallbackProjectId: 'project-dsh' })
    assert.equal(report.scanned, 3)
    assert.equal(report.ingested, 1)
    assert.equal(report.duplicates, 1)
    assert.equal(report.held, 1)

    // Verify new candidate is strictly Pending/Draft/Unverified/not approved
    const pending = store.all().filter((e) => e.status === 'candidate')
    assert.equal(pending.length, 1)
    assert.equal(pending[0].approval, 'Pending')
    assert.equal(pending[0].verification, 'Unverified')
    assert.equal(pending[0].approvedBy, null)
    assert.equal(pending[0].projectId, 'hanlin-service')

    // Verify archived files moved cleanly
    assert.equal(fs.existsSync(path.join(queueDir, 'prop-0001.json')), false)
    assert.equal(fs.existsSync(path.join(queueDir, 'ingested', 'prop-0001.json')), true)
    assert.equal(fs.existsSync(path.join(queueDir, 'ingested', 'prop-0002.json')), true)
    assert.equal(fs.existsSync(path.join(queueDir, 'held', 'prop-0003.json')), true)

    // Second run is a clean no-op
    const second = ingestProposalQueue({ queueDir, store, modelGate, fallbackProjectId: 'project-dsh' })
    assert.equal(second.scanned, 0)
  } finally {
    store.close()
  }
  console.log('proposal-inbox.test.mjs PASS')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
