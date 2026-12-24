# Changelog

## 0.5.0

从 `v0.4.3` 起的正式汇总发布，纳入项目备忘、本地只读 MCP、卡片精简、提案收件箱、短事务锁与独立按需审阅台。

### 新增与改进

- **短事务锁与跨进程并发一致（默认 `lockMode: 'short'`）**：
  - `core/memory-store.mjs` 默认改用按次短事务锁（保留 `lockMode: 'exclusive'` 供维护态与旧单写者契约使用）。写路径先做纯内存策略判定，再获取短锁、重载最新磁盘状态并复验去重、冲突、复活与锁定门禁，随后原子落盘并立即释放锁；进程内写者注册表按事务级加锁/释放。
  - 无锁读路径通过 `memory.json`（`mtimeMs + size`）与 `memory.json.epoch`（`size`）组合指纹感知外部变更并自动重载，且对 Windows 瞬时读占用（`EPERM/EBUSY/EACCES`）短退避重试，避免将并发原子写产生的瞬态 `.tmp` 误判为 `ORPHAN_TMP`。
  - `core/file-lock.mjs` 将等待替换为 `Atomics.wait` 零 CPU 阻塞等待，并对新建 `.lock` 瞬态读取加有界退避。
- **独立按需审阅工作台（`tools/hanlin-ui.mjs`、`tools/start-hanlin-ui.cmd`）**：
  - 无需启动 DSH 即可打开本地审阅界面，并与运行中的 DSH 并发安全共享同一份 `memory.json`。
  - 仅绑定 `127.0.0.1` 随机端口，采用一次性启动 Token 换取 `HttpOnly; SameSite=Strict` Cookie（用后即作废、地址栏自动清除），强制校验 `Host` 与全部 `POST` 路由的 `Origin`，并附带严格 CSP 与安全响应头。
  - 通过 `/api/events` SSE 心跳（15 秒）、断连宽限（25 秒）与 30 秒无人连入兜底实现按需零驻留；若存在运行中的后台提炼子进程，自动延后退出直至合并与回执落盘完成。
  - 前端直接复用原版 `client.js` 与 `core/http-routes.mjs`（21 条共享审阅/诊断/提炼路由），静态资产内置离线 React 18.2.0 / ReactDOM 18.2.0 production UMD（MIT，附完整许可与 `THIRD-PARTY-NOTICES.md`），后端保持零第三方 npm 运行时依赖。
- **外部提案收件箱（`core/proposal-inbox.mjs`）**：
  - 支持从隔离提案目录（`proposalQueueDir`）通过非阻塞队列短锁并发吸收外部 Agent 提交的待审提案，经 `modelGate` 仅落库为 `candidate / Pending / Unverified`，绝不自动批准或晋升；已收录与被拦截提案分别归档留痕。
- **项目备忘、本地只读 MCP 与卡片精简（原 0.4.4 候选合入）**：
  - 支持导入带来源 ID 与版本号的项目备忘，原文按 SHA-256 留存并可按准确版本回读；新增 `mcp/stdio.mjs` 只读 MCP（`hanlin_current`、`hanlin_evidence`）。
  - 任务收尾提示与提交回执按工具真实结果渲染；列表长正文默认两行折叠，结构化 JSON 记忆卡片优先展示 `summary`，并新增项目简报与敏感内容提取过滤。
- **可选外接扫描桥接（`core/extract-sync.mjs`）**：
  - 提供可选的两段式外部扫描服务桥接（先免费预估，人工确认后后台执行并仅入待审核队列；预估可取消）。外部扫描服务未配置或不可用时自动优雅降级，不影响核心记忆管理与审阅功能。

### 安全与边界

- **`AMC-HOST-P0-01`（OPEN）**：AMC 默认关闭；撤权仅停止新增注入，宿主仍可能在后续请求中重发历史内容与压缩摘要中的旧记忆；本地撤权无法收回已发送给模型服务商的数据。
- 撤权管理入口仍为 API-only，未在客户端新增撤权按钮。

### 兼容

- Bridge Contract v1 保持兼容；`memory.json`（version 1）与 `experience.json` 结构不变，旧版本数据可直接读写。

## 0.4.4（未发布候选）

本节收集 PR #6、#8、#9 的改动。`package.json` 与 `index.mjs` 的版本元数据为 0.4.4；正式发布版与 npm `latest` 仍是 0.4.3。本候选没有 Release，未上 npm，也未升级生产。

### Added

- Source-versioned project memo import stores each Markdown original by SHA-256, creates a review candidate, and lets the user replace the current version through the existing DSH `supersede` route. [PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6)
- Added the shared read-only source core and a local stdio MCP server exposing only `hanlin_current` and `hanlin_evidence`; each request reads the configured project from the committed Hanlin store. [PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6)
- Added synthetic Core and MCP regressions for exact historical reads, project binding, invalid arguments, and source-hash tampering. [PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6)
- 模型在任务明确收尾且工具可用时，可以提交一条记忆候选供人工审核，每次收尾最多一条。提交回执只按工具实际结果渲染：待审候选显示「已提交待审（ID）」，重复显示「已有这条（ID）」，拒绝或异常显示「不能宣称已存」及错误码；敏感文本返回 `SENSITIVE_CONTENT`。回执不把候选写成 Active，也不代替人工确认。[PR #8](https://github.com/MacilyDots/dsh-hanlin/pull/8)
- 列表卡片把长正文在 DOM 内折叠为两行，只有实际被截断时才出现「展开全文」；展开后可读原文。详情区同时显示正文与来源/版本/审核字段。来源标记、版本、审核入口保留。[PR #9](https://github.com/MacilyDots/dsh-hanlin/pull/9)

### Changed

- 版本元数据统一到 0.4.4；README 中英文与 CHANGELOG 明确 0.4.4 是未发布候选，生产 0.4.3 与主线功能分开。旧版本记录与发布说明保持原样。

## 0.4.3

本版仅包含已合入的 AMC 修复（PR #5）：AMC 稳定段与任务召回不再注入已在系统时间上到期的记录。

### 修复

- **AMC 注入排除系统到期行**：`core/amc-context.mjs` 的 `eligible()` 增加 `systemExpired()` 判定——当条目的 `createdAt`、`validAt`、`expiredAt` 均为整数且 `expiredAt <= now`，同时未被业务无效、未归档、未被替代时，该记录不再进入 AMC 注入。此前这类记录仍可能进入稳定段或召回段。
- 新增 `tests/amc-lifecycle.test.mjs`：覆盖到期记录不注入、有效记录仍注入、业务失效/归档/替代优先于系统到期等边界。

### 安全

- **AMC-HOST-P0-01（OPEN）**：撤权只停止新注入；宿主仍可能在后续请求中重发历史内容与压缩摘要里的旧记忆；本地撤权不会删除历史，也不能收回已发送给模型服务商的数据。本版不声称关闭该项。
- 撤权入口仍为 API-only；UI 撤权入口未实现，客户端只展示 `revocationContract.notice`。


## 0.4.2

本版是一次仓库清理的结果：修复十项审计缺陷，删除经证实无用的死代码，同步文档。撤权口径仍为 **API-only**（UI 入口未实现）。

### 修复

- **撤权覆盖读接口**：`service.list/search/checkup/detail/asOf/getRuleSnapshot` 此前只校验调用方的 `actor/confirmed`，会话被撤权后仍可读取自己的记忆。新增读口授权门：UI 走独立 token，任何携带 `sessionId` 的请求必须通过 `isAuthorized()`。
- **AMC 撤权与服务撤权合并**：`hanlinAmc.revoke()` 原只写 AMC 控制器私有集合，主服务的授权状态、持久化撤权记录与交接单清理均不改变，等于「接口报成功但撤权没生效」。现统一委托 `service.revoke()`。
- **无项目写入不再静默丢失**：`projectRoots` 为空时 `POST /entry` 曾写入 `projectId:null` 并返回 200 `ok:true`，而该条目被 `visibleTo()` 与全部检索路径排除。现返回 400 `NO_PROJECT_REGISTERED`。
- **普通修订保留原语义**：`POST /supersede` 曾为 `layer`/`kind`/`projectId` 兜底（M2 / Fact / 首个注册项目），只改正文就会把 M3 Decision 降为 M2 Fact，甚至跨项目搬移。现只应用显式传入的字段。`openMemoryStore().supersede()` 同时修正为沿用原条目的 `projectId/scope/sessionId/source`——此前即使路由正确也无法继承。
- **交接单拒绝未注册项目**：导出与装载曾接受未注册 cwd 派生的 `cwd:<path>` 作用域，而装配阶段明确拒绝该类项目，导致装载报 `ok:true, carried>0` 但注入为空。两处入口现返回 `PROJECT_NOT_REGISTERED`。
- **装配期丢弃可观察**：每轮装配重验产生的 `dropped` 原因此前被丢弃，来源失效后使用者只看到少了几项。现记录最近一次装配结果，经 `handoffStatus().lastAssembly` 暴露。
- **handoff 路由状态码**：三条交接单路由失败时返回 HTTP 200，现按错误类型返回 4xx。
- **外部 kill-switch 可诊断**：配置 `revocationFile` 且文件存在时授权被全局拒绝，但诊断仍报 `state:ready, revokedCount:0`。现输出 `externalKillSwitch{configured,present,path}`。

### 变更

- 删除 23 条经全仓检索证实的死代码，净删 211 行，`core` 导出由 154 降为 141。其中最大一项是从未被调用的 104 行四段预算编译器 `compileContext`；同文件的 `estimateTokens` 与 `neutralizeInstructionLike` 保留（AMC 在用）。默认关闭的 AMC/VPE 路径、Bridge v1 契约与测试、宿主兼容分支、评测夹具与公开契约文档全部保留。
- 新增 `npm test`：`scripts/run-tests.mjs` 逐平台无关地执行 `tests/*.mjs`，遇首个失败即停。`packaged-boot` 需要已解包目录（`DSH_TEST_PACKAGE`），未提供时显式跳过并报告。
- README 中英文两版同步到 0.4.2 行为，补齐管理 API 与撤权说明；`RELEASE-NOTES` 顶部改为摘要加 CHANGELOG 链接，不再逐条重复。

### 安全

- **AMC-HOST-P0-01（OPEN）**：L1「停止新注入」已通过隔离宿主请求级证据验证；宿主仍在后续请求中重发历史内容，已发送给 provider 的数据无法本地撤回。本版不声称关闭该项。
- 撤权范围本版扩展到读接口。UI 撤权入口仍未实现，客户端只展示 `revocationContract.notice`。

### 兼容

- Bridge Contract v1 未变；`memory.json` 与 `experience.json` 结构未变，0.4.1 数据可直接读取。
- 新增回归 `tests/cleanup-01-regressions.mjs`（10 例），每条都能区分修复前后。

## 0.4.1

### 修复

- **撤权状态 fail-closed**：`revoked-sessions.json` 读取失败、JSON 损坏、结构异常或版本不支持时进入 `failed` 维护态，**全部会话停止记忆交付**；「首次运行、文件尚不存在」仍视为合法的空撤权集。具体错误码经 `status().revocation` 与 `GET /amc-status` 暴露。
- **维护态下普通撤权被拒**：`failed` 状态下 `revoke()` 返回 `REVOCATION_STORE_MAINTENANCE_REQUIRED`，不写盘、不改状态、原文件字节不变。此前会用「本进程已知的局部集合」覆盖读不出来的既有撤权记录，导致原文件里无法恢复的会话被静默放行。
- **恢复入口限定维护态**：`recoverRevocation()` 只在 `failed` 下可用。`ready` 时整份替换清单一旦遗漏既有撤权会话，那些会话会被静默放行，因此直接拒绝（`REVOCATION_STORE_NOT_IN_MAINTENANCE`，路由返回 409）。恢复需显式 `confirm` 与**完整清单**，原文件不合并（不可读），写盘前备份为 `.corrupt-<ts>`；空清单另需 `acknowledgeDataLoss: true`。
- **原子写每次提交前重验写者锁**：Windows 瞬态 rename 重试不再延长「锁校验 → 提交」的窗口。锁丢失时目标文件保持原有完整内容，`ORPHAN_TMP` 故障停机语义不变。
- **撤权写入失败可报告**：返回 `persisted:false` + `inProcessActive:true` + `warning`，本进程内的拦截不回退。
- **锁定接管清理 `.stale` 残留**：接管 rename 成功后立即删除 `.stale.*`，新流程不再产生残留。
- **配置键名**：同时接受 `config.amc.debug` 与 `config.amc.debugQuery`，AMC 装配诊断首次可产出。

### 新增

- `POST /api/dsh-hanlin/revoke`（维护态返回 409）与 `POST /api/dsh-hanlin/revoke-recover`（维护态之外返回 409）。
- `status().revocation` 诊断（`state` / `firstRun` / `revokedCount` / `code` / `effect` / `recovery`）。
- `tests/revocation-fail-closed.mjs`（14 例，含损坏、结构异常、版本不支持、IO 失败、维护态拒写、恢复四道门禁、恢复后重启、恢复作用域、显式清零、`ready` 下恢复被拒）。
- `tests/atomic-write-lock-recheck.mjs`（5 例故障注入，含「重试期间锁丢失 → 目标文件不变」）。

### 变更

- 删除三个未装配文件：`core/memory-jobs.mjs`、`core/memory-routes.mjs`、`core/mode.mjs`（合计约 225 行，无任何消费者）。
- 原子写统一走 `core/atomic-write.mjs`，替换原先分散的 6 处实现。
- `package.json` 补 `engines.dsh: ">=0.2.2-rc.5"`，宿主兼容闸门此前对插件是关闭的。

### 安全

- **AMC-HOST-P0-01（OPEN）**：L1「停止新注入」已通过隔离宿主请求级证据验证（撤权后本轮装配的 system-reminder 不含 AMC 块，未撤权会话作对照）。但宿主仍在后续请求里重发历史内容（同一请求的历史 system-reminder 保留此前的 AMC 块），且已发送给 provider 的数据无法本地撤回。本版**不声称**能关闭该项，未来请求能否排除旧内容取决于宿主链路。

### 兼容

- Bridge Contract v1 未变；`memory.json` 与 `experience.json` 结构未变，0.4.0 数据可直接读取。
- **撤权行为收紧**：维护态下的写入路径与恢复入口均受限，属安全语义变化。依赖 `revoke()` 在任意状态都成功的调用方需按新错误码处理。

## 0.4.0

### 新增

- **显式交接单**：旧会话导出、新会话装载五项任务信息（目标/约束/已完成/下一步/已知失败），连同来源引用一起承接。装载时与每次装配时都按当前授权、当前项目与来源修订重新校验；来源缺失、失效、被替代、未批准、跨项目、项目切换或项目无法确认时停止承接。
- **物理清理 /purge**：只删除未锁定的 invalid/archived 条目，走维护通道原子替换并保留审计；flowOnly 只清 amc-event 自动流水账。维护校验器恒创建，VPE 关闭时仍可用。
- **修订抽屉**：可调整层级与类别；清理/删除使用组件内二次确认，确认态提供「取消」，切换筛选自动清空待确认状态。
- 进程级外连守卫脚本（隔离实验用，非运行时功能）。

### 变更

- 普通修订沿用原 scope 与原层级；全局 M4 改为非 M4 时前后端一致拒绝（SCOPE_LAYER_CONFLICT）。

### 安全

- **AMC-HOST-P0-01（OPEN）**：原会话历史重发与压缩摘要残留仍未解决。宿主原样重发旧会话历史（含已写入的 AMC 注入块与交接单块），压缩摘要也会把此前注入内容带回后续请求。本版只保证「经当前授权的新装配」不再携带失效来源，不保证撤回已发送数据。

### 兼容

- Bridge Contract v1 未变；memory.json 结构未变，0.3.0 的数据可直接读取。


All notable changes to `dsh-hanlin` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] — 2026-12-01

### Added

- **Automatic memory cycle (AMC)**, off by default. Registers dynamic context through `ctx.systemPrompt.context`; the stable system-prompt prefix is never rewritten, so KV Cache hit rate is preserved.
  - Tiered token budgets: P0 stable `512` / P1 recall `1,000` / total `1,512` / per-session cumulative `4,096`. An oversized single entry is skipped instead of starving the rest.
  - Same-title conflict handling: only the newest entry is injected and flagged `[conflict unresolved ×N]`; a conflicting twin is also excluded from the recall section.
  - Credential filtering for both injection and retrieval, including full-width `：` / `＝` spellings.
- **Optional deterministic event capture and candidate induction**, both off by default. Candidates are `M1 / Draft / Unverified` and require human confirmation.
- **VPE (verified procedural experience)**, off by default. Separate `experience.json` bound to `memory.json` via `entryId + revision + contentHash`; `memory.json` keeps zero extension fields and stays fully `v0.2.0`-compatible.
  - Trial state machine `retrieved → trial_applied → outcome_recorded → verified | invalid`.
  - Three receipt grades: `G3-O` (objective), `G3-M` (human-confirmed), `G3-A` (agent self-report).
  - A trial binds to a specific experience version; a superseded version needs its own trial before it can be injected.
- **Restart-free emergency switch**: `POST /api/dsh-hanlin/pause` and `/resume`.
- **Read-only diagnostics**: `GET /api/dsh-hanlin/amc-status` and `/vpe-status`.
- **Batch review**: `POST /api/dsh-hanlin/batch` for bulk confirm/reject/archive.
- **Task-state entries**: `asTask: true` on `/entry` and `hanlin_memory_submit`.
- **Offline CLI**: `help`, `reject`, `restore`, `checkup`, and `vpe` subcommands in `tools/manage.mjs`.

### Changed

- `/status` no longer performs a whole-library O(n²) conflict scan; on-demand checkups use `/checkup`, which scans by group with a cap.
- `/list?q=<mem-id>` performs an exact ID lookup and returns `rev`.

### Fixed

- **First-turn task recall.** The host assembles the system prompt before appending the user message to the session, so `session.deriveMessages()` is empty on a fresh session. The query is now captured from `agent/inbox/claimed` / `inserted` / `spliced` before assembly.
- **Host-injection pollution of the query.** One user message can carry several `<system-reminder>` blocks plus a bare time-context tail; all host injection is now stripped before the text is used as a retrieval query.
- **Listener signature.** Host agent events dispatch `(carrier, name, {...payload, agent})`; the listener previously took a single parameter and read `carrier.message`, so the `claimed` and `inserted` paths never fired.
- **Cancelled messages.** `agent/inbox/discarded` is now handled so a withdrawn message stops being used as the query.
- **Induction replay after restart.** Induction used to replay the entire event file on every start. It now only considers events produced after the current plugin start.
- **Self-referential induction noise.** `hanlin_*` tools are no longer treated as induction sources.
- **Induction candidate quality.** Successful single tool calls no longer produce candidates; only cross-session repeated patterns and merged failure events do. Per-run cap lowered to 8.
- **Checkup conflict over-reporting.** The conflict scan now uses the same same-title-different-content rule as the injector instead of a CJK unigram tokenizer that flagged nearly every pair.
- **Short-query false hits.** A query shorter than 6 characters that carries no 4+ character identifier returns `QUERY_TOO_SHORT` instead of matching unrelated memories.
- **Debug log privacy.** `amc-debug.jsonl` no longer records the user question text; it records length plus a non-reversible hash, suppresses the hash entirely for sensitive-looking queries, and caps the file at 4 MB. Debug logging remains off by default.
- **System prompt variable interpolation.** `hanlin:amc-memory` registers `interpolate: false` so memory text containing `{{...}}` literals is no longer parsed as a prompt variable.

### Security

- Model-supplied `sessionId` / `cwd` / `projectId` are still ignored in favour of host-trusted values.
- A model cannot confirm, lock, or unlock its own memories.

### Known limitations

- Historical context cannot be physically retracted from the model provider (`providerRetraction: NOT_POSSIBLE`).
- End-to-end request-level snapshot recovery after a host-triggered `/compact` is not fully validated on a real installation.
- Cross-model / cross-provider continuity has not been empirically compared.
- Derived memories hold no upstream pointer, so correcting a source does not invalidate derived entries automatically.
- The file lock has no cross-machine heartbeat or TTL.

---

## [0.2.0] — 2026-11-29

### Added

- **Dynasty Bridge v1** (`dsh-hanlin/bridge`) for external integrators.
- **Second retrieval engine** `bm25-v2`: Chinese bigrams, term weighting, document-length normalization, and exact-anchor boosts for paths, commands, error codes, and identifiers. `lexical-v1` remains the default.
- **Read-only checkup** (`hanlin_memory_checkup`) covering duplicates, expired-but-active entries, candidate backlog, and conflicts.
- **Anti-revival** handling: idempotent writes, `RECENTLY_REJECTED`, `REVIVAL_BLOCKED`, and explicit restore.

### Changed

- Authority state only nudges retrieval ordering, capped at 1.10×.

---

## [0.1.1] — 2026-11-20

### Fixed

- Retrieval scoring regressions in the original lexical engine.

---

## [0.1.0] — 2026-11-13

### Added

- Initial release: five layers (M0–M4) × four kinds (Fact / Decision / Claim / Hypothesis).
- Human-only confirmation gate; candidates never auto-promote.
- Bitemporal records with versioned `supersede` and `as-of` queries.
- Single-file JSON storage with a cross-process file lock, Epoch Fencing, and copy-on-write atomic persistence.
- Native "Hanlin" workbench tab in the DSH desktop app.
- Model tools: `hanlin_memory_search`, `hanlin_memory_submit`, `hanlin_memory_checkup`.
- Prompt-injection defense via `[DATA]` prefixing and project-scoped retrieval isolation.
