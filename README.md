# dsh-hanlin · 翰林院

[English](README.en.md) | 中文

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

- **王朝 Bridge 契约导出**。外部集成方可通过 `dsh-hanlin/bridge` 使用 Bridge v1。[王朝 Bridge 契约](HANLIN-BRIDGE-CONTRACT-v1.md)
- **检索升级与算法切换**。默认沿用 0.1.1 的 `lexical-v1`（零退化），可将 `searchEngine` 设为 `bm25-v2` 启用新引擎。BM25 采用中文 bigram、词项加权和文档长度归一化，并对精确匹配的路径、命令、错误码和标识符加权。状态权重仅用于排序微调，最高为 1.10×。
- **只读体检、去重与防复活**。`hanlin_memory_checkup` 提供重复项、过期生效项、候选积压、潜在冲突和统计信息，全程只读且无模型调用。模型重复提交与已生效条目完全相同的内容时，幂等返回既有条目。重提近期被人工拒绝的内容会返回 `RECENTLY_REJECTED`，重提已替代或已证伪的内容会返回 `REVIVAL_BLOCKED`。只有用户显式调用 `restore` 才能重新生成候选，仍需审核。`verify` 禁止直接复活已归档或已替代条目。

冻结的 17 题评测中，`lexical-v1` 的 R@5 为 1.000、MRR 为 0.924；`bm25-v2` 的 R@5 为 0.957、MRR 为 0.935。合成语料的 100、1,000、10,000 条规模下，两者 R@5 均为 0.964；10,000 条时 `bm25-v2` 的 MRR 为 0.893（`lexical-v1` 为 0.857），热查询 p95 为 10.3 ms（`lexical-v1` 为 20.5 ms），误召回 82 条（`lexical-v1` 为 100 条）。依赖和后台模型调用仍为零。[检索评测报告](eval/reports/retrieval-ab.md)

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

## 明确非目标（设计取舍）

为保持个人可长期维护的轻量边界，本项目**明确不做**：
- 每轮全量热记忆自动注入；
- 后台静默调模型自动摘要、压缩或重写权威记忆；
- 向量数据库、embedding 模型或多种外部存储后端适配；
- 通用文档管理系统、独立任务调度器或 Skill 自动演进系统。

---

## 许可

[MIT](LICENSE)
