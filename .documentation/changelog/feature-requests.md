---
title: Feature request ledger
tier: reference
domains:
  - changelog
audience:
  - developers
tags:
  - requests
  - ledger
  - kpi
status: active
last_updated: '2026-12-23'
purpose: One row per request item (not per issue) with who asked, its status,
  the PR and the measured effect on ranking, tokens per tool, RSS and hook
  precision or recall, so we can see whether a feature made the agent more
  useful.
load_priority: 5
estimated_read_time: 4 minutes
backlinks: []
sources:
  - CHANGELOG.md
  - test/retrieval-eval/baseline.json
  - scripts/multi-session.mjs
  - test/e2e/shared-acceptance.test.ts
version: 1.0.0
word_count: 639
last_validated: '2026-12-11'
---

# Feature request ledger

A history of what we build and whether it helped. One row per request item. Add a row when an item is accepted; fill the effect when it ships; never delete a row (a declined item stays, with the reason). KPIs: ranking (top-3 paths, floors in `test/retrieval-eval/baseline.json`), tokens per tool (estimator ceil(chars/4), eval `tokens` section), RSS (`eval --via mcp`, `scripts/multi-session.mjs`), hook precision and recall (labelled prompt sets). PR numbers are filled in when the PR exists. Per-release detail: the `v1-*` docs in this folder. With vs without semantic-memory, release by release (success, cost, time, tokens, gate, hook and field rows): [usefulness-history.md](usefulness-history.md).

## #118 memory footprint and shared server (asked by TheGlitchKing, from running several sessions)

| Item | Status | PR | Measured effect |
|---|---|---|---|
| Vectors held three times | shipped 1.35.0 | n/a | one binary `embeddings.bin`, not kept in memory after save; ranking identical to 1.34.0 |
| Settled RSS and start-up peak | shipped 1.35.0 (settled), 1.36.0 (peak) | n/a | 1.35.0: settled 1,145 MB against 1,600 MB; 1.36.0: start-up peak over settled 1.17 against 1.32 (code-graph `git log` streamed) |
| Plugin dependency size (CUDA, every platform) | shipped 1.35.0; offline tarball 1.36.0 | n/a | plugin dependencies 939 MB to 436 MB; offline tarball 637 MB (all cached models) to 247 MB |
| Lazy model load, lighter `hnsw-meta.json` | shipped 1.35.0, 1.36.0 | n/a | `hnsw-meta.json` 2.2 MB against 19.8 MB; cold reindex peak 1.94 GB against 2.44 GB |
| Fix 4: one shared server, per-project indexes | shipped 1.36.0 | #122 | RSS for 1 / 2 / 3 sessions 700 / 816 / 922 MB against 877 / 1,718 / 2,643 MB (k8s, 25k chunks); ranking identical (0 of 186 top-3 changes, federation 0 of 41); tokens identical on every tool |
| Fix 4 acceptance: per-project index, cd-proof, opt-in source "not opened", kill and heal, version change | shipped 1.36.0 | #122 | `test/e2e/shared-acceptance.test.ts`, all pass; real Claude Code 2.1.346 four runs pass |

## #119 eval: graph, resources and tokens (asked by TheGlitchKing; the token KPI by the user, 2026-12-11)

| Item | Status | PR | Measured effect |
|---|---|---|---|
| Measure the knowledge graph in `--baseline`/`--check` | shipped 1.35.0 | n/a | per-note links, `graph_path`, `graph_statistics` in the report |
| Resource use in `--baseline`/`--check` | shipped 1.35.0; process tree and daemon 1.36.0 | #122 | gated at +20% plus an absolute floor |
| Tokens per tool as a KPI | shipped 1.36.0 | #122 | none rose on any tool against 1.35.0 (k8s, `.documentation`, federation) |

## #124 usefulness KPIs (split from #121; the user, 2026-12-11)

| Item | Status | PR | Measured effect |
|---|---|---|---|
| Finish the benchmark baselines, measure 1.36.0, per-release usefulness history | planned (`usefulness-history` in glitch-plugin-benchmark) | n/a | none yet |

## #121 agent feedback from a docs-heavy repo (asked by TheGlitchKing, answering "what would make you use semantic-memory more?")

| Item | Status | PR | Measured effect |
|---|---|---|---|
| 1 Search on failure | #125, 1.37.0 (unreleased): evidence rule (a shared run of the error's words, or a bare exit code and the program); still opt-in | pending | right 18/19 dev, 4/5 held-out (before: 22/293 dev); shows on ~1.5% of failures instead of 41.9%; held-out too small for the 40-shown minimum, so opt-in |
| 2 Facts before an edit (`PreToolUse` Edit/Write) | #126, 1.37.0 (unreleased): opt-in pre-edit hook (`SEMANTIC_MEMORY_EDIT_HOOK=1`) from a `code-refs.json` sidecar | pending | p95 ~44 ms on 1.3k docs; ~125-150 tokens per showing; notes on target 44% dev / 48% held-out; no replay token saving, so opt-in |
| 3 Let grep run, add matches (steering) | shipped 1.36.0 | #122 | a grep is never denied; steered call p50 921 ms, p95 1,196 ms; nothing added on exact patterns (about 27 ms); added tokens per steered grep bounded by 3 one-line hits |
| 4 Filter the per-prompt injection | shipped 1.36.0: classifier opt-in, "Not in the docs" filter on | #122 | held-out (33 useful, 191 non-lookups): classifier loses 15% of lookups, cuts 86% of non-lookups, 10,099 against 33,052 tokens per 100 prompts; the bar (at most 1 in 50 lost) was missed, so the default is unchanged |
| 5 Where-things-stand card at SessionStart | #127, 1.37.0 (unreleased): card on startup, resume and compact, on by default (`SEMANTIC_MEMORY_SESSION_CARD=0`) | pending | ~125 tokens, 0.06 s (0.5-0.75 s with `gh`); answers post-restart calls worth ~1,440 tokens per session (upper bound); restart re-ask rate after a week in #138 |
| 6 Nudge to record what was learned | split to #128, planned 1.38.0 (`fact-lifecycle`) | n/a | none |
| Comment 1 | split: items 1-3 to #129-#131, planned 1.39.0 (`one-place-to-ask`); items 4-6 to #132-#134, planned 1.38.0 (`fact-lifecycle`); item 8 covered by 1.36.0 | n/a | none |
