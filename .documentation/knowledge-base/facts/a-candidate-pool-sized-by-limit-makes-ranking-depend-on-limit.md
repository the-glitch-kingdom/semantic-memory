---
title: A candidate pool sized by limit makes ranking depend on limit
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-04'
id: a-candidate-pool-sized-by-limit-makes-ranking-depend-on-limit
confidence: high
last_verified: '2026-12-04'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/retrieval-eval/limit-stable.test.ts
provenance:
  - issue #85, src/core/bm25.ts (v1.27.0 development)
  - issue #107, src/core/bm25.ts appendTail (v1.33.0 development)
sources:
  - src/core/bm25.ts
  - src/mcp/tools/search.ts
  - test/retrieval-eval/limit-stable.test.ts
tags:
  - gotcha
  - limit
  - candidate-pool
  - hybrid
  - same query returns different results at different limit
---

# A candidate pool sized by limit makes ranking depend on limit

## Claim
Fetching `limit * 3` candidates from each arm means a doc inside one arm's pool but outside the other's gets 0 for the missing part, and the fused and coverage scores change with `limit`. Before v1.27, 10 of 10 queries on this repo's `.documentation` broke the prefix rule (`search(q, k)` is not the first k of `search(q, K)`), and 2 changed the #1 answer.

## Instead
Rank the head from one fixed pool that does not move with `limit`: `CANDIDATE_POOL` (24) in `src/core/bm25.ts`, so limits 1-8 rank like limit 8. v1.27 stopped there: above 8 the pool grew, and the default `limit` of 10 was not a prefix of `limit: 5` (#107). Since v1.33 a page the head cannot fill is topped up from a second fixed pool (`tailPool`, `max(90, limit * 3)`) by `appendTail`, with scores scaled below the head's last score, so `search(q, k)` is the first k of `search(q, 30)` (`TAIL_CEILING`). One bigger pool for everything raised dominance (a broad doc taking top-3 slots) in the eval, so the head stays small. Guard it with `limit-stable.test.ts`.

## How to verify
`npx vitest run test/retrieval-eval/limit-stable.test.ts`.

## Consequences
The guarantee holds to 30 results, across `search_hybrid`, `search_semantic`, the CLI, the reranker and federation. Past 30 it stops. Appended scores are scaled, so they are not comparable with a tail ranked alone.
