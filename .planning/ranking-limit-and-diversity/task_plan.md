# Task Plan: ranking that holds at every limit, opt-in result diversity, opt-in corpus-statistics exclusion (#107, #111, #108 setting)

## Goal
Three ranking changes, each measured on its own and gated:
1. **#107, cause 1 (found 2026-12-03): usage-boost drift.** On a server with telemetry on, `--read-only` included, every `read_note` counts as a citation (`loadCitationCounts`, `src/core/usage-boost.ts`, which counts every `selection` event, correlated or not). The boost reloads every 15 s (`CITATION_TTL_MS`, `src/mcp/context.ts:716`). An eval or agent loop that searches and then reads re-ranks its own later searches: 45 reads reordered 14 of 15 queries at a fixed limit (notes.md). Measurements must be deterministic, and the eval must never feed itself.
2. **#107, cause 2: pool growth.** `search(q, k)` is the first k of `search(q, K)` for every k ≤ K up to a documented ceiling (at least 30), across `search_hybrid`, `search_semantic` and CLI `search`. Today the guarantee stops at 8, and `search_hybrid`'s default limit of 10 is already past it.
3. **#111.** An opt-in diversity step stops several near-duplicate same-topic notes from pushing the canonical doc out of the top 3. It reuses `fold`'s `also_in`. It is on by default only if it passes the held-out gate.
4. **#108 (setting half).** An opt-in `path_class` rule flag keeps a folder out of BM25 corpus statistics: the folder stays searchable without shifting unrelated keyword scores.

Ships in the single **1.33.0** release with `docs-tree-hygiene` and `vault-docs-federation` (orchestrator, 2026-12-03); starts after `docs-tree-hygiene` merges. No version bump here; the gate compares against 1.32.0, the last published release. Branch `feat/ranking-limit-and-diversity`.

**Out of scope:** #105 (plan `vault-docs-federation`, queued after this one because both touch `src/mcp/tools/search.ts`); the docs half of #108/#109 (plan `docs-tree-hygiene`).

## Phases
- [x] Phase 1: Verify and plan (notes.md holds the findings, repro numbers and design)
  - [x] Issue comments deferred to the single release comment (orchestrator, 2026-12-03). Its content:
    - **#107:** the drift finding first. Until the release, the tester should set `usage_boost: {enabled: false}` in the docs tree's `vault.schema.yml` (or `telemetry.enabled: false`) for any measurement, and re-measure 4 vs 8 with it off. Then our sweep. Limits 4 and 8 agree, 8 vs 10 differs on 5 of 15 queries, 10 vs 30 on 13 of 15. Ask for the query and an anonymised doc set for "#1 at 4, outside the top 8 at 8": that pair should be identical, so something else differed (client, index generation, a reranker, federation).
    - **#111:** confirm the shape, and ask for a small repro: a canonical doc, 3-5 same-topic notes and the questions, in `{id, tier, q, facets}` JSONL.
  - [x] Branch from main **after `docs-tree-hygiene` is merged** (merge, don't rebase). Force-add this plan. Archive `docs-tree-hygiene` here.
- [x] Phase 2: Acceptance as failing tests first (`it.fails` until fixed)
  - [x] **#107 prefix property to 30:** extend `test/retrieval-eval/limit-stable.test.ts`. For every k in {1, 3, 5, 8, 10, 20, 30}, `search(q, k)` == first k of `search(q, 30)` (paths and scores to 6 places). Arms: `search_hybrid`, `search_semantic`, CLI `search`, federated `search_hybrid` (`sources: [...]`) and reranker-on (if the model is cached; else skipped with a reason). Use the same 10 queries plus the 5 extra from `repro/r107.mjs`. (`repro/` was never committed: the 5 extras are 5 new queries written into the test; federated arm uses test/fixtures/vault as the source; reranker arm runs because the cross-encoder is cached.)
  - [x] **#107 default limit:** `search_hybrid` with no `limit` == first 10 of `limit: 30`.
  - [x] **#111 crowding fixture** (built by us; no repro attached): one canonical doc on a topic plus 4 short, correct, same-topic notes, with 6 questions whose expected answer is the canonical doc. On main, the canonical sits at #4 for at least 3 of them. With `ranking.diversity` on, it is in the top 3 for all 6, and each collapsed note appears in the canonical's `also_in` (or below it under MMR). Default off: byte-identical to main.
  - [x] **#108 corpus-statistics fixture:** a tree plus a large generated-table folder (a few thousand lines of lookup tables). On main, at least one unrelated query's top 3 differs from the tree without the folder. With `path_class: [{glob: "tables/**", multiplier: 0.7, corpus_stats: false}]`, every unrelated query's top 3 equals the no-folder tree, and a table-specific query still returns the table.
  - [x] Guards (plain `it`): with all new settings at default, the release gate counts at limit 8 are identical to 1.32.0 (`docs-tree-hygiene` changed no ranking). Done as: crowding.test.ts pins diversity-off == absent byte-for-byte; the count identity itself is the gate-release comparison (Phase 3/8), as this phase changed no src.
- [x] Phase 3a: #107 cause 1: deterministic measurement and no self-feeding
  - [x] Acceptance (written with the fix, verified to fail without the env line): a stdio `--read-only` server; run search, read the #3 hit ×3 per query, wait > 15 s; the eval's arms (`openEval`, both in-process and `via` CLI, `src/core/retrieval-eval/runner.ts:46-60`) return identical rankings before and after.
  - [x] The eval's `via` mode spawns `--read-only` with telemetry ON (runner.ts:53). Pass a flag that disables telemetry and usage boost for eval runs (e.g. `--no-telemetry`, or an env var the server honours), matching the in-process arm (`telemetry: false`).
  - [x] Decided (user, 2026-12-03): option (b), correlated-only on read-only servers, documented, gated on the held-out eval. Original question: should a `--read-only` server apply usage boost from its own log by default? Options: (a) keep it (today) and document it loudly; (b) on read-only servers, count only `correlated: true` selections; (c) default the boost off for read-only servers. Recommend (b) plus documentation, gated on the held-out eval. Record the decision.
  - [x] `semantic-memory eval` prints the usage-boost state in its report header, so a measurement says whether it was clean.
- [x] Phase 3: #107 cause 2: a limit-independent ranking
  - [x] Read `.planning/.archive/limit-stable-ranking/` and #87 in full first, and record which still applies now that `coverage_weight` defaults to 0 (`src/core/rank.ts:27`).
  - [x] **Design candidate 1:** rank the head from the fixed pool of 24 exactly as today, so k ≤ 8 is byte-identical. Ranks 9 and below come from one fixed larger pool (e.g. 90, constant, not `limit * 3`), with the head's docs removed, so the tail never depends on `limit`. Ceiling = that pool's doc yield. Above the ceiling, document that the prefix property stops. Record the head size and ceiling, with measurements. **Wrinkle:** tail scores are normalised over a different pool, so scores may not stay sorted across rank 8/9. `fold`, `withConfidence` and `mergeSources` consume the whole list, and the Phase 2 test asserts scores. Either renormalise the tail to sit at or below the head's last score, or accept and document a non-monotone list. Check those three consumers.
  - [x] **Alternative to measure against it:** one fixed pool `max(50, ...)` for everything (the reporter's proposal). It changes k ≤ 8 and, per #87, raised dominance. Adopt it only if it passes the gate.
  - [x] Implement in both pipelines: `hybridRanked` (`src/mcp/tools/search.ts:174-200`), `semanticRun` (~105-116), and the CLI twin `openSearch` (`src/cli/search.ts` ~153-176). Plus `candidatePool` / `CANDIDATE_POOL` (`src/core/bm25.ts`). The reranker slice `max(RERANK_TOP, limit)` (search.ts:196) must stay limit-independent up to the ceiling.
  - [x] Measure: `npm run eval` + fresh `BAND=1 bash scripts/gate-release.sh 1.32.0`: PASS, every count identical at limit 8 (notes.md). Limit 10: the gate has no limit option, so not measured; ranks 1-8 equal limit 8 by construction.
- [x] Phase 4: #111: opt-in diversity
  - [x] `ranking.diversity` in `vault.schema.yml` (`src/core/rank.ts` `RankingConfig` + `loadRanking`), off by default (`diversity: {enabled, threshold}`, threshold 0.8). Chose (a). Options to measure on the fixture, train splits only:
    - (a) **near-duplicate collapse:** a lower-ranked result whose best-chunk embedding has cosine ≥ τ with a higher-ranked result on the same topic folds into that result's `also_in`, and the higher result keeps its position. Reuses `fold` (`src/core/fold.ts`), which already merges copies and pointers into `also_in`.
    - (b) **MMR** over the candidate pool, with λ.
    Recommend (a): it never drops an answer (the note stays reachable via `also_in`), and it matches the issue's "also:" proposal.
  - [x] The step runs where `fold` runs, on the limit-independent ranked list, in every arm (MCP section and doc granularity, CLI, each federated source before merge), so it cannot reintroduce #107. Done in `shape` (MCP, per source before merge) and the CLI twin; the tail trigger now counts the page after fold and collapse. MMR not built.
  - [x] Which doc owns a collapsed group: the higher-ranked one by default. Optionally prefer the longer or more-linked doc as "canonical"; measure, don't assume. Higher-ranked owns: the 4 notes collapse into the best-ranked note, the canonical keeps its own slot (collapsed notes are in that note's `also_in`, not the canonical's). Longer-doc preference not built.
  - [x] Gate: held-out sets and real-corpus eval with it on. If it passes (no @1/@3 loss, dominance not up), record that; it still ships opt-in in 1.33.0 (orchestrator, 2026-12-03) (defaulting it on is a later decision). Numbers: notes.md "Eval results: Phase 4". The gate is NOT clean: multi-hub held-out loses 1 at @3. Either way it ships opt-in, like `lexical_agreement`.
- [x] Phase 5: #108: `corpus_stats: false` on a `path_class` rule
  - [x] **First, find the mechanism on the fixture.** Down-weighted docs move other docs two ways: they shift corpus statistics (idf, avgLen), and they take candidate-pool slots, since `adjust` runs after `vectorIndex.search(…, pool)` and `bm25.search(…, pool)`. Measure each (done: notes.md "Eval results: Phase 5"; statistics explain 1 of the 3 moves, table content matching explains 2, slots none): (1) statistics only: build BM25 with the folder's chunks in the statistics but never returned; (2) slots only: return the folder but compute the statistics without it. Build `corpus_stats` only if (1) explains the losses; if (2) does, the fix is to apply `path_class` before pool truncation. The same slot effect may bear on #111: record it.
  - [x] `PathClassRule` gains `corpus_stats?: boolean` (`src/core/path-class.ts:19-22`, loader). `Bm25Index.addDoc` takes a `stats` flag: such a doc's chunks don't count in `df`, `chunkCount` or `totalLen` (`src/core/bm25.ts` ~95-125, and `removeDoc`). They are still scored, with the corpus idf (unseen terms use df 0 → max idf; decide whether to floor it, and test). `presenceDf` / `has` are unchanged (the doc is still searchable).
  - [x] `bm25SelfTop` is computed from the statistics docs only. The cached `meta.bm25SelfTop` is invalidated when the flag set changes: add the flagged globs to `parserInputs` (`src/core/index-store.ts:34`) or to the self-top cache key; decide and test.
  - [x] Apply in all three BM25 build sites: server context, CLI `openSearch` (`src/cli/search.ts` ~142) and federated sources.
  - [x] Measure on the fixture and the real corpus. Default unchanged (flag absent = today).
- [x] Phase 6: Release prep: NO version bump (orchestrator, 2026-12-03); all five version fields stay 1.32.0 (`vault-docs-federation` bumps). Entries go under CHANGELOG `## [Unreleased]`. Done: CHANGELOG [Unreleased] header and closing note cover #107, #111, #108; all five version fields verified at 1.32.0.
- [x] Phase 7: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
  - [x] (deleted: probe superseded by the Phase 2 tests; no MMR/pool variants exist in src) `repro/r107.mjs` is folded into the Phase 2 test or deleted; abandoned pool/MMR variants removed.
- [x] Phase 8: Validate success through comprehensive testing (MANDATORY)
  - [x] Every Phase 2 test passes as plain `it`.
  - [x] **Unit:**
    - pool head/tail split (head == today at k ≤ 8; tail independent of limit; head docs never repeated in the tail);
    - `Bm25Index` with `stats: false` (df/chunkCount/totalLen unchanged by the doc; the doc still scored; `removeDoc` symmetric; re-add with a changed flag);
    - the diversity collapse (τ boundary; chains A≈B≈C fold into one owner; an owner outside the list never absorbs; off == identity);
    - `loadRanking` / path-class loader validation (bad values fall back to defaults with a warning).
  - [x] **Integration / e2e:**
    - prefix property over stdio, with the built CLI as an MCP server (not only in-process);
    - CLI `search --limit 4/8/10/30` on this repo's `.documentation`;
    - federated merge still prefix-stable (`mergeSources`, `src/core/federation-merge.ts`).
  - [x] **Regression:**
    - the #85 example shape (a doc that moved with the limit);
    - #87's dominance count at limit 8 unchanged;
    - `lexical_agreement` and `clause_weight` interplay unchanged when off;
    - `fold`'s existing `also_in` tests.
  - [x] **Edge cases:**
    - a vault with fewer docs than the head;
    - limit > the ceiling (documented behaviour, no crash);
    - every candidate in one near-duplicate group;
    - a flagged folder holding the only doc with a query term;
    - a flag toggled between restarts (warm start must not reuse a stale self-top).
  - [x] Lint, build, `npm test`, `npm run eval`, fresh `BAND=1 bash scripts/gate-release.sh 1.32.0`, real-corpus eval; p95 latency measured fresh (a larger tail pool costs time: record it).
  - [x] Independent review of `git diff main...HEAD` (`claude -p --setting-sources "" --tools ""`, given the code, not our conclusions). Fix what it confirms; record rejections.
  - [x] **No slippage (user, 2026-12-03):** a fresh (no `--cache`) same-run `scripts/eval-against-release.sh 1.32.0 local` and the gate's table: every count for local (hybrid/semantic @1 @3, multi @1 @3 @8, cov, negatives flagged) is >= 1.32.0's and dominance is <= 1.32.0's, on every set and arm. The gate's one-question band is not enough here: any drop, even one question, is re-measured once fresh, then investigated and either fixed or recorded under "Errors Encountered" with the question ids and cause. Put the full table in notes.md under "## Eval results: no-slippage check".
- [ ] Phase 9: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [ ] `.documentation/operational/retrieval-tuning-guide.md`:
    - the new prefix ceiling;
    - `ranking.diversity`, and when to use it (the #109 crowding case);
    - `corpus_stats: false` (the #108 case), replacing the "not available" line written in 1.33.0.
  - [ ] `.documentation/reference/configuration-reference.md`: `ranking.diversity` and `path_class[].corpus_stats`.
  - [ ] `.documentation/reference/mcp-tools-reference.md`: the `limit` guarantee; `also_in` from diversity collapse.
  - [ ] `src/core/schema-default.ts`: commented examples for both settings.
  - [ ] `src/core/help/topics.ts` (the candidate-pool mention); `test/unit/help-coverage.test.ts` passes.
  - [ ] KB facts:
    - update `.documentation/knowledge-base/facts/a-candidate-pool-sized-by-limit-makes-ranking-depend-on-limit.md` (the guarantee now reaches the ceiling);
    - new gotcha: "`path_class` does not protect corpus statistics". `## Instead`: `corpus_stats: false`.
  - [ ] Add to `CHANGELOG.md` `## [Unreleased]`; add `.documentation/changelog/v1-33-0-ranking-limit-and-diversity.md`.
  - [ ] `npx hewtd maintain --quick`; never hand-edit INDEX.md or REGISTRY.md. Re-run `npm run eval` after the docs (our own docs are a gate corpus).

## Key Questions
1. Head/tail split or one bigger pool? Head/tail gives no change at k ≤ 8 and no dominance risk, but scores may not be monotone across the join (Phase 3 wrinkle). Open: decide on Phase 3 numbers and the consumer check.
4. Usage boost on read-only servers: correlated-only (b) (user, 2026-12-03).
2. Diversity by collapse or MMR? Recommend collapse into `also_in`. Decide on Phase 4 numbers.
3. Default `ranking.diversity` on? No: opt-in in 1.33.0 (orchestrator, 2026-12-03); record the gate numbers for a later decision.

## Decisions Made
- #107, #111 and #108's setting share one plan: they all touch `hybridRanked`, its CLI twin, `bm25.ts` and the release gate, and #111 must sit on #107's limit-independent list.
- One release for all three plans (orchestrator, 2026-12-03), reading the user's "we will publish the release after the last one": **1.33.0**, published after `vault-docs-federation` merges. Main stays at 1.32.0 until then, because `claude plugin update` reads the marketplace version from main: `docs-tree-hygiene` and `ranking-limit-and-diversity` write CHANGELOG entries under `## [Unreleased]`, and `vault-docs-federation` Phase 6 bumps all five fields and turns `[Unreleased]` into 1.33.0. Every gate compares against 1.32.0, the last published release, passed explicitly.
- Issue comments deferred to the single release comment (orchestrator, 2026-12-03): it carries the verification results, the #110 questions for the reporter, and the note that the tester must measure with `usage_boost.enabled: false` until 1.33.0 is installed.

## Errors Encountered
- Phase 3 first design (head 8 + tail from pool 90) dropped before commit: fold runs after the cut and could pull the pool-24 ranks 9+ into the page at k<=8, breaking the prefix. Final: head = the whole pool-24 list, tail only when the head has fewer docs than `limit`.
- search_semantic's head is 7 docs on the first failing query (24 chunks fold to 7 docs), so a fixed `limit > 8` trigger broke the prefix; the trigger is `head.length < limit`.
- Phase 8: real-corpus-eval's beforeAll timed out at 600 s in the full `npm run eval` (host load 11-22 during the run; known load flake); alone it passes (16 passed, 1 expected fail).
- Phase 8: the warm-start flag-toggle edge is covered at the mechanism (`parserInputs` includes flagged globs, unit-tested in path-class.test.ts), not by a restart test with a real warm index.

## Phase 5 decisions
- Mechanism: of the 3 Phase 2 moves, 1 is a statistics move and 2 are tables legitimately matching (the generated rows reuse the tree's words). A rule with `results.exclude` (statistics kept, never returned) reproduces the statistics move and not the other 2; the flag fixes it with the tables still taking pool slots, so slots are not a mechanism here and `path_class` stays after pool truncation. The test now compares the top 3 non-table docs (limit 8, tables filtered), which isolates statistics.
- Stats-less docs are scored with the corpus idf; a term only they hold has df 0 (idf at its maximum), kept as a query term through a separate `statlessDf`. No idf floor: the maximum is log(2N+1), bounded. `cover()` ignores such terms (it reads the statistics df).
- The flag set is in `parserInputs`, so a toggle re-parses and drops the cached `bm25SelfTop`; `bm25SelfTop` samples only docs in the statistics.

## Phase 4 decisions
- Collapse (a), higher-ranked owns, greedy in rank order. `VectorIndex.bestChunkCosine` compares the two docs' best body chunks for the query. Threshold 0.8 chosen on train splits and the crowding fixture only: 0.85 leaves the fixture's canonical at #4; 0.75 and below lose train answers (multi-hub train @3 -1 at 0.75, -2 at 0.7; real train sem@3 -1).
- The Phase 3 tail trigger (`head.length < limit`) broke the prefix once collapse shrank the page (crowding fixture, k=8 vs 30): it now counts docs after fold and collapse. This also covers the fold corner noted in Phase 3.

## Phase 3 decisions
- Coverage: `coverage_weight` defaults to 0 so #87's breadth leak is off by default; the tail does not touch the head, so dominance at limit 8 cannot move (gate: 34 vs 34 / 29 vs 29).
- The reranker reranks `min(RERANK_TOP, head length)` docs for limit <= 30 (as before for a head under 30), so the head's order does not depend on the tail.

## Phase 3a decisions
- Env var, not `--no-telemetry`: `eval --via mcp --server <older release>` (eval-against-release.sh) must still launch; old builds ignore the env and are measured as before.
- `telemetry: false` now also turns the usage boost off in `buildContext` (it only skipped logging before). Federated source contexts pass `telemetry: false`, so a source's own old log no longer boosts its hits (sources never wrote a log; effect only where a legacy log pre-exists). Held-out gate for correlated-only: Phase 8 fresh gate/no-slippage (eval corpora have no selection log).

## Status
**Phase 8** done (validation: no slippage vs 1.32.0 on all 16 sets, cli and mcp; fresh gate PASS; two review fixes). Next: Phase 9 (documentation pass).

---

## On Completion
    /plan-status
    /archive-plan ranking-limit-and-diversity
