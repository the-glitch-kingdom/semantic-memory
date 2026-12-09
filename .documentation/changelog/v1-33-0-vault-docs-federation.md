---
title: v1.33.0 - vault and docs federation
tier: reference
domains:
  - changelog
audience:
  - developers
  - admin
tags:
  - v1.33.0
  - federation
  - hooks
status: active
last_updated: '2026-12-08'
version: 1.33.0
purpose: What the vault-docs-federation plan changed for issue #105 (federation.project_docs, the prompt hook's one calibrated federated search); ships in 1.33.0.
load_priority: 5
estimated_read_time: 2 minutes
backlinks: []
sources:
  - src/core/federation.ts
  - hooks/vault-context.js
  - src/core/schema-default.ts
---

# v1.33.0 - vault and docs federation

Issue #105. Ships as 1.33.0 with docs-tree-hygiene and ranking-limit-and-diversity. Guide: [federation guide](../operational/federation-guide.md#vault-and-docs-tree-in-one-list).

## What changed

- `federation.project_docs: true` (default off) adds the project's docs tree as source `docs`. `federation.sources` already accepted any notes root; this is the one-line setup.
- The prompt hook makes one `search --source primary --source <labels>` call when the write vault's federation covers every other configured server, instead of merging per-server searches by raw score. Fallback to the old merge otherwise or when the call fails. `dist/core/federation.js` is a build entry.

## Measurements

Default ranking unchanged: a fresh comparison against 1.32.0 on all sets and the release gate show identical counts. By hand (10 questions): the merge helps questions spanning both trees or living in the vault, and adds an off-topic hit at rank 3-6 to 6 of 7 docs questions. Second index 23.9 MB, about 42 s first build; one federated hook call about +0.3 s. A floor on weak hits is not built.

## Known gaps

A one-shot CLI call never finishes a docs source's first build; a running MCP server does, and the hook falls back until then.
