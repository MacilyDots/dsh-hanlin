# WP04 去重与防复活

判定读取 schema v1 的 `entries` 和 `audit`。审阅候选携带可选的 `relatedIds` 和 `reviewReason`，显式恢复另带 `restoreOf`。写入沿用 store 的锁和原子提交。

## 提交与来源

```js
store.add({ layer: 'M2', kind: 'Fact', title, content }, {
  gate,
  trustedSource: { kind: 'session_ref', sessionId, seq },
})
```

模型和系统可提供层级、类型、标题和正文。store 从可信 `gate` 读取项目和会话，来源由宿主通过 `trustedSource` 提供。缺省来源为 `manual`。输入 payload 中的 `source`、`projectId`、`sessionId`、`logicalId`、`validAt`、`version`、审批和锁定字段均无写入权限。

新证据按来源种类和锚点字段比较。`session_ref` 使用 `sessionId` 和 `seq`，`summary_version` 使用 `sessionId` 和 `versionId`，`project_fact` 使用 `projectId` 和 `ref`，`task` 使用 `taskId` 和 `ref`，`idea` 使用 `ideaId` 和 `ref`，`rule` 使用 `ref`。说明文字和缺少锚点的来源无法解除拒绝拦截。

## 判定与审核

| 情况 | 结果 |
| --- | --- |
| 同范围、项目、层级和类型的 Active 正文精确匹配 | 幂等返回原条目和 `EXACT_ACTIVE`。项目 M4 与全局 M4 各自判定。 |
| 同一内容已有一条**同一来源锚点**的待审核候选 | Agent 再次提交幂等返回该候选（`EXACT_CANDIDATE`），不刷出第二条待审。 |
| 近似正文 | 按 NFKC、小写和分词后的 Jaccard 比较。分数至少 `0.50` 时返回相关 ID，并创建 `SIMILAR_ENTRY_REVIEW` 候选。项目 M4 可关联用户批准的全局 M4。 |
| 近期人工拒绝 | 在同项目和适用的全局历史中跨层级和类型比较。分数至少 `0.75` 且缺少完整、新的来源锚点时返回 `RECENTLY_REJECTED`。完整的新锚点可创建 `NEW_EVIDENCE_REVIEW` 候选。 |
| Superseded 或 Refuted 历史 | 使用同样的跨层级拦截范围（`status === 'superseded'` 或带 `supersededBy`）。分数至少 `0.75` 时，模型和系统收到 `REVIVAL_BLOCKED`，常规用户提交收到 `RESTORE_REQUIRED`。 |
| 锁定的同范围条目 | 精确 Active 命中仍幂等。高相似改写、archive、supersede 和普通 verify 都受锁约束。 |

用户可通过 `store.verify(id, { gate, reject: true, reason })` 拒绝候选，也可通过 archive 或 invalidate 将候选转入拒绝状态。连续 30 天的拦截时间从原始拒绝动作起算。重复操作保留原时间，拒绝材料由现有条目和审计记录承载。

显式恢复需要用户确认。用 `store.add(entry, { gate, restoreOf: oldId, reason })` 提议恢复，范围、项目、层级、类型和正文须与旧条目匹配，并提交恢复理由。然后用用户确认的 `store.verify(newId, { gate })` 审核 `EXPLICIT_RESTORE_REVIEW` 候选。批准后新条目生效，原条目保留历史状态。模型和系统只能提交候选，verify 需要用户确认。整库快照恢复另外要求维护授权。

## 回归测试

```sh
node tests/dedupe-revival.mjs
```
