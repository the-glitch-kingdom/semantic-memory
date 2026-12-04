# Task Plan: docs-tree hygiene: the read-only server never dirties a docs tree; skipped docs are reported; path_class/load_priority docs (#110, #106, #108 docs, #109)

## Goal
Searching a git-tracked docs tree never dirties it (#110). A doc that search can never return is reported with its reason: reindex, `--stats`, `get_stats`, lint (#106). The docs say plainly what `path_class` and `load_priority` do and don't do, and give the code-guide recipe (#108 docs half, #109). No ranking change: the release gate must be byte-identical.

Release as **1.33.0** (minor: new `get_stats` field, new lint warning, new reindex/`--stats` lines).

**Out of scope (plan `ranking-limit-and-diversity`):**
- #108's optional "keep a folder out of BM25 corpus statistics" setting;
- #111 diversity;
- #107.
The docs written here point at those issues and do not promise the setting.

## Phases
- [x] Phase 1: Verify and plan (notes.md holds the findings and repro)
  - [x] Issue comments deferred to the single release comment (orchestrator, 2026-12-03): repro results for #110/#106, the #110 questions in notes.md "Ask the reporter", and the #108/#109 note.
  - [x] Branch `fix/docs-tree-hygiene` from synced main; force-add this plan (`.planning/` is gitignored); archive `.planning/gaps-facets` on this branch (COMPLETE, left over from 1.32.0).
- [x] Phase 2: Acceptance as failing tests first (`it.fails` until fixed)
  - [x] **#110, stdio, real entry point:** `node dist/cli/index.js --notes <repo>/.documentation --read-only --wait-for-ready` over `StdioClientTransport`. The repo's own `.gitignore` does NOT list `.semantic-sidekick-index/`, so the index dir must ignore itself. Run `search_hybrid`, `search_semantic`, `search_text`, `read_note` and `get_stats`. Expect:
    - `git status --porcelain --untracked-files=all` is empty;
    - no `.claude/` under the notes root.
    (The in-process `test/integration/read-only-clean-tree.test.ts` stays; it writes its own `.gitignore`.)
  - [x] **#110, the same with a federated source:** a source's index under the primary's `sources/` dir is also self-ignoring.
  - [x] **#106 reindex:** the `--reindex` summary on a fixture with 1 `generated: true` doc, 1 `path_class.exclude` doc and 1 `results.exclude` doc prints one line per reason with counts, e.g. `not searchable: 3 (generated 1, path_class.exclude 1, results.exclude 1)`.
  - [x] **#106 `--stats`:** prints the same line. `--stats --verbose` lists each path with its reason.
  - [x] **#106 `get_stats`:** gains `unsearchable: {generated, exclude, resultsExclude}` counts. Paths are omitted (cap) or listed: decide and record. `test/regression/tool-outputs.test.ts` is updated deliberately.
  - [x] **#106 lint:** a `generated: true` doc that also has `purpose`, `symptoms` or `keywords` gets one warning (rule name e.g. `generated_but_findable`) naming the field. A `generated: true` doc without them gets none (generated hubs stay quiet).
  - [x] Guard (plain `it`): the gate itself is a 6-minute script, not a vitest case, so it runs in Phase 8 (this phase changes no `src/`, so ranking is untouched by construction). The plain-`it` guards in the test file pin that `--stats` keeps its four lines, `get_stats` keeps its fields, `search_hybrid` content[0] stays a JSON array without the unsearchable docs, and a generated hub without fields gets no lint warning.
- [x] Phase 3: #110 fix
  - [x] Wherever an index dir is created, write `<index dir>/.gitignore` containing `*` if absent. That covers `context.ts:166-167` (`mkdir(indexPath)`), source index dirs (`src/mcp/sources.ts` `sourceIndexPath`), and the CLI `--reindex` path. This is the issue's own fallback, and it makes the dir ignore itself whatever the repo's `.gitignore` says. Never write a `.gitignore` anywhere else in the notes tree.
  - [x] Keep read-only telemetry in the index dir (`context.ts:758` `telemetryDir`). Don't move it to a user cache: `readSelectionLog` / usage-boost read it there, and the dir is derived state, now self-ignored. Record the decision.
  - [x] Healthcheck (`src/core/healthcheck.ts` ~436 already suggests a gitignore): for a `--read-only` entry in `.mcp.json`, flag a legacy `<notes>/.claude/.semantic-memory/selection.jsonl` (pre-1.9.1 location, or written by a server started without `--read-only`). Say whether git tracks it and give the fix: `git rm --cached`, then delete or move it. `--fix` does not delete user files.
  - [x] Healthcheck also flags a server entry whose `--notes` is a docs tree (hewtd `docs_root` / `.documentation`, or a folder another tool owns) but which lacks `--read-only`. That is explanation (a) in notes.md, and the self-ignoring index dir does not cover it: such a server writes `<notes>/.claude/.semantic-memory/` when the notes root is its own project root. Suggest adding the flag.
  - [x] Ask the reporter which server version is actually running (`npx` cache staleness is a known issue: runbook "Clear npx cache after publish"). (deferred to the release comment, orchestrator)
  - [x] If the reporter's answers reveal a real writer, add it here as its own item with a regression test. (no answers yet; orchestrator follows up after the release)
- [x] Phase 4: #106 reporting
  - [x] One helper counts unsearchable docs by reason from the docs list and the path-class config, reusing `isSearchableDoc` / `isExcludedPath` / `resultsExclude` (`src/core/path-class.ts:52-58`). Precedence when several apply: generated > exclude > results.exclude.
  - [x] Use it in the reindex summary (`src/cli/index.ts` `--reindex`, ~678), in `--stats` (~667, plus a `--verbose` path list) and in `get_stats` (`src/mcp/tools/system.ts`).
  - [x] Lint rule in `src/core/lint.ts` (warning severity), with schema/rule docs.
- [x] Phase 5: #108 / #109 docs content (the deliverable of those two issues)
  - [x] `.documentation/reference/configuration-reference.md`, `path_class` and `load_priority`. They scale a doc's score after retrieval. A down-weighted doc still counts in BM25 corpus statistics (document frequency, average chunk length) and still competes for candidate-pool slots, so adding a large folder can move unrelated queries even at a low weight. Say this in two sentences, with #108's measurement (155 questions, -2 @1, -1 @3). Don't claim which of the two mechanisms caused the losses: plan B measures that. Only `generated: true` and `path_class.exclude` docs are out of both, and they are not searchable at all.
  - [x] `.documentation/operational/retrieval-tuning-guide.md`, new recipe "Adding a reference tree that mirrors the code (#109)":
    - give the folder `path_class` ≈ 0.8 and re-measure with `semantic-memory eval` (cold build, same sets before and after);
    - expect roughly half the guide-caused losses back;
    - per-note crowding (several small same-topic notes) is NOT fixed by `path_class` or by merging notes; link #111.
    - Use the reporter's numbers only (no private paths).
  - [x] `.documentation/architecture/what-gets-indexed.md`: one line: "`generated: true` removes a doc from search entirely; leave it off a generated doc that should be searchable" (#106's third bullet), plus where the skipped counts now show.
- [x] Phase 6: Release prep (CHANGELOG `## [Unreleased]` created with this plan's entries; no version bump): NO version bump (orchestrator, 2026-12-03); all five version fields stay 1.32.0 (`vault-docs-federation` bumps). Confirm `## [Unreleased]` exists at the top of CHANGELOG.md (create it if not); this plan's entries go there.
- [x] Phase 7: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
  - [x] (deleted; the stdio test in test/integration/docs-tree-hygiene.test.ts replaces it; no console.log/debug/commented code in the src/test diff beyond the intended CLI output) `repro/r110.mjs` either becomes the Phase 2 stdio test or is deleted; no scratch scripts left in the repo.
- [x] Phase 8: Validate success through comprehensive testing (MANDATORY)
  - [x] Every Phase 2 test passes as plain `it`.
  - [x] **Unit:**
    - the unsearchable counter (each reason; precedence; empty vault; path_class disabled);
    - the lint rule (each trigger field; none; a generated hub without fields);
    - `.gitignore` writer (absent → written; present → untouched, even with other content; read-only filesystem → swallowed, never fails the server).
  - [x] **Integration / e2e:**
    - stdio read-only server on a git tree without a root ignore (clean);
    - the federated-source variant;
    - CLI `--reindex` and `--stats` output on the fixture;
    - healthcheck flags a planted legacy `selection.jsonl` (tracked and untracked) and is silent without one.
  - [x] **Regression:** `read-only-clean-tree.test.ts` still passes; usage-boost still reads the index-dir log (`readSelectionLog` both paths); `tool-outputs` regression updated only for the new `get_stats` field.
  - [x] **Edge cases:**
    - an existing `.semantic-sidekick-index/` from an older version gains `.gitignore` on next start;
    - a custom `--index-path` outside the tree (still self-ignored, harmless);
    - a notes root that is not a git repo;
    - Windows path separators in `--verbose` output. (Covered by existing tests: older dir gains .gitignore, `ensureIndexDir` is path-agnostic so a custom `--index-path` and a non-git root behave the same. Windows separators not testable on Linux: `--verbose` prints the docs' own forward-slash relative paths.)
  - [x] Lint, build, `npm test`, `npm run eval`, fresh `BAND=1 bash scripts/gate-release.sh 1.32.0`: every count identical. (Identical: gate PASS, no-export and export, cli and mcp, 0 of 186 differ. `npm run eval` keeps the 2 R91-A failures, which also fail on 1.32.0 main; see Errors Encountered.)
  - [x] **No slippage (user, 2026-12-03):** a fresh (no `--cache`) same-run `scripts/eval-against-release.sh 1.32.0 local` and the gate's table: every count for local (hybrid/semantic @1 @3, multi @1 @3 @8, cov, negatives flagged) is >= 1.32.0's and dominance is <= 1.32.0's, on every set and arm. The gate's one-question band is not enough here: any drop, even one question, is re-measured once fresh, then investigated and either fixed or recorded under "Errors Encountered" with the question ids and cause. Put the full table in notes.md under "## Eval results: no-slippage check".
  - [x] Independent review of `git diff main...HEAD` (`claude -p --setting-sources "" --tools ""`, given the code, not our conclusions). Fix what it confirms; record rejections. (Confirmed and fixed: non-string `docs_root` crashed `docs_server_writes`, test added. Rejected: `get_stats.unsearchable` mid-index, since totalNotes is equally partial and `indexState` rides along.)
- [x] Phase 9: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [x] `.documentation/knowledge-base/facts/read-only-server-selection-log-location.md`: the index dir now ignores itself; the legacy-location healthcheck.
  - [x] `.documentation/architecture/indices-and-storage.md`: the index dir's own `.gitignore`.
  - [x] `.documentation/troubleshooting/troubleshooting.md`: "searching left the docs tree dirty" → healthcheck; "a doc never shows up" → `--stats --verbose` / `generated: true`.
  - [x] `.documentation/reference/cli-reference.md` (`--stats --verbose`, reindex summary) and `.documentation/reference/mcp-tools-reference.md` (`get_stats.unsearchable`).
  - [x] Lint rule docs wherever lint rules are listed (find with `grep -rl decay_candidates .documentation src/core/help`).
  - [x] `src/core/help/topics.ts` if a topic covers stats/lint; `test/unit/help-coverage.test.ts` and `test/unit/cli-help.test.ts` pass.
  - [x] `src/core/schema-default.ts` comments if they describe the selection-log location (line ~192 says `.claude/.semantic-memory/selection.jsonl`; add "index dir for --read-only").
  - [x] KB gotcha fact: "`generated: true` silently removes a doc from search". `## Instead`: leave it off a doc meant to be found; check `--stats --verbose`. `verify_command`: `semantic-memory --notes <tree> --stats --verbose`.
  - [x] `CHANGELOG.md` `## [Unreleased]` entries and `.documentation/changelog/v1-33-0-docs-tree-hygiene.md`.
  - [x] `npx hewtd maintain --quick`; never hand-edit INDEX.md or REGISTRY.md.

## Key Questions
1. Does #110 reproduce at all on 1.32.0? Not in the standard layout (notes.md "Repro"). Ask the reporter for the exact `.mcp.json` entry, and whether the tracked file predates 1.9.1. Ship the self-ignoring index dir and the healthcheck either way.
2. Should `get_stats.unsearchable` list paths? Recommend counts plus at most 20 paths, with `truncated: true`. The MCP payload stays small.

## Decisions Made
- Self-ignoring index dir (`.gitignore` = `*`) rather than moving telemetry to a user cache: one write, covers the index files too, keeps usage-boost's reader unchanged.
- One release for all three plans (orchestrator, 2026-12-03), reading the user's "we will publish the release after the last one": **1.33.0**, published after `vault-docs-federation` merges. Main stays at 1.32.0 until then, because `claude plugin update` reads the marketplace version from main: `docs-tree-hygiene` and `ranking-limit-and-diversity` write CHANGELOG entries under `## [Unreleased]`, and `vault-docs-federation` Phase 6 bumps all five fields and turns `[Unreleased]` into 1.33.0. Every gate compares against 1.32.0, the last published release, passed explicitly.
- Issue comments deferred to the single release comment (orchestrator, 2026-12-03): it carries the verification results, the #110 questions for the reporter, and the note that the tester must measure with `usage_boost.enabled: false` until 1.33.0 is installed.
- `get_stats.unsearchable` carries counts only (decided Phase 2): paths come from `--stats --verbose`, so the MCP payload stays small and fixed-shape. Lint rule name `generated_but_findable`, severity `warn`.
- #108's corpus-stats setting goes to `ranking-limit-and-diversity`, because it changes BM25 scoring and needs the gate. Only its docs half ships here.

- Phase 3: one helper `ensureIndexDir` (src/core/index-store.ts) = mkdir + `.gitignore` `*` written with flag wx (never overwrites, failure swallowed). Called from `buildContext` (server, federated sources, CLI reindex all go through it) and `commitIndex`. Read-only telemetry stays in the index dir (selection log reader unchanged). Healthcheck gets one check `docs_server_writes` (warn): docs-tree server (`.documentation` or hewtd `docs_root`) without `--read-only`, and a legacy `<notes>/.claude/.semantic-memory/selection.jsonl` under a `--read-only` entry (tracked -> `git rm --cached`). `src/cli/search.ts` openSearch only reads, so it needs no writer.

- Phase 4: helper `listUnsearchable` / `unsearchableLine` in `src/core/path-class.ts` (precedence generated > path_class.exclude > results.exclude). `--verbose` is a new CLI flag (only meaningful with `--stats`). `createServer`'s return gains `unsearchable()` so `--reindex` prints the line without re-indexing; `ServerContext.getPathClass()` added. The lint rule is part of the default report (`byRule.generated_but_findable`, one `warn` per offending field), so the `lint_vault` golden snapshot gained that key, deliberately. `get_stats.unsearchable` is omitted when all counts are 0.

## Errors Encountered
- Phase 9: `src/core/help/topics.ts` has no stats/lint topic, so no help change. AGENTS.md regenerated from branch code: only `last_generated` changed (tool inventory unchanged), so reverted. The `path_class` anchor in retrieval-tuning-guide.md was broken (hewtd slug is `path_class-vaultschemayml---v14`); fixed. `hewtd maintain` still reports 11 pre-existing errors / other broken anchors, none in this plan's docs.
- Phase 8: independent review found one real bug (non-string `docs_root` in `.claude/hit-em-with-the-docs.json` threw inside `checkDocsServers`); fixed and tested. `npm run eval` R91-A still fails on this machine, also on main 1.32.0; no floor changed.
- Phase 2 validation: `test/retrieval-eval/two-part-fixture.test.ts` R91-A (search_hybrid and cli) fails on this machine (rank 2, expected 1). Not caused by this branch: Phase 2 changes no `src/`, and it fails identically at 789a648 (the 1.31.1 release commit, built in a throwaway worktree) and when run alone, 4 of 4 runs. Suspect environment drift (`~/.semantic-sidekick/models/sentence-transformers--all-MiniLM-L6-v2` was rewritten 2026-12-03 13:32; the test's own comment calls the window narrow). Must be resolved or explained before Phase 8's no-slippage table. RESOLVED (Phase 8): main at 1.32.0 (59ddf7f, built in a throwaway worktree) fails the same two R91-A tests, so it is environment drift (model cache) and not this branch. Floors untouched; the test itself stays red on this machine until the cache or the window is revisited.

- 2026-12-04, CI on PR #112: `two-part-fixture.test.ts` R91-A (rank 2, expected 1) failed in CI and on main locally. Cause: the calendar. Decay multiplies cosine but BM25 is normalized by its top score, so as the fixture's fixed `last_verified` dates age, hybrid shifts toward BM25 (R91-A passes with decay off). Fixed in the test: `pinAges` shifts the copied fixture's `last_verified` by the days since 2026-11-15, so ages stay as measured. The product behaviour (decay changes the semantic/lexical balance over time) predates this plan and is noted in `ranking-limit-and-diversity/notes.md`.

## Status
**Plan complete** (Phase 9 docs done; run /plan-status)

Old status: Phase 9 next (Phase 8 done: no slippage, gate PASS)

Old status: Phase 8 next: validation. Phases 1-7 done (Phase 7: deleted repro/r110.mjs, nothing else found) (Phase 6: CHANGELOG [Unreleased] only) (Phase 5: docs only, three docs edited) (Phase 4: #106 reporting, all 8 Phase 2 `it.fails` are plain `it` now). Phase 2: `test/integration/docs-tree-hygiene.test.ts`, 8 `it.fails` (stdio, federated, reindex, `--stats`, `get_stats`, 3 lint triggers) and 4 plain guards; each `it.fails` was checked to fail on its own assertion.

---

## On Completion
    /plan-status
    /archive-plan docs-tree-hygiene
