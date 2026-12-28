---
title: The CLI search exits before code-refs.json is written; start the server to get one
tier: fact
domains:
  - testing
status: active
last_updated: '2026-12-23'
id: the-cli-search-exits-before-code-refs-json-is-written
confidence: high
last_verified: '2026-12-23'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && grep -n "writeCodeRefs" src/mcp/context.ts
provenance:
  - memory-at-the-right-moment plan (#126), Phase 10 latency bench
sources:
  - src/mcp/context.ts
  - src/core/code-refs.ts
tags:
  - gotcha
  - testing
  - pre-edit
audience:
  - developers
version: 1.0.0
estimated_read_time: 1 minute
---

# The CLI search exits before code-refs.json is written

## Claim
The pre-edit hook's sidecar, `<notes>/.semantic-sidekick-index/code-refs.json`, is written in `applyCode` (`src/mcp/context.ts`) after the code graph loads, which happens after the index is installed. A one-shot `semantic-memory search --notes <folder> "x"` answers and exits before that, so it never writes the sidecar, even on a 1.37 build.

## Instead
To get a sidecar on a copied corpus, run the server: `serve --notes <folder>` with an MCP `initialize` and one `tools/call` (for example `search_hybrid`) on stdin, keep it alive until the file appears (about 10-60 s on 1.3k docs), then stop it. Use `SEMANTIC_MEMORY_SHARED=0` and a scratch `SEMANTIC_MEMORY_RUN_DIR`, and work on a copy, never on a real project's index.

## How to verify
`grep -n writeCodeRefs src/mcp/context.ts` shows the only call is inside `applyCode`.
