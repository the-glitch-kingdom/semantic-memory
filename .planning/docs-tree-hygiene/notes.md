# Notes: docs-tree-hygiene (#110, #106, #108 docs, #109)

## Key Findings (2026-12-03, main 59ddf7f, v1.32.0)

### #110: read-only server writes selection.jsonl in the docs tree
- Read-only telemetry already goes to the index dir: `src/mcp/context.ts:758` `telemetryDir: options.readOnly ? indexPath : undefined`. Both writers pass it: `src/mcp/tools/search.ts:34` (`logSearch`) and `src/mcp/tools/read.ts:39-44`. Done in 1.9.1 (#46, 7599fc5).
- `readSelectionLog` (`src/core/telemetry.ts` ~104) reads both the legacy `<project>/.claude/.semantic-memory/selection.jsonl` (`deriveSessionDir`, `src/core/session.ts:272`) and `<notes>/.semantic-sidekick-index/selection.jsonl`.
- No other writer of selection.jsonl: grepped `src/`, `hooks/`, `bin/`, `scripts/`.
  - `hooks/usage-capture.js` writes `usage.jsonl` under the project root's `.claude/.semantic-memory/`, not under the notes root.
  - Federated sources and CLI `search --source` are `telemetry: false` (`src/mcp/sources.ts:88,115`, `src/cli/search-sources.ts:15`). The eval runner in-process is too (`src/core/retrieval-eval/runner.ts:55`); its `via` CLI mode spawns `--read-only` with telemetry on, which writes to the index dir.
- **Repro (repro/r110.mjs):** built 1.32.0 CLI over stdio, `--notes <repo>/.documentation --read-only`, root `.gitignore` = `.semantic-sidekick-index/`. Then `search_hybrid`, `search_semantic`, `read_note`. Result: `git status` clean. The only selection.jsonl is `.documentation/.semantic-sidekick-index/selection.jsonl`, and no `.claude/` appears. **Does not reproduce in the standard layout.**
- Real gap found: the index dir has no `.gitignore` of its own ("index self-ignores: 0"). A repo whose `.gitignore` lacks `.semantic-sidekick-index/` gets the whole index and the log as untracked files.
- How the reporter could still see `<notes>/.claude/.semantic-memory/selection.jsonl`:
  - (a) the docs entry runs without `--read-only`, and the notes root is its own "project root" (`deriveProjectRoot` returns the notes path unless it ends in `.claude/.vault`);
  - (b) a leftover from before 1.9.1.

### Ask the reporter (#110)
- Which semantic-memory version the docs server actually runs (an stale `npx` cache can serve an old one).
- The exact `.mcp.json` entry for the docs server (args).
- `git log --diff-filter=A -- <path>/selection.jsonl`: when was it first committed?
- Does the repo's `.gitignore` list `.semantic-sidekick-index/`?

### #106: generated: true is silent
- `src/core/indexer.ts:156-157,205`: `generated` → `hidden` → 0 chunks; `types.ts:24` "never returned".
- `isSearchableDoc` (`src/core/path-class.ts:57`) = not generated, not exclude, not results.exclude.
- `--stats` (`src/cli/index.ts:667-676`) prints Notes, Chunks, Wikilinks and Tags only. `get_stats` (`src/mcp/tools/system.ts:12-39`) has no unsearchable count. Lint has no such rule. **Confirmed.**

### #108 (docs half): BM25 corpus statistics
- `src/core/bm25.ts` `addDoc` (~95): every chunk counts in `df`, `chunkCount` and `totalLen`, unsearchable or not; `presenceDf` is the searchable-only copy, used for presence only. `search()` (~170) uses `df`/`chunkCount`/`totalLen` for idf and avgLen.
- `path_class` and `load_priority` multiply scores (`hybridRanked` `adjust`, `src/mcp/tools/search.ts:178-181`; CLI twin `src/cli/search.ts` ~158) and never touch corpus statistics. **Reporter's reading confirmed.**
- `generated` and `path_class.exclude` docs have 0 chunks, so they are outside the statistics. `results.exclude` docs are inside.
- NOT yet shown: that the statistics *caused* #108's losses. Down-weighted docs also take candidate-pool slots (`adjust` runs after each arm's pool truncation). Plan B Phase 5 measures it. Docs here describe both effects without attributing.

### #109: recipe request
- Docs only. Its "per-note crowding" half is #111, planned in `ranking-limit-and-diversity`.

## Docs that mention the touched features (non-archive)
- selection.jsonl:
  - `.documentation/knowledge-base/facts/read-only-server-selection-log-location.md`
  - `troubleshooting/troubleshooting.md`
  - `reference/cli-reference.md`
  - `security/secret-redaction.md`
  - `reference/mcp-tools-reference.md`
  - `operational/usage-feedback-guide.md`
  - `architecture/indices-and-storage.md`
  - `reference/configuration-reference.md`
- generated: true:
  - `architecture/what-gets-indexed.md`
  - `operational/retrieval-tuning-guide.md`
  - `testing/tests-and-validation.md`
  - KB fact `hubs-without-generated-flag-make-absent-names-look-present.md`
- path_class:
  - `reference/configuration-reference.md`
  - `operational/retrieval-tuning-guide.md`
  - `architecture/what-gets-indexed.md`
  - `troubleshooting/troubleshooting.md`
  - `src/core/help/topics.ts`

## Append-Only Log
### 2026-12-03
- Investigated all 7 open issues; this plan takes #110, #106, #108 (docs), #109. Repro script saved in repro/r110.mjs (temp tree under os.tmpdir).

## Eval results: Phase 2
Test-only phase, no ranking measured. Full validation: lint, build, `npm test` (165 files, 1359 passed, 8 expected fail) green; `npm run eval` 281 passed, 6 expected fail, 2 failed: two-part-fixture R91-A (search_hybrid, cli), rank 2 vs 1. Same failure at 789a648 in a worktree and alone: pre-existing on this machine, see plan Errors Encountered. Phase 8 must re-check it before the no-slippage claim.

## Eval results: Phase 3
No ranking code touched (index dir .gitignore, healthcheck). No eval numbers measured this phase; gate and no-slippage table stay in Phase 8.

## Eval results: Phase 4
No ranking code touched (reporting only; `isSearchableDoc` unchanged). No eval numbers measured this phase; gate and no-slippage table stay in Phase 8.

## Eval results: Phase 5
Docs only (no src/, no ranking change); no numbers measured. #108's -2 @1 / -1 @3 over 155 questions quoted from the report, unattributed.

## Eval results: Phase 6
No ranking numbers measured: CHANGELOG-only phase (no src changes, no version bump).

## Eval results: Phase 7
Cleanup only; no ranking numbers measured. repro/r110.mjs deleted (earlier mentions of it above are historical).

## Eval results: Phase 8
Fresh, no --cache, same run, 1.32.0 vs local (this branch, HEAD 892ded3 + a healthcheck fix that touches no ranking).

## Eval results: no-slippage check
`scripts/eval-against-release.sh <16 sets: real-corpus, real-hub, long-section, long-section-hard, absent-terms, multi-hub, whole-answer, identifier-tier, each with its -heldout> 1.32.0 local`, 282 hybrid questions plus 101 negatives (352 ids).

| run | hyb@1 | hyb@3 | sem@1 | multi@1/3/8 (of 85) | cov@1/3/8 | dom | #1+rel | neg flagged |
|---|---|---|---|---|---|---|---|---|
| 1.32.0 cli | 189/282 | 242 | 166/282 | 40/64/68 | 0.63/0.87/0.91 | 59 | 213 | 88/101 |
| local cli | 189/282 | 242 | 166/282 | 40/64/68 | 0.63/0.87/0.91 | 59 | 213 | 88/101 |
| 1.32.0 mcp | same as cli | | | | | | | |
| local mcp | same as cli | | | | | | | |

Per question: outcomes (rank of each of the 352 ids) compared for eval and eval-mcp across search_hybrid, search_semantic, search_text, grep: 0 differing questions in all 8 arms. Dominance 59 (troubleshooting.md) both. So no drop on any set or arm (per-set counts are therefore identical too).

Gate (`BAND=1 bash scripts/gate-release.sh 1.32.0`, held-out, fresh): PASS. no export: hyb@1 91/91, multi@1/3/8 19/28/31 both, cov@3 0.817 both, dom 34 both, neg 43/43, false flags 7/7; export: hyb@1 95, multi 20/28/32, dom 24, neg 43, false 7, all equal; mcp vs cli 0 of 186 differ; titled #1 139/139; first answer ~1.23 s (slow git 0.96 s). p95 12-17 ms both.

R91-A (two-part-fixture, search_hybrid and cli, rank 2 vs 1): fails the same on main 1.32.0 (59ddf7f) on this machine, so not slippage from this branch.

## Eval results: Phase 9
Docs only (plus one comment in schema-default.ts); no ranking numbers measured. `vitest related` over-selects: real-corpus-eval hook timed out under load twice, passed alone (16 passed, 1 expected fail; real-heldout @1=18/27 @3=25/27); R91-A red as before. Ranking unchanged (Phase 8 gate PASS vs 1.32.0).
