# dsh-hanlin 发布操作单

本目录是独立发布源，当前**没有远端、没有执行 push、没有执行 npm publish**。
上传 GitHub 与发布 npm 都必须等用户明确下令。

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

## 1. 建私有 GitHub 仓库

```powershell
git init -b main
git add -A
git commit -m "dsh-hanlin v0.1.0"
gh repo create dsh-hanlin --private --source . --remote origin --push `
  --description "Independent, human-governed memory plugin for DeepSeek Harness (DSH): M0-M4 layered archive, bitemporal queries, on-demand retrieval, zero background LLM cost."
```

## 2. 克隆回复核

```powershell
gh repo clone MacilyDots/dsh-hanlin <temp-clone-dir>
cd <temp-clone-dir>
git log --oneline
Get-ChildItem -Force
pwsh -File <path-to-publish-audit.ps1> -RepoPath .
npm pack --dry-run
```

必须满足：文件数、`index.mjs` / `client.js` / `package.json` / `cordis.patch.yml` 哈希一致；审计退出码 0；包清单包含 `LICENSE` 与 `assets/`。

## 3. 转公开

```powershell
gh repo edit MacilyDots/dsh-hanlin --visibility public --accept-visibility-change-consequences
gh repo view MacilyDots/dsh-hanlin --json visibility,url
```

公开后再跑一次审计与克隆复核。

## 4. 发布 npm

GitHub 公开且复核通过后：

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
locale/*.json
README.md
LICENSE
assets/hanlin-showcase-main.png
assets/hanlin-showcase-review.png
```

## 5. 打 tag 与 Release

```powershell
git tag -a v0.1.0 -m "dsh-hanlin v0.1.0"
git push origin v0.1.0
gh release create v0.1.0 --title "dsh-hanlin v0.1.0" --notes-file RELEASE-NOTES.md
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

- `npm` 名称 `dsh-hanlin` 当前未被占用（已查 registry，404）。
- 若 GitHub 仓库名不是 `dsh-hanlin`，同步修改 `package.json` 的 `repository` / `homepage` / `bugs` 和 README 的图片 URL。
- `cordis.patch.yml` 故意使用空 `dataDir`，安装后必须由 profile 覆盖；不要把它改回本机绝对路径。
