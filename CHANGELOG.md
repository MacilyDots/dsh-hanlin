# Changelog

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
