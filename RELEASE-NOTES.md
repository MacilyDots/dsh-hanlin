# dsh-hanlin v0.4.1

面向 DeepSeek Harness（DSH）的独立、人审权威记忆插件。本版为**撤权安全修复版**，范围限于 API 层：`revoke` / `revoke-recover` 接口存在且受门禁保护，客户端暂无撤权入口。

## 本版变化

### 撤权状态不再 fail-open

- `revoked-sessions.json` 读取失败、JSON 损坏、结构异常或版本不支持时，进入 `failed` 维护态，**全部会话停止记忆交付**。
- 「首次运行、文件尚不存在」仍是合法的空撤权集，不触发维护态。
- 错误码经 `status().revocation` 与 `GET /amc-status` 暴露（`state` / `firstRun` / `revokedCount` / `code` / `effect` / `recovery`）。

### 维护态下普通撤权被拒

- `failed` 下 `revoke()` 返回 `REVOCATION_STORE_MAINTENANCE_REQUIRED`，**不写盘、不改状态、原文件字节不变**。
- 此前会用「本进程已知的局部集合」覆盖读不出来的既有撤权记录，导致原文件里无法恢复的会话被静默放行。

### 恢复入口限定维护态

- `recoverRevocation()` 只在 `failed` 下可用。`ready` 时整份替换清单一旦遗漏既有撤权会话，那些会话会被静默放行，因此直接拒绝（`REVOCATION_STORE_NOT_IN_MAINTENANCE`，路由返回 409）。
- 恢复需显式 `confirm` 与**完整清单**；原文件不可读，不做合并。写盘前备份为 `.corrupt-<ts>`。
- 空清单另需 `acknowledgeDataLoss: true`，防止误操作清零。

### 原子写与锁

- 原子写每次 rename 尝试前重验写者锁，Windows 瞬态重试不再延长「锁校验 → 提交」的窗口；锁丢失时目标文件保持原有完整内容。
- 锁接管成功后立即清理 `.stale.*` 兄弟文件，新流程不再产生残留。
- 撤权写入失败返回 `persisted:false` + `inProcessActive:true` + `warning`，本进程内的拦截不回退。

### 清理与配置

- 删除三个未装配文件：`core/memory-jobs.mjs`、`core/memory-routes.mjs`、`core/mode.mjs`。
- 原子写统一走 `core/atomic-write.mjs`，替换原先分散的 6 处实现。
- `package.json` 补 `engines.dsh: ">=0.2.2-rc.5"`，宿主兼容闸门此前对插件是关闭的。
- AMC 调试开关同时接受 `config.amc.debug` 与 `config.amc.debugQuery`。

## 安全边界（两件事必须分开看）

- **停止新注入：成立。** 撤权后本轮装配的 `system-reminder` 不含 AMC 块，已在隔离宿主中用请求级证据验证，未撤权会话作对照。
- **历史重发与压缩摘要残留：仍未解决（`AMC-HOST-P0-01`，OPEN）。** 宿主仍在后续请求里原样重发历史（同一请求的历史 `system-reminder` 保留此前的 AMC 注入块），压缩摘要也会把此前注入的内容带回。已发送给模型服务商的数据无法本地撤回。本版**不声称**能关闭该项，未来请求能否排除旧内容取决于宿主链路。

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
