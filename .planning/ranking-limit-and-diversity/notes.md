# Notes: ranking-limit-and-diversity (#107, #111, #108 setting)

## Key Findings (2026-12-03, main 59ddf7f, v1.32.0)

### #107: ranking changes with limit
- Pool: `candidatePool = max(CANDIDATE_POOL=24, limit*3)` (`src/core/bm25.ts`, after `Bm25Index`). It is used for both arms in `hybridRanked` (`src/mcp/tools/search.ts:182-183`), `semanticRun` (~107) and CLI `openSearch` (`src/cli/search.ts` ~156, 172).
  - Pool 24 for limit ≤ 8; 30 at limit 10 (the `search_hybrid` default, `search.ts` ~336); 90 at limit 30.
- The fusion lexical share is normalised by the best BM25 score in the pool (`fuseScores`), so scores move once the pool grows.
- Reranker slice: `max(RERANK_TOP=30, limit)` (`search.ts:196`), independent of limit up to 30.
- The existing guard `test/retrieval-eval/limit-stable.test.ts` checks only k ∈ {1,3,5} against 8.
- **Sweep (repro/r107.mjs):** 1.32.0 stdio `--read-only` over a copy of this repo's `.documentation`, 15 queries, `search_hybrid`:
  - limit 4 vs 8: **0/15 differ** (the reporter's 4-vs-8 case does not reproduce);
  - 8 vs 10: **5/15**;
  - 10 vs 30: **13/15**;
  - 4 vs 30: 7/15. Example: "what does the freshness check do on a warm start": @4 tests-and-validation, indices-and-storage, …; @30 troubleshooting, v1-9-0-…, tests-and-validation.
- Usage-boost drift (reads feed `usage_boost`, on by default):
  - **Confirmed.** The first check (0/15) was invalid: it re-searched within the 15 s citation TTL (`CITATION_TTL_MS`, `src/mcp/context.ts:716`).
  - Re-run (repro/r107.mjs plus a 16 s wait; the variant was r107b.mjs in the scratchpad): after 3 rounds of `read_note` on each query's #3 hit (45 reads), **14/15 orders changed at the same limit 8**, several #1s included. Examples:
    - "index lock is stale": troubleshooting → v1-11-0-boost-decay-fallback at #1;
    - "how are semantic and keyword scores combined": how-it-works → configuration-reference.
  - `loadCitationCounts` (`src/core/usage-boost.ts`) counts every `selection` event, correlated or not. A `--read-only` server logs to its index dir and `readSelectionLog` reads it back, so the boost applies.
  - The eval runner's `via` mode spawns `--read-only` with telemetry on (`src/core/retrieval-eval/runner.ts:53`).
  - **This is the likeliest cause of #107's 4-vs-8 report:** measurements taken at different times in a search-and-read loop.
- #87 (closed, not planned) has the prescribed order: normalise coverage against the pool so it stops rewarding breadth, gate on dominance, then raise `CANDIDATE_POOL`. Pool 60 raised dominance 36→38; on train, pool 40/60/100 gave dominance 14/14/16 vs 11. `coverage_weight` now defaults to 0 (`src/core/rank.ts:27`), so re-check whether breadth still leaks in (`applyCoverage`).

### #111: same-topic crowding
- The slot effect (down-weighted docs taking candidate-pool slots before `adjust`) may contribute too; Phase 5's mechanism check records it.
- `fold` (`src/core/fold.ts`) already merges marked copies, pointers and identical-hash sections ≥ 300 chars into an owner's `also_in`, but only exact or declared duplicates. Near-duplicate same-topic notes are not merged.
- No diversity step anywhere in the pipeline. `ranking` options: `coverage_weight`, `link_prior`, `clause_weight`, `lexical_agreement` (`src/core/rank.ts:8-18`).

### #108 setting: corpus statistics
- `Bm25Index.addDoc` (`src/core/bm25.ts` ~95-125): every chunk updates `df`, `chunkCount` and `totalLen`. The `searchable` flag only affects `presenceDf` and the joined forms. `search()` reads `df`, `chunkCount` and `totalLen`.
- `bm25SelfTop` is cached in `meta.json` (`src/mcp/context.ts:313,356,556`). `parserInputs` (`src/core/index-store.ts:34`) holds only exclude globs and fields, so a new flag must invalidate the self-top.

## Docs to touch (non-archive)
- `.documentation/operational/retrieval-tuning-guide.md`
- `.documentation/reference/configuration-reference.md`
- `.documentation/reference/mcp-tools-reference.md`
- `src/core/help/topics.ts`
- KB facts `a-candidate-pool-sized-by-limit-makes-ranking-depend-on-limit.md` and `exact-vector-search-must-return-k-chunks-not-k-docs.md` (re-read; update if the pool story changes)

## Append-Only Log
### 2026-12-03
- Sweep and drift check run; repro saved as repro/r107.mjs (temp copy of `.documentation` under os.tmpdir, index copied, so no rebuild).

### 2026-12-04: decay drifts the semantic/lexical balance with the calendar (found on PR #112)
- `adjust` applies decay to both arms before `fuseScores`, but BM25 is normalized by its top score there, so a near-uniform decay cancels on the BM25 side and shrinks only the cosine side. As `last_verified` dates age, hybrid ranking tilts toward BM25. It tipped `two-part-fixture` R91-A between 2026-11-15 and 2026-12-03 (passes with `decay.enabled: false`). The test now pins fixture ages (`pinAges`). Other fixture-based floors can tip the same way later. Not in this plan's scope unless Phase 3's fusion work touches it; consider normalizing after decay, or applying decay after fusion, in a later plan, gated.

## Eval results: Phase 2 (acceptance tests, no src change)
- `test/retrieval-eval/limit-stable.test.ts`: LIMITS {1,3,5,8,10,20,30} vs limit 30 over 15 queries; 6 `it.fails` (search_hybrid, search_semantic, cli, hybrid default limit vs first 10 of 30, federated hybrid with a vault source, reranker-on). Each verified (with `it.fails` temporarily plain) to fail on a path-order mismatch, not a setup error. Existing k<=8 guards unchanged. `repro/r107.mjs` was never committed; the 5 extra queries are new.
- `test/fixtures/crowding` + `crowding.test.ts`: canonical rank on 1.32.0 is 5 5 4 5 5 5 (>= 4 for 6 of 6; plan wanted >= 3). Diversity-on top-3 and also_in assertions are `it.fails`. Config shape used by the test: `ranking: {diversity: {enabled: true}}` (Phase 4 may change it; update the test then). Diversity off == absent: plain guard. No `last_verified` in the fixture, so decay cannot tilt it.
- `corpus-stats.test.ts`: multi-hub tree plus 4000 generated table rows (reusing the tree's vocabulary), rule `tables/** 0.7`. On 1.32.0 the folder moves 3 of 12 unrelated queries' top 3 ("schema registry compatibility mode", "single sign on setup", "which environments exist"). The `corpus_stats: false` equality is `it.fails`; the table-specific query returning a table is a plain guard (passes today as the flag is ignored). Phase 5 must still separate stats vs pool-slot mechanism: these 3 moves may be slot effects, in which case the flag alone will not turn the it.fails green.
- No decay dependence: new fixtures carry no last_verified.

## Eval results: Phase 3a
- test/integration/eval-no-self-feeding.test.ts: agent (telemetry-on --read-only stdio) searches, reads the lower twin x3, waits 16 s: its own search flips the twins; eval arms (in-process and via) return identical order before/after. Fails (arms differ) when the via env line is removed. Correlated-only unit check included.
- No ranking counts measured: eval vaults have no selection log, and the eval path never boosts now. Held-out gating of correlated-only rides on Phase 8's no-slippage run.
- Full `npm run eval`: real-corpus-eval beforeAll timed out at 600 s (host load average 30+); passed alone (16 passed, 1 expected fail). Two operating-targets tests pinned the report's first lines; updated for the new `usage boost:` line, both pass.

## Eval results: Phase 3
- Design: `appendTail` (src/core/bm25.ts). Head = the pool-24 ranked list exactly as 1.32.0; if it has fewer docs than `limit`, the docs of a pool `max(90, limit*3)` list not in the head are appended, scores scaled by headLast/tailMax when the tail outscores the head (keeps scores sorted; consumers fold/withConfidence/mergeSources see a sorted list). Same in `hybridRanked`, `semanticRun`, CLI `openSearch`; rerank slice is `min(30, head length)` for limit <= 30. Ceiling: 30 (90/3); past the head's length and 30 results the prefix property is not promised. Corner: fold dropping head docs below `limit` post-fold is not covered.
- Prior archive (limit-stable-ranking): pool 60 raised dominance (36->38, train 11->14..16); the head is left at 24, so no dominance risk. `coverage_weight` is 0 by default.
- Tests: limit-stable.test.ts 36/36 as plain `it` (all six former `it.fails`, incl. reranker and federated; the vault source's contribution to the federated arm was not separately verified). New test/unit/append-tail.test.ts.
- `BAND=1 bash scripts/gate-release.sh 1.32.0` (fresh, local == 1.32.0 on every row): no export hyb@1 90/139, hyb@3 115, multi 19/28/31, cov .60/.82/.87, dom 34, neg 43/47; export 92/139, multi 20/28/32, dom 29; mcp vs cli 0 of 186; PASS. p95 12-15 ms both sides (one run).

## Eval results: Phase 4 (opt-in diversity)
Method: a throwaway docs-only copy of `.documentation` (plus long-section and multi-hub fixtures) indexed once, `eval` in-process with `vault.schema.yml` `ranking.diversity` on/off (schema is read from the notes dir). Train = real-corpus + real-hub; held-out = the `-heldout` files, run once at the chosen threshold, never used to choose it.
- Crowding fixture (6 questions, canonical expected): off 5 5 4 5 5 5. Collapse threshold: 0.5/0.6 fold the canonical itself into a note (canonical gone), 0.7/0.75 canonical #2 for all 6, 0.8 canonical #2-#3 for all 6, 0.85 #4 for all 6, 0.9 nothing collapses.
- Train real (n 39; hyb@1/@3, sem@1/@3, dom): off 27/37, 23/31, 11. 0.7 27/38, 23/31, 11. 0.75 27/37, 23/30, 12. 0.8 27/37, 23/30, 13. 0.85 and 0.9 equal off.
- Train multi-hub + whole-answer (n 41; hyb@3, sem@3, multi@3/@8, dom): off 33, 31, 23/25, 7. 0.7 31, 29, 21/23, 8. 0.75 32, 30, 22/24, 8. 0.8 and 0.85 equal off.
- Chosen 0.8 (smallest value that fixes the fixture without a train multi-facet loss). It still costs real train sem@3 -1 and dom +2 (11 -> 13).
- Held-out at 0.8 (as measured): real-corpus-heldout + real-hub-heldout identical to off (hyb 24/33, sem 17/28, dom 17); long-section + long-section-heldout identical (29/29); multi-hub-heldout + whole-answer-heldout: hyb@3 29 -> 28, sem@3 28 -> 27, multi@3 20 -> 19, @8 24 -> 23, dom 5 = 5. For 0.7, the same held-out sets lost hyb@3 -2 (real) and -4 on multi-hub train+heldout, so 0.7 was not shipped.
- Gate verdict: NOT clean at 0.8 (one multi-facet question lost at @3 on held-out, within BAND 1; sem@3 -1 and dom +2 on real train). Ships opt-in only; do not default on. Reason it costs: multi-facet questions want several related docs in the top 3, which the collapse folds together.
- Default off: `BAND=1 bash scripts/gate-release.sh 1.32.0` after the tail-trigger change: PASS, every row identical to 1.32.0 (hyb@1 90/139, hyb@3 115, multi 19/28/31, dom 34; export 92/139, dom 29; mcp vs cli 0 of 186). p95 12-15 ms.
- Slot effect (plan asks Phase 5 to record it for #111): not separated here; collapse acts after the pool and does not return slots to it.
- Full validation (once): lint, build, `npm test` 1386 passed / 1 skipped; `npm run eval` 281 passed, 6 expected fail, real-corpus-eval beforeAll timed out at 600 s under host load (same as Phase 3a); alone it passes (16 passed, 1 expected fail).

## Eval results: Phase 5

Fixture: multi-hub plus 4000 table rows, rule `tables/** 0.7`, 12 unrelated queries, top 3 (limit 3) and non-table top 3 (limit 8, tables filtered). Arms: base (no folder), tables (rule only), flagged (`corpus_stats: false`), statsOnly (`results.exclude: tables/**`: folder in the statistics, never returned), slotsOnly (flag + `results.exclude`).
- Top 3 as returned, tables vs base: 3 of 12 move. "schema registry compatibility mode" and "which environments exist": tables themselves take ranks 2-3 in tables AND flagged arms; statsOnly equals base. That is content matching (rows reuse the tree's words), not statistics. "single sign on setup": a statistics move (statsOnly moves the same as tables; flagged equals base).
- Mechanism: statistics explain 1 of 3; slots explain 0 (the flagged arm keeps the tables in the pools and equals base on the non-table docs). So no change to where `path_class` applies (still after pool truncation). #111 slot question: not measured separately; diversity collapse acts after the pool.
- After the flag: non-table top 3 equals base for 12 of 12 (was 1 of 12 moved). Table query returns a table. Test expectation changed from raw top 3 to non-table top 3 for this reason (Phase 2's expectation assumed all 3 moves were statistics).
- Release gate, fresh `BAND=1 gate-release.sh 1.32.0`: PASS, every count identical to 1.32.0 (no-export hyb@1 90, @3 115, sem@1 76, multi 19/28/31, dom 34, neg 43/47; export 92/115/79, 20/28/32, dom 29). p95 25-33 ms both. Default (flag absent) is byte-identical by construction.
- Not measured: the flag on the real corpus (no table-like folder there; the issue's 155-question tree is not available).
- Validation once: lint, build, `npm test` (1390 passed; stdin-eof load flake passed alone), `npm run eval` (298 passed, 6 expected fail).

## Eval results: no-slippage check (Phase 8, fresh, no --cache)
Default settings, same run, `scripts/eval-against-release.sh` 1.32.0 vs local, all 8 train + 8 held-out sets (real-corpus, real-hub, long-section, long-section-hard, absent-terms, multi-hub, whole-answer, identifier-tier), cli and mcp arms. Run twice: before and after the two review fixes below; identical both times.

| run | hyb@1 | hyb@3 | sem@1 | multi@1/3/8 | cov@1/3/8 | dom | #1+rel | neg flagged | p95 |
|---|---|---|---|---|---|---|---|---|---|
| 1.32.0 cli | 188/282 | 242 | 166/282 | 40/64/68 of 85 | 0.63/0.87/0.91 | 60 | 211 | 88/101 | 13 ms |
| 1.32.0 mcp | 188/282 | 242 | 166/282 | 40/64/68 of 85 | 0.63/0.87/0.91 | 60 | 211 | 88/101 | 13 ms |
| local cli | 188/282 | 242 | 166/282 | 40/64/68 of 85 | 0.63/0.87/0.91 | 60 | 211 | 88/101 | 11 ms |
| local mcp | 188/282 | 242 | 166/282 | 40/64/68 of 85 | 0.63/0.87/0.91 | 60 | 211 | 88/101 | 13 ms |

Per set (16 sets, each run alone, pre-review-fix): all 16 sets x 2 arms have the identical count string for 1.32.0 and local (script compare: 0 diffs). No question dropped, so no re-measure or investigation was needed.

Fresh `BAND=1 bash scripts/gate-release.sh 1.32.0` (after the fixes): PASS, every row identical (plain: hyb@1 90/139, hyb@3 115, sem@1 76, multi 19/28/31 of 41, dom 34, neg 43/47; export: 92/139, 115, 79, 20/28/32, dom 29; mcp vs cli 0 of 186 differ). p95 13-15 ms both sides (the larger tail pool costs nothing measurable: the tail is built only when the page is short).

Opt-in settings (not covered by the default no-slippage run; numbers from Phase 4/5, measured on the branch, held-out as measured):
- `ranking.diversity` threshold 0.8: crowding fixture canonical in top 3 for 6/6 (off: 5 5 4 5 5 5). Train real: sem@3 -1, dom 11 -> 13. Held-out: real/long-section identical; multi-hub + whole-answer hyb@3 29 -> 28, sem@3 28 -> 27, multi@3 20 -> 19, @8 24 -> 23. Not clean, ships opt-in only.
- `path_class[].corpus_stats: false`: the multi-hub + 4000-row table fixture's top-3 non-table docs equal the tree without the folder for all 12 unrelated queries (today 3 of 12 move, 2 of them being tables ranking on content). Not measured on the real corpus (no table-like folder).

## Phase 8 review (claude -p, no tools, given `git diff main...HEAD -- src`)
Confirmed and fixed: (1) `semanticRun` decided on the tail before the date/status/tier/domain filters, so a filtered search_semantic page at limit 8 could come up short where limit 30 did not; filters now run inside `pooled`, as in `hybridRanked`. (3) `appendTail` scaled by last/top, which zeroes or flips a tail when the head's last score is <= 0; it now shifts the tail instead (unit test added).
Rejected: (2) rerank window growing with limit: RERANK_TOP is 30, so for limit <= 30 the window is fixed (`min(30, head length)`); only limit > 30 grows, which is outside the guarantee. (4) correlated-only boost on read-only servers: deliberate (Phase 3a, documented); legacy selection events without `correlated` are not counted on a read-only server, so a read-only server loses that history. (5) `corpus_stats` reaching `inCorpusStats`: the corpus-stats tests go through the loader and pass; a rule needs a numeric `multiplier` like every path_class rule.

## Eval results: Phase 9 (docs)
Docs-only plus text in schema-default.ts and help/topics.ts; no ranking change. lint, build, `npm test` (1392 passed, 1 skipped; stdin-eof load flake passed alone, 2 tests), `npm run eval` (300 passed, 6 expected fail, 31 files, run after the docs). `hewtd maintain --quick` ran (11 errors/150 warnings audit, none in the new or edited files; pre-existing). AGENTS.md regenerated from branch code (only last_generated changed; version stays 1.32.0).
