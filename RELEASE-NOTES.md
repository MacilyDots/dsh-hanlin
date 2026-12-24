# dsh-hanlin v0.5.0

本版是 `v0.4.3` 之后的首个正式大版本更新，重点解决「记忆治理强绑定 DSH 长写锁」问题，带来**短事务锁并发读写**、**脱离 DSH 亦可打开的独立按需审阅工作台**、**外部 Agent 提案收件箱**，并正式合入项目备忘版本回读、只读 MCP、折叠卡片与可选外接扫描桥接。

完整变更清单见 [CHANGELOG.md](CHANGELOG.md#050)。

## 核心更新

- **短事务锁与并发一致性**：默认采用按次短锁与组合指纹自动重载，DSH 与独立审阅台可同时打开并安全读写同一份 `memory.json`，不再常驻占用 `memory.json.lock`。
- **独立按需审阅工作台**：运行 `tools/start-hanlin-ui.cmd --data-dir <绝对路径>`（或 `node tools/hanlin-ui.mjs`）即可在本地 `127.0.0.1` 随机端口启动原版审阅面板，一次性 Token 换 `HttpOnly; SameSite=Strict` Cookie，关闭窗口约 25 秒后自动退出、0 后台残留进程。
- **外部提案收件箱**：可配置隔离提案目录，由 DSH 与独立审阅台并发无冲突吸收外部 Agent 提案进入「待审核」队列，绝不自动晋升。
- **合入 0.4.4 候选及后续改进**：版本化项目备忘与只读 MCP（`hanlin_current`、`hanlin_evidence`）、主动提炼回执、两行折叠卡片、结构化摘要展示与可选外接扫描服务桥接。

## 安全边界与声明

- **`AMC-HOST-P0-01`（OPEN）**：AMC 默认关闭；撤权只停止新增注入；宿主仍可能在后续请求中重发历史内容与压缩摘要中的旧记忆；本地撤权不删除历史，也不能收回已发送给模型服务商的数据。
- **可选外接扫描能力**：界面中的「扫描 Agent 对话」依赖尚未单独公开发布的本地外部扫描服务（`extractSync`）；未配置时自动降级显示不可用，不影响全部核心记忆管理与独立审阅台功能。
- **依赖说明**：后端保持 **0 第三方 npm 运行时依赖**；独立审阅台前端离线内置 React 18.2.0 / ReactDOM 18.2.0 production UMD（MIT，许可见 `assets/standalone/THIRD-PARTY-NOTICES.md`）。

## 兼容性

- Bridge Contract v1 保持兼容。
- `memory.json`（version 1）与 `experience.json` 结构未变，0.4.x 数据可直接读取与回退。

---

# dsh-hanlin v0.4.4

- 项目备忘支持版本化导入、人工确认替代和按确切版本回读原文。项目绑定的 MCP 仅提供两个按 ID 的只读工具。
- 任务收尾可建议提交记忆，回执区分待审、重复与失败；待审候选不会自行生效。
- 记忆列表显示两行预览，保留全文、来源、版本与审批信息。

详情见 [CHANGELOG.md](CHANGELOG.md#044)。发布不会自动升级现有 DSH 安装。

---

# dsh-hanlin v0.4.3

本版只包含已合入的 AMC 修复（PR #5）：AMC 注入排除系统时间上已到期的记录，稳定段与召回段都不再带入；有效记录仍照常注入。新增 `tests/amc-lifecycle.test.mjs` 覆盖到期/有效/业务失效/归档/替代边界。

完整清单见 [CHANGELOG.md](CHANGELOG.md#043)。

## 安全边界

- **`AMC-HOST-P0-01`（OPEN）**：撤权只停止新注入；宿主仍可能重发历史内容与压缩摘要中的旧记忆；本地撤权不删除历史，也不能收回已发送给模型服务商的数据。

## 兼容性

- Bridge Contract v1 未变。
- `memory.json` 与 `experience.json` 结构未变。
- 版本元数据从 0.4.2 提升到 0.4.3；运行时状态与包版本一致。

---

# dsh-hanlin v0.4.2

本版是一次仓库清理：修复十项审计缺陷，删除 23 条经证实的死代码。最重要的变化是**撤权现在也覆盖读接口**——会话被撤权后，`list/search/checkup/detail/asOf/getRuleSnapshot` 不再返回其记忆。同时修正了「接口报成功但写入不可见」「交接单装载成功但不注入」「普通修订把 M3 决策降级为 M2 事实」三条路径。撤权入口仍为 API-only，客户端 UI 入口待交付。

完整的 v0.4.2 变更清单见 [CHANGELOG.md](CHANGELOG.md#042)。

## 安全边界

- **`AMC-HOST-P0-01`（OPEN）**：宿主仍可能重发历史内容和压缩摘要中的旧记忆；历史重发问题尚未解决。已发送给模型服务商的数据无法本地撤回。

## 兼容性

- Bridge Contract v1 未变。
- `memory.json` 与 `experience.json` 结构未变，0.4.0 的数据可直接读取。
- **撤权行为收紧**：维护态下的写入路径与恢复入口均受限，属安全语义变化。依赖 `revoke()` 在任意状态都成功的调用方需按新错误码处理（`REVOCATION_STORE_MAINTENANCE_REQUIRED` / `REVOCATION_STORE_NOT_IN_MAINTENANCE`）。

---

# dsh-hanlin 历史发行说明

## v0.4.0

面向 DeepSeek Harness（DSH）的独立、人审权威记忆插件。v0.4.0 正式版。

### 本版变化

- **显式交接单（新增）**：用户在旧会话显式导出、在新会话显式装载，五项任务信息（目标/约束/已完成/下一步/已知失败）连同来源引用一起承接。
  - 装载时与**每次装配时**都按当前授权、当前项目与来源修订重新校验；来源缺失、失效、被替代、未批准、跨项目、项目切换或项目无法确认时，该项停止进入新装配。
  - 原文保留在交接单中，后续模型可按需重读；来源不可追溯的字段不自动承接。
- **物理清理 `/purge`（新增）**：只删除未锁定的 `invalid`/`archived` 条目，走维护通道原子替换并保留审计；`flowOnly` 只清 `amc-event` 自动流水账。维护校验器恒创建，VPE 关闭时仍可用。
- **修订抽屉（新增）**：可调整层级与类别；普通修订沿用原 `scope` 与原层级，全局 M4 改为非 M4 时前后端一致拒绝并提示。
- **运维**：清理/删除使用组件内二次确认（不使用原生弹窗）；确认态提供明确「取消」入口，切换筛选时自动清空待确认状态；新增进程级外连守卫脚本供隔离实验使用。

### 兼容性

- Bridge Contract v1 未变。
- `memory.json` 结构未变，0.3.0 的数据可直接读取。

## v0.1.x

面向 DeepSeek Harness（DSH）的独立、人审权威记忆插件。

### 本版变化

- 首次启动不再强制手写 `dataDir`：留空时按 profile 使用 `profileContext.dir/hanlin-data（无该服务时使用 DSH_PROFILE_DIR）`，不回退 `cwd` 或生产目录。
- 显式 `dataDir` 优先；已有 `memory.json` 原样使用，升级不静默迁移。
- `uiEnabled` 与真实行为一致：关闭时不注册管理 API，页面显示停用说明；核心记忆工具照常工作。
- CLI 必须显式传 `--data-dir`；`LOCK_HELD` 给出“使用翰林 UI 或完全退出 DSH”的提示。
- 补充英文 README、`locale/en.json` 与图标。

### 兼容性

- 0.1.0 的 `memory.json` 结构未变；显式目录直接沿用。
- 零外部依赖、零后台模型调用、单文件持久化与双时态设计不变。
- 未引入 aliases、自动注入或向量检索。

### 安装

见 README；`uiEnabled` 默认 `true`，`dataDir` 可留空。
