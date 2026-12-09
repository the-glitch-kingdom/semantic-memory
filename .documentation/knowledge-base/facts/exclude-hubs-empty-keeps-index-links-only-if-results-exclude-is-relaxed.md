---
title: 'With graph.exclude_hubs set to [], INDEX.md links still do not show in forwardlinks while results.exclude hides INDEX.md'
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-09'
id: exclude-hubs-empty-keeps-index-links-only-if-results-exclude-is-relaxed
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/unit/eval-graph.test.ts
provenance:
  - memory-footprint plan Phase 2 (#119)
sources:
  - src/core/graph.ts
  - src/core/retrieval-eval/graph.ts
  - test/unit/eval-graph.test.ts
tags:
  - gotcha
  - graph
  - exclude_hubs
  - eval
  - forwardlinks returns nothing for INDEX.md
---

# With graph.exclude_hubs set to [], INDEX.md links still do not show in forwardlinks while results.exclude hides INDEX.md

## Claim
`graph.exclude_hubs` (default `**/INDEX.md`, `**/REGISTRY.md`) decides which notes are graph nodes. Notes with `generated: true` are never nodes whatever it says, so `exclude_hubs: []` keeps hand-written index pages and still drops generated hubs. But `results.exclude` has the same default and `forwardlinks` / `backlinks` filter their output through it, so hand-written INDEX.md links stay out of those tools unless `results.exclude` is relaxed too. The graph-arm truth in `eval` follows the server: results-excluded notes are counted separately, not as truth edges.

## Instead
To see hand-written index links in the graph tools, set both `graph.exclude_hubs: []` and a `results.exclude` without the INDEX/REGISTRY globs, then restart the server (both are read at start) and re-record the eval baseline.

## How to verify
`npx vitest run test/unit/eval-graph.test.ts`.

## Consequences
The eval report line "exclude_hubs removed N edges" is the cost of the default.
