import assert from 'node:assert/strict'
import { searchEntries, searchEntriesLegacy } from '../core/memory-model.mjs'
import { buildSearchIndex, searchWithIndex, queryTerms } from '../core/retrieval.mjs'
import { buildMemoryIndex, queryIndex } from '../core/memory-index.mjs'

const rows = [
  { id: 'path', title: 'Writer source', content: 'writer lock implementation is core/file-lock.mjs; LOCK_HELD blocks concurrent writers.', layer: 'M2', type: 'Fact', kind: 'Fact', projectId: 'p1', status: 'active', verification: 'Verified', verified: 'verified', locked: true, updatedAt: 1 },
  { id: 'rule', title: 'Archive policy', content: '归档前必须核对用户授权；失效条目应记录 changeReason。', layer: 'M4', type: 'Rule', kind: 'Rule', projectId: 'p1', status: 'active', verification: 'Verified', verified: 'verified', locked: false, updatedAt: 2 },
  { id: 'noise', title: 'Weather', content: '今天北京天气晴朗，最高气温二十度。', layer: 'M2', type: 'Fact', kind: 'Fact', projectId: 'p1', status: 'active', verification: 'Verified', verified: 'verified', locked: false, updatedAt: 99 },
  { id: 'other-project', title: 'Private', content: 'LOCK_HELD private detail in core/file-lock.mjs', layer: 'M2', type: 'Fact', kind: 'Fact', projectId: 'p2', status: 'active', verification: 'Verified', verified: 'verified', locked: false, updatedAt: 3 },
]

// 1. 中文 bigram + 英文标识符/路径/错误码精确召回。
const tokens = queryTerms('写锁冲突 LOCK_HELD core/file-lock.mjs')
assert.ok(tokens.has('写锁'))
assert.ok(tokens.has('lock_held'))
assert.ok(tokens.has('core/file-lock.mjs'))
const exact = searchEntries(rows.filter((e) => e.projectId === 'p1'), { q: 'LOCK_HELD' })
assert.equal(exact[0].id, 'path')
const path = searchEntries(rows.filter((e) => e.projectId === 'p1'), { q: 'core/file-lock.mjs' })
assert.equal(path[0].id, 'path')
const chinese = searchEntries(rows.filter((e) => e.projectId === 'p1'), { q: '归档前 用户授权' })
assert.equal(chinese[0].id, 'rule')

// 2. 权威状态不能把不相关记忆抬进结果，作用域过滤必须先于建索引。
const visible = rows.filter((e) => e.projectId === 'p1')
const index = buildSearchIndex(visible)
const miss = searchWithIndex(index, { q: '完全无关的词项' })
assert.deepEqual(miss, [])
assert.equal(searchEntries(visible, { q: '天气晴朗', limit: 5 }).some((e) => e.id === 'other-project'), false)

// 3. Legacy fallback stays available and the index module shares the same BM25 ranking.
assert.ok(searchEntriesLegacy(visible, { q: 'LOCK_HELD' }).some((e) => e.id === 'path'))
const memoryIndex = buildMemoryIndex(visible)
const indexed = queryIndex(visible, memoryIndex, { q: 'LOCK_HELD', limit: 5 })
assert.equal(indexed[0].id, exact[0].id)
assert.equal(indexed[0].engine, 'bm25-v2')

// 4. Caller-supplied query.index is ignored; only store passes a trusted internal index separately.
const poison = buildSearchIndex([{ ...rows[3], id: 'spoofed-index' }])
const noLeak = searchEntries(visible, { q: 'private', index: poison })
assert.deepEqual(noLeak, [])

console.log(JSON.stringify({ test: 'retrieval-regression', status: 'PASS', checks: 11 }, null, 2))
