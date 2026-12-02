# Changelog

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
