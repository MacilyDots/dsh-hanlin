# Changelog

All notable changes to `dsh-hanlin` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] — 2026-12-01

### Added

- **Automatic memory cycle (AMC)**, off by default. Registers dynamic context through `ctx.systemPrompt.context`; the stable system-prompt prefix is never rewritten, so KV Cache hit rate is preserved.
  - Tiered token budgets: P0 stable `512` / P1 recall `1,000` / total `1,512` / per-session cumulative `4,096`. An oversized single entry is skipped instead of starving the rest.
  - Same-title conflict handling: only the newest entry is injected and flagged `[conflict unresolved ×N]`; a conflicting twin is also excluded from the recall section.
  - Credential filtering for both injection and retrieval, including full-width `：` / `＝` spellings.
- **Optional deterministic event capture and candidate induction**, both off by default. Candidates are `M1 / Draft / Unverified` and require human confirmation.
- **VPE (verified procedural experience)**, off by default. Separate `experience.json` bound to `memory.json` via `entryId + revision + contentHash`; `memory.json` keeps zero extension fields and stays fully `v0.2.0`-compatible.
  - Trial state machine `retrieved → trial_applied → outcome_recorded → verified | invalid`.
  - Three receipt grades: `G3-O` (objective), `G3-M` (human-confirmed), `G3-A` (agent self-report).
  - A trial binds to a specific experience version; a superseded version needs its own trial before it can be injected.
- **Restart-free emergency switch**: `POST /api/dsh-hanlin/pause` and `/resume`.
- **Read-only diagnostics**: `GET /api/dsh-hanlin/amc-status` and `/vpe-status`.
- **Batch review**: `POST /api/dsh-hanlin/batch` for bulk confirm/reject/archive.
- **Task-state entries**: `asTask: true` on `/entry` and `hanlin_memory_submit`.
- **Offline CLI**: `help`, `reject`, `restore`, `checkup`, and `vpe` subcommands in `tools/manage.mjs`.

### Changed

- `/status` no longer performs a whole-library O(n²) conflict scan; on-demand checkups use `/checkup`, which scans by group with a cap.
- `/list?q=<mem-id>` performs an exact ID lookup and returns `rev`.

### Fixed

- **First-turn task recall.** The host assembles the system prompt before appending the user message to the session, so `session.deriveMessages()` is empty on a fresh session. The query is now captured from `agent/inbox/claimed` / `inserted` / `spliced` before assembly.
- **Host-injection pollution of the query.** One user message can carry several `<system-reminder>` blocks plus a bare time-context tail; all host injection is now stripped before the text is used as a retrieval query.
- **Listener signature.** Host agent events dispatch `(carrier, name, {...payload, agent})`; the listener previously took a single parameter and read `carrier.message`, so the `claimed` and `inserted` paths never fired.
- **Cancelled messages.** `agent/inbox/discarded` is now handled so a withdrawn message stops being used as the query.
- **Induction replay after restart.** Induction used to replay the entire event file on every start. It now only considers events produced after the current plugin start.
- **Self-referential induction noise.** `hanlin_*` tools are no longer treated as induction sources.
- **Induction candidate quality.** Successful single tool calls no longer produce candidates; only cross-session repeated patterns and merged failure events do. Per-run cap lowered to 8.
- **Checkup conflict over-reporting.** The conflict scan now uses the same same-title-different-content rule as the injector instead of a CJK unigram tokenizer that flagged nearly every pair.
- **Short-query false hits.** A query shorter than 6 characters that carries no 4+ character identifier returns `QUERY_TOO_SHORT` instead of matching unrelated memories.
- **Debug log privacy.** `amc-debug.jsonl` no longer records the user question text; it records length plus a non-reversible hash, suppresses the hash entirely for sensitive-looking queries, and caps the file at 4 MB. Debug logging remains off by default.
- **System prompt variable interpolation.** `hanlin:amc-memory` registers `interpolate: false` so memory text containing `{{...}}` literals is no longer parsed as a prompt variable.

### Security

- Model-supplied `sessionId` / `cwd` / `projectId` are still ignored in favour of host-trusted values.
- A model cannot confirm, lock, or unlock its own memories.

### Known limitations

- Historical context cannot be physically retracted from the model provider (`providerRetraction: NOT_POSSIBLE`).
- End-to-end request-level snapshot recovery after a host-triggered `/compact` is not fully validated on a real installation.
- Cross-model / cross-provider continuity has not been empirically compared.
- Derived memories hold no upstream pointer, so correcting a source does not invalidate derived entries automatically.
- The file lock has no cross-machine heartbeat or TTL.

---

## [0.2.0] — 2026-11-29

### Added

- **Dynasty Bridge v1** (`dsh-hanlin/bridge`) for external integrators.
- **Second retrieval engine** `bm25-v2`: Chinese bigrams, term weighting, document-length normalization, and exact-anchor boosts for paths, commands, error codes, and identifiers. `lexical-v1` remains the default.
- **Read-only checkup** (`hanlin_memory_checkup`) covering duplicates, expired-but-active entries, candidate backlog, and conflicts.
- **Anti-revival** handling: idempotent writes, `RECENTLY_REJECTED`, `REVIVAL_BLOCKED`, and explicit restore.

### Changed

- Authority state only nudges retrieval ordering, capped at 1.10×.

---

## [0.1.1] — 2026-11-20

### Fixed

- Retrieval scoring regressions in the original lexical engine.

---

## [0.1.0] — 2026-11-13

### Added

- Initial release: five layers (M0–M4) × four kinds (Fact / Decision / Claim / Hypothesis).
- Human-only confirmation gate; candidates never auto-promote.
- Bitemporal records with versioned `supersede` and `as-of` queries.
- Single-file JSON storage with a cross-process file lock, Epoch Fencing, and copy-on-write atomic persistence.
- Native "Hanlin" workbench tab in the DSH desktop app.
- Model tools: `hanlin_memory_search`, `hanlin_memory_submit`, `hanlin_memory_checkup`.
- Prompt-injection defense via `[DATA]` prefixing and project-scoped retrieval isolation.
