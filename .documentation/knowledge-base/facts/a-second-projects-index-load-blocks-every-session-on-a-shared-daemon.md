---
title: A second project's index load blocks every session on a shared daemon
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-11'
id: a-second-projects-index-load-blocks-every-session-on-a-shared-daemon
confidence: high
last_verified: '2026-12-11'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run
  test/unit/registry.test.ts
provenance:
  - shared-server plan (#118,
sources:
  - src/mcp/registry.ts
  - src/mcp/context.ts
tags:
  - gotcha
  - daemon
  - latency
audience:
  - all
version: 1.0.0
estimated_read_time: 1 minute
word_count: 118
last_validated: '2026-12-11'
backlinks: []
---

# A second project's index load blocks every session on a shared daemon

## Claim
The index and vector load of a project is synchronous on the daemon's single event loop. Project A's p95 was 14 ms alone and about 690 ms (9 queries in 4.3 s) while project B loaded; `--trace-gc` shows it is B's load, not GC (V8 GCs up to 83 ms, our settle 44 ms).

## Instead
Expect a slow query on a busy daemon right after another project opens or reloads after idle unload. A fix would chunk or move the load off-thread; it is not done in 1.36.0. `SEMANTIC_MEMORY_SHARED=0` gives a session its own process.

## How to verify
Measured in shared-server notes.md "Eval results: Phase 3".
