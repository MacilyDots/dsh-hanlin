# 翰林记忆体检（WP05）规格与已实现范围

结论先给：**只读体检已实现并有自测证据；Undo 不做，也不建议做。** 现有审计只记 `at/action/entryId/actor/note`，`verify` 是原地改写正文、标题、层级与作用域，`supersede` 一次改两条记录，`verify-batch` 不是单事务，前端拿不到旧值——任何"撤销"都只能靠猜或靠备份还原，属于不安全写操作。需要回退时走停机快照（`replaceSnapshot`）或 `supersede` 留下新版本，而不是 Undo。

## 1. 交付物

| 文件 | 作用 | 是否改动既有文件 |
|---|---|---|
| `core/memory-checkup.mjs` | 只读体检实现，唯一导出 `checkMemory` | 新增 |
| `tests/checkup.mjs` | 单元 + 真实 store 只读自测 | 新增 |
| `MEMORY-CHECKUP.md` | 本规格 | 新增 |

体检实现本身只依赖 `store.all()`，不修改 `core/memory-store.mjs` 的写入路径，也不复用 `core/memory-jobs.mjs`（原因见第 3 节）。

## 2. 已实现能力

```js
import { checkMemory } from '../core/memory-checkup.mjs'

const report = checkMemory(store, {
  now: Date.now(),                  // 可选；必须是非负安全整数
  isAllowed: (entry) => true,       // 必给才可见；只有严格 true 放行
})
```

- `store`：任何带同步 `all()` 的对象，直接用现有 `memory-store` 的 `store.all()`。**不持有锁、不打开文件、不落盘、不调模型。**
- `isAllowed`：可信授权谓词，含会话撤权判断。收到的是条目的**深拷贝**，改它不会影响库；抛错按"不可见"处理。缺省 `() => false`，即默认什么都不看。
- 返回结构（稳定、按 id 排序，同一输入总产出同一结果）：

```
{
  ok: true,
  checkedAt,
  duplicates: [ [id, id, ...], ... ],       // 同 scope + dedupeKey 的 active/candidate
  archiveCandidates: [id, ...],             // active 且 invalidAt <= now
  expiredCandidates: [ { id, invalidAt } ], // candidate 且 invalidAt <= now
  candidateBacklog: [ { id, createdAt, ageMs, approval } ],
  potentialConflicts: [ { a, b } ],
  conflictScan: { totalPairs, checkedPairs, matchedPairs, complete },
  stats: { total, locked, byStatus, byLayer }
}
```

### 各检查项定义

- **重复**：按 `scope + dedupeKeyOf` 分组（作用域 + 层级 + 类型 + 项目 + 归一化正文），只统计 `active`/`candidate`；`archived`/`superseded`/`invalid` 不算重复，避免把历史副本当噪声。与 `add()` 的"精确重复"口径一致：全局 M4 与项目 M4 同文不互判重复。
- **过期候选**：`candidate` 且 `invalidAt <= now`。`invalidAt` 只表示业务失效，归档时间不参与判断。
- **归档候选**：`active` 且 `lifecycle === 'Active'` 且 `invalidAt <= now`，按 `invalidAt` 升序；只报告，不归档。
- **积压**：全部 `candidate`，按 `createdAt` 升序给出年龄，并带 `approval`。`approval === 'Rejected'` 的是已被人工拒绝、但仍以 candidate 状态留在库里的条目——这类最容易越积越多，UI 应按 `approval` 单独标记，而不是混进待审核计数。`createdAt` 缺失时 `createdAt/ageMs` 为 `null` 并排在最后。不设阈值，由调用方按年龄自己定"积压"。
- **潜在冲突**：先按 `layer + type + projectId` 分桶（与 `isConflict` 的前置条件一致，作用域不参与），再对桶内 active/candidate 两两调用 `isConflict`；同 `dedupeKey` 的对跳过（那是重复，不是冲突）。`matchedPairs` 是命中总数，`potentialConflicts` 最多返回 100 对。

### 有界性与已知上限

- 冲突两两比较硬上限 `MAX_PAIR_CHECKS = 10_000` 对；超出即停，`conflictScan.complete = false`，`totalPairs` 给出真实总量。5000 条全同桶的极端情形不会跑满 O(n²)。
  `ponytail:` 上限是为同步调用留的；若真需要满覆盖，再上 token 倒排预筛。
- `stats.total` 是"通过授权后可见"的条目数，不是磁盘总数。
- `checkMemory` 不调用 `store.snapshot()`：`snapshot()` 内部会跑一次全库两两 `conflicts()`，在体检里是重复且更贵的工作，统计由本模块自己数。
- 不适配写入侧的近似重复机制：`add()` 还会用 `nearEntries`（token Jaccard ≥ 0.50 建关联）与 `blockingEntries`（≥ 0.75 触发拦截）给候选打 `relatedIds/reviewReason`，并返回 `REVIVAL_BLOCKED`/`RECENTLY_REJECTED`。那属于写入时的评审路由，体检只看确定性重复与冲突，不重复实现相似度。
- 结果只含 id 与必要时间戳，不含正文，避免把记忆正文带进日志或 UI。
- 报告只是候选：重复组里可能含 `locked` 条目，锁条目任何合并/归档都会被 store 拒绝（`LOCKED`），体检不替调用方判断该保留哪条。

## 3. 为什么不复用 `memory-jobs.runDeterministic`

`runDeterministic` 看起来像体检，实际是**写操作**：无论有没有待处理任务都会 `persist()` 新检查点，并把所有 `pending` 任务标成 `done`，还会触发 `orphan tmp`、锁等写入路径。把它当只读入口会静默改队列状态。体检必须是纯读，所以单独实现，且不碰 `memory-jobs.mjs`。

## 4. Undo：为什么不做

逐项核对现有写路径的可逆性：

| 操作 | 现状 | 能否安全撤销 |
|---|---|---|
| `add` | 新 id，审计记 `add` | 只能归档，不能删除；"撤销"= 归档，语义不同 |
| `verify` | 原地覆盖 `title/content/layer/kind/scope/status/verified`，旧值不落盘 | **不能**：审计只有 note/actor，没有旧正文 |
| `supersede` | 旧条目改 `superseded + supersededBy`，新增一条 | 可"反向 supersede"，但会再产生一个版本，不是还原 |
| `archive`/`invalidate` | 只加时间戳与状态 | 无 `unarchive` 操作，撤销需要新写路径 |
| `import`/`restore` | 整库替换 | 只能靠事前快照 |

审计上限 1000 条且 `note` 截断到 200 字，`verify-batch` 逐条提交、中途失败不回滚。结论：**没有可靠的安全 Undo**。若确需回退，推荐流程是停机导出快照 → 人工比对 → `restore`（维护模式 + token），并在 UI 上明确写"整库还原"而不是"撤销"。

## 5. 接入现状

插件侧的接入方式：

- `core/index.mjs` 已 `export * from './memory-checkup.mjs'`。
- `index.mjs` 的 `service.checkup(trusted)`：经 `trustedUser` 校验后调用 `checkMemory`，`isAllowed: () => true`（用户上下文即全库可见）。
- 新增模型工具 `hanlin_memory_checkup`：**按项目范围过滤**（项目条目 + 用户批准的全局 M4 律令），只读、无副作用。
- 新增 `GET /api/dsh-hanlin/checkup`：只读，不需要 `confirm`。
- 未加 CLI 体检子命令：`tools/manage.mjs` 的只读命令也会 `openMemoryStore` 抢写锁，DSH 运行中必然 `LOCK_HELD`。

实施时要留意的三点（保留）：

1. `isAllowed` 必须是同步谓词，收到的是深拷贝；返回非 `true` 或抛错都按不可见处理。
2. `checkMemory` 自己数统计、不调 `store.snapshot()`；若要与 `snapshot()` 合并展示，只取 `counts/lastAuditAt/halted`，不要把 `snapshot().conflicts` 当体检冲突——那是全库不分状态的两两结果，会把已归档条目也算进去。
3. 体检报告不含正文，只有 id 与必要时间戳。

## 6. 自测

```powershell
# 在仓库根目录执行
node tests/checkup.mjs
```

实测输出：

```
PASS checkup: deterministic report, bounded conflict scan, unchanged store and file
```

覆盖点：

- 重复分组、过期候选、归档候选、积压排序、冲突对、统计计数；
- 同一输入逆序 `all()` 产出完全相同报告（确定性）；
- 无 `isAllowed`、返回非 `true`、抛错均视为不可见；
- 授权谓词拿到深拷贝，篡改不会污染库；
- 10000 对上限生效（151 条同桶 → `totalPairs=11325`、`checkedPairs=10000`、`complete=false`，冲突结果截断 100）；
- 真实 `openMemoryStore` 上跑体检：`snapshot()` 与 `memory.json` 字节前后一致（`assert.deepEqual` 比对）。
