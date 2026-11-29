# dsh-hanlin v0.1.1 发布操作单

本目录是 `v0.1.1` 候选分支，基于已发布 `v0.1.0`（`b85dbff`）。当前**没有推送、没有发布 npm**；是否发布由所有者决定。

## 0. 发布前检查

在本目录执行：

```powershell
node --check index.mjs
node --check client.js
npm pack --dry-run
npm publish --dry-run --access public
```

再运行用户级 `publish-audit.ps1`：

```powershell
pwsh -File <path-to-publish-audit.ps1> -RepoPath .
```

退出码必须为 `0`；有命中就停，不要推。

## 1. 推送候选分支

现有仓库已经是 `MacilyDots/dsh-hanlin`，不要重新 `gh repo create`：

```powershell
git push -u origin v0.1.1
gh pr create --base main --head v0.1.1 --title "dsh-hanlin v0.1.1" --body-file RELEASE-NOTES.md
```

## 2. 合并后克隆复核

```powershell
gh repo clone MacilyDots/dsh-hanlin <temp-clone-dir>
cd <temp-clone-dir>
git log --oneline
Get-ChildItem -Force
pwsh -File <path-to-publish-audit.ps1> -RepoPath .
npm pack --dry-run
```

必须满足：文件数、`index.mjs` / `client.js` / `package.json` / `cordis.patch.yml` 哈希一致；审计退出码 0；包清单包含 `LICENSE`、`README.en.md`、`icon.svg` 与 `assets/`。

## 3. 仓库可见性

仓库已经是 public；若被临时改为 private，先恢复：

```powershell
gh repo edit MacilyDots/dsh-hanlin --visibility public --accept-visibility-change-consequences
gh repo view MacilyDots/dsh-hanlin --json visibility,url
```

## 4. 发布 npm

GitHub 合并与复核通过后：

```powershell
npm login
npm publish --access public
npm view dsh-hanlin version dist.tarball
```

发布后从 npm 安装一次，确认包内包含：

```text
index.mjs
client.js
cordis.patch.yml
core/*.mjs
tools/*.mjs
locale/zh.json
locale/en.json
README.md
README.en.md
LICENSE
icon.svg
assets/hanlin-showcase-main.png
assets/hanlin-showcase-review.png
```

## 5. 打 tag 与 Release

```powershell
git tag -a v0.1.1 -m "dsh-hanlin v0.1.1"
git push origin v0.1.1
gh release create v0.1.1 --title "dsh-hanlin v0.1.1" --notes-file RELEASE-NOTES.md
```

## GitHub About

中文：

> 面向 DeepSeek Harness (DSH) 的独立可控权威记忆插件：M0–M4 五层档案、双时态检索、AI 提草案、人掌终审权、零后台模型费用。

English：

> An independent, human-governed memory plugin for DeepSeek Harness (DSH): M0–M4 layered archive, bitemporal queries, on-demand retrieval (KV-cache friendly), single-writer file lock, and zero background LLM cost.

Topics：

```text
deepseek-harness dsh-plugin cordis-plugin ai-memory bitemporal local-first knowledge-management
```

## 注意

- 本包版本为 `0.1.1`；不要覆盖已发布的 `0.1.0`。
- `cordis.patch.yml` 的 `dataDir` 故意留空：默认使用 `profileContext.dir/hanlin-data（无该服务时使用 DSH_PROFILE_DIR）`，显式配置优先。
- 现有 profile 若写死 `uiEnabled: false`，升级后 UI 会按设计关闭；需要 UI 时改为 `true` 并重启 DSH。
