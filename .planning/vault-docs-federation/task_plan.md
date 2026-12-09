# Task Plan: one ranked list over the project's vault and docs tree (#105)

## Goal
A project that keeps knowledge in a semantic-memory vault (read-write) and a docs tree (read-only) gets one calibrated, source-labelled list for one question:
- in the MCP server, through `search_hybrid`;
- in the prompt hook's injected context.
Setting it up takes one documented line, or happens automatically.

Most of the machinery exists: `federation.sources` in `vault.schema.yml` takes any notes root (v1.19), and `mergeSources` already calibrates BM25 across sources. #105's premise that sources come only from hewtd config is wrong. What's missing is the vault+docs recipe, a convenience to wire it, and the prompt hook's uncalibrated raw-score merge.

Ships in the single **1.33.0** release (orchestrator, 2026-12-03), after `ranking-limit-and-diversity` merges, because both touch `src/mcp/tools/search.ts` and the merge. Branch `feat/vault-docs-federation`.

## Phases
- [x] Phase 1: Verify and plan (notes.md)
  - [x] Issue comment deferred to the single release comment (orchestrator, 2026-12-03). Its content: Today the vault's `vault.schema.yml` can list the docs tree, giving one merged list. Show the 3-line config. Name the two real gaps: no setup wiring, and the hook's raw-score merge. Ask whether the documented config already covers their need.
  - [x] Branch from main after `ranking-limit-and-diversity` is merged; force-add this plan; archive `ranking-limit-and-diversity` here.
- [x] Phase 2: Acceptance as failing tests first (`it.fails` until fixed)
  - [x] Guard (plain `it`, documents today): standard install layout, vault `.claude/.vault` (read-write primary) with `federation.sources: [{label: docs, path: ../../.documentation}]`. `search_hybrid` returns one list with `source` labels from both, and a docs-only answer can rank #1. Reverse direction too: the docs tree as a `--read-only` primary with the vault as a source. Its index lands under the docs index dir's `sources/`, which is self-ignored since `docs-tree-hygiene`.
  - [x] **Convenience:** with `federation.project_docs: true` (name to be decided) in the vault's schema and no `sources` entry, the project's docs tree (hewtd `docs_root`, else `.documentation`, found from `projectRoot`) joins as source `docs`. `false`/absent: not added. Never added twice when also listed in `sources` (dedupe by real path, as `loadFederation` already does for duplicates).
  - [x] **Prompt hook:** when the vault's federation includes the docs tree, `hooks/vault-context.js` gets one calibrated list. It makes one federated CLI call (`search --source primary --source docs`, i.e. `runSourceSearch`), not two `search` calls merged by raw score (`searchSources`, `hooks/vault-context.js:129-137`). Without federation the hook behaves exactly as today. Test with the hook's own entry point and a fixture project.
  - [x] **Score comparability:** on a fixture where the vault and docs both hold a near-answer, the merged order matches `mergeSources`' calibrated keys, not raw scores (assert the hook's order equals `search_hybrid`'s).
- [x] Phase 3: Wiring
  - [x] `federation.project_docs` in `src/core/federation.ts` `loadFederation` (~47-100), reusing `relatedRepos`' docs-root resolution (`docs_root` / `docs_path` / `.documentation`, kept inside the repo). Default: **off** (user, 2026-12-03), and documented. Revisit after the reporter measures.
  - [x] The schema default comment block (`src/core/schema-default.ts` ~200-216) gets the key and the vault+docs example.
  - [x] (skipped: reconcile.js has no output path for a hint, more than a few lines) Optional: `hooks/reconcile.js`, which already adds the `semantic-memory-docs` entry, prints a one-line hint when both servers exist and `project_docs` is unset. It never edits the user's schema unasked.
- [x] Phase 4: Prompt hook merge
  - [x] In `hooks/vault-context.js`: if the write vault's federation covers every other configured source, call the CLI once with `--source` (and `primary`) and use its labelled, merged hits. Else keep `searchSources`. The latency budget stays within the hook's existing 30 s per-call cap. Measure the warm-path p95 of one federated call vs two parallel calls, and record it.
- [x] Phase 5: Measure
  - [x] (covered by Phase 8, user 2026-12-08: Phase 8's fresh gate and all-sets no-slippage run measure the same thing, stricter, after the bump) `npm run eval` and fresh `BAND=1 bash scripts/gate-release.sh 1.32.0`: with the setting off, every count identical to `ranking-limit-and-diversity`'s final gate (its notes.md).
  - [x] By hand on this repo (vault `../sidekick-test-vault` per `.mcp.json`, docs `.documentation`): 10 questions, merged list vs the two separate lists. Record where the merge helps or hurts. Also record the extra cost: the docs tree is indexed a second time under the vault's index dir; note disk and first-build time.
- [x] Phase 6: Release prep for the single release: bump all five version fields to 1.33.0 (package.json, both `.claude-plugin/marketplace.json` fields, `.claude-plugin/plugin.json`, AGENTS.md frontmatter) and the lockfile (`npm install --package-lock-only --ignore-scripts`); turn CHANGELOG `## [Unreleased]` into `## [1.33.0] - <date>` covering all three plans.
- [x] Phase 7: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY) -- reviewed the branch diff: no scratch files, debug logging, commented-out code or dead code; nothing to remove
- [x] Phase 8: Validate success through comprehensive testing (MANDATORY)
  - [x] Every Phase 2 test passes as plain `it`.
  - [x] **Unit:** `loadFederation` with `project_docs` (true, false, absent, the docs tree missing, docs_root escaping the repo, duplicate with `sources`, label collision with an existing `docs` source); the hook's choice between federated and per-source search.
  - [x] **Integration / e2e:** the MCP server over stdio with the built CLI, in both directions; the prompt hook run as Claude Code runs it (stdin JSON) on a fixture project with both servers in `.mcp.json`.
  - [x] **Regression:**
    - existing federation tests: `test/integration/federation-sources.test.ts`, `federation-notes.test.ts`, and the long-term/cold ones;
    - related_repos behaviour unchanged;
    - `read_note` with `source` still refuses paths outside a source;
    - telemetry labels `label:path` (`search.ts` logSearch).
  - [x] **Edge cases:**
    - the vault inside the docs tree, or the docs inside the vault (no recursion, no double counting);
    - the docs tree still indexing (the primary answers alone, with the existing "still indexing" note);
    - a different embedding model per tree (sources share the primary's embedder: the source index is rebuilt with it; verify, and document);
    - outage-silence mode (hook stays silent).
  - [x] Lint, build, `npm test` (1400 pass; skill-loop-cron flaked under load, passes alone), `npm run eval` (300 pass, 6 expected fail), gate PASS.
  - [x] Independent review of `git diff main...HEAD` (`claude -p --setting-sources "" --tools ""`). Fix what it confirms; record rejections.
  - [x] **No slippage (user, 2026-12-03):** a fresh (no `--cache`) same-run `scripts/eval-against-release.sh 1.32.0 local` and the gate's table: every count for local (hybrid/semantic @1 @3, multi @1 @3 @8, cov, negatives flagged) is >= 1.32.0's and dominance is <= 1.32.0's, on every set and arm. The gate's one-question band is not enough here: any drop, even one question, is re-measured once fresh, then investigated and either fixed or recorded under "Errors Encountered" with the question ids and cause. Put the full table in notes.md under "## Eval results: no-slippage check".
- [x] Phase 9: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [x] `.documentation/operational/federation-guide.md`: a "vault + docs tree in one list" section (both directions, `project_docs`, cost of the second index).
  - [x] `.documentation/reference/configuration-reference.md`: `federation.project_docs`.
  - [x] `.documentation/architecture/injection-points.md`: the prompt hook's federated path.
  - [x] `README.md` federation paragraph; `docs/smart-middle-activation.md` and `docs/corpora-json.md` if they describe two separate searches (they carry a "superseded" banner; check before editing).
  - [x] `src/core/help/topics.ts` federation topic; the `semantic-first` / `vault-first` skills (`skills/`) if they tell agents to search the vault and docs servers separately.
  - [x] `CHANGELOG.md` 1.33.0 section (all three plans); add `.documentation/changelog/v1-33-0-vault-docs-federation.md`.
  - [x] `npx hewtd maintain --quick`; never hand-edit INDEX.md or REGISTRY.md.

## Key Questions
1. Default for `project_docs`: off (user, 2026-12-03). On would re-index every project's docs tree a second time under the vault.
2. Should the federated source reuse the docs server's own index dir instead of building a second one? It would save the double build. But it shares derived state between two server processes, and the index lock (`index.lock`) has to be honoured. Out of scope unless Phase 5's cost numbers demand it; record them.

## Decisions Made
- Queued after `ranking-limit-and-diversity`: shared code in `search.ts` and `federation-merge.ts`.
- One release for all three plans (orchestrator, 2026-12-03), reading the user's "we will publish the release after the last one": **1.33.0**, published after `vault-docs-federation` merges. Main stays at 1.32.0 until then, because `claude plugin update` reads the marketplace version from main: `docs-tree-hygiene` and `ranking-limit-and-diversity` write CHANGELOG entries under `## [Unreleased]`, and `vault-docs-federation` Phase 6 bumps all five fields and turns `[Unreleased]` into 1.33.0. Every gate compares against 1.32.0, the last published release, passed explicitly.
- Issue comments deferred to the single release comment (orchestrator, 2026-12-03): it carries the verification results, the #110 questions for the reporter, and the note that the tester must measure with `usage_boost.enabled: false` until 1.33.0 is installed.

- Validation consolidated (user, 2026-12-08: "more time efficient without sacrificing effectiveness"): the full suite (`npm test` + `npm run eval`) runs only in Phase 3, Phase 8 and Phase 9 (Phase 9 edits `topics.ts`, skills and `.documentation`, which the real-corpus eval and the release comparison read). Phases 4, 6 and 7 run lint, build and the tests related to what they touched; Phase 5 drops its eval and gate (Phase 8 measures it fresh). Phase 8's fresh gate and no-slippage run are unchanged.

## Errors Encountered
- PR #114 CI: `real-corpus-eval` beforeAll timed out at 600 s. On main it already took 587 s of 600 in CI, and this plan's docs grew the corpus. The hook timeout is raised to 1200 s (afterAll 60 s). It passes alone in about 80 s. This is headroom, not a regression.
- Phase 9 full `npm run eval`, run twice: `real-corpus-eval.test.ts` beforeAll hook timed out at 600 s (index build) when the whole directory ran in parallel, 284 pass / 5 expected fail / 17 skipped. Alone the file passes in 78 s (16 pass, 1 expected fail), so no floor moved. Load flake of the real-corpus index build under the full eval; not on the known list.
- Phase 9 `npm test`: `test/e2e/stdin-eof.test.ts` failed once under load (known flake), passes alone.

## Status
**Phase 9 done** (docs: federation guide section, configuration reference, injection points, README, federated-search help topic, semantic-first skill, CHANGELOG, v1-33-0-vault-docs-federation changelog doc, AGENTS.md regenerated at 1.33.0; hewtd maintain --quick run). Plan complete; run /plan-status.

**Phase 8 done** (full suite, eval, fresh gate vs 1.32.0 PASS, no slippage: every count identical, notes.md). Next: Phase 9 (docs).

**Phase 7 done** (cleanup review found nothing to remove). Next: Phase 8 (validate).

**Phase 6 done** (all five fields and lockfile at 1.33.0, CHANGELOG [1.33.0] - 2026-12-08 with #105 entry; `--version` prints 1.33.0). Next: Phase 7 (cleanup).

**Phase 5 done** (by-hand measure, notes.md "Eval results: Phase 5"; merge helps mixed/vault questions, adds one off-topic vault hit to docs questions; second index 23.9 MB, ~42 s first build). Next: Phase 6 (release prep).

**Phase 4 done**: `searchSources` in hooks/vault-context.js makes one federated CLI call when the write vault's federation covers every other configured source (matched by real path; dist/core/federation.js added as a tsup entry), else the old per-source merge; also the fallback when the federated call fails or times out. The last it.fails is a plain it, plus a no-federation test. Next: Phase 5 (by-hand measure).

**Phase 1**: investigation done (notes.md); Phase 1 done (branch cut from main after PRs #112 and #113 merged, plan committed, ranking-limit-and-diversity archived). Phase 2 done (acceptance tests in test/integration/vault-docs-federation.test.ts: guards pass, 3 `it.fails` for project_docs, docs_root resolution and the hook's federated path). Phase 3 done (`project_docs` in loadFederation via shared `docsTree`; schema comment; two of three it.fails now plain `it`). Next: Phase 4 (hook; its it.fails flips there).

---

## On Completion
    /plan-status
    /archive-plan vault-docs-federation
