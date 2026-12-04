---
title: path_class does not protect corpus statistics
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-04'
id: path-class-does-not-protect-corpus-statistics
confidence: high
last_verified: '2026-12-04'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/retrieval-eval/corpus-stats.test.ts test/unit/bm25.test.ts
provenance:
  - issue #108, src/core/bm25.ts and src/core/path-class.ts (v1.33.0 development)
sources:
  - src/core/bm25.ts
  - src/core/path-class.ts
  - test/retrieval-eval/corpus-stats.test.ts
tags:
  - gotcha
  - path_class
  - bm25
  - corpus-statistics
  - adding a folder changed unrelated search results
---

# path_class does not protect corpus statistics

## Claim
A `path_class` multiplier scales a doc's score after retrieval. The doc still counts in BM25 document frequency, chunk count and mean chunk length, so a large folder of generated lookup tables shifts idf and length normalisation for unrelated queries even at a low multiplier. On the fixture (a tree plus 4000 table rows, rule `tables/** 0.7`) the statistics moved the top 3 of 1 of 12 unrelated queries; 2 more moved because tables matched the query on content, which no statistics flag fixes. Candidate-pool slots were not a cause.

## Instead
Set `corpus_stats: false` on the rule: `{glob: "tables/**", multiplier: 0.7, corpus_stats: false}`. The folder stays searchable, scored with the corpus idf, and a term only it holds gets the highest idf. To make a folder unsearchable use `path_class.exclude` or `generated: true`.

## How to verify
`npx vitest run test/retrieval-eval/corpus-stats.test.ts test/unit/bm25.test.ts`.

## Consequences
A table that matches a query on its content still ranks, down-weighted by its multiplier. Toggling the flag re-parses the corpus on the next start. A vault holding only stats-less docs searches with a degenerate length normalisation.
