---
title: Load garbage stays resident until a one-shot GC
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-09'
id: load-garbage-stays-resident-until-a-one-shot-gc
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/unit/settle-heap.test.ts
provenance:
  - memory-footprint plan Phases 10 and 12 (#118), kubernetes/website at 81c1bdff, 24,997 chunks
sources:
  - src/mcp/context.ts
  - src/mcp/server.ts
  - test/unit/settle-heap.test.ts
tags:
  - gotcha
  - memory
  - gc
---

# Load garbage stays resident until a one-shot GC

## Claim
After a warm load the server holds 300-400 MB of dead objects, allocated by the async code-graph load (`loadCodeData`, `fallbackCode`, `gitFiles`) about 3-4 s in, after the BM25 reset. V8 collects them only sometimes, so idle RSS equals the start-up peak (about 1,515 MB; 1.34.0 settled at 1,600 MB, or 859 MB when its V8 happened to collect). A GC placed right after reconcile runs too early and does nothing.

## Instead
Call `settleHeap()` once, after the code graph is ready (`ctx.codeReady()`), and in the `fullIndex` finally; never on the query path. Result: settled RSS about 1,145 MB every run (-450 MB vs an un-collected 1.34.0). A GC cannot lower the start-up peak; cutting the code-graph garbage is left for 1.36.0.

## How to verify
`npx vitest run test/unit/settle-heap.test.ts`; resources: `semantic-memory eval --via mcp --settle --baseline`.

## Consequences
The "settled down >= 100 MB" goal depends on whether the baseline's V8 collected its own garbage; the peak-within-20%-of-settled goal is not met.
