---
title: v1.37.0 - memory at the right moment
tier: reference
domains:
  - changelog
audience:
  - developers
  - admin
tags:
  - v1.37.0
  - hooks
  - session-card
  - pre-edit
  - failure-hook
status: active
last_updated: '2026-12-28'
version: 1.37.0
purpose: What the memory-at-the-right-moment plan changed for issues #125, #126 and #127, with the measured effects
load_priority: 5
estimated_read_time: 3 minutes
backlinks: []
sources:
  - hooks/session-card.js
  - hooks/pre-edit.js
  - hooks/vault-context.js
  - src/core/code-refs.ts
  - src/core/failure-query.ts
---

# v1.37.0 - memory at the right moment

Issues #125, #126 and #127: recorded knowledge at the three moments an agent needs it without knowing to ask. How each hook works: [injection-points](../architecture/injection-points.md) sections 1, 3b and 3e. Switches: [configuration-reference](../reference/configuration-reference.md). Ledger: [feature-requests](./feature-requests.md).

Each was measured on labelled real sessions before a default changed (labelled sets stay local; only aggregates here). Two rules decided the defaults: a hook shown by default must be right at least 95% of the time on held-out cases, with at least 40 shown and at most 2 wrong; and a hook may add tokens only if replayed sessions show it saves more than it adds. No MCP tool output changed. Nothing blocks a tool call.

## What changed

| Request item | Change | Measured effect | Default |
|---|---|---|---|
| #127 card | `<vault-card>` on startup, resume and compact: date, branch and last commit, open PRs (`gh`, 2 s), active plan and phase, since the last session (docs changed, facts added, PRs merged). Replaces the state block and the seeded search; `SessionEnd` writes the marker | ~125 tokens per start; 0.06 s, 0.5-0.75 s with `gh`. Before: 71% of compactions and 54% of resumes re-discovered state in their first 10 tool calls, ~1,440 tokens per session the card answers (upper bound), against at most ~460 it adds | **on**, `SEMANTIC_MEMORY_SESSION_CARD=0` |
| #126 pre-edit | `PreToolUse` on `Edit\|Write\|MultiEdit`: up to 3 facts and docs citing the file, gotchas first, once per file per session, from the `code-refs.json` sidecar (no model, no CLI) | p50 ~36 ms, p95 ~44 ms on a 1.3k-doc corpus; ~125-150 tokens per showing; notes on target 44% dev, 48% held-out; 31% of eligible edits touch a file with a note | opt-in, `SEMANTIC_MEMORY_EDIT_HOOK=1` (no replay saving to pay for ~900 tokens per editing session) |
| #125 failure hook | evidence rule: a shared run of 5 error words, or a bare exit code (not 1/2) named with the program; errors under 10 characters and exit codes 1/2 skipped | right 18 of 19 (dev) and 4 of 5 (held-out) against 22 of 293 before, counting facts that existed at the failure; shows on ~1.5% of failures instead of 41.9%; ~90 tokens each; p50 ~1.1 s (the CLI search, as before) | opt-in, `SEMANTIC_MEMORY_FAILURE_HOOK=1` (held-out has only 20 answerable failures, short of 40) |
| eval | `eval-failures --gate phrase` replays the rule; `scripts/eval-hooks/build-sets.mjs` builds the edit, restart and session-start sets from transcripts | | |

The end-to-end benchmark round is recorded in the private benchmark repo; no end-to-end gain in answer accuracy or cost is claimed for this release. It exercises only the card (its runs are read-only, and the other two hooks are opt-in). Field numbers after a week of use (repeated-failure rate, restart re-ask rate, the card's default): #138.

## Rejected on the way

- **Subject gate** for the failure hook (the fact must name the failed program): it lowered precision at every floor, because right facts often do not name the program.
- **Query rewrites** of the failure query: no change measured better than the 1.36 builder.
- **Pre-edit fan-out skip** (drop docs citing more than 10 files): better on dev, not confirmed on held-out.
- **The already-read rule** for pre-edit notes: the usage log records a read only after a matching search, so it cannot say what the agent read.
- **Killed background tasks** on the card: Claude Code already reports them on resume and compaction.

## Gotchas found on the way

- Many right facts were written after the failure and quote its error: without counting only facts that existed at the failure, the failure-hook precision looks better than a live hook sees ([fact](../knowledge-base/facts/a-fact-written-after-the-failure-inflates-failure-hook-precision.md)).
- The one-shot CLI `search` exits before `code-refs.json` is written; benches start the server ([fact](../knowledge-base/facts/the-cli-search-exits-before-code-refs-json-is-written.md)).
- The real-corpus eval also indexes the ignored `.documentation/reports/` in a working checkout, so measure floors in a clean worktree ([fact](../knowledge-base/facts/the-real-corpus-eval-indexes-ignored-reports-in-a-checkout.md)).
- An eval over the live docs drifts with the date and with every doc edit: two evals failed with no code change, so both now run on frozen docs and a frozen clock, floors unchanged ([fact](../knowledge-base/facts/an-eval-over-live-docs-drifts-with-the-date-and-the-docs.md)).
- A plugin hook run by hand outside Claude Code finds no notes folder unless `CLAUDE_PLUGIN_ROOT` is set ([fact](../knowledge-base/facts/a-plugin-hook-run-by-hand-needs-claude-plugin-root.md)).

## Not done

The week-later field numbers (#138). The pre-edit on-target rate was measured on the Phase 2 labels with the same ordering rule, not re-labelled on the final build.
