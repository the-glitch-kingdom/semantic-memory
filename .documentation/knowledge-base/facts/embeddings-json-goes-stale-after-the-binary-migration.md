---
title: After the 1.35 migration embeddings.json is a stale copy a 1.34.0 server will re-embed against
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-09'
id: embeddings-json-goes-stale-after-the-binary-migration
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/integration/embeddings-migration.test.ts
provenance:
  - memory-footprint plan Phase 4 and 11 (#118)
sources:
  - src/core/embedder.ts
  - src/mcp/context.ts
  - test/integration/embeddings-migration.test.ts
tags:
  - gotcha
  - embeddings
  - migration
  - mixed-version
---

# After the 1.35 migration embeddings.json is a stale copy a 1.34.0 server will re-embed against

## Claim
1.35.0 writes vectors to `embeddings.bin` on the first save that changes something and leaves the 1.34.0 `embeddings.json` untouched (byte-identical) so a 1.34.0 server on the same folder keeps working. Nothing updates the JSON afterwards, so chunks added after the migration are missing from it and 1.34.0 re-embeds them. An unchanged warm start writes no `.bin`; a `locked` source never migrates. A truncated `.bin` is logged and re-embedded, not a crash.

## Instead
Do not delete `embeddings.json` while any 1.34.0 session shares the folder. Once none does, delete it to reclaim the disk. The plan removes the JSON read path in 1.36.0 or later. An int8 folder (`embedding.int8`) must never be shared with 1.34.0, which ignores `meta.int8`.

## How to verify
`npx vitest run test/integration/embeddings-migration.test.ts`; by hand, `ls` the index folder after a change: both files exist and `embeddings.json` keeps its old mtime.

## Consequences
Disk use is higher (both files) until the JSON is removed.
