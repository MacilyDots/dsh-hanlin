# dsh-hanlin · 翰林院

[English](https://github.com/MacilyDots/dsh-hanlin/blob/main/README.en.md) | 中文

![翰林院主工作台](https://raw.githubusercontent.com/MacilyDots/dsh-hanlin/main/assets/hanlin-showcase-main.png)

*宣传图为按实机 CSS 渲染的脱敏演示界面，不是运行截图。*

**换个对话，接着做事。** 翰林院是给 **DeepSeek Harness（DSH）** 用的本地记忆插件。交接时，把任务的目标、约束和下一步带到新会话。需要背景时再查记忆，模型可以提交草案，采不采纳由你决定。

## 当前状态

- **最新版本 v0.5.0**：在 `v0.4.3` 基础上正式合入**短事务锁并发读写**、**独立按需审阅工作台**、**外部提案收件箱**、版本化项目备忘与本地只读 MCP（[PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6)）、主动提炼回执（[PR #8](https://github.com/MacilyDots/dsh-hanlin/pull/8)）、精简卡片（[PR #9](https://github.com/MacilyDots/dsh-hanlin/pull/9)）及可选外接扫描服务桥接。详见 [v0.5.0 更新](#v050-更新) 与 [CHANGELOG.md](CHANGELOG.md#050)。
- **零重依赖边界**：后端核心保持 **0 第三方 npm 运行时依赖**（纯 Node.js ESM）；独立审阅台前端离线内置 React 18.2.0 / ReactDOM 18.2.0（MIT，许可见 `assets/standalone/THIRD-PARTY-NOTICES.md`），无需构建链或联网加载 CDN。
- **长期设计**：翰林把记忆保存在本地，按 M0–M4 分层，并记录业务有效期和系统时间。默认按需检索，无后台收费模型调用。自动记忆循环（AMC）与带验证门禁的程序性经验（VPE）均可选，权威记忆的变更由人审核。

---

## 为什么做翰林院？

在长期使用 AI 辅助研发与研究时，传统记忆插件往往存在四个痛点：

1. **AI 擅自覆写重要规矩**：自动记忆通道容易把模型的临时猜测当成长期事实，甚至替换掉用户已经锁定的硬约束。
2. **每轮硬塞热记忆，烧 Token 且毁缓存**：无论当前对话需不需要历史背景，每轮都在系统提示词里塞入大段记忆，不仅浪费上下文额度，还会破坏 Prompt KV Cache 前缀命中。
3. **后台静默调模型**：空闲审查、每轮自动提取或后台压缩都会在无感知的情况下持续产生额外模型费用。
4. **重型基础设施负担**：个人工作流并不需要单独维护向量数据库、embedding 服务或复杂的云端同步后端。

**翰林院（`dsh-hanlin`）** 后端采用零第三方运行时依赖的纯 ESM 核心：默认按需检索、零后台模型调用；同时提供可选的**自动记忆循环（AMC）**、**程序性经验学习（VPE）**与**独立按需审阅台**，由用户自主决定是否开启。

---

## v0.5.0 更新

- **短事务锁与并发读写**：`memory-store.mjs` 默认切换为按次短事务锁（`lockMode: 'short'`）并带组合指纹自动重载，DSH 与独立审阅台可并发安全读写同一份 `memory.json`，不再常驻占用 `memory.json.lock`；维护态保留 `lockMode: 'exclusive'`。
- **独立按需审阅工作台（无需打开 DSH 即可审批记忆）**：
  - 启动方式：`node --no-warnings=ExperimentalWarning tools/hanlin-ui.mjs --data-dir "<绝对路径>"`（Windows 可直接用 `tools/start-hanlin-ui.cmd`）；
  - 仅监听 `127.0.0.1` 随机端口，一次性启动 Token 换 `HttpOnly; SameSite=Strict` Cookie，强制 `Host`/`Origin` 与 CSP 防护；通过 SSE 心跳与宽限期在关闭窗口约 25 秒后自动退出，0 后台常驻进程。
- **外部提案收件箱**：可配置隔离提案目录（`proposalQueueDir`），通过非阻塞队列短锁并发吸收外部 Agent 提交的待审提案进入 `Pending` 队列，绝不自动晋升。
- **项目备忘、本地只读 MCP 与卡片精简**：正式合入 [PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6)（版本化备忘与 `hanlin_current`/`hanlin_evidence` 只读 MCP）、[PR #8](https://github.com/MacilyDots/dsh-hanlin/pull/8)（主动提炼与准确回执）、[PR #9](https://github.com/MacilyDots/dsh-hanlin/pull/9)（两行折叠卡片），并支持结构化 JSON 记忆优先显示 `summary`。
- **可选外接扫描桥接**：支持接入外部本地扫描服务执行两段式「免费预估 → 人工确认 → 后台入待审队列」。该能力依赖尚未公开发布的外部本地扫描组件，未配置时自动降级显示不可用，不影响全部核心记忆管理与独立审阅功能。
- **安全边界不变**：`AMC-HOST-P0-01` 仍为 OPEN（AMC 默认关闭；撤权仅停止新增注入，无法收回已发送给模型服务商的历史上下文）。

## v0.4.3 更新

- AMC 的稳定段与任务召回段现在都会排除系统到期状态自洽的记录，有效记录照常注入。[PR #5](https://github.com/MacilyDots/dsh-hanlin/pull/5)
- 新增 `tests/amc-lifecycle.test.mjs`，覆盖到期、有效、业务失效、归档与替代边界。

## v0.4.2 更新

- 撤权覆盖读接口；修复普通修订、交接单与路由状态等审计问题，并删除 23 条死代码。
- 撤权入口仍为 API-only，客户端 UI 入口未交付；`AMC-HOST-P0-01` 保持 OPEN。

## v0.4.1 更新

### 撤权 fail-closed
- `revoked-sessions.json` 损坏、不可读、结构异常或版本不支持时进入 `failed` 维护态，**全部会话停止记忆交付**；首次运行且文件尚不存在仍视为合法空撤权集。
- `failed` 维护态下普通 `/revoke` 被拒，路由返回 `409`，不写盘、不改变状态。
- `/revoke-recover` 仅在维护态可用，需显式 `confirm` 与完整撤权清单；不在维护态时路由返回 `409`。清空清单还需显式确认数据丢失。
- 撤权入口目前仅提供管理 API，客户端 UI 入口待交付。

### 边界
- `AMC-HOST-P0-01`（OPEN）：宿主仍可能重发历史内容与压缩摘要中的旧记忆；历史重发问题尚未解决。

## v0.4.0 更新

### 1. 显式交接单（跨会话续接）
- 旧会话显式导出、新会话显式装载五项任务信息（目标/约束/已完成/下一步/已知失败），连同来源引用一起承接。
- 装载时与每次装配时都按当前授权、当前项目与来源修订重新校验；来源缺失、失效、被替代、未批准、跨项目、项目切换或项目无法确认时停止承接，绝不回退到装载时记录的项目范围。

### 2. 物理清理与修订抽屉
- `POST /api/dsh-hanlin/purge`：只删除未锁定的 `invalid`/`archived` 条目，走维护通道原子替换并保留审计；`flowOnly` 只清 `amc-event` 自动流水账；VPE 关闭时仍可用。
- 修订抽屉可调整层级与类别；普通修订沿用原 `scope` 与原层级，全局 M4 降为非 M4 时前后端一致拒绝。
- 清理/删除采用组件内二次确认，确认态提供明确「取消」，切换筛选自动清空待确认状态。

### 3. 边界
- `AMC-HOST-P0-01`（OPEN）：原会话历史重发与压缩摘要残留未解决；新会话续接只保证当前授权下的新装配。

## v0.3.0 更新

### 1. 自动记忆循环（AMC，默认关闭）
- **缓存安全的增量快照注入**：通过官方 `ctx.systemPrompt.context` 注册动态上下文，仅在命中集、权限或版本变化时追加 `<system-reminder>` 快照，不改写系统提示词稳定前缀，保护 KV Cache 命中率。
- **首轮精确捕获与抗污染**：监听 `agent/inbox/claimed` / `agent/inbox/inserted` 与 `agent/inbox/discarded`，在系统提示词装配前剥离宿主注入（`<system-reminder>`、运行时提示等）提取真实用户提问；内置短闲聊拦截（过短且无高区分度标识符的指令不触发召回），避免无关误命中。
- **分级 Token 预算与冲突控制**：默认单次快照预算 P0 稳定记忆 `512` / P1 任务召回 `1,000` / 合计 `1,512` / 会话累计 `4,096` tokens（单条超预算自动跳过，避免饿死其余条目）；同层同类型同项目且同标题的冲突事实仅注入最新一条并标注 `[冲突未决×N]`。
- **凭据防泄漏过滤**：自动注入与检索均跳过高置信度凭据/私钥文本（支持半角及全角 `：`/`＝` 写法）。
- **可选确定性事件采集与候选归纳（默认关闭）**：开启 `amc.capture` 后按 `amc-event-v1` 记录工具与回合事件；开启 `amc.induction` 后仅对**跨会话重复成功模式**或**归并后的明确失败事件**生成 `M1/Draft/Unverified` 候选（自动忽略 `hanlin_*` 自指操作、空工具名与未知结果，绝不自动晋级）。

### 2. 带验证门禁的程序性经验（VPE，默认关闭）
- **独立存储与单向弱引用**：经验数据存储在独立 `experience.json` 中，通过 `entryId + revision + contentHash` 单向绑定至 `memory.json` 条目；`memory.json` 保持零扩展字段，与 `v0.2.0` 完全双向兼容，无跨文件强事务。
- **严格试用状态机与客观回执**：维护 `retrieved → trial_applied → outcome_recorded → verified/invalid` 状态流转与 `G3-O`（客观验证）/ `G3-M`（人工确认）/ `G3-A`（Agent 自报）三级回执。自动注入强制要求存在 `state='verified'` 的试用记录，且严格区分「检索命中 ≠ 采用 ≠ 任务成功」。
- **一致性快照与恢复**：支持 `hanlin-snapshot-manifest-v1` 清单哈希校验与写前备份恢复，区分写锁互斥与内容完整性校验。

### 3. 在线治理与性能升级
- **免重启紧急开关与只读诊断**：新增 `POST /api/dsh-hanlin/pause` 与 `/resume`（即时暂停/恢复自动采集与注入，不影响审核与纠错），新增 `GET /api/dsh-hanlin/amc-status`、`/vpe-status`，`/list?q=<mem-id>` 支持按 ID 精确反查并返回 `rev`。
- **批量审核与任务态入口**：新增 `POST /api/dsh-hanlin/batch` 统一批量确认/拒绝/归档待审候选；`/entry` 与 `hanlin_memory_submit` 支持 `asTask: true` 写入可跨会话延续的 `M1` 任务里程碑（需人工确认）。
- **状态接口 O(1) 化**：`/status` 移除全库 O(n²) 冲突扫描，按需体检统一走 `/checkup`（按组扫描并设上限，避免大库 OOM）。
- **离线 CLI 扩展**：`tools/manage.mjs` 新增 `help`、`reject`、`restore`、`checkup` 与 `vpe` 子命令。

---

## v0.2.0 核心能力延续

- **王朝 Bridge v1**：外部集成方可通过 `dsh-hanlin/bridge` 接入受控接口。[王朝 Bridge 契约](https://github.com/MacilyDots/dsh-hanlin/blob/main/HANLIN-BRIDGE-CONTRACT-v1.md)
- **双引擎检索**：默认沿用 `lexical-v1`（零退化），可选切换 `bm25-v2`（中文 bigram、词项加权、文档长度归一化与精确标识符/路径/错误码加权）。[检索评测报告](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md)
- **只读体检与防复活**：`hanlin_memory_checkup` 只读检查重复、过期、积压与冲突；防复活区分幂等、近期拒绝（`RECENTLY_REJECTED`）、替代/证伪拦截（`REVIVAL_BLOCKED`）与显式恢复。

---

## 适用场景

### 适合
- 长期维护代码库、研究项目或技术方案，需要跨会话稳定沉淀项目事实（M2）、架构决议（M3）与硬性规范（M4）；
- 希望在**默认零自动注入**与**可选缓存安全自动记忆循环（AMC）**之间自由切换，并保持零后台收费模型调用；
- 希望每一条进入长期记忆与经验库的内容都可审计、可人工把关，并支持版本演进（`v1 → v2`）与双时态回溯；
- 偏好单文件本地 JSON、无需额外部署向量库或后台服务的个人工作流。

### 不太适合
- 需要把已注入对话历史的记忆从模型上下文中强制物理抹除或从服务商侧撤回的场景（见下文「安全边界与已知限制」）；
- 需要海量非结构化文档语义检索或跨多人实时协作的知识库场景。

---

## 核心设计：五层档案 × 四类性质

翰林院严格区分**「层级（用途）」**与**「类型（性质）」**，避免语义重叠：

| 层级 | 中文名称 | 英文 | 用途定位 |
|---|---|---|---|
| **M0** | 底档 | Source | 原始证据的引用与锚点（约定不复制会话正文） |
| **M1** | 随记 | Notes | 短期会话备忘、经确认的项目任务进度 |
| **M2** | 实录 | Record | 项目客观事实、技术根因、环境约束 |
| **M3** | 决议 | Resolution | 架构裁决、方案选型与变更结论 |
| **M4** | 律令 | Statute | 长期个人规范与制度约束（可设为全局生效） |

| 类型 | 中文名称 | 英文 | 性质说明 |
|---|---|---|---|
| **Fact** | 事实 | Statement / Fact | 已观察到的客观情况或根因 |
| **Decision** | 决策 | Decision | 经过权衡的方案选择与拍板 |
| **Claim** | 主张 | Claim | 待核实或过程性的陈述 |
| **Hypothesis** | 假设 | Hypothesis | 尚待验证的推断或猜想 |

> **注**：`M4 律令` 固定为规则（Rule），界面上只展示「M4 律令」，不重复显示类型标签。

---

## 核心特性

![翰林院待审核与批量确认](https://raw.githubusercontent.com/MacilyDots/dsh-hanlin/main/assets/hanlin-showcase-review.png)

### 1. 人机权责分离：AI 提草案，人掌终审权
- 模型调用 `hanlin_memory_submit` 或自动归纳生成的记录均为**「待审核（`candidate`）」**，经用户确认生效后才进入日常检索与自动注入。
- 内置纯本地确定性规则 `suggestClassification`，在导入、新建或提交时自动建议所属层级（M1–M4）与类型，**0 额外模型调用**。
- 只有经过用户可信上下文确认（`verify`）后，记忆才转为「已生效（`active`）」。
- 支持**「已锁定（`locked`）」**：内核级程序门禁，AI 永远无法修改、覆盖、归档或解锁已锁定条目。

### 2. 检索隔离与提示词防注入
- **检索范围严格隔离**：仅返回「当前项目下已生效记忆」+「明确标记为全局生效且经用户确认的 `M4 律令`」。
- **防提示词注入**：历史记忆中的可疑指令性文本会自动包装 `[DATA]` 前缀，仅作数据参考，不提升为系统指令。

### 3. 双时态与版本化留痕
- 同时记录**业务有效时间**（`validAt` / `invalidAt`）与**系统认知时间**（`createdAt` / `expiredAt` / `archivedAt`），支持按历史时点回溯查询（`as-of`）。
- 修正已生效决策走版本化替代（`supersede`）：保留旧版本与变更原因（`v1 → v2`），防止历史错误方案静默复活；归档不物理删除。

### 4. 单文件 JSON + 跨进程唯一写者
- **纯本地存储**：`memory.json`（上限 5,000 条记忆 / 1,000 条审计日志）与可选独立 `experience.json`，人类可读、易于备份与 Diff 审计。
- **跨进程事务安全**：基于 `canonicalDir`（含 Windows Junction 规范化）的跨进程文件锁、append-only 单调递增 Epoch Fencing、Copy-on-Write 原子落盘（`tmp + fsync + rename`），以及残留 `.tmp` 故障关闭（fail-closed）。

### 5. 原生桌面端「翰林」工作台
- 挂载于 DSH 会话顶部平行标签栏（`conversation.view`，与「对话 / 轨迹 / 挂载文件 / 统计」并列），不挤占输入框空间。
- 支持响应式多列卡片网格、全中文标签、关键词/ID/层级/状态筛选、待审核卡片**内联编辑正文/分层**、**全选与批量确认/拒绝/归档**、内联新建、版本化修正及运行态紧急暂停。

---

## 安装与保守默认配置

v0.4.3 要求 Node.js 22 或以上、DSH `0.2.2-rc.5` 或以上。在目标 profile 目录运行 `npm install dsh-hanlin` 即安装 `0.4.3`。也可以下载 [GitHub Release v0.4.3](https://github.com/MacilyDots/dsh-hanlin/releases/tag/v0.4.3) 的 `dsh-hanlin-0.4.3.tgz`，运行 `npm install ./dsh-hanlin-0.4.3.tgz`。

v0.4.4 已正式发布，随后发布的 v0.5.0 包含其功能与后续更新。发布不会自动升级现有 DSH 安装。

安装后，在 `dsh.profile.bundles` 中加入 `dsh-hanlin`，并在 profile 的 `cordis.patch.yml` 中配置。

### 新安装默认状态（保守策略）

| 功能 | 默认状态 | 说明 |
|---|---|---|
| 基础记忆管理（存储 / 检索 / UI / CLI） | **ON** | 默认开箱可用 |
| AMC 自动记忆注入（`amc.enabled`） | **OFF** | 需用户显式开启 |
| AMC 自动事件采集（`amc.capture.enabled`） | **OFF** | 需用户显式开启 |
| AMC 自动候选归纳（`amc.induction.enabled`） | **OFF** | 需用户显式开启 |
| VPE 程序性经验（`vpe.enabled`） | **OFF** | 需用户显式开启 |
| Debug 诊断日志（`amc.debug`） | **OFF** | 仅调试时显式开启 |
| 独立后台收费模型调用 | **OFF** | 核心与 AMC/VPE 均零后台模型调用 |

> 兼容升级会保留已有配置，不会强制重置用户已设置的参数。

```yaml
- insert:
    - id: dsh-hanlin
      name: dsh-hanlin
      config:
        dataDir: ''   # 留空 = 当前 profile 的 profileContext.dir/hanlin-data（无该服务时使用 DSH_PROFILE_DIR）
        projectRoots: []
        uiEnabled: true
        memoryMode: builtin
        searchEngine: lexical-v1
        amc:
          enabled: false
          capture:
            enabled: false
          induction:
            enabled: false
          debug: false
        vpe:
          enabled: false
```

`dataDir` 留空时按 profile 隔离，不回退到 `cwd`、生产记忆目录或其他 profile。显式配置的已有目录会继续使用原有 `memory.json`，升级不会静默迁移数据。

| 配置项 | 必填 | 说明 |
|---|---|---|
| `dataDir` | 否 | 权威记忆库 `memory.json` 与锁文件所在目录的绝对路径；留空使用当前 profile 的 `hanlin-data`。显式配置优先。 |
| `projectRoots` | 否 | 显式登记的项目根目录与 `projectId` 映射，按最长前缀匹配；未登记目录各自按 `cwd:<规范化路径>` 隔离，Git 根目录不会自动扩权。 |
| `uiEnabled` | 否 | 默认 `true`；显式 `false` 时不注册管理 API，客户端页签只显示停用说明，核心记忆工具仍可用。 |
| `memoryMode` | 否 | `builtin`（独立运行，默认）或 `hanlin-service`（由外部集成方经服务接口访问）。 |
| `searchEngine` | 否 | `lexical-v1`（默认，零退化原算法）或 `bm25-v2`（支持中文 bigram、词项加权与精确锚点加权）。 |
| `amc` | 否 | 自动记忆循环配置，子项 `enabled` / `capture.enabled` / `induction.enabled` / `debug` 默认均为 `false`。 |
| `vpe` | 否 | 程序性经验配置，`enabled` 默认 `false`；启用后在同一数据目录读写独立 `experience.json`。 |

---

## 安全边界与已知限制（请务必知悉）

1. **撤权只阻止受影响会话的后续新注入。** 翰林会标记旧快照失效。宿主仍可能重发既有历史和压缩摘要，已发给模型服务商的数据无法撤回（`providerRetraction: NOT_POSSIBLE`）。需要严格撤权时，请新建干净会话或暂停受影响会话。
2. **`/compact` 请求体验证。** 独立复核项 `HANLIN-AMC-COMPACT-01` 在两组隔离 DSH `0.2.2-rc.5` 中通过宿主真实命令链触发 `/compact`；摘要与回复来自本地 loopback mock。正式 r3 续接请求中，AMC 开启组保留 4/4 个锚点，其中两项由 AMC 补回。关闭组保留 2/4。该结果只覆盖请求体中的锚点恢复。另行开展的真实模型 AMC R3 已取消，真实模型续办质量和生产端到端效果均待验证。
3. **跨模型或供应商的任务续接。** 实证尚未完成。
4. **已知实现限制**：派生记忆不持有上游来源指针，纠正来源后不会自动级联失效；文件锁没有跨机心跳与 TTL，异机名残留锁需人工确认后清理。
5. **VPE 默认关闭。** 隔离验证已观测到宿主的单次工具审批。经验晋升仍缺少可信的独立验证器回执，PR #4 的相关改动尚未合入或发布。[PR #4](https://github.com/MacilyDots/dsh-hanlin/pull/4)
6. **凭据与高敏数据**：请勿将真实密钥、口令或个人高敏凭据写入记忆库或准入未脱敏目录。

---

## 模型工具与离线管理 CLI

### 模型可用工具
- `hanlin_memory_search`：按宿主可信 `sessionId` 与 `cwd` 派生项目范围，按需检索当前有效记忆（忽略模型自报的 `sessionId`/`cwd`/`projectId`）。
- `hanlin_memory_submit`：以 1–3 句高密度格式提交候选记忆（保留路径、命令、参数、错误码等硬锚点），支持指定 `layer`、`kind` 与 `asTask`。
- `hanlin_memory_checkup`：只读检查重复项、过期生效项、候选积压、潜在冲突与统计；不写盘、不调用模型。

### 管理 API（`uiEnabled: true` 时可用）

| 路由 | 用途 |
|---|---|
| `GET /api/dsh-hanlin/status` / `checkup` / `amc-status` / `vpe-status` | 只读查看库状态、体检、AMC 与 VPE 运行状态。 |
| `GET /api/dsh-hanlin/list` | 列表与筛选（支持 `q=<mem-id>` 精确反查）。 |
| `POST /api/dsh-hanlin/entry` / `verify` / `verify-batch` / `batch` | 确认、批量处理（`verify`/`reject`/`archive`）及显式创建条目。 |
| `POST /api/dsh-hanlin/reject` / `restore` / `archive` / `supersede` / `lock` | 拒绝、恢复、归档、版本替代与锁定（写操作均需 `confirm`）。 |
| `POST /api/dsh-hanlin/revoke` | 撤销指定会话的记忆交付；维护态返回 `409`。 |
| `POST /api/dsh-hanlin/revoke-recover` | 仅维护态可用，需 `confirm` 与完整清单；非维护态返回 `409`。 |
| `POST /api/dsh-hanlin/pause` / `resume` | 免重启紧急暂停/恢复 AMC 自动采集与注入（需 `confirm`）。 |

### 离线管理 CLI（DSH 停机维护 / 导入 / 恢复时使用）
由于采用跨进程唯一写者锁，**DSH 运行期间请直接使用顶部「翰林」Tab 进行在线管理**；仅在 DSH 停机维护时使用 `tools/manage.mjs`。CLI 必须显式传入 `--data-dir`；若提示 `LOCK_HELD`，说明宿主仍持有写锁，请改用翰林 UI 或完全退出 DSH 后重试。

```powershell
# 查看帮助、状态与列表
node tools/manage.mjs help
node tools/manage.mjs status --data-dir <数据目录>
node tools/manage.mjs list --data-dir <数据目录> --all --limit 100

# 确认、拒绝、恢复、锁定、归档与只读体检（写操作必须带 --confirm）
node tools/manage.mjs verify --data-dir <数据目录> --id <id> --confirm
node tools/manage.mjs reject --data-dir <数据目录> --id <id> --confirm
node tools/manage.mjs restore --data-dir <数据目录> --id <id> --confirm
node tools/manage.mjs lock --data-dir <数据目录> --id <id> --confirm
node tools/manage.mjs archive --data-dir <数据目录> --id <id> --confirm
node tools/manage.mjs checkup --data-dir <数据目录>

# 维护导入（需同时具备 --maintenance --confirm 且 --maintenance-token 匹配环境变量 HANLIN_MAINTENANCE_TOKEN）
node tools/manage.mjs import --data-dir <数据目录> --file <snapshot.json> --maintenance --confirm --maintenance-token <token>
```

---

## 项目备忘版本与本地只读 MCP

此功能从 v0.4.4 起提供；v0.4.3 的发布包不含此功能。

「导入备忘」支持把带来源 ID 与版本号的 Markdown 备忘导入指定项目。导入新版本会产生待审核候选；用户可从「翰林」页签确认该候选替代同源现行版本。每个版本保留来源标记和原文 SHA-256，旧版本可按确切版本读取，不会自动跳转到新版。

原文保存在配置的 Hanlin 数据目录内 `imported-memos/` 子目录。DSH 的 `/import-memo`、`/supersede`、`/list`、`/expand` 路由与客户端页签共用 `core/import-memo.mjs`、`core/readonly-core.mjs` 和同一记忆库；替代必须由用户确认。

仓库中的 `mcp/stdio.mjs` 提供本机只读 MCP，只有 `hanlin_current` 与 `hanlin_evidence` 两个工具。它不提供写入、审核、自动写回或权限晋升工具；项目 ID 与库目录只能在服务器启动配置中指定，MCP 请求不能指定项目或任意文件。每次工具调用重新读取已提交的 `memory.json`，因此可以在同一进程中看到 DSH 后续提交的版本。

在 Antigravity 工作区配置以下 stdio 服务。将脚本路径指向 main 的本地检出，将数据目录和项目 ID 换成该工作区实际使用的值。调用前核对服务器名和绑定项目。

```json
{
  "mcpServers": {
    "hanlin-readonly": {
      "command": "node",
      "args": ["X:\\path\\to\\dsh-hanlin\\mcp\\stdio.mjs"],
      "env": {
        "HANLIN_DATA_DIR": "X:\\path\\to\\dsh-profile\\hanlin-data",
        "HANLIN_PROJECT_ID": "project-alpha"
      }
    }
  }
}
```

用 `hanlin_current` 读取现行版本与版本状态；用 `hanlin_evidence` 传入来源 ID 和准确版本读取原文。MCP 进程拥有启动用户对配置数据目录的本地文件读取能力；只把它连接到你要提供给该工作区的 Hanlin 库。stdio 接线本身不验证 DSH 用户会话身份。

在显式配置的本地隔离试点中，Codex、Antigravity 和 Dot 都从同一试点库读到了经确认的项目摘记。试点验收范围为只读访问。

## 王朝 Bridge 与独立模式

翰林院有两种用法，二者共用同一套核心与同一份权威数据：

| 用法 | 谁来调用 | 是否需要王朝 |
|---|---|---|
| **独立模式**（默认，`memoryMode: builtin`） | DSH 内的模型工具、翰林 Tab、离线 CLI | 不需要。不加载任何王朝模块，也不需要伪造会话或任期 |
| **Bridge v1**（`dsh-hanlin/bridge`） | 外部集成方（如王朝首辅、都察院）在**进程内**构造的适配器 | 需要调用方自己提供可信认证回调；翰林不依赖王朝运行时 |

权限边界（无论调用方是谁）：

- grant 必须显式声明 `allowedCapabilities`，没声明就是拒绝，不因为"同进程"而默认可信；
- 提交一律 `modelGate → candidate`，Bridge 不暴露 `verify`/`setLock`/`supersede`/`archive`/`restore`，也没有 `autoVerify`、`skipReview` 这类开关；
- 任期、会话、写入者三个闸门由宿主 grant 决定，写入前后各复核一次，换届或撤权即拒；
- 契约版本只支持 v1，未知版本返回 `VERSION_MISMATCH`，不做隐式降级。

---

## 性能与体量实测

以下数字来自本机 `eval/` 脚本（Node v24.19.0，win32 x64，合成语料，零模型调用），**属于特定机器与特定语料下的实测值，不是跨环境保证**。

`node eval/run-store-perf.mjs`（真实 `openMemoryStore` 路径，5,000 条为 `MAX_ENTRIES` 硬上限）：

| 记忆条数 | 引擎 | 首次查询 ms | 热查询 p50 ms | 热查询 p95 ms | 带过滤查询 ms |
|---:|---|---:|---:|---:|---:|
| 100 | `lexical-v1` | 9.9 | 0.16 | 0.48 | 0.7 |
| 1,000 | `lexical-v1` | 41.6 | 1.58 | 2.68 | 0.8 |
| 5,000 | `lexical-v1` | 140.1 | 5.51 | 7.84 | 3.5 |
| 100 | `bm25-v2` | 7.1 | 0.43 | 1.00 | 7.3 |
| 1,000 | `bm25-v2` | 48.4 | 1.56 | 7.62 | 40.8 |
| 5,000 | `bm25-v2` | 128.6 | 6.77 | 11.40 | 126.8 |

- 首次查询包含建立语料索引的成本；热查询复用缓存。
- 10,000 条规模只通过直接调用检索模块压测（超出单文件 5,000 条上限）：详见[检索评测报告](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md)。

---

## 设计启发

`dsh-hanlin` 最初是 [dsh-wangchao](https://github.com/MacilyDots/dsh-wangchao)（御书房）里的记忆中枢，后来拆成独立插件：

- **治理与分层**：M0–M4 五层档案与 `kind / verification / lifecycle / approval` 四维解耦，把"是什么、可不可信、处于什么阶段、谁批准过"分开记录。
- **人掌终审**：模型写入统一进入候选，`locked` 条目由内核拒绝自动修改。思路来自 [dsh-mnemon-source-runtime](https://github.com/MacilyDots/dsh-mnemon-source-runtime) 的 pinned 保护与 Claude Code 的程序化安全边界。
- **证据锚点与双时态**：M0 只存 `sessionId + seq` 引用；业务时间（`validAt / invalidAt`）与系统时间（`createdAt / expiredAt`）双轴加 `supersedes` 替代链，实现收敛在单文件 JSON 内。
- **按需检索与缓存安全自动记忆**：默认零热注入、零后台模型费用；开启 AMC 后通过追加快照与稳定前缀保护，在自动化与 KV Cache 命中率之间取得平衡。
- **写入安全与确定性整理**：跨进程唯一写者、单调递增 Epoch Fencing、COW 原子写与 `memory-jobs` 确定性队列。
- **检索与防复活**：BM25 变体（CJK bigram、词项加权、长度归一化、覆盖率门槛）与近期拒绝防重提，来自 [DS-Bot](https://github.com/Fei-Craft/DS-Bot) 的思路并增加路径/命令/错误码精确加权。

---

## 许可

[MIT](LICENSE)
