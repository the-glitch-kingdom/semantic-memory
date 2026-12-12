# Notes: memory at the right moment

## Sources
- Issues: #125 (failure-hook precision, from #121 item 1), #126 (facts before an edit, item 2), #127 (where-things-stand card, item 5 and comment item 7). Original feedback: #121 (closed, split 2026-12-11).
- KPI issue: #124. Its harness is glitch-plugin-benchmark (`agent-efficiency/ablate.py`, `score.py`, `mine_transcripts.py`), plan `usefulness-history` there.
- Consolidation into four plans: user, 2026-12-11.
  1. `usefulness-history` (benchmark repo);
  2. this plan;
  3. `fact-lifecycle`;
  4. `one-place-to-ask`.

## Known facts at planning time
- **Failure hook (v1.6):** opt-in with `SEMANTIC_MEMORY_FAILURE_HOOK=1`, floor 0.5 (`FAILURE_MIN_SCORE`). Measured on 553 real failures: about 4% fire rate, about 6 in 10 shown facts on target.
- **A Bash grep with no match exits 1 and arrives as `PostToolUseFailure`.** That was 32 of 127 entries in `.claude/.semantic-memory/failures.jsonl` (2026-12-11). 1.36.0's grep steering (`hooks/doc-search-redirect.js`) handles those after the fact.
- **Hooks search by spawning the CLI** (`vault-context.js:124`, `node <cli> search ...`), a cold process. A steered grep costs p50 921 ms, p95 1,196 ms. The pre-edit hook needs a different path for its < 100 ms target.
- **Docs record the code paths they cite** (`codeRefs`, `src/core/types.ts:10`). The entity card on `search_hybrid` uses them.
- **The 1.35.0 pilot of the benchmark kit:** the per-prompt injection likely raises cache writes on every run (unverified). New hooks should add text only when it is useful, and that text should be stable, so it does not change the prompt prefix more often than needed.

## Findings
(Phase 1 fills this in.)
