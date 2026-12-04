---
title: generated true silently removes a doc from search
tier: fact
domains:
  - troubleshooting
audience:
  - all
tags:
  - gotcha
  - generated
  - path_class
status: active
last_updated: '2026-12-04'
version: 1.0.0
id: generated-true-silently-removes-a-doc-from-search
confidence: high
last_verified: '2026-12-04'
verify_command: semantic-memory --notes <tree> --stats --verbose
provenance:
  - 'https://github.com/the-glitch-kingdom/semantic-memory/issues/106'
sources:
  - src/core/path-class.ts
  - src/core/lint.ts
invalidated_by:
  - a generated doc can be returned by search
---

# generated true silently removes a doc from search

## Claim
A doc with `generated: true` is never returned by any search tool, nor are docs under `path_class.exclude` or `results.exclude`. Before 1.33 nothing said so. Adding `generated: true` to a hand-written doc (or leaving it on a copied template) makes it unfindable with no error.

## Instead
Leave `generated: true` off any doc meant to be found. Check with `semantic-memory --notes <tree> --stats --verbose`, which lists each unsearchable doc and its reason; `--reindex` and `get_stats.unsearchable` show counts. Lint rule `generated_but_findable` warns when such a doc still has `purpose`, `symptoms` or `keywords`.

## How to verify
`semantic-memory --notes <tree> --stats --verbose`

## Consequences
A doc missing from results is not always a ranking problem; rule this out before tuning.
