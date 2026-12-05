// CORE-21：共享只读核心。查现行版本 / 按版本取原文 / 建议输出。
// 只依赖现有存储格式、来源匹配与失效规则；不依赖 DSH ctx、MCP 协议或全局对象。
import fs from 'node:fs'
import { MEMORY_VERSION } from './memory-store.mjs'
import { validateEntry, currentView } from './memory-model.mjs'
import { memoSourceQuery, matchesMemo, expandMemo } from './import-memo.mjs'

export const READONLY_CORE_VERSION = 'core-1.0.0'

/**
 * 只读快照：同一 memory.json，不拿写锁、不写盘。
 * 供 DSH 宿主内部与 MCP 进程并发读取；写路径仍由 openMemoryStore 独占。
 */
export function openReadonlyView(file, { fsImpl = fs } = {}) {
  const raw = fsImpl.readFileSync(file, 'utf8')
  let data
  try { data = JSON.parse(raw) } catch { throw new Error('记忆库不可解析') }
  if (data?.version !== MEMORY_VERSION || !Array.isArray(data.entries)) throw new Error('记忆库格式非法')
  const seen = new Set()
  const entries = data.entries.map((entry) => {
    validateEntry(entry)
    if (seen.has(entry.id)) throw new Error(`记忆库存在重复 id：${entry.id}`)
    seen.add(entry.id)
    return entry
  })
  return { all: () => entries, readonly: true }
}

/** 现行版本：只推荐 active + 业务有效 + 同项目同来源；历史/失效/不可见不推荐。 */
export function resolveCurrent(store, projectId, sourceId) {
  const query = memoSourceQuery(sourceId, null, { allVersions: true })
  if (!query.ok) return query
  const entries = store.all().filter((entry) => matchesMemo(entry, projectId, query))
  const active = currentView(entries)
  if (active.length > 1) return { ok: false, code: 'MULTIPLE_CURRENT' }
  return {
    ok: true,
    sourceId,
    current: active[0]
      ? { id: active[0].id, version: active[0].source.versionId, source: active[0].source }
      : null,
    versions: entries.map((entry) => ({
      id: entry.id, version: entry.source.versionId, status: entry.status, source: entry.source,
    })),
  }
}

/** 按准确版本取原文：复用既有读取与指纹校验，不做第二份副本。 */
export function readOriginal(store, dataDir, projectId, { sourceId, version }) {
  return expandMemo(store, dataDir, projectId, { sourceId, version })
}

/**
 * 建议输出：检索/记录结果是「建议」，不是已验证事实。
 * 调用方（UI/宿主/人）保留采纳与执行决定；这里不批准、不落盘、不改变权限。
 */
export function suggestFromSearch(results, { projectId } = {}) {
  return (Array.isArray(results) ? results : [])
    .filter((row) => row && (!projectId || row.projectId === projectId))
    .map((row) => ({
      id: row.id, version: row.version ?? null, source: row.source ?? null,
      text: row.content ?? row.summary ?? '', suggested: true, verified: false, decision: 'human',
    }))
}
