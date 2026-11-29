# dsh-hanlin v0.1.1

面向 DeepSeek Harness（DSH）的独立、人审权威记忆插件。

## 本版变化

- 首次启动不再强制手写 `dataDir`：留空时按 profile 使用 `profileContext.dir/hanlin-data（无该服务时使用 DSH_PROFILE_DIR）`，不回退 `cwd` 或生产目录。
- 显式 `dataDir` 优先；已有 `memory.json` 原样使用，升级不静默迁移。
- `uiEnabled` 与真实行为一致：关闭时不注册管理 API，页面显示停用说明；核心记忆工具照常工作。
- CLI 必须显式传 `--data-dir`；`LOCK_HELD` 给出“使用翰林 UI 或完全退出 DSH”的提示。
- 补充英文 README、`locale/en.json` 与图标。

## 兼容性

- 0.1.0 的 `memory.json` 结构未变；显式目录直接沿用。
- 零外部依赖、零后台模型调用、单文件持久化与双时态设计不变。
- 未引入 aliases、自动注入或向量检索。

## 安装

见 README；`uiEnabled` 默认 `true`，`dataDir` 可留空。
