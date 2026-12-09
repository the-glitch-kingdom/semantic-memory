# Task Plan: fast-ci, PR CI under 2 minutes, heavy tests out of band

## Goal
PR CI finishes in under 2 minutes of wall-clock time, from push to every check green (user, 2026-12-09). The heavy tests (real corpus indexes, multi-server e2e) and the retrieval eval never run in CI and never run on every change. They run out of band at fixed points: a plan's final validation when search, ranking, indexing or the hooks changed, and before every publish.

Today CI takes 35 min: `npm test` 13 min plus `npm run eval` 21 min, one job (run 48229405000). It was under 2 min until 2026-11-07. Of the test time, 13 files of 60 s or more account for 77%, and 122 files under 5 s for 2% (notes.md).

## Phases
- [x] Phase 1: Plan and setup (branch `chore/fast-ci` from main 4b79cd0; commit the archived `vault-docs-federation` plan with this plan)
- [x] Phase 2: Test tiers
  - [x] `vitest.config.ts` gets three named projects with the shared settings (globals, testTimeout, globalSetup, setupFiles):
    - `fast`: `test/**/*.test.ts` minus `test/retrieval-eval/**` and the HEAVY list.
    - `heavy`: the HEAVY list.
    - `eval`: `test/retrieval-eval/**`.
  - [x] HEAVY list: the 16 non-eval files at 20 s or more in CI run 48229405000 (notes.md). It is exported from the config with a one-line comment saying why.
  - [x] Scripts:
    - `test` → `vitest run --project fast`
    - `test:heavy` → `vitest run --project heavy`
    - `eval` → `vitest run --project eval`
    - `test:full` → `npm test && npm run test:heavy && npm run eval`, sequential, since overlap causes the known load flakes.
  - [x] `npx vitest run <file>` and `npx vitest related` still reach a file in any tier.
  - [x] Guard (fast tier): every HEAVY entry exists, and no HEAVY entry also matches `test/retrieval-eval/**`. Otherwise a rename would silently drop a test from every tier.
- [x] Phase 3: CI
  - [x] `.github/workflows/ci.yml`:
    - `lint` job.
    - `test` job: matrix of N shards running `npm run build && npm test -- --shard=i/N`, with `fail-fast: false`.
    - `smoke`: unchanged.
    - No eval step.
    - A `timeout-minutes` on each job, so a hang fails fast.
  - [x] Choose N from a real CI run. Push, read the per-job times, adjust. Target: the slowest job under 2 min, `npm ci` and build included.
  - [x] Record per-job wall times of the final run in notes.md.
- [x] Phase 4: When the heavy tiers run (the "use them properly" rule, user 2026-12-09)
  - [x] `.claude/rules/operational-runbook.md` gets a "Test tiers" section:
    - While iterating: targeted tests (`npx vitest run <files>`, `vitest related`).
    - Before every commit: `npm test`.
    - Once per plan, in its final validation phase, and only if the plan touched src/core search/ranking/indexing, `hooks/` or the eval: `npm run test:full`.
    - Before every publish: `npm run test:full` and the release gate.
    - Never in CI.
  - [x] `.claude/rules/persistent-planning.md`: plan validation steps follow the tiers.
- [x] Phase 5: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
- [x] Phase 6: Validate success through comprehensive testing (MANDATORY)
  - [x] `npm test` runs exactly the fast files. Check the file count, and that no HEAVY or retrieval-eval file is run.
  - [x] `npm run test:heavy` runs exactly the 16 HEAVY files. `npm run eval` runs the 31 eval files.
  - [x] Coverage: the three tiers together are every test file, once each (170 + 31 = 201). Compare `--project` listings, via `vitest list` or the run summaries, against `test/**/*.test.ts`.
  - [x] The guard test fails when a HEAVY path is renamed (check by hand: rename a path in a scratch copy of the list, see it fail).
  - [x] `npm run test:full` green once: the full out-of-band run (load flakes re-run alone).
  - [x] CI on the PR: every job green, with the slowest job and the overall wall time under 2 min. Record the times.
  - [x] Lint and build.
- [x] Phase 7: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [x] `.documentation/testing/tests-and-validation.md`: the three tiers, their commands, when each runs, and what CI runs.
  - [x] `.documentation/deployment/release-process.md`: `npm run test:full` before publish; CI no longer runs the eval.
  - [x] `.documentation/operational/retrieval-eval-guide.md`: the eval runs out of band, not in CI.
  - [x] `.documentation/troubleshooting/troubleshooting.md`: check any CI or test-command mention. (checked: none describes CI or the test commands; nothing to change)
  - [x] `CHANGELOG.md` `## [Unreleased]`: the CI and test-script change.
  - [x] `npx hewtd maintain --quick`; never hand-edit INDEX.md or REGISTRY.md.

## Key Questions
1. Where do the heavy tests run? Out of band, never in CI (user, 2026-12-09), and not on every change.
2. Is the 2-min target wall clock or runner minutes? Wall clock, so parallel jobs are allowed (user, 2026-12-09).

## Decisions Made
- Heavy tiers out of CI and out of the per-change loop (user, 2026-12-09: "NOT run them every time we change a file"). Coverage before a release is unchanged, because `test:full` plus the gate run before every publish.
- The HEAVY cut sits at 20 s per file in CI. It leaves 154 fast files (about 480 s of CI test time) for the shards. Tune it only if a shard can't get under the target.
- sm mode, matching every earlier plan in this repo (auto-detect said lg).

## Errors Encountered
- `npm run test:full`: `long-term-eval` hit an MCP request timeout under full-eval load. It passes alone in 116 s (known load flake class).
- The first named-job run took 121 s, with Integration at 119 s; integration was split by subject, and the next run took 88 s.
- `vitest --exclude` on the command line is ignored when projects define their own `exclude`, so the area split is done as named projects, not CLI filters.

## Status
**Phases 2-5** done; CI jobs named by area (user), run 48237354693 green in 88 s. Phases 6-7 done. Plan COMPLETE.

---

## On Completion
    /plan-status
    /archive-plan fast-ci
