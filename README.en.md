# dsh-hanlin · Hanlin

English | [中文](https://github.com/MacilyDots/dsh-hanlin/blob/main/README.md)

![Hanlin workbench](https://raw.githubusercontent.com/MacilyDots/dsh-hanlin/main/assets/hanlin-showcase-main.png)

*The showcase image is a redacted demo interface rendered from real CSS, not a runtime screenshot.*

Hanlin is a local memory plugin for **DeepSeek Harness (DSH)**. A handoff carries your objective, constraints, and next step into a new session. You can look up background as needed. The model can draft memories for your review.

---

## Current status

- **Latest release is v0.5.0.** Builds on `v0.4.3` with **short-transaction file locking**, an **on-demand standalone review console**, an **isolated external proposal inbox**, versioned project memos with local read-only MCP ([PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6)), active-memory submit receipts ([PR #8](https://github.com/MacilyDots/dsh-hanlin/pull/8)), denser cards ([PR #9](https://github.com/MacilyDots/dsh-hanlin/pull/9)), and an optional external scan-service bridge. See [What's new in v0.5.0](#whats-new-in-v050) and [CHANGELOG.md](CHANGELOG.md#050).
- **Dependency boundary.** The backend core remains pure Node.js ESM with **zero third-party npm runtime dependencies**. The standalone review console bundles offline vendored React 18.2.0 / ReactDOM 18.2.0 production UMD files (MIT; see `assets/standalone/THIRD-PARTY-NOTICES.md`) so it works with zero build step and zero CDN access.
- **Long-term design.** Memories stay local in M0–M4 layers with business validity and system time. Retrieval is on demand, with no background billable model calls. AMC and VPE are opt-in, and authoritative changes stay human-reviewed.

---

## Why Hanlin?

Long-running AI-assisted development and research hits four recurring problems with memory plugins:

1. **The AI overwrites important rules on its own.** Automatic memory channels tend to treat a model's passing guess as a long-term fact, sometimes replacing constraints the user already locked.
2. **Hot memory crammed in every turn burns tokens and destroys the cache.** Regardless of whether the current exchange needs background, a large block of memory is pushed into the system prompt every turn — wasting context budget and breaking Prompt KV Cache prefix hits.
3. **Silent background model calls.** Idle review, per-turn extraction, or background compaction quietly generate ongoing model cost.
4. **Heavy infrastructure.** A personal workflow does not need a separate vector database, an embedding service, or a complicated cloud sync backend.

**Hanlin (`dsh-hanlin`)** ships a pure-ESM backend core with zero third-party runtime dependencies: retrieval on demand, zero background model calls. It also provides an optional **automatic memory cycle (AMC)**, **procedural experience learning (VPE)**, and an **on-demand standalone review console**, all controlled explicitly by the user.

---

## What's new in v0.5.0

- **Short-transaction locking & concurrent reads/writes**: `memory-store.mjs` now defaults to per-write short locking (`lockMode: 'short'`) with composite fingerprint reloading (`memory.json` mtime/size + `.epoch` size), allowing DSH and the standalone review console to share one `memory.json` safely without holding a persistent writer lock. `lockMode: 'exclusive'` remains available for maintenance and legacy single-writer workflows.
- **On-demand standalone review console (review memories without running DSH)**:
  - Launch with `node --no-warnings=ExperimentalWarning tools/hanlin-ui.mjs --data-dir "<absolute-path>"` (or `tools/start-hanlin-ui.cmd` on Windows).
  - Binds loopback `127.0.0.1` on an ephemeral port, exchanges a single-use startup token for an `HttpOnly; SameSite=Strict` cookie, enforces strict `Host`/`Origin` and CSP checks, and exits cleanly ~25s after the window closes via SSE heartbeat/grace (zero resident daemon processes).
- **External proposal inbox**: optional isolated proposal queue (`proposalQueueDir`) ingests external-agent proposals through a non-blocking short lock into `candidate / Pending` entries only — never auto-approved or auto-promoted.
- **Versioned memos, read-only MCP & denser cards**: officially ships [PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6) (versioned memos and `hanlin_current`/`hanlin_evidence` read-only MCP), [PR #8](https://github.com/MacilyDots/dsh-hanlin/pull/8) (active-memory prompt and faithful submit receipts), [PR #9](https://github.com/MacilyDots/dsh-hanlin/pull/9) (two-line card clamping), plus structured JSON summary previews.
- **Optional external scan-service bridge**: two-step free preview followed by explicit user confirmation for background candidate extraction. This depends on an optional, separately maintained local scan service; when unconfigured, it degrades gracefully without affecting any core memory or standalone review features.
- **Security boundary**: `AMC-HOST-P0-01` remains OPEN (AMC is off by default; revocation only stops new injections and cannot retract history already sent to model providers).

## What's new in v0.4.3

- AMC now excludes consistently system-expired records from both stable memory and task recall. Eligible records still appear in both sections as before. [PR #5](https://github.com/MacilyDots/dsh-hanlin/pull/5)
- `tests/amc-lifecycle.test.mjs` covers expired, valid, business-invalid, archived, and superseded cases.

## What's new in v0.4.2

- Revocation also covers read endpoints. This release fixes plain revisions, handoffs, and route status codes and removes 23 pieces of unused code.
- Revocation remains available through the admin API only. `AMC-HOST-P0-01` remains OPEN.

## What's new in v0.4.1

### Fail-closed revocation
- If `revoked-sessions.json` is unreadable, corrupt, structurally invalid, or uses an unsupported version, Hanlin enters the `failed` maintenance state and **stops memory delivery for every session**. On first run, a missing file remains a valid empty revocation set.
- Ordinary `/revoke` requests are rejected in the `failed` state with HTTP `409`; they do not write the file or change state.
- `/revoke-recover` is available only in the maintenance state and requires explicit `confirm` plus a complete revocation list. It returns HTTP `409` outside maintenance. Clearing the list also requires an explicit data-loss acknowledgement.
- Revocation is currently available through the admin API only; a client UI entry point is pending.

### Boundary
- `AMC-HOST-P0-01` (OPEN): the host may still replay old history and old memories in compaction summaries. Historical replay remains unresolved.

## What's new in v0.4.0

### 1. Explicit handoff (cross-session continuation)
- Users export five task items (objective, constraints, done, next, known failures) from an old session and load them into a new one, carried together with source references.
- Sources are re-validated both on load and on every assembly against current authorization, project and revision; missing, invalidated, superseded, unapproved, cross-project, switched-project or unresolvable-project items stop being carried, and the plugin never falls back to the project recorded at load time.

### 2. Physical purge and revision drawer
- `POST /api/dsh-hanlin/purge` deletes only unlocked `invalid`/`archived` entries through the maintenance channel with an atomic replace and an audit trail; `flowOnly` clears only `amc-event` flow rows; it works with VPE disabled.
- The revision drawer can change layer and kind; plain revisions keep the original `scope` and layer, and demoting a global M4 rule to a non-M4 layer is rejected by both UI and backend.
- Purge/delete use in-app two-step confirmation with an explicit Cancel, and switching filters clears the pending state.

### 3. Boundary
- `AMC-HOST-P0-01` (OPEN): replayed old-session history and compaction-summary residue remain unsolved; the new-session continuation guarantee only covers assemblies under current authorization.

## What's new in v0.3.0

### 1. Automatic memory cycle (AMC, off by default)
- **Cache-safe incremental snapshot injection.** Registers dynamic context through the official `ctx.systemPrompt.context`. A `<system-reminder>` snapshot is appended only when the hit set, permissions, or revisions change — the stable prefix of the system prompt is never rewritten, so KV Cache hit rate is preserved.
- **Exact first-turn capture with anti-pollution.** Listens to `agent/inbox/claimed` / `agent/inbox/inserted` / `agent/inbox/discarded` to capture the real user question *before* the system prompt is assembled, stripping host-injected blocks (`<system-reminder>`, runtime context, `time-context`, skill catalog). Short chit-chat is blocked from triggering recall unless it carries a high-distinctiveness identifier.
- **Tiered token budgets and conflict control.** Default snapshot budget: P0 stable memory `512` / P1 task recall `1,000` / total `1,512` / per-session cumulative `4,096` tokens. A single oversized entry is skipped rather than starving the rest. Same-layer, same-kind, same-project, same-title conflicting facts inject only the newest one, flagged `[conflict unresolved ×N]`.
- **Credential leak filtering.** Both automatic injection and retrieval skip high-confidence credential/private-key text, including full-width `：` / `＝` spellings.
- **Optional deterministic event capture and candidate induction (off by default).** With `amc.capture` enabled, tool and turn events are recorded as `amc-event-v1`. With `amc.induction` enabled, candidates (`M1 / Draft / Unverified`) are produced only for **cross-session repeated success patterns** or **merged explicit failure events**. `hanlin_*` self-referential operations, empty tool names, and unknown outcomes are ignored; nothing is ever auto-promoted.

### 2. Verification-gated procedural experience (VPE, off by default)
- **Separate storage, one-way weak reference.** Experience lives in its own `experience.json`, bound to a `memory.json` entry through `entryId + revision + contentHash`. `memory.json` keeps zero extension fields and stays fully bidirectional-compatible with `v0.2.0`; there is no cross-file strong transaction.
- **Strict trial state machine with objective receipts.** Tracks `retrieved → trial_applied → outcome_recorded → verified | invalid` plus three receipt grades: `G3-O` (objective), `G3-M` (human-confirmed), `G3-A` (agent self-report). Automatic injection requires a trial record in `state='verified'`, and strictly separates "retrieved" ≠ "adopted" ≠ "task succeeded".
- **Consistency snapshots and recovery.** Supports `hanlin-snapshot-manifest-v1` hash verification together with pre-write backup recovery, distinguishing write-lock exclusion from content-integrity checks.

### 3. Online governance and performance
- **Restart-free emergency switch and read-only diagnostics.** New `POST /api/dsh-hanlin/pause` and `/resume` immediately stop/resume automatic capture and injection without affecting review or correction. New `GET /api/dsh-hanlin/amc-status` and `/vpe-status`; `/list?q=<mem-id>` looks up an exact ID and returns `rev`.
- **Batch review and task-state entry.** New `POST /api/dsh-hanlin/batch` confirms/rejects/archives pending candidates in bulk. `/entry` and `hanlin_memory_submit` accept `asTask: true` to write an `M1` task milestone that can continue across sessions (user confirmation still required).
- **O(1) status endpoint.** `/status` no longer runs a whole-library O(n²) conflict scan; on-demand checkups go through `/checkup`, which scans by group with a cap to avoid OOM on large libraries.
- **Offline CLI extension.** `tools/manage.mjs` gains `help`, `reject`, `restore`, `checkup`, and `vpe` subcommands.

---

## Carried over from v0.2.0

- **Dynasty Bridge v1.** External integrators can attach through the controlled `dsh-hanlin/bridge` interface. See the [bridge contract](https://github.com/MacilyDots/dsh-hanlin/blob/main/HANLIN-BRIDGE-CONTRACT-v1.md).
- **Dual retrieval engines.** `lexical-v1` remains the zero-regression default; set `searchEngine: bm25-v2` for Chinese bigrams, term weighting, document-length normalization, and exact-anchor boosts for identifiers/paths/error codes. See the [retrieval evaluation report](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md).
- **Read-only checkup and anti-revival.** `hanlin_memory_checkup` inspects duplicates, expiry, backlog, and conflicts without writing. Anti-revival distinguishes idempotent writes, recent rejections (`RECENTLY_REJECTED`), superseded/refuted blocks (`REVIVAL_BLOCKED`), and explicit restore.

---

## Where it fits

### Good fit
- Long-running code bases, research projects, or technical designs that need project facts (M2), architectural resolutions (M3), and hard constraints (M4) carried across sessions.
- Teams or individuals who want to switch freely between **zero automatic injection by default** and an **optional cache-safe automatic memory cycle (AMC)**, while keeping zero background billable model calls.
- Anyone who wants every item entering long-term memory or the experience store to be auditable, human-gated, versionable (`v1 → v2`), and bitemporally queryable.
- Personal workflows that prefer a single local JSON file over a vector database or a background service.

### Poor fit
- Scenarios requiring physical erasure of memory already injected into conversation history, or retraction from the model provider side (see "Security boundaries and known limitations").
- Knowledge bases needing massive unstructured semantic search or real-time multi-user collaboration.

---

## Core design: five layers × four natures

Hanlin keeps **layer (purpose)** and **kind (nature)** strictly separate to avoid semantic overlap:

| Layer | Name | Purpose |
|---|---|---|
| **M0** | Source | References and anchors to raw evidence (by convention, session transcripts are not copied) |
| **M1** | Notes | Short-term session memos, confirmed project task progress |
| **M2** | Record | Project facts, technical root causes, environment constraints |
| **M3** | Resolution | Architectural rulings, option selection, change conclusions |
| **M4** | Statute | Long-term personal policy and institutional constraints (may be global) |

| Kind | Nature |
|---|---|
| **Fact** | An observed objective situation or root cause |
| **Decision** | A trade-off made and settled |
| **Claim** | A statement pending verification, or process narration |
| **Hypothesis** | An inference or conjecture still to be tested |

> **Note**: `M4 Statute` is always a Rule. The UI shows only "M4 Statute" and does not repeat the kind label.

---

## Core capabilities

![Pending review and batch confirmation](https://raw.githubusercontent.com/MacilyDots/dsh-hanlin/main/assets/hanlin-showcase-review.png)

### 1. Separated authority: the AI drafts, the human decides
- Records created by `hanlin_memory_submit` or by automatic induction are always **`candidate`** until the user confirms them; only then do they enter retrieval and automatic injection.
- A purely local deterministic rule, `suggestClassification`, suggests layer (M1–M4) and kind on import, creation, or submission with **zero extra model calls**.
- A memory becomes **`active`** only after confirmation through the user's trusted context (`verify`).
- **`locked`** entries are protected by a kernel-level gate: the AI can never modify, overwrite, archive, or unlock them.

### 2. Retrieval isolation and prompt-injection defense
- **Strict scope isolation.** Only "active memories in the current project" plus "user-confirmed global `M4 Statute` entries" are returned.
- **Prompt-injection defense.** Instruction-like text found in stored memory is wrapped with a `[DATA]` prefix and never promoted to a system instruction.

### 3. Bitemporal history and versioned traceability
- Records both **business validity time** (`validAt` / `invalidAt`) and **system cognition time** (`createdAt` / `expiredAt` / `archivedAt`), enabling point-in-time (`as-of`) queries.
- Correcting an active decision goes through versioned `supersede`: the previous version and the change reason are retained (`v1 → v2`), so a superseded wrong plan cannot silently revive. Archiving never physically deletes.

### 4. Single JSON file with a cross-process single writer
- **Purely local storage.** `memory.json` (capped at 5,000 memories / 1,000 audit records) and an optional separate `experience.json` — human-readable, easy to back up and diff.
- **Cross-process transactional safety.** A cross-process file lock keyed on `canonicalDir` (with Windows Junction normalization), append-only monotonic Epoch Fencing, copy-on-write atomic persistence (`tmp + fsync + rename`), and fail-closed handling of leftover `.tmp` files.

### 5. Native "Hanlin" workbench in the desktop app
- Mounted as a parallel tab in the DSH session top bar (`conversation.view`, alongside Conversation / Trace / Mounted files / Stats), so it does not crowd the input area.
- Responsive multi-column card grid, filters by keyword/ID/layer/status, inline editing of pending cards, select-all with batch confirm/reject/archive, inline creation, versioned correction, and a runtime emergency pause.

---

## Install and conservative defaults

v0.4.3 requires Node.js 22 or later and DSH `0.2.2-rc.5` or later. Run `npm install dsh-hanlin` from the target profile directory to install `0.4.3`. You can also download `dsh-hanlin-0.4.3.tgz` from [GitHub Release v0.4.3](https://github.com/MacilyDots/dsh-hanlin/releases/tag/v0.4.3) and run `npm install ./dsh-hanlin-0.4.3.tgz`.

v0.4.4 was formally released, and the later v0.5.0 release includes its features and subsequent updates. A release does not automatically upgrade an existing DSH installation.

After installing, add `dsh-hanlin` to `dsh.profile.bundles` and configure it in the profile's `cordis.patch.yml`.

### Default state on a fresh install (conservative policy)

| Capability | Default | Notes |
|---|---|---|
| Core memory management (storage / retrieval / UI / CLI) | **ON** | Usable out of the box |
| AMC automatic injection (`amc.enabled`) | **OFF** | Must be enabled explicitly |
| AMC automatic event capture (`amc.capture.enabled`) | **OFF** | Must be enabled explicitly |
| AMC automatic candidate induction (`amc.induction.enabled`) | **OFF** | Must be enabled explicitly |
| VPE procedural experience (`vpe.enabled`) | **OFF** | Must be enabled explicitly |
| Debug diagnostics (`amc.debug`) | **OFF** | Enabled explicitly only when debugging |
| Independent background billable model calls | **OFF** | Core, AMC, and VPE all make zero background model calls |

> Upgrading preserves existing configuration; user-set parameters are never forcibly reset.

```yaml
- insert:
    - id: dsh-hanlin
      name: dsh-hanlin
      config:
        dataDir: ''   # empty = the current profile's profileContext.dir/hanlin-data (falls back to DSH_PROFILE_DIR)
        projectRoots: []
        uiEnabled: true
        memoryMode: builtin
        searchEngine: lexical-v1
        amc:
          enabled: false
          capture:
            enabled: false
          induction:
            enabled: false
          debug: false
        vpe:
          enabled: false
```

When `dataDir` is empty, storage is isolated per profile; it never falls back to `cwd`, a production memory directory, or another profile. An explicitly configured existing directory keeps using its existing `memory.json`; upgrades never silently migrate data.

| Option | Required | Description |
|---|---|---|
| `dataDir` | No | Absolute path to the directory holding the authoritative `memory.json` and lock files. Empty uses the current profile's `hanlin-data`. Explicit configuration wins. |
| `projectRoots` | No | Explicit project root → `projectId` mapping, matched by longest prefix. Unregistered directories are isolated as `cwd:<normalized path>`; a Git root never silently widens scope. |
| `uiEnabled` | No | Default `true`. Explicit `false` skips the admin API; the client tab shows a disabled notice while core memory tools remain available. |
| `memoryMode` | No | `builtin` (standalone, default) or `hanlin-service` (accessed by an external integrator through the service interface). |
| `searchEngine` | No | `lexical-v1` (default, zero-regression original algorithm) or `bm25-v2` (Chinese bigrams, term weighting, exact-anchor boosts). |
| `amc` | No | Automatic memory cycle. Sub-options `enabled` / `capture.enabled` / `induction.enabled` / `debug` all default to `false`. |
| `vpe` | No | Procedural experience. `enabled` defaults to `false`; when enabled, a separate `experience.json` is read and written in the same data directory. |

---

## Security boundaries and known limitations

1. **Revocation stops new injection for the affected session.** Hanlin marks the old snapshot invalid. The host may still resend existing history and compaction summaries, and data already sent to the provider cannot be retracted (`providerRetraction: NOT_POSSIBLE`). For strict revocation, start a clean session or pause the affected session.
2. **`/compact` request-body evidence.** The independent review item `HANLIN-AMC-COMPACT-01` triggered `/compact` through the real host command path in two isolated DSH `0.2.2-rc.5` setups; summaries and replies came from a local loopback mock. In the formal r3 continuation requests, AMC on preserved 4/4 anchors, including two restored by AMC. AMC off preserved 2/4. The result covers anchor recovery in the request body only. The separate real-model AMC R3 was cancelled. Real-model continuation quality and end-to-end production behavior remain unverified.
3. **Task continuation across models or providers.** Empirical validation is still outstanding.
4. **Known implementation limits.** Derived memories hold no upstream source pointer, so correcting a source leaves derived entries unchanged. The file lock has no cross-machine heartbeat or TTL. A stale lock from another hostname needs manual confirmation before cleanup.
5. **VPE is off by default.** Isolated testing observed per-call host approvals. Experience promotion still lacks a trusted independent validator receipt, and the related PR #4 changes remain unmerged and unreleased. [PR #4](https://github.com/MacilyDots/dsh-hanlin/pull/4)
6. **Credentials and high-sensitivity data.** Do not write real secrets, passwords, or personal high-sensitivity credentials into the memory store or into non-redacted directories.

---

## Model tools and offline admin CLI

### Tools available to the model
- `hanlin_memory_search` — derives project scope from the host's trusted `sessionId` and `cwd`, retrieves currently active memory on demand (ignores a model-supplied `sessionId` / `cwd` / `projectId`).
- `hanlin_memory_submit` — submits a candidate memory in a 1–3 sentence high-density format (keeping paths, commands, parameters, and error codes as hard anchors); accepts `layer`, `kind`, and `asTask`.
- `hanlin_memory_checkup` — read-only inspection of duplicates, expired-but-active entries, candidate backlog, potential conflicts, and statistics; writes nothing and calls no model.

### Admin API (available when `uiEnabled: true`)

| Route | Purpose |
|---|---|
| `GET /api/dsh-hanlin/status` / `checkup` / `amc-status` / `vpe-status` | Read-only view of library status, checkup results, and AMC/VPE runtime state. |
| `GET /api/dsh-hanlin/list` | List and filter (supports `q=<mem-id>` exact lookup). |
| `POST /api/dsh-hanlin/entry` / `verify` / `verify-batch` / `batch` | Confirm, batch process (`verify`/`reject`/`archive`), and explicitly create entries. |
| `POST /api/dsh-hanlin/reject` / `restore` / `archive` / `supersede` / `lock` | Reject, restore, archive, supersede, and lock entries (writes require `confirm`). |
| `POST /api/dsh-hanlin/revoke` | Revoke memory delivery for a session; returns `409` in maintenance state. |
| `POST /api/dsh-hanlin/revoke-recover` | Available only in maintenance state and requires `confirm` plus a complete list; returns `409` outside maintenance. |
| `POST /api/dsh-hanlin/pause` / `resume` | Emergency pause/resume of automatic capture and injection (requires `confirm`). |

### Offline admin CLI (during DSH downtime, import, or recovery)

Use the Hanlin tab while DSH is running. The offline CLI requires an absolute `--data-dir` except for `help`. If it reports `LOCK_HELD`, use the tab or close DSH before retrying.

```bash
# Help, status, and listing
node tools/manage.mjs help
node tools/manage.mjs status   --data-dir <dir>
node tools/manage.mjs list     --data-dir <dir> --all --limit 100

# Confirm, reject, restore, lock, archive, and read-only checkup (writes require --confirm)
node tools/manage.mjs verify   --data-dir <dir> --id <mem-id> --confirm
node tools/manage.mjs reject   --data-dir <dir> --id <mem-id> --confirm --reason "why"
node tools/manage.mjs restore  --data-dir <dir> --id <mem-id> --confirm
node tools/manage.mjs lock     --data-dir <dir> --id <mem-id> --confirm
node tools/manage.mjs archive  --data-dir <dir> --id <mem-id> --confirm
node tools/manage.mjs checkup  --data-dir <dir>

# Maintenance import (requires --maintenance --confirm and a matching HANLIN_MAINTENANCE_TOKEN)
node tools/manage.mjs import --data-dir <dir> --file backup.json --maintenance --confirm --maintenance-token <token>
```

---

## Versioned project memos and local read-only MCP

These features are available starting with v0.4.4; they were absent from the v0.4.3 release. [PR #6](https://github.com/MacilyDots/dsh-hanlin/pull/6)

The “Import memo” action accepts Markdown with a source ID and version. Importing a new version creates a review candidate. A user can confirm that candidate as the replacement for the current version of the same source from the Hanlin tab. Each version retains source metadata and the SHA-256 of its original text. Historical versions remain addressable by their exact version; reads never redirect silently to the latest text.

Originals live under `imported-memos/` inside the configured Hanlin data directory. DSH routes `/import-memo`, `/supersede`, `/list`, and `/expand` and the client tab share `core/import-memo.mjs`, `core/readonly-core.mjs`, and the same memory store. Replacement requires explicit user confirmation.

The source includes `mcp/stdio.mjs`, a local read-only MCP server with two tools: `hanlin_current` and `hanlin_evidence`. It exposes no write, review, automatic writeback, or permission-escalation tools. The project ID and store directory are supplied only in the server configuration; MCP requests cannot select a project or arbitrary file. Every tool call rereads the committed `memory.json`, so a running MCP process can observe versions later committed by DSH.

Configure this stdio server in your Antigravity workspace. Point the script path to a local checkout of `main`, and set the data directory and project ID for that workspace. Check the server name and bound project before calling either tool.

```json
{
  "mcpServers": {
    "hanlin-readonly": {
      "command": "node",
      "args": ["X:\\path\\to\\dsh-hanlin\\mcp\\stdio.mjs"],
      "env": {
        "HANLIN_DATA_DIR": "X:\\path\\to\\dsh-profile\\hanlin-data",
        "HANLIN_PROJECT_ID": "project-alpha"
      }
    }
  }
}
```

Use `hanlin_current` for the current version and version states; use `hanlin_evidence` with an exact source ID and version to read the original. The MCP process has the launching user’s local read access to its configured data directory; connect it only to a Hanlin store intended for this workspace. The stdio connection does not authenticate a DSH user session.

In an explicitly configured local pilot, Codex, Antigravity, and Dot each read confirmed project notes from the same isolated store. The pilot covered read access only.

## Dynasty Bridge and standalone mode

Hanlin can be used in two modes. Both use the same core and authoritative data:

| Mode | Caller | Requires Dynasty? |
|---|---|---|
| **Standalone** (default, `memoryMode: builtin`) | Model tools inside DSH, the Hanlin tab, and offline CLI | No. No Dynasty module, fabricated session, or term is needed. |
| **Bridge v1** (`dsh-hanlin/bridge`) | An in-process adapter created by an external integrator (such as the Dynasty Chief or Censorate) | The caller supplies its own trusted authentication callback; Hanlin does not depend on the Dynasty runtime. |

Permission boundaries apply to every caller:

- A grant must explicitly declare `allowedCapabilities`; missing capabilities are denied, even for callers in the same process.
- Submissions always follow `modelGate → candidate`. Bridge does not expose `verify`, `setLock`, `supersede`, `archive`, or `restore`, and has no `autoVerify` or `skipReview` switch.
- The host grant controls term, session, and writer gates; authorization is checked both before and after writing. A term change or revocation denies the operation.
- Only contract v1 is supported. Unknown versions return `VERSION_MISMATCH`; there is no implicit downgrade.

See the [Bridge contract](https://github.com/MacilyDots/dsh-hanlin/blob/main/HANLIN-BRIDGE-CONTRACT-v1.md).

---

## Performance and scale

The following measurements come from local `eval/` scripts (Node v24.19.0, win32 x64, synthetic corpus, zero model calls). They are measurements on a specific machine and corpus, not guarantees across environments.

`node eval/run-store-perf.mjs` (real `openMemoryStore` path; 5,000 entries is the `MAX_ENTRIES` hard limit):

| Memories | Engine | First query ms | Hot query p50 ms | Hot query p95 ms | Filtered query ms |
|---:|---|---:|---:|---:|---:|
| 100 | `lexical-v1` | 9.9 | 0.16 | 0.48 | 0.7 |
| 1,000 | `lexical-v1` | 41.6 | 1.58 | 2.68 | 0.8 |
| 5,000 | `lexical-v1` | 140.1 | 5.51 | 7.84 | 3.5 |
| 100 | `bm25-v2` | 7.1 | 0.43 | 1.00 | 7.3 |
| 1,000 | `bm25-v2` | 48.4 | 1.56 | 7.62 | 40.8 |
| 5,000 | `bm25-v2` | 128.6 | 6.77 | 11.40 | 126.8 |

- First queries include corpus-index construction; hot queries reuse the cache.
- The 10,000-entry scale was load-tested by calling the retrieval module directly, above the single-file 5,000-entry limit. See the [retrieval evaluation report](https://github.com/MacilyDots/dsh-hanlin/blob/main/eval/reports/retrieval-ab.md).

---

## Design inspirations

Bitemporal modeling, append-only audit trails, and explicit human gates are long-standing ideas from database and knowledge-management practice. Hanlin adapts them to a single-file, locally-owned store that fits a personal DSH workflow.

---

## License

[MIT](LICENSE)
