# Task Plan: memory at the right moment (#125, #126, #127) → 1.37.0

## Goal
Show recorded knowledge at the three moments the agent needs it without knowing to ask:
- **after a failure:** #125, failure-hook precision high enough to turn it on by default;
- **before an edit:** #126, the facts and docs that cite the file;
- **at a restart or compaction:** #127, a where-things-stand card with what changed since the last session.

Each is measured on labelled real sessions before any default changes, and judged by the usefulness KPIs (#124, plan
`usefulness-history` in glitch-plugin-benchmark). Every change has an off switch, and nothing ever blocks a tool call.

Out of scope:
- the record nudge (#128, plan `fact-lifecycle`);
- `rejected:` facts (#132, plan `fact-lifecycle`; it reuses this plan's pre-edit trigger);
- new memory sources (#129–#131, plan `one-place-to-ask`).

## Depends on
- `usefulness-history` (#124) for the end-to-end numbers in Phase 7. If it isn't done by then, Phase 7 records the
  replay numbers only and says so; the release is not blocked on it.

## Phases
- [x] Phase 1: Plan and research (findings in notes.md, "Phase 1 findings")
  - [x] Failure hook as it is:
    - `hooks/vault-context.js` failure path, `src/core/failure-query.ts`, `src/core/failure-eval.ts`;
    - the 1.6 labelled set: where it lives, its size, and whether it can be reused (553 failures, ~4% fire rate, ~6/10 on target).
  - [x] Zero-match greps: list every `PostToolUseFailure` that 1.36.0's grep steering already answers (`doc-search-redirect.js`), so the failure hook skips them. 32 of 127 logged failures here were greps with no match.
  - [x] Path lookup for #126: what the index stores per doc (`codeRefs` in `src/core/types.ts`, the entity card behind `search_hybrid`). Can a hook map a path to the docs citing it without loading the model?
    - Candidates: a path→docs sidecar written at index save; a socket call to the shared daemon; reading the index metadata directly.
    - Hooks spawn the CLI `search` today (`vault-context.js:124`), which is too slow for the 100 ms target.
  - [x] SessionStart:
    - the sources Claude Code sends (`startup`, `resume`, `clear`, `compact`);
    - what `session-start.js` and `vault-context.js` inject on each today;
    - what the card can replace (the generic "<repo> main" search).
  - [x] Card data sources and their cost:
    - git (branch, last commit, log since a time);
    - `.planning/` (active plan and phase, via `plan-status.sh` or by parsing `task_plan.md`);
    - `gh` (open PRs on the branch, behind a timeout, optional);
    - facts added (git log over the knowledge-base folder);
    - background tasks killed by the restart: dropped, because Claude Code already reports them on resume and compaction.
  - [x] Where to keep the per-project "last session" marker (`.claude/.semantic-memory/`), and how to stop concurrent sessions from fighting over it.
- [x] Phase 2: Measurement first (labelled sets local only, redacted, never sent to Jev; nothing from them goes in a public file)
  - [x] Failure set:
    - real failures from `failures.jsonl` and transcripts, each labelled with the fact that should show, or none;
    - zero-match greps excluded;
    - split 70/30 dev/held-out, with the held-out half never used for tuning.
  - [x] Edit set: real Edit/Write calls from transcripts, each labelled with the facts or docs that should show, or none. Record the share of edits on cited files.
  - [x] Restart set: compaction and resume points from transcripts, each with what the agent re-asked or re-discovered in the next turns (the "lost state").
  - [x] Baselines on 1.36.0:
    - failure hook precision, recall and tokens per failure;
    - share of edits that would get a note;
    - the session-start injection's tokens and on-target rate.
  - [x] Agree the default bar for the failure hook (Key Question 1) before tuning. (95%, user 2026-12-11)
- [x] Phase 3: #125 failure-hook precision
  - [x] Skip what the grep steering already answers, and failures with no error text.
  - [x] Query building (`failure-query.ts`): error lines, error class, program and subcommand; strip paths, pids, hex and timestamps. Measure each change on the dev split.
  - [x] Subject gate: the fact's subject (tool, command or library named in its title or tags) must match the failed command's program. A fact about ugrep must not show for an npm failure.
  - [x] Pick the threshold on dev (`failure-eval.ts`), then report precision and recall on held-out once.
  - [x] Change the default to on only if held-out precision meets the bar, and record the decision with numbers either way. `SEMANTIC_MEMORY_FAILURE_HOOK=0` turns it off (and `=1` keeps working).
  - [x] Tokens per failure, and latency p50/p95 of the hook.
  - Done 2026-12-20 (numbers in notes.md, "Phase 3 results"). The lever is evidence, not the query or a subject gate: `failureEvidence` (a shared 5-word run of error words, or a bare exit code other than 1/2 named in the fact with the command's program) on facts >= 0.50. Facts that existed at the failure: dev 18/19 right, held-out 4/5 (1.36.0: 22/293 and 8/116). The query builder is unchanged (no change measured better); the subject gate lowered precision and was dropped. **Default stays opt-in:** held-out has only 20 answerable failures, so 40 shown is out of reach (shown 5). `noErrorText` skips errors under 10 characters and bare exit codes 1 and 2 before searching. Hook latency p50 ~1.1 s / p95 ~1.2 s (the CLI search, as before; reading <= 8 fact files adds nothing measurable); ~90 tokens when shown, on ~1.5% of failures. The hook says what the fact names and "22 of 24 right on labelled failures".
- [x] Phase 4: #126 facts before an edit
  - [x] Build the fast path lookup chosen in Phase 1. No model load, no network. Target p95 < 100 ms on a ~1k-doc corpus.
  - [x] `PreToolUse` hook on `Edit|Write|MultiEdit` (`hooks/hooks.json`). It only adds context and never denies.
  - [x] Show gotcha facts (with `## Instead`) first, then docs that cite the path. Cap at 3 lines, each with a path and a one-line excerpt.
  - [x] Show once per file per session, using a small state file keyed by session id.
  - [x] Skip (built except the already-read rule: usage-capture logs a read only after a matching search, so it cannot say what the agent read; skipped, see notes.md "Phase 4 build"):
    - files nothing cites;
    - generated files (INDEX.md, REGISTRY.md, lockfiles, `dist/`);
    - a doc the agent already read this session (usage-capture data);
    - files under the notes folder itself.
  - [x] Off switch: `SEMANTIC_MEMORY_EDIT_HOOK=0` (Phase 6: the hook ships opt-in instead, `SEMANTIC_MEMORY_EDIT_HOOK=1`).
  - [x] Measure on the edit set (latency and tokens done, see notes.md "Phase 4 build"; on-target rate and share of edits shown not re-run on the build): on-target rate of shown notes, share of edits that get a note, tokens per edit, latency.
    - From the Phase 2 edit set, labelled with the hook's own candidate rule, order, cap and changelog skip: notes on target dev 44.2% / held-out 48.1%; showings with a useful note 60.9% / 63.6%; 30.7% of eligible edits touch a file with a note. Build: ~125 tokens per showing (max 227), p50 ~31 ms / p95 ~40 ms on a 1.3k-doc corpus.
- [x] Phase 5: #127 where-things-stand card
  - [x] Card on SessionStart for `startup`, `resume` and `compact`, with a fixed shape:
    - the date;
    - the branch and its last commit;
    - open PRs on the branch (`gh`, 2 s timeout, skipped silently);
    - the active plan and phase;
    - since the last session: docs changed, facts added, PRs merged.
  - [x] Keep it ≤ 300 tokens and < 1 s; a missing tool is skipped silently.
  - [x] Write the last-session marker at SessionEnd, plus a SessionStart fallback, with atomic writes. Concurrent sessions each read the marker before writing theirs.
  - [x] Decide from the restart set whether the card replaces or joins the generic session-start search; record the decision.
  - [x] Off switch: `SEMANTIC_MEMORY_SESSION_CARD=0`.
- [x] Phase 6: Hook budget across the three
  - [x] Total tokens added per session by all hooks, before and after, on replayed sessions. No new hook may push the per-session total up by more than it saves (Key Question 3).
    - Done 2026-12-20 (notes.md "Phase 6"). Card: at most ~125 tokens per start, ~460 per session; the post-restart calls it fully answers cost ~665 per compaction and ~398 per resume, ~1,440 per session (upper bound). **On by default**, confirmed or reverted by Phase 7's restart re-ask rate. Pre-edit hook: ~125 tokens per showing, ~900 per session editing cited files, ~48% on target, no replay-visible token saving: **opt-in** (`SEMANTIC_MEMORY_EDIT_HOOK=1`). Failure hook: opt-in; shows on ~1.5% of failures instead of 41.9%.
  - [x] `--check` style regression numbers recorded where the eval can hold them, and the token KPI unchanged for the MCP tools.
    - Done 2026-12-23 by Phase 10's gate: tokens per tool identical to 1.36.0 on every tool.
    - Open: the failure numbers are held by `eval-failures --gate phrase`; no MCP tool output changed (`src/mcp/context.ts` only writes the sidecar); the token KPI is confirmed by Phase 10's `BAND=1 bash scripts/gate-release.sh 1.36.0` (heavy tier, not run per phase).
- [x] Phase 7: End-to-end measurement (#124 harness)
  - [x] If `usefulness-history` is done: run its ablation on 1.37.0 against 1.36.0 (budget: Key Question 2) and record the numbers (user, 2026-12-28: in the private benchmark repo only, not in public files).
    - Done 2026-12-28: both question sets ran to completion on 1.37.0 and are recorded in the private history. The CHANGELOG and changelog doc claim no end-to-end gain.
  - Started 2026-12-27 19:56 on the branch build 03562e6 (npm pack of a clean worktree, installed as the marketplace plugin at `cache/.../semantic-memory/1.37.0`; 1.36.0 left in place). Runner and log: `~/.semantic-memory/eval/phase7-1.37.0/` (`run-phase7.sh`, `run.log`, aggregates only); results `results/2026-12-27-full` and `-memreq` in the benchmark repo. It puts the install back to 1.36.0 after the answer batches. The warm-up found two card bugs, fixed first (afc7de9 marker root, 03562e6 local date). Only the card is exercised: the arms are read-only and the other two hooks are opt-in.
  - The week-later transcript miner (repeated-failure rate, restart re-ask rate, the card's default) moved to #138 (user, 2026-12-23), so the plan can close after the ablation.
  - [x] Otherwise: record the replay numbers and note the gap in the release. (n/a: `usefulness-history` is done, #124 closed.)
  - Judge for the round: memreq stays at 3 Sonnet votes. A 1-vote judge was tested 2026-12-23 and rejected (20 of 240
    verdicts flipped vs 3 votes, bar 12; benchmark PR #5). Budget the round at about $168 (memreq answers ~$56 +
    judge ~$68, 58-question set ~$39, plugin-eval ~$5): about 2 five-hour windows, best run overnight in two halves.
- [x] Phase 8: Release prep
  - [x] Version 1.37.0 in all five fields (`package.json`, both `.claude-plugin/marketplace.json` fields, `.claude-plugin/plugin.json`, `AGENTS.md`), then `npm install --package-lock-only --ignore-scripts`.
  - [x] CHANGELOG: what changed, the measured numbers (precision, recall, tokens, latency), the defaults and their off switches. (Benchmark numbers: a `TODO(phase-7)` line, filled by Phase 7.)
- [x] Phase 9: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
  - Done 2026-12-23: no debug output, `.only`, TODO or commented-out code in the branch diff; every new export is used. `scripts/eval-hooks/build-sets.mjs` stays (#138 re-measures the restart re-ask rate with it). Scratch files lived outside the repo.
- [x] Phase 10: Validate success through comprehensive testing -- we need to validate success thoroughly through comprehensive testing of our changes (MANDATORY)
  - [x] Unit tests:
    - failure query building and the subject gate (a ugrep fact on an npm failure must not show);
    - zero-match grep skip;
    - path lookup (cited, uncited, generated and renamed files);
    - once-per-file state;
    - card rendering with each source missing;
    - the marker under two concurrent sessions.
    - Done 2026-12-23: all were in place (`test/unit/{failure-query,pre-edit,session-card,code-refs}.test.ts`); added an explicit ugrep-fact/npm-failure case. The zero-match grep reaches the failure hook only as a compound grep with error "Exit code 1", skipped by `noErrorText` (tested in `hook-failure.test.ts`).
  - [x] Hook e2e through `hooks.json` with real stdin payloads: PostToolUseFailure, PreToolUse Edit/Write/MultiEdit, SessionStart startup/resume/compact. Each off switch silences its hook.
    - Done: new `test/integration/hooks-json-routing.test.ts` runs every matching `hooks.json` command via `sh -c` with `CLAUDE_PLUGIN_ROOT` and real stdin, and checks the matchers route Edit/Write/MultiEdit, failures and session events to the new code. Off switches: `session-card.test.ts`, `pre-edit.test.ts`, `hook-pre-edit.test.ts`, `hook-failure.test.ts`.
  - [x] Failure paths: no index, a corrupt sidecar, `gh` missing or hanging, git not a repo, a read-only folder. Each hook exits 0 quietly and never blocks.
    - Done: existing unit/integration cases plus the new routing test (every hook, no index, not a repo, read-only folder: exit 0, valid or empty JSON, never deny/block).
  - [x] Latency: pre-edit p95 < 100 ms on a ~1k-doc corpus, card < 1 s, failure hook p95 recorded.
    - Done 2026-12-23 (load < 1): pre-edit on a 1.3k-doc RE-InvestorHub copy (1,274 docs, 2,237 cited paths, sidecar 963 KB) p50 36-40 ms, p95 43-44 ms, 19/19 cited files shown, ~151 tokens; uncited p50 31-39 ms. Card on this repo p50 570 / p95 752 ms with `gh`, 57 / 60 ms without. Failure hook p50 1.1 s, p95 1.6 s (12 runs; the CLI search). Gotcha: hand runs need `CLAUDE_PLUGIN_ROOT` (KB fact).
  - [x] Regression: re-run the held-out failure set; precision meets the bar or the default stays off.
    - Done: failure code unchanged since 5fe573e (the Phase 3 measurement). `eval-failures --gate phrase` at 0.50 with every fact (no time filter, a regression reference): dev 30/39, held-out 10/16. Default stays opt-in.
  - [x] Each new test watched failing once (break the code, see red, restore).
    - Done: matcher without MultiEdit (1 red), pre-edit printing a deny (2 red), pre-edit exiting 3 (2 red), program check always true in `failureEvidence` (3 red, incl. the new ugrep case after strengthening it to exit code 141). All restored.
  - [x] `npm run test:full` (hooks changed) and `BAND=1 bash scripts/gate-release.sh 1.36.0`: ranking and tokens per tool unchanged.
    - Done 2026-12-23. Fast 178 files / 1,412 tests pass. Heavy: `hook-multi-source.test.ts` fixed (see Errors); all heavy files pass (the ones that timed out under CI-runner load ~265 re-run at low load: 7/7). Eval: 30/31 files pass; `real-corpus-eval.test.ts` passes at 3d5ef64 in a clean worktree, twice (held-out paraphrase @3 hybrid 15, semantic 9, @8 17/17; main 14e95a5 fails semantic at 8). In the checkout it read hybrid 14 because the test indexes 104 ignored `.documentation/reports/` files (KB fact). Gate `BAND=1 bash scripts/gate-release.sh 1.36.0`: PASS, compare IDENTICAL, 0 changed top-3 on every arm, no tool's tokens rose.
  - [x] Real Claude Code session: a failure with a known fact, an edit of a cited file and a `/compact`, each showing the expected context once.
    - Done 2026-12-23 (`claude -p --plugin-dir <checkout>`, Haiku, an invented demo repo, ~$0.03): card at startup and after `/compact`; pre-edit note on the Edit of the cited file; failure fact shown on the first `npm run deploy` ("it names \"npm error missing script deploy\""), silent on the second; `SessionEnd` wrote the marker. **Finding (pre-existing since 1.7, not changed):** with jev mode on (`SEMANTIC_MEMORY_JEV=1` in the user's settings `env`, which overrides the shell) the failure hook's 1.5 s budget includes the ~1.1-1.6 s CLI search, so the jev check is usually skipped and nothing shows. It showed only with `--settings '{"env":{"SEMANTIC_MEMORY_JEV":"0"}}'`.
- [x] Phase 11: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [x] `.documentation/architecture/injection-points.md`: the pre-edit hook, the session card, the failure hook default.
  - [x] `.documentation/reference/configuration-reference.md`: `SEMANTIC_MEMORY_EDIT_HOOK`, `SEMANTIC_MEMORY_SESSION_CARD`, the failure hook default.
  - [x] `.documentation/operational/modes-guide.md` and `skills/vault-first/SKILL.md`: what shows when, and how the agent should treat it.
  - [x] `skills/outage-silence/SKILL.md`: which of the three stay quiet during an incident.
  - [x] `.documentation/troubleshooting/troubleshooting.md`: "a note shows on every edit", "the card is wrong or slow", how to turn each off.
  - [x] `.documentation/changelog/v1-37-0-right-moment.md` (new) and the request ledger rows for #125–#127 with measured effects.
  - [x] README hook table, `.claude/CLAUDE.md` vault-first section, AGENTS.md regenerated if contract text changed.
  - [x] KB facts for any gotcha found (tagged `gotcha`, with `## Instead` and `verify_command`).
  - Done 2026-12-23: AGENTS.md needs no regeneration (it lists tools, none changed). Ledger rows say PR "pending" and the changelog page has a `TODO(phase-7)` line: fill both at release. Facts: `a-plugin-hook-run-by-hand-needs-claude-plugin-root`, `the-cli-search-exits-before-code-refs-json-is-written`, `a-fact-written-after-the-failure-inflates-failure-hook-precision`, `the-real-corpus-eval-indexes-ignored-reports-in-a-checkout`.

## Key Questions
1. ~~The failure hook default bar~~ Decided (user, 2026-12-11): held-out precision ≥ 95%; below it the hook stays opt-in.
   Minimum sample (user, 2026-12-20): **at least 40 facts shown on held-out with at most 2 wrong** (the jev-loop bar). Fewer shown = not met, the hook stays opt-in.
2. The benchmark budget for Phase 7 (list price), if `usefulness-history` is done by then.
3. ~~The per-session hook token budget~~ Decided (user, 2026-12-20): **net saving only.** A hook may add tokens only if replayed sessions show it saves more than it adds (fewer re-asks after a restart, fewer repeated failures).

## Decisions Made
- **The card replaces, not joins (Phase 5, 2026-12-20):** on startup, resume and compact it replaces `<vault-state-since>` and the seeded "<repo> <branch>" search (drift check, speaker profile and curated digest stay). Restart set: injected session-start paths are used later only 3.3% (startup), 6.6% (resume), 16.3% (compact) of the time, while 71% of restarts after compaction (54% after resume) re-discover state in their first 10 tool calls. `clear` and `SEMANTIC_MEMORY_SESSION_CARD=0` keep today's output.
- Measure first, default second: the same rule as 1.36.0's injection filter (a default changes only on held-out numbers).
- Hooks never block a tool call; each has an off switch.
- Pre-edit lookup reads a path→docs sidecar written at index save, never the CLI (Phase 1: a cold CLI spawn is ~0.9 s; the docs cache parse grows to ~80 ms at 1k docs).
- The card replaces the empty `vault-state-since` block and the seeded search rather than adding to them.
- Killed background tasks are not on the card: Claude Code reports them itself.
- Failure labels: rebuild the 1.6 set (`scripts/eval-failures/`) with failures since October and judge with Claude subagents as in 1.6; never commit it (public repo).

## Errors Encountered
- Phase 10 `test:full`: `hook-multi-source.test.ts` (heavy) still expected the seeded search on `startup`; the card replaces it there. Fixed to use `clear`. Heavy tests are not run per phase, so a default change in a hook reached them only here.
- Phase 7 warm-up (2026-12-27): exit 4, workspace changed. The SessionEnd marker went under `input.cwd`, which follows the session's `cd` (the run had cd'd into `.documentation`), leaving `.documentation/.claude/.semantic-memory/last-session.json`. Fixed: marker and card use `CLAUDE_PROJECT_DIR || input.cwd` (as pre-edit does); regression test in `session-card.test.ts` (red without the fix). The round runs on the fixed commit.
- Phase 10: a self-hosted CI runner on this machine pushed load to ~265; heavy and eval files timed out (setup hooks 600-900 s, MCP request timeouts), none a ranking assertion. Re-run at low load.

- Release validation (2026-12-28): `real-corpus-eval` and `long-term-eval` one question below floor. Not the code: the first drifts with the date (docs decay), the second with this repo's own docs (proved by swapping docs and code between 1.36.0 and 1.37.0). Fixed by freezing docs and clock (`test/retrieval-eval/frozen-docs.ts`); no floor changed; 1.36.0 and 1.37.0 code score the same.

## Status
**All phases done (2026-12-28).** Next: PR, then the release once the user approves the merge and publish.

---

## Notes
- Test tiers: targeted tests while iterating, `npm test` before each phase commit, `npm run test:full` and the gate only in Phase 10 and before publish.
- Labelled sets and transcripts stay local and redacted; never send repo content or prompt text to Jev.

## On Completion
This plan is complete when every checkbox above is checked. Then `/plan-status`, `/archive-plan memory-at-the-right-moment`.
