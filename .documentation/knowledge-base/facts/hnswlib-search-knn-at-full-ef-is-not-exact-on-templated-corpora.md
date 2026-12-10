---
title: hnswlib searchKnn at ef = node count is not exact on a corpus of templated pages
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-09'
id: hnswlib-search-knn-at-full-ef-is-not-exact-on-templated-corpora
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/unit/vector-exact.test.ts
provenance:
  - memory-footprint plan Phase 11 (#118), kubernetes/website at 81c1bdff, 24,997 chunks
sources:
  - src/core/vector.ts
  - test/unit/vector-exact.test.ts
tags:
  - gotcha
  - hnsw
  - exact-search
  - memory
---

# hnswlib searchKnn at ef = node count is not exact on a corpus of templated pages

## Claim
Setting `ef` to the node count does not make hnswlib's `searchKnn` exact. Templated pages (API reference, Hugo shortcodes) leave nodes unreachable from the entry point, so a brute-force scan over `getPoint` finds true top-24 neighbours that `searchKnn` never returns, and widening `k` to cover ties does not recover them. On the 25k-chunk corpus 6 of 186 hybrid, 9 semantic and 7 graph replies differed from 1.34.0, one in the top 3. It passed on this repo's own `.documentation` (0 differences), so only a real large corpus shows it.

## Instead
Keep the per-chunk unit-vector scan in `src/core/vector.ts` for exact search (live chunks <= `EXACT_MAX_VECTORS`). Dropping that copy would save about 32-37 MB, but it changes results; do not trade it for memory without a same-index compare on a large real corpus.

## How to verify
`npx vitest run test/unit/vector-exact.test.ts`, and `scripts/compare-release.sh --prev 1.34.0 --corpus <large git checkout> --notes <rel> --arm same` must say IDENTICAL.

## Consequences
Fix 2 of the 1.35.0 memory plan was reverted; the settled-RSS goal was not met by fixes 1 to 3.
