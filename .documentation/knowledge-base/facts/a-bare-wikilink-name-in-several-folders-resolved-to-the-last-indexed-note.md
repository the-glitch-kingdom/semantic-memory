---
title: A bare wikilink name shared by notes in several folders used to resolve to the last indexed note
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-09'
id: a-bare-wikilink-name-in-several-folders-resolved-to-the-last-indexed-note
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/unit/graph-links.test.ts
provenance:
  - memory-footprint plan Phase 2 (#119), fixed in 1.35.0
sources:
  - src/core/graph.ts
  - test/unit/graph-links.test.ts
tags:
  - gotcha
  - graph
  - wikilink
  - same-name
---

# A bare wikilink name shared by notes in several folders used to resolve to the last indexed note

## Claim
Before 1.35.0 `[[INDEX]]` in `a/note.md` with an `INDEX.md` in a, b and c linked to whichever was indexed last (`c/INDEX.md`), sometimes the source itself, so the edge was wrong or dropped. 1.35.0 resolves a bare name to the candidate sharing the most leading folders with the source; a tie, or the source itself being closest, gives no edge. `dir/name` forms resolve by path; live notes beat archived copies. The same lookup serves `related_docs` and `cites`.

## Instead
Write `[[dir/name]]` when two notes share a name and the nearest one is not meant. After upgrading, re-record the eval `baseline.json` graph section: per-note forwardlinks/backlinks lists are compared exactly. The change moved nothing on this repo's `.documentation` (384 forward edges).

## How to verify
`npx vitest run test/unit/graph-links.test.ts -t "same-name"`.

## Consequences
Vaults with same-name notes see changed `forwardlinks`, `backlinks`, `graph_path` and `graph_statistics`.
