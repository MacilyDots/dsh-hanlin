# Hanlin Bridge Contract v1

Bridge 是进程内适配器，不提供 HTTP/RPC，也不监听端口。宿主通过
`createBridge({ store, resolveTrustedContext, search?, submit? })` 创建实例：

- `store`：`openMemoryStore` 的公开接口 `all()`、`add()`、`writerInfo()`；Bridge 不读取私有状态。
- `resolveTrustedContext`：宿主认证回调，唯一信任来源。
- `search(entries, query)`：可选，默认 memory model 的 `searchEntries`。
- `submit(input, context)`：可选，默认 `store.add(input, { gate: context.gate, trustedSource: input.source })`。

`search`/`submit` 只用于复用宿主现有检索与提交路径；Bridge 会再次校验其返回值，注入实现不能扩大权限。

## 版本、能力与限制

`getCapabilities()` 是纯静态声明，不需要可信上下文，返回：

- `contractVersion`：当前为 `1`。
- `capabilities`：`getCapabilities`、`search`、`getEntry`、`submitCandidate`、`getRuleSnapshot`、`getChangesSince`。
- `limits`：`searchLimitMax: 100`、`changePageMax: 200`、`snapshotTokenMax: 8`。
- `errorCodes`：全部结构化错误码。
- `compatibility`：仅支持 v1，未知版本一律 `VERSION_MISMATCH`，不做隐式降级，`handshakeRequired: true`。

`handshake({ versions, capabilities })` 用于显式协商：`versions` 必须包含 `1`，返回双方能力交集与 `supported` 全量声明；未声明的能力不授予。除 `getCapabilities` 和 `handshake` 外，每个请求都必须带 `contractVersion: 1`。

## 信任边界

每项操作都调用 `resolveTrustedContext({ capability, hostContext, sessionId, termId, termEpoch, writerEpoch })`。`hostContext` 是调用方单独传入的宿主上下文（如连接/证书/会话对象），由宿主自行认证；请求体中的字段永远不会成为身份或授权来源。

可信 resolver 返回：

```js
{ ok: true, identity: 'user' | 'agent', active: true,
  sessionId, termId, termEpoch, writerEpoch,
  allowedCapabilities: ['search', 'getEntry', 'getRuleSnapshot', 'getChangesSince', 'submitCandidate'],
  visibleProjects: ['p-1'], global: false, projectId: 'p-1',
  canSubmitCandidate: true, authorizationRevision: 7, seq: 42 }
```

拒绝时返回 `{ ok: false, code, message }`。`active: false`、`ended: true` 或缺失有效闸门会拒绝已结束任期；`writerEpoch` 必须与 `store.writerInfo().epoch` 一致。请求中的 `sessionId`、`termId`、`termEpoch`、`writerEpoch` 只是待验证凭据，由 resolver 与返回的授权逐项核对；请求自报的 `role`、`identity`、`confirmed`、`global` 等一律忽略。

## 身份与权限

能力授权按 grant 判定，不按身份一刀切，且**必须显式声明**：

- resolver 必须返回 `allowedCapabilities` 数组；未声明或声明为空一律 `CAPABILITY_DENIED`（fail closed，不因本地进程内调用而默认可信）。
- `submitCandidate` 额外要求 `canSubmitCandidate: true`。
- 任何身份都拿不到批准/管理写入面：Bridge 不暴露 `verify`、`setLock`、`unlock`、`supersede`、`archive`、`invalidate`、`restore`、`importSnapshot`，也不接受 `autoVerify`/`skipReview` 一类开关。模型提交一律 `modelGate` → `candidate` → 人类终审。
- 典型分配：首辅 `['search','getEntry','getRuleSnapshot','getChangesSince','submitCandidate']`（工作指令 4.3：仅授权的检索与候选提交）；都察院只读诊断 `['search','getEntry','getRuleSnapshot','getChangesSince']`；独立模式的本地用户走插件自身的用户面，不需要伪造王朝身份。
- 能力集合参与作用域指纹：写入期间 grant 收窄能力会触发 `SCOPE_CHANGED`。
- 提交固定走 `modelGate`：`actor: 'model'`，`scope: 'project'`，`projectId` 来自 resolver，`source` 是宿主锚点。

## 与独立插件的关系

- 核心（`core/memory-model.mjs`、`memory-store.mjs`、`retrieval.mjs`、`rules.mjs`、`memory-checkup.mjs`）不 import 任何王朝模块；Bridge 只依赖公开 store 接口。
- Bridge 与插件内的模型工具共用同一套核心：默认 `search` 就是 `memory-model.searchEntries`（BM25 主路径），默认 `submit` 就是 `store.add` + `trustedSource`，不存在第二套写入体系。
- `core/memory-routes.mjs`（`/api/dsh-wangchao/...`）是历史遗留的挂载点，独立插件不加载它，也不作为本契约的一部分。

## 可见范围

读取只返回 resolver 授权的范围：`scope === 'global'` 的条目要求 `global: true`；项目条目要求 `projectId` 非空且包含于 `visibleProjects`。`projectId` 为 `null` 的项目条目不可见。命中范围外的 `id` 统一返回 `NOT_FOUND`。

## 操作

所有方法返回结构化结果，失败为 `{ ok: false, error: { code, message } }`。

### search

`search({ contractVersion, sessionId?, termId?, termEpoch?, writerEpoch?, query }, hostContext?)`

`query` 支持 `q`、`limit`、`projectId`、`sessionId`、`taskId`、`type`、`status`、`layer`、`from`、`to`。宿主检索结果按可见范围复核并去重，返回带内容指纹 `revision` 的条目；`score` 仅作参考。

### getEntry

`getEntry({ ..., id })` 返回 `{ ok: true, entry }` 或 `NOT_FOUND`。

### submitCandidate

`submitCandidate({ ..., entry }, hostContext?)`

`entry` 只采纳 `layer`、`kind`/`type`、`title`、`content`；`projectId` 必须缺省或等于 resolver 的 `projectId`，否则 `SCOPE_DENIED`。请求若带 `source`，必须与宿主锚点 `{ kind: 'session_ref', sessionId, seq? }` 完全一致，否则 `SOURCE_MISMATCH`。调用方传入的 `actor`、`status`、`verification`、`approval`、`locked` 不生效。

提交在写入前、写入后各重新解析一次可信上下文；任期切换返回 `TERM_ROLLOVER`，授权范围变化返回 `SCOPE_CHANGED`，任期结束返回 `TERM_ENDED`。写入成功但复核失败时返回错误，但存储写入已经发生，调用方应重新读取确认；这是二次复核的已知边界。

`store.add` 命中完全重复时返回既有 active 条目；Bridge 原样映射为
`{ ok: true, duplicate: true, dedupe: 'EXACT_ACTIVE', entry }`，不视为越权，也不会因此放宽后续写入。其余非 `model`/`candidate` 的结果返回 `WRITE_ESCALATED`。

### getRuleSnapshot

返回可见的 M4、`Rule`、`status === 'active'`、`lifecycle === 'Active'`、`verification === 'Verified'` 条目，按 `id` 稳定升序，每条含内容指纹 `revision`；另给整体 `revision` 便于宿主判断快照是否变化。

### getChangesSince

`getChangesSince({ ..., token? })`

首次省略 `token` 返回当前可见全量快照与 token（`full: true`）。携带 token 时返回相对该快照的当前变更与 `deleted` id 列表，并发放新 token。token 是进程内有界账本（最多 8 个），按身份、会话、任期与可见 scope 绑定；越界、伪造或淘汰后返回 `STALE_TOKEN`，调用方应重新取全量快照。

变更判定使用内容指纹，而不是 `updatedAt`：同毫秒修改、导入、恢复和删除都能识别。单页最多 200 条，超出时 `truncated: true`；下一次携带新 token 的调用会继续返回未送达的变更。该接口提供有界快照差异，不承诺无界事件历史；进程重启后旧 token 全部失效。

## revision

`revision` 是条目内容（除 `score`、`revision` 等展示字段外）的 SHA-256 前 16 位十六进制指纹。它与时钟、进程无关，条目任何持久字段变化都会改变 revision。

## 错误码

`VERSION_MISMATCH`、`UNAUTHORIZED`、`IDENTITY_DENIED`、`CAPABILITY_DENIED`、`TERM_ENDED`、`INVALID_GRANT`、`SESSION_MISMATCH`、`TERM_MISMATCH`、`STALE_TERM_EPOCH`、`STALE_WRITER_EPOCH`、`WRITER_EPOCH_UNAVAILABLE`、`RESOLVER_ERROR`、`INVALID`、`NOT_FOUND`、`SCOPE_DENIED`、`SOURCE_MISMATCH`、`WRITE_FAILED`、`WRITE_ESCALATED`、`STALE_TOKEN`、`TERM_ROLLOVER`、`SCOPE_CHANGED`、`SEARCH_FAILED`、`BRIDGE_FAILED`。
