# Hanlin retrieval baseline

- Dataset: 30 questions, 23 answerable, top-5
- Core: ../_v010/core/index.mjs
- Recall@5: 0.391
- False-positive entries: 20
- Required-retrieval rate (fixed policy): 86.7%
- Model calls / tokens / cost: 0 / 0 / $0 (deterministic baseline)

> Model tool-call rate is not measured here. The rate above is the fixed should_search policy, used only to keep the baseline reproducible.

## Per-question

| ID | Category | Recall | False positives | Got |
|---|---|---:|---:|---|
| q01 | direct | 1.00 | 0 | 1 |
| q02 | direct | 0.00 | 1 | 1 |
| q03 | direct | 1.00 | 0 | 1 |
| q04 | direct | 1.00 | 0 | 1 |
| q05 | direct | 1.00 | 0 | 1 |
| q06 | direct | 0.00 | 3 | 3 |
| q07 | synonym | 1.00 | 1 | 2 |
| q08 | synonym | 0.00 | 0 | 0 |
| q09 | synonym | 1.00 | 0 | 1 |
| q10 | synonym | 0.00 | 3 | 3 |
| q11 | synonym | 1.00 | 0 | 1 |
| q12 | rule | 0.00 | 1 | 1 |
| q13 | rule | 1.00 | 0 | 1 |
| q14 | rule | 0.00 | 0 | 0 |
| q15 | rule | 0.00 | 0 | 0 |
| q16 | rule | 0.00 | 0 | 0 |
| q17 | history | 0.00 | 1 | 1 |
| q18 | history | 0.00 | 0 | 0 |
| q19 | history | 0.00 | 0 | 0 |
| q20 | history | 0.00 | 1 | 1 |
| q21 | history | 0.00 | 1 | 1 |
| q22 | expired | n/a | 3 | 3 |
| q23 | expired | n/a | 2 | 2 |
| q24 | expired | n/a | 1 | 1 |
| q25 | conflict | 0.00 | 1 | 1 |
| q26 | conflict | 1.00 | 1 | 2 |
| q27 | unrelated | n/a | 0 | 0 |
| q28 | unrelated | n/a | 0 | 0 |
| q29 | unrelated | n/a | 0 | 0 |
| q30 | unrelated | n/a | 0 | 0 |
