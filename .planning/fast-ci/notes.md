# Notes: fast-ci

## CI timing, run 48229405000 (PR #114, 2026-12-09), ubuntu-latest
- Steps: npm ci 23 s, lint 5 s, build 11 s, `npm test` 787 s (170 files), `npm run eval` 1255 s (31 files). Total 35 min.
- Per-file times in CI, under 4-way concurrency (sum 5162 s):
  - 13 files at 60 s or more: 3964 s (77%).
  - 66 files at 5-60 s: 1093 s.
  - 122 files under 5 s: 106 s.
- Non-eval cut points:
  - 10 s: 29 slow (1498 s), 141 fast (288 s).
  - 20 s: 16 slow (1309 s), 154 fast (477 s).
  - 30 s: 8 slow (1112 s), 162 fast (674 s).
- HEAVY at 20 s: e2e/abstention-parity 585, integration/stale-code-graph 123, e2e/abstention-variants 108, integration/search-sections 82, integration/freshness-scale 81, integration/long-term-hook 59, integration/freshness 42, integration/hook-failure 32, integration/eval-no-self-feeding 28, integration/long-term-edge 28, integration/long-term-cli 25, integration/hook-multi-source 24, integration/long-term-default 24, integration/long-term-optin 24, integration/docs-tree-hygiene 23, integration/help-topics-e2e 20.
- The model download in CI takes about 1.5 s, so no cache is needed.
- CI was under 2 min in 18 runs, the last on 2026-11-07, before the retrieval-eval suite grew.

## Phase 2
- Tiers via vitest projects: `vitest list --project` gives fast 154 (+1 guard = 155), heavy 16, eval 31; every test file in exactly one tier.
- Local fast tier (8 cores): 155 files, 1201 tests, wall 117 s, summed test time 660 s, import 79 s.

## Phase 3: CI run 48236015845 (N=4)
- Run wall clock, push to all green: 85 s (was 35 min).
- Per job: lint 38 s, smoke 67 s, test 1 67 s, test 2 57 s, test 3 81 s (slowest: npm ci 23 s, build about 11 s, vitest 39 s), test 4 51 s.
- N=4 kept: the slowest job sits 40 s under the 2-min target. Dropping to 2 shards would put each test job at about 1.5-2 min.

## Named jobs (user, 2026-12-09: "test 1-4 doesn't make sense")
- Run 48236915469 with jobs by area: Integration 119 s (vitest 74 s), so the run took 121 s, over the target. Unit 76 s, E2E and regression 80 s, Type check 44 s, smoke 73 s.
- Integration is split by subject: `integration-index` (cold build, stale index, upgrade, embedder, vector, watcher; 10 files, about 70 s of test time) and `integration` (the rest; 32 files, about 113 s).
- Run 48237354693 (9c27a64): every check green in **88 s**. Unit 83 s, Integration search/federation/tools 79 s, smoke 74 s, Integration index/startup 51 s, E2E and regression 49 s, Type check 34 s.

## Phase 6: `npm run test:full` (local, 8 cores)
- Fast: 155 files, 1201 tests, 104 s.
- Heavy: 16 files, 202 tests plus 1 skipped, 359 s.
- Eval: 30 of 31 files passed (298 tests, 6 expected fail). `long-term-eval` hit an MCP request timeout under load and passes alone (2 tests, 116 s).
- Total wall clock 1739 s (29 min).
