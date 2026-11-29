# dsh-hanlin · 翰林院

[English](https://github.com/MacilyDots/dsh-hanlin/blob/main/README.en.md) | 中文

![翰林院主工作台](https://raw.githubusercontent.com/MacilyDots/dsh-hanlin/main/assets/hanlin-showcase-main.png)

*宣传图为按实机 CSS 渲染的脱敏演示界面，不是运行截图。*

面向 **DeepSeek Harness（DSH）** 的独立、轻量、自主可控权威记忆插件：**AI 提草案、人掌终审权、按需主动检索、零后台模型费用**。

---

## 为什么做翰林院？

在长期使用 AI 辅助研发与日常研究时，传统记忆插件往往存在四个痛点：

1. **AI 擅自覆写重要规矩**：自动记忆通道容易把模型的临时猜测当成长期事实，甚至替换掉用户已经固定（pinned）的硬约束。
2. **每轮硬塞热记忆，烧 Token 且毁缓存**：无论当前对话需不需要历史背景，每轮都在系统提示词里塞入大段记忆，不仅浪费上下文额度，还会破坏 Prompt KV Cache 前缀命中。
3. **后台静默调模型**：空闲审查、每轮自动提取或后台压缩都会在无感知的情况下持续产生额外模型费用。
4. **重型基础设施负担**：个人工作流并不需要单独维护向量数据库、embedding 服务或复杂的云端同步后端。

**翰林院（`dsh-hanlin`）** 使用零第三方依赖的纯 ESM 核心。记忆由用户审核，存储可直接读取，检索按需触发。

---

## v0.2.0 更新

- **王朝 Bridge 契约导出**。外部集成方可通过 `dsh-hanlin/bridge` 使用 Bridge v1。[王朝 Bridge 契约](https://github.com/MacilyDots/dsh-hanlin/blob/main/HANLIN-BRIDGE-CONTRACT-v1.md)
- **检索升级与算法切换**。默认沿用 0.1.1 的 `lexical-v1`（零退化），可将 `searchEngine` 设为 `bm25-v2` 启用新引擎。BM25 采用中文 bigram、词项加权和文档长度归一化，并对精确匹配的路径、命令、错误码和标识符加权。状态权重仅用于排序微调，最高为 1.10×。
- **只读体检、去重与防复活**。`hanlin_memory_checkup` 提供重复项、过期生效项、候选积压、潜在冲突和统计信息，全程只读且无模型调用。模型重复提交与已生效条目完全相同的内容时，幂等返回既有条目。重提近期被人工拒绝的内容会返回 `RECENTLY_REJECTED`，重提已替代或已证伪的内容会返回 `REVIVAL_BLOCKED`。只有用户显式调用 `restore` 才能重新生成候选，仍需审核。`verify` 禁止直接复活已归档或已替代条目。

冻结的 17 题评测中，`lexical-v1` 的 R@5 为 1.000、MRR 为 0.924；`bm25-v2` 的 R@5 为 0.957、MRR 为 0.935。合成语料的 100、1,000、10,000 条规模下，两者 R@5 均为 0.964；10,000 条时 `bm25-v2` 的 MRR 为 0.893（`lexical-v1` 为 0.857），热查询 p95 为 10.3 ms（`lexical-v1` 为 20.5 ms），误召回 82 条（`lexical-v1` 为 100 条）。依赖和后台模型调用仍为零。[检索评测报告](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md)

---

## 适用场景

### 适合
- 长期维护代码库、研究项目或技术方案，需要跨会话稳定沉淀项目事实（M2）、架构决议（M3）与硬性规范（M4）；
- 对商业 API 成本与 Prompt KV Cache 命中率敏感，希望零后台模型费用、按需主动检索；
- 希望每一条进入长期记忆的内容都可审计、可人工把关，并支持版本演进（`v1 → v2`）与历史时点回溯；
- 偏好单文件本地 JSON、无需额外部署向量库或后台服务的个人工作流。

### 不太适合
- 希望"装上就完全不管"、全自动静默记录与每轮自动注入的用户；
- 需要海量非结构化文档语义检索或跨多人实时协作的知识库场景。

---

## 核心设计：五层档案 × 四类性质

翰林院严格区分**「层级（用途）」**与**「类型（性质）」**，避免语义重叠：

| 层级 | 中文名称 | 英文 | 用途定位 |
|---|---|---|---|
| **M0** | 底档 | Source | 原始证据的引用与锚点（约定不复制会话正文；未做程序强制） |
| **M1** | 随记 | Notes | 短期会话备忘、当前任务进度 |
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
- 模型调用 `hanlin_memory_submit` 创建的记录均为**「待审核（`candidate`）」**，经用户确认生效后才进入日常检索。
- 内置纯本地确定性规则 `suggestClassification`，在导入、新建或提交时自动建议所属层级（M1–M4）与类型，**0 额外模型调用**。
- 只有经过用户可信上下文确认（`verify`）后，记忆才转为「已生效（`active`）」。
- 支持**「已锁定（`locked`）」**：内核级程序门禁，AI 永远无法修改、覆盖、归档或解锁已锁定条目。

### 2. 按需检索，保 KV Cache、0 后台费用
- 不做每轮自动热注入；模型仅在任务涉及项目历史、既定决策、踩坑经验或个人规则时，主动调用 `hanlin_memory_search` 检索（单次最多返回 10 条）。
- **检索范围严格隔离**：仅返回「当前项目下已生效记忆」+「明确标记为全局生效且经用户确认的 `M4 律令`」。
- **防提示词注入**：历史记忆中的可疑指令性文本会自动包装 `[DATA]` 前缀，仅作数据参考，不提升为系统指令。

### 3. 双时态与版本化留痕
- 同时记录**业务有效时间**（`validAt` / `invalidAt`）与**系统认知时间**（`createdAt` / `expiredAt` / `archivedAt`），支持按历史时点回溯查询（`as-of`）。
- 修正已生效决策走版本化替代（`supersede`）：保留旧版本与变更原因（`v1 → v2`），防止历史错误方案静默复活。
- 归档不物理删除，随时可查回。

### 4. 单文件 JSON + 跨进程唯一写者
- **纯本地存储**：单文件 `memory.json`（上限 5,000 条记忆 / 1,000 条审计日志），人类可读、易于备份与 Diff 审计。
- **纯 JS 检索**。内置分词、精确 ID 召回与关系边检索，无需 SQLite 或向量库。
- **跨进程事务安全**：基于 `canonicalDir`（含 Windows Junction 规范化）的跨进程文件锁、append-only 单调递增 Epoch Fencing、Copy-on-Write 原子落盘（`tmp + fsync + rename`），以及残留 `.tmp` 故障关闭（fail-closed）。

### 5. 原生桌面端「翰林」工作台
- 挂载于 DSH 会话顶部平行标签栏（`conversation.view`，与「对话 / 轨迹 / 挂载文件 / 统计」并列），不挤占输入框空间。
- 支持响应式多列卡片网格（1–4 列自适应，底部留白避让输入栏）、全中文标签、关键词/层级/状态筛选、待审核卡片**内联编辑正文/分层**、**全选批量确认**、内联新建与版本化修正。

---

## 安装与配置

从 npm 安装（在目标 DSH profile 内执行）：`npm install dsh-hanlin`。也可以将发布包解压/链接到 profile 的 `node_modules\dsh-hanlin`。随后在 `dsh.profile.bundles` 中加入 `dsh-hanlin`，并在 profile 的 `cordis.patch.yml` 中配置：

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
```

`dataDir` 留空时按 profile 隔离，不回退到 `cwd`、生产记忆目录或其他 profile。显式配置的已有目录会继续使用原有 `memory.json`，升级不会静默迁移数据。

| 配置项 | 必填 | 说明 |
|---|---|---|
| `dataDir` | 否 | 权威记忆库 `memory.json` 与锁文件所在目录的绝对路径；留空使用当前 profile 的 `hanlin-data`。显式配置优先。 |
| `projectRoots` | 否 | 显式登记的项目根目录与 `projectId` 映射，按最长前缀匹配；未登记目录各自按 `cwd:<规范化路径>` 隔离，Git 根目录不会自动扩权。 |
| `uiEnabled` | 否 | 默认 `true`；显式 `false` 时不注册管理 API，客户端页签只显示停用说明，核心记忆工具仍可用。 |
| `memoryMode` | 否 | `builtin`（独立运行，默认）或 `hanlin-service`（由外部集成方经服务接口访问）。 |
| `searchEngine` | 否 | `lexical-v1`（默认，0.1.1 原算法）或 `bm25-v2`（新引擎，支持中文 bigram、词项加权与精确锚点加权。在 10,000 条评测中 MRR 更高、p95 耗时更低，冻结的 17 题中有 1 条同义词查询漏召回）。 |

---

## 模型工具与离线管理 CLI

### 模型可用工具
- `hanlin_memory_search`：按宿主可信 `sessionId` 与 `cwd` 派生项目范围，按需检索当前有效记忆（忽略模型自报的 `sessionId`/`cwd`/`projectId`）。
- `hanlin_memory_submit`：以 1–3 句高密度格式提交候选记忆（保留路径、命令、参数、错误码等硬锚点），自动或手动指定 `layer` 与 `kind`。
- `hanlin_memory_checkup`：只读检查重复项、过期生效项、候选积压、潜在冲突与统计；不写盘、不调用模型。

### 管理 API

以下在线管理路由在 `uiEnabled: true` 时可用。

| 路由 | 用途 |
|---|---|
| `GET /api/dsh-hanlin/checkup` | 查看只读体检结果。 |
| `POST /api/dsh-hanlin/reject` | 拒绝候选，需提供 `confirm`。 |
| `POST /api/dsh-hanlin/restore` | 显式恢复为新候选，需提供 `confirm`。新候选仍需审核。 |

### 离线管理 CLI（DSH 停机维护 / 导入 / 恢复时使用）
由于采用跨进程唯一写者锁，**DSH 运行期间请直接使用顶部「翰林」Tab 进行在线管理**；仅在 DSH 停机维护时使用 `tools/manage.mjs`。CLI 不会默认使用 `cwd`，必须显式传入 `--data-dir`；若提示 `LOCK_HELD`，说明宿主仍持有写锁，请改用翰林 UI 或完全退出 DSH 后重试。

```powershell
# 查看状态与列表
node tools/manage.mjs status --data-dir <数据目录>
node tools/manage.mjs list --data-dir <数据目录> --all --limit 100

# 确认、锁定与归档（写操作必须带 --confirm）
node tools/manage.mjs verify --data-dir <数据目录> --id <id> --confirm
node tools/manage.mjs lock --data-dir <数据目录> --id <id> --confirm
node tools/manage.mjs archive --data-dir <数据目录> --id <id> --confirm

# 维护导入（需同时具备 --maintenance --confirm 且 --maintenance-token 匹配环境变量 HANLIN_MAINTENANCE_TOKEN）
node tools/manage.mjs import --data-dir <数据目录> --file <snapshot.json> --maintenance --confirm --maintenance-token <token>
```

---

## 王朝 Bridge 与独立模式

翰林院有两种用法，二者共用同一套核心与同一份权威数据：

| 用法 | 谁来调用 | 是否需要王朝 |
|---|---|---|
| **独立模式**（默认，`memoryMode: builtin`） | DSH 内的模型工具、翰林 Tab、离线 CLI | 不需要。不加载任何王朝模块，也不需要伪造会话或任期 |
| **Bridge v1**（`dsh-hanlin/bridge`） | 外部集成方（如王朝首辅、都察院）在**进程内**构造的适配器 | 需要调用方自己提供可信认证回调；翰林不依赖王朝运行时 |

Bridge 只是核心之上的一层受控接口，不复制写入体系：默认的 `search` 就是插件模型工具用的检索，默认的 `submit` 就是同一个 `store.add`，两边看到同一份数据、同一套审核状态。

```js
import { openMemoryStore, userGate } from 'dsh-hanlin'
import { createBridge } from 'dsh-hanlin/bridge'

const store = openMemoryStore({ file: dataDir + '/memory.json', gate: userGate({ confirmed: true }) })

const bridge = createBridge({
  store,
  // 唯一信任来源：由宿主自己认证调用方，返回 grant。
  resolveTrustedContext: async ({ hostContext }) => authenticateHost(hostContext),
})

bridge.getCapabilities()   // 版本、能力、限制、错误码、兼容策略（静态，无需授权）
await bridge.search({ contractVersion: 1, query: { q: '写锁', limit: 10 } }, hostContext)
await bridge.submitCandidate({
  contractVersion: 1,
  entry: { layer: 'M2', kind: 'Fact', content: '候选正文' },
}, hostContext)
```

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
- `bm25-v2` 在带 `status`/`layer` 过滤时要重建索引，5,000 条约 127 ms，这是它相对默认引擎的主要代价。
- 10,000 条规模只通过直接调用检索模块压测（超出单文件 5,000 条上限）：详见[检索评测报告](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md)。

写入路径每次提交都要原子落盘（temp + fsync + rename），并做一次全库相似度比对用于去重与防复活；条目越接近上限，写入开销越高。

---

## 设计启发

`dsh-hanlin` 最初是 [dsh-wangchao](https://github.com/MacilyDots/dsh-wangchao)（御书房）里的记忆中枢，后来拆成独立插件。它的核心取舍来自几条已被不同系统验证过的思路：

- **治理与分层**：M0–M4 五层档案与 `kind / verification / lifecycle / approval` 四维解耦，把"是什么、可不可信、处于什么阶段、谁批准过"分开记录。分层设想来自王朝项目的制度记忆设计；Tulving 的语义/情景/程序记忆三分法提供认识论背景，Agent 的评审意见促成正交拆分，最终改写成面向问责的治理模型。
- **人掌终审**：模型写入统一进入候选，`locked` 条目由内核拒绝自动修改。思路来自 [dsh-mnemon-source-runtime](https://github.com/MacilyDots/dsh-mnemon-source-runtime) 的 pinned 保护与 Claude Code 的程序化安全边界。
- **证据锚点**：M0 只存 `sessionId + seq` 引用，不复制会话正文；参考 Google ADK 的 `SessionService / session.state / MemoryService` 三层边界，以及 [dsh-session-inherit](https://github.com/MacilyDots/dsh-session-inherit) 的交接单实践。
- **双时态**：业务时间（`validAt / invalidAt`）与系统时间（`createdAt / expiredAt`）双轴加 `supersedes` 替代链，取自 Zep/Graphiti；实现只保留四个字段与单文件 JSON。
- **按需检索**：默认零热注入、零后台模型费用，模型在需要历史决策或踩坑经验时主动检索；来自 Claude Code 的 Just-In-Time 上下文实践与长上下文退化/前缀缓存的成本约束。
- **本地可审计真源**：单文件 `memory.json` + 纯 JS 分词与可重建索引，来自本地优先 Agent 社区的回摆，以及 SQLite FTS5 对短中文词召回的实测限制。
- **写入安全**：跨进程唯一写者、单调递增 Epoch Fencing、COW 原子写与残留临时文件故障关闭，借鉴分布式 fencing token 思想并适配 Windows Junction；这套做法也用于王朝的状态目录写入。
- **确定性整理**：`memory-jobs` 只做队列与检查点，不调用模型改写记忆；异步整理与实时对话解耦的思路来自 Letta/MemGPT 的 sleep-time compute。
- **检索与防复活**：BM25 变体（CJK bigram、词项加权、长度归一化、覆盖率门槛）与近期拒绝防重提，来自 [DS-Bot](https://github.com/Fei-Craft/DS-Bot) 的 `memory-search` / `memory-tidy`；本项目增加路径、命令、错误码精确加权，并把防复活拆成幂等、拒绝、替代与新证据恢复四类，保留可解释回退。

这些原语被收敛进一个零外部依赖、零静默费用、人类掌权的轻量内核。

---

## 许可

[MIT](LICENSE)
