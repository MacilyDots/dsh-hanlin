# Changelog

## 0.2.0-rc.1

### 新增

- 导出 `dsh-hanlin/bridge`，提供王朝 Bridge v1 契约入口。
- 新增 `hanlin_memory_checkup` 只读体检工具，提供重复项、过期生效项、候选积压、潜在冲突与统计信息，全程只读且无模型调用。
- `uiEnabled: true` 时注册 `GET /api/dsh-hanlin/checkup`、`POST /api/dsh-hanlin/reject` 和 `POST /api/dsh-hanlin/restore`。两个 `POST` 路由均需 `confirm`。

### 变更

- 新增可选检索引擎 `bm25-v2`。10,000 条合成记忆下，两种引擎的 Recall@5 都为 0.964。BM25 的 MRR 为 0.893，复用索引的 p95 为 10.32 ms，含建索引的 p95 为 292.58 ms。原题集的 23 道有答案题中，BM25 漏召回 1 题，因此插件保持 `lexical-v1` 为默认引擎。[检索评测报告](eval/reports/retrieval-ab.md)
- 模型重复提交与已生效条目完全相同的内容时，幂等返回既有条目，不再创建候选。

### 安全

- 模型重提近期被人工拒绝的内容时返回 `RECENTLY_REJECTED`，重提已替代或已证伪的内容时返回 `REVIVAL_BLOCKED`。只有用户显式 `restore` 才能重新生成候选，新候选仍需审核。
- `verify` 禁止直接复活已归档或已替代条目。

### 兼容

- `searchEngine: bm25-v2` 启用新引擎。`lexical-v1` 保留 0.1.1 的检索排序。
- 依赖和后台模型调用仍为零。

## 0.1.1

- 默认数据目录按 profile 隔离：`profileContext.dir/hanlin-data（无该服务时使用 DSH_PROFILE_DIR）`；显式 `dataDir` 优先，不回退 `cwd`。
- 首次创建、权限不足、路径冲突给出明确诊断。
- `uiEnabled` 现在同时控制管理 API 与页面状态；关闭时不注册管理路由，核心记忆工具仍可用。
- CLI 必须显式传 `--data-dir`，不再默认 `cwd`；`LOCK_HELD` 输出 UI / 退出 DSH 的友好提示。
- 补充英文 README、语言资源与图标。
- 回归覆盖 profile 隔离、显式目录持久化、UI 开关、CLI 无 cwd 回退与锁冲突。

## 0.1.0

- 五层记忆档案：M0 底档、M1 随记、M2 实录、M3 决议、M4 律令。
- 四类内容性质：事实、决策、主张、假设；M4 固定为规则。
- AI 只提候选，用户确认后才生效；锁定、版本化替代、归档留痕。
- 双时态检索、按需检索、零后台模型调用。
- 单文件 JSON 存储、跨进程文件锁、COW 原子写。
- DSH 顶部平行「翰林」工作台：候选编辑、批量确认、响应式卡片网格。
- MIT License。
