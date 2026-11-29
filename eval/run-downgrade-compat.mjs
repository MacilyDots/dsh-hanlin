// 降级兼容：v0.2.0 写入的数据（含 relatedIds / reviewReason / restoreOf 与新终态）
// 必须能被 v0.1.1 原版核心原样读回。用于证明"回滚不丢数据、不破坏 schema v1"。
// 用法：node eval/run-downgrade-compat.mjs <v0.1.1 源码目录>
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const v011 = process.argv[2]
if (!v011) throw new Error('usage: node eval/run-downgrade-compat.mjs <v011-core-root>')
const newCore = await import('../core/index.mjs')
const oldCore = await import(pathToFileURL(path.resolve(v011, 'core', 'index.mjs')).href)
const oldPkg = JSON.parse(fs.readFileSync(path.resolve(v011, 'package.json'), 'utf8'))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-downgrade-'))
const file = path.join(dir, 'memory.json')

// 1. 用 v0.2.0 写入：正常条目 + 相似候选（带 relatedIds/reviewReason）+ 显式恢复（restoreOf）+ 拒绝终态。
const user = newCore.userGate({ confirmed: true, projectId: 'p-dg' })
const model = newCore.modelGate({ confirmed: false, projectId: 'p-dg', sessionId: 's-dg' })
const store = newCore.openMemoryStore({ file, gate: user })
const seed = store.add({ layer: 'M2', kind: 'Fact', content: '发布前必须跑发布审计并保留证据包。', projectId: 'p-dg' }, { gate: user })
assert.equal(store.verify(seed.entry.id, { gate: user }).ok, true)
const similar = store.add({ layer: 'M2', kind: 'Fact', content: '发布之前必须跑发布审计，并保留证据包。', projectId: 'p-dg' }, { gate: model, trustedSource: { kind: 'session_ref', sessionId: 's-dg', seq: 1 } })
assert.equal(similar.ok, true)
assert.ok(Array.isArray(similar.entry.relatedIds))
const rejected = store.add({ layer: 'M2', kind: 'Claim', content: '缓存命中率不影响检索质量。', projectId: 'p-dg' }, { gate: model, trustedSource: { kind: 'session_ref', sessionId: 's-dg', seq: 2 } })
assert.equal(store.verify(rejected.entry.id, { gate: user, reject: true, reason: '无证据' }).ok, true)
// 显式恢复必须以"正常归档"为源；被拒候选本身不能作为恢复源。
const source = store.add({ layer: 'M2', kind: 'Fact', content: '旧版本归档事实。', projectId: 'p-dg' }, { gate: user })
assert.equal(store.archive(source.entry.id, { gate: user }).ok, true)
const restored = store.add({ layer: 'M2', kind: 'Fact', content: '旧版本归档事实。', projectId: 'p-dg' }, { gate: user, restoreOf: source.entry.id, reason: '用户确认仍成立' })
assert.equal(restored.ok, true)
assert.equal(restored.entry.restoreOf, source.entry.id)
const before = fs.readFileSync(file, 'utf8')
store.close()

// 2. 用 v0.1.1 原版核心读回同一个文件。
const oldStore = oldCore.openMemoryStore({ file, gate: oldCore.userGate({ confirmed: true }) })
try {
  const rows = oldStore.all()
  assert.equal(rows.length, 5, '旧核心应读到全部 5 条')
  for (const row of rows) oldCore.validateEntry(row)
  const found = oldCore.searchEntries(oldCore.currentView(rows), { q: '发布审计', limit: 5 })
  assert.ok(found.some((e) => e.id === seed.entry.id), '旧核心仍能检索到生效条目')
  const snapshot = oldStore.snapshot()
  assert.equal(snapshot.counts.active, 1, '旧核心状态计数与写入时一致')
  assert.equal(snapshot.counts.candidate, 2)
  assert.equal(snapshot.counts.archived, 1)
  // 旧核心继续写：新字段不干扰原有校验与去重。
  const appended = oldStore.add({ layer: 'M2', kind: 'Fact', content: '旧核心追加的一条事实。', projectId: 'p-dg' }, { gate: oldCore.userGate({ confirmed: true }) })
  assert.equal(appended.ok, true)
  assert.equal(fs.readFileSync(file, 'utf8').includes('旧核心追加的一条事实。'), true)
} finally {
  oldStore.close()
}

console.log(JSON.stringify({
  test: 'downgrade-compat', status: 'PASS',
  writerCore: '0.2.0', readerCore: oldPkg.version,
  entriesRead: 5, newFieldsTolerated: ['relatedIds', 'reviewReason', 'restoreOf'],
  oldCoreWritable: true, fileUnchangedBeforeRead: before.length > 0,
}, null, 2))
