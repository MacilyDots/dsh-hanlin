# dsh-hanlin · Hanlin memory

English | [中文](https://github.com/MacilyDots/dsh-hanlin/blob/main/README.md)

![Hanlin workbench](https://raw.githubusercontent.com/MacilyDots/dsh-hanlin/main/assets/hanlin-showcase-main.png)

An independent, human-governed memory plugin for **DeepSeek Harness (DSH)**. AI writes candidates; the user approves; retrieval is on demand; nothing runs in the background.

## What's new in 0.2.0

- **Bridge v1 for external hosts.** Integrators import `dsh-hanlin/bridge` to talk to the same memory core. See the [bridge contract](https://github.com/MacilyDots/dsh-hanlin/blob/main/HANLIN-BRIDGE-CONTRACT-v1.md).
- **Retrieval engine switch.** `lexical-v1` (the 0.1.1 algorithm) stays the default; set `searchEngine: bm25-v2` to enable the new engine, which adds Chinese bigrams, term weighting, document-length normalization, and exact-match boosts for paths, commands, error codes, and identifiers. Authority state only nudges ordering, capped at 1.10×.
- **Read-only checkup, deduplication, and revival guards.** `hanlin_memory_checkup` reports duplicate groups, entries whose business validity ended, candidate backlog, potential conflicts, and counts — read-only, no model calls. Resubmitting content identical to an active entry now returns the existing entry instead of creating a duplicate candidate. Resubmitting recently rejected content returns `RECENTLY_REJECTED`; resubmitting superseded or refuted content returns `REVIVAL_BLOCKED`. Only an explicit user `restore` can create a new candidate, and that candidate still needs review. `verify` no longer revives archived or superseded rows.

On the frozen 17-question set, `lexical-v1` scores R@5 1.000 / MRR 0.924 and `bm25-v2` scores R@5 0.957 / MRR 0.935. On synthetic corpora of 100, 1,000, and 10,000 entries both reach R@5 0.964; at 10,000 entries `bm25-v2` reaches MRR 0.893 (versus 0.857), p95 warm latency 10.3 ms (versus 20.5 ms), and 82 false positives (versus 100). Dependencies and background model calls remain zero. See the [retrieval report](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md).

## When to use it (and when not to)

**Good fit:**

- Long-running codebases, research projects, or technical specs where project facts (M2), architecture decisions (M3), and hard rules (M4) must persist accurately across sessions.
- Workflows sensitive to API costs and Prompt KV Cache hit rates that need zero background LLM calls and on-demand retrieval.
- Users who want every long-term memory entry to be auditable, human-approved, versioned (`v1 → v2`), and queryable as of past timestamps.
- Personal setups that prefer a single local JSON file without running vector databases or background daemons.

**Not a fit:**

- Set-and-forget workflows expecting fully silent auto-capture and per-turn automatic memory injection.
- Large-scale unstructured semantic search or real-time multi-user collaborative knowledge bases.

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
- Optional management tab in DSH: candidate editing, batch confirmation, reject, restore proposal, lock, archive, revision.

## Tools and management API

Model-facing tools:

| Tool | Purpose |
|---|---|
| `hanlin_memory_search` | On-demand retrieval scoped by the host's trusted session and working directory. |
| `hanlin_memory_submit` | Submit one candidate (1–3 dense sentences with hard anchors). |
| `hanlin_memory_checkup` | Read-only health report: duplicates, expired validity, candidate backlog, conflicts, counts. |

When `uiEnabled: true`, the plugin also registers these routes:

| Route | Purpose |
|---|---|
| `GET /api/dsh-hanlin/checkup` | Read-only checkup report. |
| `POST /api/dsh-hanlin/reject` | Reject a candidate; requires `confirm`. |
| `POST /api/dsh-hanlin/restore` | Propose a restore as a new candidate; requires `confirm`. The new candidate still needs review. |

## Bridge v1 for external hosts

Hanlin has two modes that share one core and one authoritative dataset:

| Mode | Caller | Needs a Wangchao runtime |
|---|---|---|
| **Standalone** (default, `memoryMode: builtin`) | DSH model tools, the Hanlin tab, the offline CLI | No |
| **Bridge v1** (`dsh-hanlin/bridge`) | An external host (for example a chief-of-staff or censorate plugin) constructing an in-process adapter | No, but the caller must supply its own trusted authentication callback |

The bridge is a controlled interface over the core, not a second write path: the default `search` is the same retrieval the model tools use, and the default `submit` is the same `store.add`.

```js
import { openMemoryStore, userGate } from 'dsh-hanlin'
import { createBridge } from 'dsh-hanlin/bridge'

const store = openMemoryStore({ file: dataDir + '/memory.json', gate: userGate({ confirmed: true }) })

const bridge = createBridge({
  store,
  // The only source of trust: the host authenticates the caller and returns a grant.
  resolveTrustedContext: async ({ hostContext }) => authenticateHost(hostContext),
})

bridge.getCapabilities()   // version, capabilities, limits, error codes, compatibility (static, no grant needed)
await bridge.search({ contractVersion: 1, query: { q: 'writer lock', limit: 10 } }, hostContext)
await bridge.submitCandidate({
  contractVersion: 1,
  entry: { layer: 'M2', kind: 'Fact', content: 'candidate body' },
}, hostContext)
```

Permission rules apply to every caller:

- The grant must declare `allowedCapabilities` explicitly; nothing is granted by default, and being in the same process is not authentication.
- Submissions always go `modelGate → candidate`. The bridge exposes no `verify`, `setLock`, `supersede`, `archive`, or `restore`, and there is no `autoVerify` or `skipReview` switch.
- Term, session, and writer epochs come from the grant and are re-checked before and after each write; a term rollover or revocation is refused.
- Only contract version 1 is supported; unknown versions return `VERSION_MISMATCH` rather than degrading silently.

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
        searchEngine: lexical-v1   # or bm25-v2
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

## Performance

Measured locally with the `eval/` scripts (Node v24.19.0, win32 x64, synthetic corpora, zero model calls). These are measurements on one machine with one corpus, **not a guarantee for every environment**.

`node eval/run-store-perf.mjs`, real `openMemoryStore` path (5,000 entries is the `MAX_ENTRIES` cap):

| Entries | Engine | First query ms | Warm p50 ms | Warm p95 ms | Filtered query ms |
|---:|---|---:|---:|---:|---:|
| 100 | `lexical-v1` | 9.9 | 0.16 | 0.48 | 0.7 |
| 1,000 | `lexical-v1` | 41.6 | 1.58 | 2.68 | 0.8 |
| 5,000 | `lexical-v1` | 140.1 | 5.51 | 7.84 | 3.5 |
| 100 | `bm25-v2` | 7.1 | 0.43 | 1.00 | 7.3 |
| 1,000 | `bm25-v2` | 48.4 | 1.56 | 7.62 | 40.8 |
| 5,000 | `bm25-v2` | 128.6 | 6.77 | 11.40 | 126.8 |

The first query includes building the corpus index; warm queries reuse it. `bm25-v2` rebuilds that index for filtered queries (about 127 ms at 5,000 entries), which is its main cost against the default engine. The 10,000-entry scale is measured by calling the retrieval module directly, beyond the 5,000-entry per-file cap; see the [retrieval report](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md).

Every write is an atomic durable commit (temp + fsync + rename) plus one whole-store similarity pass used for deduplication and revival blocking, so writes get more expensive as the store approaches its cap.

## Design influences

`dsh-hanlin` started as the memory core inside [dsh-wangchao](https://github.com/MacilyDots/dsh-wangchao) (the "Imperial Study") and was later split into a standalone plugin. Its core decisions come from ideas that have been proven in other systems:

- **Governance and layering**: five layers (M0–M4) with four orthogonal dimensions (`kind / verification / lifecycle / approval`) that record what an entry is, whether it is trustworthy, what stage it is in, and who approved it. The layering originated in the Dynasty project's institutional-memory design; Tulving's episodic/semantic/procedural distinction provided the epistemological background, and an Agent review prompted the orthogonal split. The result is a governance model built around accountability.
- **Human final approval**: every model write becomes a candidate, and `locked` entries are rejected by the kernel before any automatic change. The idea comes from the pinned-entry protection in [dsh-mnemon-source-runtime](https://github.com/MacilyDots/dsh-mnemon-source-runtime) and Claude Code's programmatic safety boundaries.
- **Evidence anchors**: M0 stores only `sessionId + seq` references rather than copying conversation bodies, following the `SessionService / session.state / MemoryService` separation in Google ADK and the handoff practice in [dsh-session-inherit](https://github.com/MacilyDots/dsh-session-inherit).
- **Bitemporality**: business time (`validAt / invalidAt`) and system time (`createdAt / expiredAt`) with a `supersedes` chain, taken from Zep/Graphiti. The implementation keeps four fields in a single JSON file and no graph database.
- **On-demand retrieval**: no hot injection by default and no background model cost; the model calls the retrieval tool when it needs past decisions or known pitfalls. The idea comes from Claude Code's just-in-time context practice and from cost constraints around long-context degradation and prefix caching.
- **Locally auditable source of truth**: a single `memory.json` plus pure-JS tokenization and a rebuildable index, reflecting the local-first shift away from opaque vector stores and the observed weakness of SQLite FTS5 trigram matching for short Chinese terms.
- **Write safety**: a single cross-process writer, monotonically increasing epoch fencing, copy-on-write atomic commits, and fail-closed behaviour on leftover temporary files, adapted from distributed fencing-token practice and handling for Windows junctions. The same approach is used for the Dynasty project's state directory writes.
- **Deterministic housekeeping**: `memory-jobs` only maintains a queue and checkpoints; it never calls a model to rewrite memory. Decoupling asynchronous housekeeping from live conversation follows the sleep-time compute idea in Letta/MemGPT.
- **Retrieval and anti-revival**: the BM25 variant (CJK bigrams, term weighting, document-length normalization, coverage thresholds) and the recent-rejection guard come from [DS-Bot](https://github.com/Fei-Craft/DS-Bot)'s `memory-search` / `memory-tidy`. This project adds exact boosts for paths, commands and error codes, and splits revival blocking into idempotence, rejection, supersession and new-evidence recovery, with an explainable fallback.

These primitives are converged into a lightweight core with no external dependencies, no silent model cost, and final authority held by the human.

## License

[MIT](LICENSE)
