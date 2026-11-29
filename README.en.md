# dsh-hanlin · Hanlin memory

English | [中文](README.md)

![Hanlin workbench](https://raw.githubusercontent.com/MacilyDots/dsh-hanlin/main/assets/hanlin-showcase-main.png)

An independent, human-governed memory plugin for **DeepSeek Harness (DSH)**. AI writes candidates; the user approves; retrieval is on demand; nothing runs in the background.

## Layers and types

| Layer | Name | Purpose |
|---|---|---|
| M0 | Source | evidence references and anchors, not conversation bodies |
| M1 | Notes | session notes and current-task progress |
| M2 | Record | project facts, root causes, environment constraints |
| M3 | Resolution | architecture decisions and change conclusions |
| M4 | Statute | long-lived rules; may be global after user approval |

Content types are `Fact`, `Decision`, `Claim`, and `Hypothesis`. M4 is always `Rule` and the UI shows only `M4 Statute`, without a duplicate type badge.

## What it does

- Every model submission is a `candidate`; only a trusted user confirmation makes it `active`.
- Locked entries cannot be overwritten, archived, or unlocked by the model.
- On-demand `hanlin_memory_search`; no per-turn hot-memory injection and no background LLM calls.
- Bitemporal records (`validAt` / `invalidAt`, `createdAt` / `expiredAt` / `archivedAt`) and versioned `supersede`.
- One human-readable `memory.json`, a cross-process writer lock, COW atomic writes, and epoch fencing.
- Optional management tab in DSH: candidate editing, batch confirmation, lock, archive.

## Install

```powershell
npm install dsh-hanlin
```

Add `dsh-hanlin` to `dsh.profile.bundles`, then configure the profile:

```yaml
- insert:
    - id: dsh-hanlin
      name: dsh-hanlin
      config:
        dataDir: ''   # empty = <profile>/hanlin-data
        projectRoots: []
        uiEnabled: true
        memoryMode: builtin
```

`dataDir` is optional. When empty, the plugin uses profileContext.dir/hanlin-data (fallback: DSH_PROFILE_DIR); it never falls back to `cwd`, a production memory directory, or another profile. An explicit existing directory keeps its `memory.json`; upgrades do not migrate data silently.

`uiEnabled: false` removes the management API and shows a disabled notice in the tab. Core tools keep working.

## CLI

Use the **Hanlin** tab while DSH is running. The offline CLI requires an explicit `--data-dir` and does not fall back to `cwd`:

```powershell
node tools/manage.mjs status --data-dir <data-dir>
node tools/manage.mjs list --data-dir <data-dir> --all --limit 100
node tools/manage.mjs verify --data-dir <data-dir> --id <id> --confirm
```

If the CLI reports `LOCK_HELD`, DSH still owns the writer lock. Use the Hanlin tab, or quit DSH completely and retry.

## License

[MIT](LICENSE)
