// revision 必须是"内容指纹"，不能因为检索装饰字段（score/relevance/coverage/engine）而变。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openMemoryStore } from '../core/memory-store.mjs'
import { userGate } from '../core/policy.mjs'
import { revisionOf } from '../core/bridge.mjs'
import { searchEntries } from '../core/memory-model.mjs'
import { buildRuleSnapshot } from '../core/rules.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-rev-'))
const gate = userGate({ confirmed: true, projectId: 'p1' })
const store = openMemoryStore({ file: path.join(dir, 'memory.json'), gate })
try {
  const added = store.add({ layer: 'M4', kind: 'Rule', content: '锁定条目必须经用户确认才能更改。', projectId: 'p1' }, { gate })
  assert.equal(added.ok, true)
  const id = added.entry.id
  assert.equal(store.verify(id, { gate }).ok, true)

  const raw = store.all().find((e) => e.id === id)
  const scored = searchEntries(store.all(), { q: '锁定条目 用户确认' }).find((e) => e.id === id)
  assert.ok(scored, '检索应命中刚验证的条目')
  assert.notEqual(scored.score, undefined)
  assert.equal(revisionOf(scored), revisionOf(raw), '检索装饰字段不得改变 revision')

  const first = buildRuleSnapshot(store.all(), { now: Date.now(), projectId: 'p1' })
  const second = buildRuleSnapshot(store.all(), { now: Date.now(), projectId: 'p1' })
  assert.equal(first.revision, second.revision, '同一集合的律令快照 revision 必须稳定')
  assert.equal(first.count, 1)

  console.log(JSON.stringify({
    test: 'revision-stability', status: 'PASS',
    searchDecorationIgnored: true, ruleSnapshotStable: true,
  }, null, 2))
} finally {
  store.close()
}
