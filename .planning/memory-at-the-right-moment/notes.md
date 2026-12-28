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
- **Corrected in Phase 1:** a bare grep with no match fires `PostToolUse`, not a failure (KB fact `a-bare-grep-with-no-match-is-a-posttooluse-not-a-failure`). Only a compound grep whose error is exactly "Exit code 1" reaches `PostToolUseFailure`: 2 of 135 entries here (2026-12-11). 55 of 135 failures mention grep, but those are real errors.
- **Hooks search by spawning the CLI** (`vault-context.js:124`, `node <cli> search ...`), a cold process. A steered grep costs p50 921 ms, p95 1,196 ms. The pre-edit hook needs a different path for its < 100 ms target.
- **Docs record the code paths they cite** (`codeRefs`, `src/core/types.ts:10`). The entity card on `search_hybrid` uses them.
- **The 1.35.0 pilot of the benchmark kit:** the per-prompt injection likely raises cache writes on every run (unverified). New hooks should add text only when it is useful, and that text should be stable, so it does not change the prompt prefix more often than needed.

## Phase 1 findings (2026-12-11)

### Failure hook (#125)
- Code: `hooks/vault-context.js` `handleFailure` (~line 1133). It does the following today:
  - skips non-Bash/MCP calls, interrupts, user denials and outage-silence mode;
  - builds the query with `failureQuery` (`src/core/failure-query.ts`) and searches with `searchSources(... 8 ...)`;
  - takes the first fact path scoring ≥ `FAILURE_MIN_SCORE` (0.5);
  - applies an optional Jev veto (jev mode, through redact);
  - shows each fact at most once per session (state file `failure-shown`).
- On by default only when `SEMANTIC_MEMORY_FAILURE_HOOK=1`, or when jev mode is on and `JEV_GATE.adopted`.
- **The 1.6 bar for a default was 95% precision**, not 0.9 (code comment ~line 1023 and `.documentation/changelog/v1-6-0-failure-lookup.md`). Key Question 1 must say which bar applies now.
- **The 1.6 labelled set is still on disk:** `~/.semantic-memory/eval/failures/` (October). It holds:
  - 553 failures from 14 repos (`cases.jsonl`);
  - set A: 144 failures paired with facts written within 6 h after them, 13 answered;
  - set B: 589 top hits, 28 relevant;
  - judges: Claude subagents (Sonnet).

  Headline: right fact first 32/38 with the normalised query; first fact in top 5 at ≥ 0.50 on target 61% (11/18), firing on 3.6% of failures.
  The scripts are in `scripts/eval-failures/` (`build-set.mjs` reads jev-loop's failure logs; `make-cases.mjs` → `semantic-memory eval-failures`). The set was never committed because it holds other repos' text; keep it that way.
- **The real limit is base rate:** few failures have a fact at all (38 answerable of 553). Precision at ≥ 95% needs both a subject gate and more answerable cases. Rebuild the set with failures since October, when many new facts have been written. `build-set.mjs` re-run, same window rule.
- **Zero-match greps:** nothing to do. The only failure case is error exactly "Exit code 1", which has no error text to search on. Skip it explicitly in `handleFailure`, together with any error under ~10 characters.
- Judging stays with Claude subagents, the same as 1.6. Nothing goes to Jev beyond the existing redacted jev-mode veto.

### Pre-edit lookup (#126)
- Docs store `codeRefs` (index schema 8+, `src/core/indexer.ts:142`), and `code-graph.ts` resolves them.
- Parsing `docs.cache.json` takes 20 ms for 237 docs / 2.9 MB (169 docs with refs, 5,223 refs). At ~1k docs that is roughly 80 ms, too close to the 100 ms target. A bare `node` spawn is ~20 ms.
- **Decision: a small path→docs sidecar written at index save** (`code-refs.json`: normalised repo-relative path → [doc path, title, isFact]). The hook reads only that file, with no model and no CLI spawn. The fact check uses the hooks' existing `isFactPath`.
- The hooks' search path is a cold CLI spawn (`vault-context.js:124`), which is why a steered grep costs ~0.9 s. Not usable here.

### Session card (#127)
- `handleSessionStart` (~line 733) emits, in order:
  1. the drift check;
  2. the speaker profile;
  3. `<vault-state-since>` (14-day vault log; it says "No logged activity in the last 14 days" when empty, which is pure noise and was injected twice in this session after compaction);
  4. the curated digest (active task, last session digest, dossiers);
  5. the seeded search "<repo> <branch>" only when there is no digest.

  It ignores `input.source` (startup/resume/clear/compact).
- **The card replaces the empty `vault-state-since` block and the seeded search.** It adds no new parts, so per-session tokens can go down. Measure it on the restart set.
- **Drop "background tasks killed by the restart":** Claude Code already reports them itself on resume and compaction (a task-notification listing the stopped task ids, seen in this session).
- Sources:
  - git: branch, last commit, `git log --since=<marker>` over the notes folders (docs changed) and the facts folder with `--diff-filter=A` (facts added), `git log --merges --first-parent` (PRs merged, local, no network);
  - `.planning/*/task_plan.md`: the first unchecked phase and the `## Status` line;
  - `gh pr list --head <branch>` behind a 2 s timeout, skipped silently.
- Marker: `.claude/.semantic-memory/last-session.json` through the existing `statePath`/`ensureStateDir` helpers. Write it at SessionEnd (skill-loop.js already hooks SessionEnd with a 1.5 s budget; add a tiny write there or in vault-context) and fall back to the transcript mtime. Concurrent sessions read before writing; last writer wins, which is fine for "since".

## Phase 2 progress (2026-12-11)
- **Failure set rebuilt:** `node scripts/eval-failures/build-set.mjs --out ~/.semantic-memory/eval/failures-2026-12`, giving 2,078 failures (695 in October), 1,204 facts (341) and 9,520 set-A origin pairs (6 h window). 980 failures have at least one pair (median 3, max 529). 24 repos, plus 142 failures with no repo and 86 at the org root.
- **Corpora:** each repo's current `.documentation` copied (no `archive/`, no index), 17 repos, then reindexed with the 1.36 CLI. Five repos with failures have no docs.
- **Cases:** failures whose repo has a corpus, minus errors that are exactly "Exit code 1" or under 10 characters.
- **The 1.6 lesson** (archived v16 notes): about 95% of failures have no relevant doc, and MiniLM barely separates the answer from the same topic. A `symptoms:` block holding the exact error text lifted a fact's score from 0.44 to 0.75.
- **Symptoms now:** 200 of 1,225 facts in the corpora carry `symptoms:` (in October: 0 of 341). Most are in RE-InvestorHub (91 of 681) and unified-data-strategy (89 of 90).
- **Phase 3 lever:** an exact or near-exact match of the error against symptom phrases should give near-perfect precision for those facts, with the embedding search as a gated fallback. Measure the two paths separately.
- **Judging plan, the same as 1.6:**
  - set A: Claude subagents, grouped by failure, output `{failure, matches, confidence, note}`;
  - set B: the hook's actual candidates (top hits ≥ 0.35), output `{case, path, relevant}`.

  1.6 lessons for the judges: agents miscount, so check the files and not the self-reports. Two agents ran Bash against instructions, so the judge brief allows writing only its output file.
- Set A is too large to judge whole (9,520 pairs). Cap it: drop failures with more than 20 candidate facts (bulk doc imports), then judge the rest.

## Phase 2 progress (2026-12-11 evening)
- 17 corpora reindexed (all exit 0; RE-InvestorHub 301 s). Replay of 1,711 cases at the hook's settings (normalized query, limit 8): 59 s; outputs `hits.jsonl`, `unjudged-a.jsonl` in the 2026-12 folder.
- Replay = live hook search: 5 random cases, `dist/cli search --limit 8 failureQuery(...)` gives identical paths and scores. Caveat: corpora are single-source (docs only); the real hook may federate vault + docs.
- On 1.36.0 the hook would show a fact on 717 / 1,711 failures (41.9%; first fact >= 0.50 in the top 8). Score bands of the shown fact: 0.5x 240, 0.6x 376, 0.7x 70, 0.8x 20, 0.9x 1. 554 cases have a non-fact top hit >= 0.5 (so unjudged-a's top hit is not what the hook shows: set B is built from hits.jsonl).
- Set B pool: every fact hit >= 0.40 in the top 8 (wide enough for Phase 3 tuning), deduped by (corpus, normalized query, path): 1,720 pairs, 209 duplicate cases get the label propagated (`candidates-b.dups.json`). Once-per-session suppression is not modelled.
- Split fixed before any labelling: by group (corpus + normalized query, sha256 first byte < 0.7) so retries never straddle it: dev 1,243 cases, held-out 468 (`split.json`).
- Judged by 10 Sonnet subagents (`judge/b-batch-N.json` → `.out.jsonl` `{case, path, relevant, why}`), Read + Write only. Rubric: relevant only if the fact addresses this failure's actual error or failure mode; same topic / tool / guideline is false; bare exit code needs the specific failure mode named; unsure = false.
- Set A (4,759 pairs after the >20 cap, 971 failures) waits until set B's outputs pass the spot-check.

### Set B results (judged 2026-12-11)
- 10 judges, 1,720 pairs, all files complete and valid JSON. Self-reported counts off again (batch 1 said 18, file has 17). Batch 1 lines 38-43 reordered (valid ids, wrong order) and batch 10 had 2 id typos (same path): merged by (case, path) key, position fallback only when the path matches. Labels in `judgments-b.jsonl` (1,929 with 209 propagated duplicates).
- Spot-check by hand: 12 random labels (6 true, 6 false at score >= 0.6) all defensible; a "wrong-looking" true (AWS tabs fact for an update-stack ValidationError) quotes that exact error in its body.
- **Baseline 1.36.0 hook precision (first fact >= t in the top 8):**

  | t | dev shown / relevant / prec | held-out | all |
  |---|---|---|---|
  | 0.40 | 716 / 47 / 6.6% | 273 / 19 / 7.0% | 989 / 66 / 6.7% |
  | 0.50 (default) | 517 / 45 / 8.7% | 200 / 18 / 9.0% | 717 / 63 / 8.8% |
  | 0.60 | 163 / 34 / 20.9% | 63 / 14 / 22.2% | 226 / 48 / 21.2% |
  | 0.70 | 31 / 16 / 51.6% | 15 / 6 / 40.0% | 46 / 22 / 47.8% |
  | 0.75 | 14 / 12 / 85.7% | 7 / 4 / 57.1% | 21 / 16 / 76.2% |
  | 0.80 | 1 / 1 | 2 / 2 | 3 / 3 |

- Only 72 / 1,711 failures (4.2%) have any relevant fact among the top-8 hits >= 0.40. Score alone cannot reach 95% with useful coverage; Phase 3 needs a different signal (exact/near-exact symptom match, subject gate).
- Typical false positives: worktree-guard refusals ("too complex to verify") matched to worktree facts; timeouts; script-local KeyError/FileNotFound matched by repo vocabulary.
- Set A: 957 failures / 4,507 unjudged pairs after the cap (213 already labelled in B). Judging a seeded 1/3 sample (332 failures, 1,529 pairs, 6 batches; size-capped fill, slight bias to small items) for recall; full set kept at `set-a-all.json`.

### Set A results (recall sample, judged 2026-12-11)
- 6 judges, 1,529 pairs (332 failures, seeded 1/3 sample), all files valid, every (case, path) present by key (batch 5 wrote one extra duplicate line). Labels in `judgments-a.jsonl`. Only 3 relevant: pairs "fact written in the same repo within 6 h after" are mostly unrelated now that sessions write many facts. Hand check of the highest word-overlap pairs: false labels correct (shared vocabulary, different failure).
- Recall on the sample (answerable = any relevant fact from set A or set B labels): 17 / 332 failures (5.1%) have an answering fact; the 1.36.0 hook shows a right fact for 13 of them (76%) at 0.50. Small numbers, but the search already finds most answers that exist: **precision, not recall, is the #125 problem.**
- Failure set complete for Phase 3: `judgments-b.jsonl` (threshold/precision), `judgments-a.jsonl` (recall), `split.json` (dev/held-out). Still to do in Phase 2: edit set, restart set, session-start baselines.

## Phase 2 completion (2026-12-20)
- `scripts/eval-hooks/build-sets.mjs` (code only; data in `~/.semantic-memory/eval/hooks-2026-12/`, local, never committed or sent to Jev): one streamed pass over 1,227 transcripts since 2026-10-01 (one passes 512 MB) gives 4,868 Edit/Write calls, 650 restarts (321 compact, 329 resume), 886 session starts. Benchmark snapshot and temp-dir sessions skipped.
- **Cited files:** file -> citing docs per corpus from the plugin's own `loadCodeData` (export refs use `file ?? target`, `resolved !== false`, same repo only; the first cut that kept only `resolved === true` and `file` found 20 cited files in RE-InvestorHub instead of 3,398).
- **Edit set baseline:** of 2,193 eligible edits (notes folder and generated files skipped) in the 17 corpus repos, 730 (33.3%) touch a cited file, 673 (30.7%) one whose note existed at the time (first commit of the doc before the edit). Once per file per session: 338 showings, 616 notes (1-3 each). Split by session (sha256 byte < 0.7): dev 250, held-out 88.
- **Edit labels:** 8 Sonnet judges, Read/Write only (one used a Bash call to write its own output file), with the edit's OLD/NEW or first lines and the user's last prompt; all 616 pairs present by key. On target: dev 195/457 (42.7%), held-out 76/159 (47.8%); showings with at least one on-target note: dev 59.2%, held-out 63.6%. Facts 52% vs docs 40% (dev). Changelog docs 0/16. A doc's fan-out predicts it on dev (cites 1-3 files 63%, 26+ files ~35%).
- **Restart set:** first 10 tool calls after the restart, classified by pattern (branch/commit, PRs, plan files, "since"): after compact 216/304 (71%) re-discover state (2.44 calls on average: 331 branch/commit, 248 plan, 89 PR, 73 since); after resume 173/320 (54%, 1.61 calls).
- **Session-start baseline** (semantic-memory's own scripts only: vault-context.js, skill-loop.js, cold-notice.js; six plugins ship a `session-start.js`, so that name is not counted): tokens per start median 83 / mean 184 (startup), 83 / 197 (resume), 28 / 148 (compact). Injected doc paths later read or named: startup 3.3%, resume 6.6%, compact 16.3%.

## Phase 3 results (2026-12-20)
- **Held-out ceiling:** only 20 held-out failures (of 468) have any relevant fact, so the user's minimum of 40 shown with at most 2 wrong cannot be met on this set by any rule: the default stays opt-in.
- Exact symptom match: 91 facts carry usable `symptoms:` phrases; only 2 dev failures match one (both right). Too rare to matter.
- **Subject gate rejected:** the fact must name the failed program in title, path or tags. It lowers precision at every floor (0.50: 8.7% -> 7.8%) because right facts often do not name the program.
- **Time leakage is large:** many right facts were written after the failure, quoting its error. Every number below counts only facts whose first commit predates the failure (what a live hook sees).
- **Shared-phrase gate adopted:** the fact's body or symptoms must contain a run of 5 words from the error's first lines (stack frames skipped; paths, hashes, numbers removed; at least 2 non-stopwords). Dev, floor 0.50: 15 shown, 14 right (93.3%) vs 1.36.0's 293 shown, 22 right (7.5%). Tried on dev: 3/4/6/7 words, floors 0.40-0.75, a boilerplate list, error-lines-only source (no change).
- **Held-out, once (counts only):** gate 3 shown, 2 right (66.7%); 1.36.0 floor 116 shown, 8 right (6.9%). Far below the 40-shown minimum.
- TS implementation (`sharedErrorPhrase`, `factPhraseText` in `failure-query.ts`; `eval-failures --gate phrase`) reproduces the Python replay exactly at 0.50 (35 shown, 26 right, 74.3% with post-failure facts included).

## Phase 4 rule (2026-12-20)
- Dev: skipping changelog docs and docs citing more than 10 files lifted on-target notes 44.2% -> 54.7%. **Held-out did not confirm it:** 48.1% -> 49.1%, and showings with a useful note fell 63.6% -> 56.4%. Adopted: skip `changelog/` only (0/16 on dev); order and cap as planned (gotcha facts with `## Instead`, other facts, docs; at most 3).

## Phase 4 build (2026-12-20)
- **Sidecar:** `code-refs.json` in the index folder: `{version:1, docs:{docPath:{title,fact,instead,excerpt}}, files:{repoPath:[docPath]}}` (docs stored once; the first cut repeated each doc per file and was 3.7 MB, now 1.1 MB for 4.9k cited files). Built by `src/core/code-refs.ts` from `loadCodeData`, written (tmp + rename, only when changed) in `applyCode` as soon as the code data lands, so it follows every sync and reindex. Not in `COMMIT_FILES`, so existing indexes stay valid. Indexed `content` is plain text (headings are lines), so `## Instead` is read from `headers` and the excerpt skips title/heading lines.
- **Hook:** `hooks/pre-edit.js`, no `vault-context.js` import (it cost ~40 ms of the budget; source discovery and mode read are reimplemented in 20 lines, same rule). Local run on the 1.3k-doc RE-InvestorHub copy (stub code files so refs resolve; 4.9k cited files; sidecar 1.1 MB), 30 runs under machine load ~8-30: p50 30-32 ms, p95 39-40 ms (a bare `node -e 0` is 17-19 ms); uncited file p50 ~29 ms.
- **Tokens per showing:** mean 125, max 227 (chars/4; 3 lines of up to 160-char excerpts plus the header line).
- **Skipped:** the already-read rule. `usage.jsonl` records a read only when it matches an earlier search, so it is not a read log. Default is on for now; Phase 6 decides.
- **Not re-run:** on-target rate and share of edits shown (the Phase 2 set was labelled with the same ordering rule; this build did not re-label).

## Phase 5 build (2026-12-20)
- Built: `hooks/session-card.js` (card, plan parsing, marker read/write), `handleSessionStart` takes `input.source`, SessionEnd marker write in `vault-context.js` main (before any vault lookup, so it works without a vault), `vault-context.js` registered for SessionEnd in `hooks.json` (timeout 5).
- **Decision:** the card replaces the empty/occupied `<vault-state-since>` block and the seeded search on startup/resume/compact (numbers in task_plan Decisions). Off: `SEMANTIC_MEMORY_SESSION_CARD=0`.
- Marker fallback: no marker means no "since" line (no transcript-mtime guess: at startup the newest transcript is the current session).
- Measured (20 runs, this repo checkout, marker 3 days back): card ~125 tokens (whole output with drift block 182 tokens vs 88 with the switch off: +94 tokens on this project, whose vault log is empty, so the replaced block was only ~30 tokens). Wall time p50/p95: card 513/616 ms with real `gh` (about 450 ms of it is `gh`), 59/62 ms without `gh`; off switch 1242/1429 ms (the old path runs the CLI search/log queries).
- Net token saving is NOT shown yet: it depends on fewer re-discovery tool calls after restarts, to be replayed in Phase 6/7 (Key Question 3).
- `gh` timeout is 2 s per the plan, so a hung `gh` makes the hook take ~2 s, over the 1 s target; the `gh` part is the only network call.

## Phase 6: per-session hook tokens under the net-saving rule (2026-12-20)
- Replayed sessions (main origin): 240 with a SessionStart, 3.69 starts each (startup 0.98, resume 1.37, compact 1.34).
- **Card:** ~125 tokens per start, replacing the state block and seeded search (this repo: +94 net per start, its vault log being empty). Added at most ~460 tokens per session. Post-restart calls the card fully answers (branch/commit, PR list; result size + call, first 10 calls): mean 665 tokens per compaction (median 166), 398 per resume (median 0), ~1,440 per session. Calls it partly answers (plan files, "since", PR view): 820 / 320 more. Upper bound: the agent may still run some of them. Decision: on by default; Phase 7's field run checks the restart re-ask rate and the card is turned off if it does not fall.
- **Pre-edit hook:** ~125 tokens per showing; sessions that edit cited files see 7.2 showings on average (median 4, max 44), ~900 tokens. On target ~48%. No replay can show a token saving (its value is avoided mistakes), so under the net-saving rule it ships opt-in: `SEMANTIC_MEMORY_EDIT_HOOK=1`.
- **Failure hook:** opt-in as before; with the evidence gate it shows on ~1.5% of failures (dev 19/1,243) instead of 41.9% at the 1.36.0 floor, ~90 tokens each.
