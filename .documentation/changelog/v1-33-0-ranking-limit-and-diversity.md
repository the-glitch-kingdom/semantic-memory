---
title: v1.33.0 - ranking limit and diversity
tier: reference
domains:
  - changelog
audience:
  - developers
  - admin
tags:
  - v1.33.0
  - ranking
  - limit
  - diversity
status: active
last_updated: '2026-12-04'
version: 1.33.0
purpose: What the ranking-limit-and-diversity plan changed for issues #107, #111 and #108 (limit-independent ranking to 30, opt-in near-duplicate collapse, opt-in corpus_stats exclusion, eval without usage boost); ships in 1.33.0.
load_priority: 5
estimated_read_time: 3 minutes
backlinks: []
sources:
  - src/core/bm25.ts
  - src/core/diversity.ts
  - src/core/path-class.ts
  - src/core/usage-boost.ts
---

# v1.33.0 - ranking limit and diversity

Issues #107, #111, #108. Ships as 1.33.0 with the docs-tree-hygiene and vault-docs-federation plans. Fact: [candidate pool sized by limit](../knowledge-base/facts/a-candidate-pool-sized-by-limit-makes-ranking-depend-on-limit.md), [path_class and corpus statistics](../knowledge-base/facts/path-class-does-not-protect-corpus-statistics.md).

## What changed

- **#107, measurement drift.** A `--read-only` server counts only correlated selections (a read that followed a search returning that note) in its usage boost. Eval servers run with telemetry and usage boost off (`SEMANTIC_MEMORY_NO_TELEMETRY=1` for the `--via mcp` server) and the report prints a `usage boost: off` line. See the [usage feedback guide](../operational/usage-feedback-guide.md).
- **#107, limit-independent ranking.** `search(q, k)` is the first k of `search(q, 30)` for `search_hybrid`, `search_semantic` and CLI `search`. A fixed 24-candidate head plus an appended tail from a fixed 90-candidate pool (`appendTail`).
- **#111, opt-in diversity.** `ranking.diversity: {enabled, threshold: 0.8}` folds near-duplicate results into `also_in`.
- **#108, opt-in `corpus_stats: false`** on a `path_class` rule.

## Measurements

Default settings: a fresh no-`--cache` comparison against 1.32.0 on all 16 train and held-out sets, cli and mcp, has identical counts (hybrid @1 188/282, @3 242, semantic @1 166/282, dominance 60), and `BAND=1 gate-release.sh 1.32.0` passes with every row identical. Diversity (0.8) fixes the crowding fixture (canonical in the top 3 for 6 of 6) but is not gate-clean: one held-out multi-facet question lost at @3, real train sem@3 -1 and dominance 11 to 13, so it is off by default. `corpus_stats: false` restores the top 3 non-table docs for 12 of 12 unrelated queries on the table fixture. Details: the [tuning guide](../operational/retrieval-tuning-guide.md).
