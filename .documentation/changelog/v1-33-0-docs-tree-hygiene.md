---
title: v1.33.0 - docs-tree hygiene
tier: reference
domains:
  - changelog
audience:
  - developers
  - admin
tags:
  - v1.33.0
  - docs-tree
status: active
last_updated: '2026-12-04'
version: 1.33.0
purpose: What v1.33.0 changed for a git docs tree (self-ignoring index folder,
  docs_server_writes healthcheck, not-searchable reporting) for issues
load_priority: 5
estimated_read_time: 1 minute
backlinks: []
sources:
  - src/core/index-store.ts
  - src/core/healthcheck.ts
  - src/core/path-class.ts
  - src/core/lint.ts
word_count: 109
last_validated: '2026-12-04'
---

# v1.33.0 - docs-tree hygiene

Issues #110, #106, #108, #109. Ranking is unchanged. Fact: [generated true removes a doc from search](../knowledge-base/facts/generated-true-silently-removes-a-doc-from-search.md).

## What changed
- #110: the index folder writes its own `.gitignore` (`*`). Healthcheck `docs_server_writes` warns about a docs-tree server without `--read-only` and a legacy tracked `selection.jsonl`. See [indices-and-storage](../architecture/indices-and-storage.md).
- #106: `--reindex` and `--stats` print `not searchable: N (...)`; `--stats --verbose` lists each doc and reason; `get_stats.unsearchable` carries counts; lint rule `generated_but_findable` (warn). See [cli-reference](../reference/cli-reference.md) and [mcp-tools-reference](../reference/mcp-tools-reference.md).
- #108, #109: docs only, in [configuration-reference](../reference/configuration-reference.md) and [retrieval-tuning-guide](../operational/retrieval-tuning-guide.md). A setting for corpus stats is not part of this release.

## Upgrade
Nothing to do. An older index folder gains its `.gitignore` on the next start.
