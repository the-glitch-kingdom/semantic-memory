---
title: A hook's input.cwd follows the session's cd; project state belongs under CLAUDE_PROJECT_DIR
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-27'
id: a-hook-s-input-cwd-follows-the-session-s-cd
confidence: high
last_verified: '2026-12-27'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/unit/session-card.test.ts -t "after a cd"
provenance:
  - memory-at-the-right-moment plan (#127), Phase 7 benchmark warm-up
sources:
  - hooks/vault-context.js
  - hooks/pre-edit.js
tags:
  - gotcha
  - hooks
audience:
  - developers
version: 1.0.0
estimated_read_time: 1 minute
---

# A hook's input.cwd follows the session's cd; project state belongs under CLAUDE_PROJECT_DIR

## Claim
The `cwd` field Claude Code sends a hook on stdin is the session's current folder, not the project root. After a Bash `cd sub`, a SessionEnd hook got `cwd` = `<project>/sub` while `CLAUDE_PROJECT_DIR` stayed `<project>` (checked on Claude Code 2.1.358). 1.37.0's last-session marker was written under `input.cwd`, so a benchmark run that had `cd`'d into `.documentation` left a stray `.documentation/.claude/.semantic-memory/last-session.json`, and the benchmark aborted on a changed workspace.

## Instead
Resolve per-project state (markers, state files read at the next start) as `process.env.CLAUDE_PROJECT_DIR || input.cwd`, as `hooks/pre-edit.js` and the card's marker do. In a test that spawns a hook, set `CLAUDE_PROJECT_DIR` to the fixture folder, so a value inherited from the environment never points the hook at a real repo.

## How to verify
The `verify_command` runs the regression test: a SessionEnd and a SessionStart sent with `cwd` in a subfolder keep the marker and the card at the project root.
