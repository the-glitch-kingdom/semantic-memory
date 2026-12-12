---
title: A bare grep with no match is a PostToolUse, not a failure
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-11'
id: a-bare-grep-with-no-match-is-a-posttooluse-not-a-failure
confidence: high
last_verified: '2026-12-11'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run
  test/unit/doc-search-redirect.test.ts
provenance:
  - shared-server plan (#118,
sources:
  - hooks/doc-search-redirect.js
  - test/integration/doc-search-redirect-hook.test.ts
tags:
  - gotcha
  - hooks
audience:
  - all
version: 1.0.0
estimated_read_time: 1 minute
word_count: 130
last_validated: '2026-12-11'
backlinks: []
---

# A bare grep with no match is a PostToolUse, not a failure

## Claim
In Claude Code 2.1.346 a bare `grep`, `rg` or `git grep` that matches nothing fires `PostToolUse` ("No matches found"), and so does the Grep tool (`numFiles: 0`). Only a compound command (`grep x && y`) or a real error exits non-zero into `PostToolUseFailure`. In our own `failures.jsonl` 42 of 128 entries contain a grep and only 10 of those are exit 1. `egrep` with no match fires `PostToolUse` without the "No matches found" text.

## Instead
Hook grep steering on `PostToolUse` for `Grep|Bash`, treat an empty stdout from a grep segment as no match, and add `PostToolUseFailure` only for a compound grep whose `error` is exactly "Exit code 1". Never assume a no-match grep is a failure.

## How to verify
`npx vitest run test/unit/doc-search-redirect.test.ts test/integration/doc-search-redirect-hook.test.ts`; measured with hooks on toy `claude -p` runs (shared-server notes.md, Phase 1).
