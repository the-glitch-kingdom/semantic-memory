---
title: The real-corpus eval indexes ignored hewtd reports in a working checkout
tier: fact
domains:
  - testing
status: active
last_updated: '2026-12-28'
id: the-real-corpus-eval-indexes-ignored-reports-in-a-checkout
confidence: high
last_verified: '2026-12-23'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && git status --ignored --short .documentation | grep -v semantic-sidekick-index
provenance:
  - memory-at-the-right-moment plan, Phase 10 (test:full)
sources:
  - test/retrieval-eval/real-corpus-eval.test.ts
tags:
  - gotcha
  - eval
  - testing
audience:
  - developers
version: 1.0.0
estimated_read_time: 1 minute
---

# The real-corpus eval indexes ignored hewtd reports in a working checkout

**Fixed in 1.37.0:** the eval now reads frozen docs from git history, so neither ignored files nor doc edits reach it ([fact](an-eval-over-live-docs-drifts-with-the-date-and-the-docs.md)). What follows describes earlier versions, and any other script that indexes a checkout's `.documentation/`.

## Claim
`test/retrieval-eval/real-corpus-eval.test.ts` builds its corpus from every file under `.documentation/`, gitignored or not. A working checkout collects `hewtd maintain` and `audit` reports in `.documentation/reports/` (ignored; 104 files on 2026-12-23), so the eval there measures a different corpus from CI or a clean clone: real held-out `search_hybrid` paraphrase @3 read 14 (floor 15) in the checkout and 15 in a clean worktree of the same commit, twice.

## Instead
Before lowering a real-corpus floor, re-measure in a clean worktree: `git worktree add <scratch> <commit>`, symlink `node_modules`, `npm run build`, then `npx vitest run --project eval test/retrieval-eval/real-corpus-eval.test.ts`, at least twice. Never lower a floor on a checkout-only number.

## How to verify
The `verify_command` lists ignored files under `.documentation/` other than the index; any `reports/` entry means the checkout's corpus differs from a clean one.
