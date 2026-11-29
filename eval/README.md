# Retrieval baseline

`questions.json` contains 20 synthetic, non-private memories and 30 natural-language questions:

- direct lexical hits: 6
- synonyms: 5
- rules: 5
- project history: 5
- expired / conflict: 5
- unrelated (should not recall): 4

Run against a v0.1.0 core checkout:

```powershell
node eval/run-baseline.mjs <path-to-v0.1.0-core>
```

The harness is deterministic: it makes **zero model calls** and zero token cost. It reports Recall@5, false-positive entries, and a fixed `should_search` policy rate. The **model active retrieval rate is not measured**; measuring it requires a real model/tool run and is intentionally outside this baseline.

No aliases, automatic injection, embeddings, or vector retrieval are used.
