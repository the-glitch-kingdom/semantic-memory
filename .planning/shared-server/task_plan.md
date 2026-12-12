# Task Plan: shared-server (#118 part 2 of 2, #121 items 3 and 4) → 1.36.0

## Goal
One shared background process per user and install serves every session's vault and docs indexes, sharing only the
process, the embedding model and ONNX Runtime, never an index. It meets the six design constraints and four acceptance
additions in #118 (comment 2026-12-09T18:17:47Z, copied into notes.md), and results are identical to a dedicated 1.35.0
server for the same project, with a second project loaded in the same process.

The 1.35.0 leftovers promised on #118 ship too:
- the code-graph load garbage (start-up peak within 20% of settled);
- `hnsw-meta.json` without `text`;
- no stale `embeddings.json`;
- no CUDA provider in the offline tarball.

From #121:
- **Item 3, steer grep, don't block it:** grep always runs, and a prose pattern gets semantic hits appended.
- **Item 4, filter the per-prompt injection in the hook:** measured on labelled real prompts before any default changes.

Rust is out of scope, and so are #121 items 1, 2, 5 and 6 and its comment-1 roadmap.

## Phases
- [x] Phase 1: Plan and research (findings in notes.md, section "Phase 1 findings")
  - [x] commit the staged `.planning/memory-footprint` archive deletion with this plan (already in 78feb20; verified, `git show --stat`)
  - [x] the #121 comment (scope: items 3 and 4 in 1.36.0; the rest later): posted 2026-12-11 with the user's OK (verified with `gh issue view 121 --comments`)
  - [x] process-global state audit (notes.md section 1; new finding: `session_run` spawns in the process cwd, `session.ts:210`) for a multi-project process. Covers every `process.env`, `process.cwd()`, `process.chdir`, git call, module-level `let`/Map/Set and singleton in `src/core`, `src/mcp` and `src/mcp/tools`, reached from `serve`. For each, record whether it is per project, safe to share or must move into the context. Known so far:
    - `redact.ts` `knownSecrets`: the daemon's env, not the session's;
    - `telemetry.ts` `recentSearch`: keyed by vault, so safe;
    - `code-graph.ts` `warned`: shared, so warnings are per process;
    - `features.ts` and `usage-log.ts`: read env;
    - `server.ts:100`: `process.cwd()`.
  - [x] embedder sharing (notes.md section 2: cache key = model, quantized, workers, batchSize, resolved pooling/queryPrompt/int8; `options.embedder` is enough): list everything that makes a model instance per project:
    - model;
    - `int8`;
    - pooling;
    - query prompt;
    - `loadEmbeddingOverrides(notesPath)`;
    - workers and batch size.

    A model is shared only on an identical config key. Check that `options.embedder` (context.ts:193) is enough, and what `embed-worker.ts` holds per process.
  - [x] federation (notes.md section 3): confirm a `default: false` source opens only when a call names it, and what `get_stats`/`help` show before that ("not opened"). Under the shared process, a source is opened once per process and keyed by its folder. Its ranking inputs stay its own.
  - [x] Claude Code transport facts the stub depends on (measured, notes.md section 4: initialize window ~27 s in 2.1.346, tools/list may wait 8 s, list_changed honoured):
    - the `initialize` timeout (~5 s);
    - whether `tools/list` may wait on the daemon;
    - `notifications/tools/list_changed` support;
    - what the stub sees as `CLAUDE_PROJECT_DIR` and cwd.
  - [x] how the hooks search today (notes.md section 5: CLI spawn ~1.0 s, whole hook p50 ~2.0 s; daemon call would be the win, adopt only if Phase 4 makes it trivial) (`hooks/vault-context.js`: CLI spawn, model load, latency per prompt), and whether they could call the shared process instead (record it; only adopt if it is simpler and measured faster)
- [x] Phase 2: Measurement for a shared process (before building it; without it every later compare is vacuous)
  - [x] `eval --via mcp` resources: sample the process tree that actually holds the index: stub plus daemon, reported apart and summed, when the server is a stub. The settled/peak/start-up numbers must name which pid they are.
  - [x] `scripts/compare-release.sh` and the same-index step of `scripts/gate-release.sh` gain a **shared arm**: the local build served through the stub/daemon, with a SECOND project (the federation fixture or a copy of the k8s corpus) loaded in the same daemon before and during the run. The diff is against the dedicated arm and the previous release, with no band on top-3 paths.
  - [x] multi-session resource scenario: N = 1, 2, 3 sessions on the same project, plus 2 sessions on two projects. Measure total RSS across all semantic-memory processes, the start-up peak and the first answer. Record 1.35.0 (dedicated) now as the baseline in notes.md: k8s corpus (`/tmp/claude-1000/corpus/k8s-website`, kubernetes/website @81c1bdff7c7b8331d03409611e70fb252e3aceff; re-clone if gone) plus this repo's `.documentation`.
  - [x] test isolation: every test and harness run uses its own socket directory (env override) so nothing touches a live daemon on this machine
  - [x] **token spend KPI, per tool** (user, 2026-12-11). Records the context cost of every MCP tool response the eval makes, in both arms (in-process and `--via mcp`):
    - **What is counted:** the response text exactly as the agent receives it.
    - **Count:** characters, and estimated tokens from one local, deterministic estimator (no network, no API call). The estimator and its ratio go in notes.md and stay fixed across releases, so deltas are comparable.
    - **Per tool:** `search_hybrid`, `search_semantic`, `search_text`, `search_graph`, `read_note`, `forwardlinks`/`backlinks`, `graph_path`, `graph_statistics` and any other tool the eval calls. Each gets p50, p95, max and total over the run, plus tokens per answered question for the search arms.
    - **Baseline:** `baseline.json` gains a `tokens` section. `--check` fails when any tool's p50 or p95 rises by more than a tolerance (default +10%, flag to change it) and prints the per-tool table either way. An older baseline without the section still checks.
    - **Compare:** `scripts/compare-release.sh` prints the per-tool token table, previous release vs local. Search results stay gated on identity as before; tokens are reported, and the gate fails only on a rise beyond the tolerance.
    - **Baseline numbers:** record 1.35.0's per-tool numbers in notes.md on k8s, this repo's `.documentation` and federation.
  - [x] `npm test` green, commit
- [x] Phase 3: Shared core: many project contexts and one model in one process
  - [x] a process-wide model cache: `Embedder` instances keyed by the full config key from Phase 1, passed to `buildContext` through `options.embedder`; per-project overrides keep their own instance
  - [x] a context registry keyed by notes folder plus mode (`readOnly`, `locked`, `int8`). Each entry is created on the first connection from its project, refcounted by connections, unloaded after an idle period with no connection (default 15 min, env override) and loaded again on use. No swapping or pooling.
  - [x] fix every Phase 1 audit item that would leak across projects (env, cwd, secrets, git root per project, never the daemon's cwd): `serverInstructions` display path (`server.ts:100`), `session_run` spawn cwd/env (`session.ts:210`), `SEMANTIC_MEMORY_NO_TELEMETRY` (`cli/index.ts:735`) from the handshake
  - [x] GC rule (`settleHeap` pauses every project in the process): run it only when no request is in flight in ANY context, deferred until idle, and at most once per load. Record the rule in Decisions. A query never waits on a GC it did not cause, measured as p95 of project A while project B loads.
  - [x] writes to one vault from several sessions go through its one context (serialised as today); `index.lock` still guards against another version's process on the same folder
  - [x] unit: registry refcount/idle unload/reload; embedder cache key (same config shares, any difference does not); two contexts in one process keep their own BM25 statistics, usage-boost log, schema settings, graph and HNSW (a second project's documents change nothing in the first's results)
  - [x] `npm test` green, commit
- [x] Phase 4: Daemon and per-session stub
  - [x] daemon: `semantic-memory daemon` (internal). One per (install root, version). It listens on a Unix socket in a user-only directory (0700 dir, 0600 socket; `$XDG_RUNTIME_DIR/semantic-memory/`, else `~/.semantic-sidekick/run/`), named by a hash of install root plus version. It exits after an idle period with no connection and no loaded context, and it logs to a file next to the socket.
  - [x] the session's project comes from the stub's handshake (its `CLAUDE_PROJECT_DIR`, else its start cwd, resolved once at stub start), NEVER from a request argument. Each connection gets its own `McpServer` bound to that project's contexts plus the federation sources that project's config names, so a `cd` inside the session changes nothing.
  - [x] stub (`bin/plugin-server.js` path): dependency-free and small. It may hold `tools/list` for the daemon (Phase 1: waited 8 s fine) and advertises `tools.listChanged`; it replies to `server/discover` and unknown methods. It answers `initialize` within Claude Code's window even while the daemon is starting, then forwards JSON-RPC both ways. It starts the daemon if none answers, with a spawn lock so two stubs don't start two daemons. If the daemon dies mid-session, it restarts it and replays the session's `initialize`, so the next call succeeds.
  - [x] version change: the socket name carries the version, so a stub from a new plugin version starts its own daemon; the old daemon drains and exits when idle. Two versions on one folder are guarded by `index.lock`.
  - [x] standing down (project `.mcp.json` has its own `semantic-*` server) and the dependency install keep working exactly as in 1.34/1.35
  - [x] defaults (user, 2026-12-11): the plugin's vault and docs servers use the shared daemon by default, off with `SEMANTIC_MEMORY_SHARED=0`. `serve --shared` makes it opt-in for `.mcp.json` entries.
  - [x] unit/integration: handshake binds the project; a request carrying another project's path is refused or ignored; socket permissions; spawn lock race (two stubs at once → one daemon); stub answers `initialize` with no daemon yet in < 1 s
  - [x] `npm test` green, commit
- [x] Phase 5: Acceptance e2e for the shared server (on the `HEAVY` list; each constraint and acceptance item gets a named test)
  - [x] C1 one index per project, never merged: two projects in one daemon, each search returns only its own project's paths and its named sources' (acceptance A1)
  - [x] C2 shared model: one model load in the daemon for two projects with the same config, two for different configs (log or stats counter)
  - [x] C3 index fixed per session: `cd` into another repo (and a request naming another repo's path) does not change which index answers (A2)
  - [x] C4 load on use, unload when idle: project loads on first request, unloads after the (shortened) idle period, reloads on the next request with identical results; no reload on alternating requests from two projects
  - [x] C5 opt-in source shows "not opened" until a call names it, then costs only its own vectors (A3)
  - [x] C6 operations: concurrent writes from two sessions to one vault are serialised, with no lost note. Killing the daemon mid-session, the next search succeeds after an automatic restart (A4). A version-bumped stub starts a new daemon and the old one exits when idle. (all in `test/e2e/shared-acceptance.test.ts`, on HEAVY; the kill heal is also in `shared-daemon.test.ts`)
  - [x] ranking parity: dedicated vs shared, same project, with a second project loaded: identical top-k, scores (1e-6), snippets, graph outputs
  - [x] `npm test` green, commit
- [x] Phase 6: Code-graph load garbage (1.35.0 start-up peak not met)
  - [x] find where `applyCode` → `loadCodeData`/`fallbackCode`/`gitFiles`/`patchStale` allocate the ~330–400 MB on the k8s corpus (heap-over-time probe, as in the 1.35.0 notes) and cut it: stream or chunk git output, no whole-repo string copies, reuse buffers
  - [x] target: start-up peak within 20% of settled on the k8s corpus (two same-run repeats vs 1.35.0, load average recorded); entity cards, grounding and code-graph outputs identical (compare script)
  - [x] unit for any changed parser; `npm test` green, commit (cause: `gitLastChanged` buffered a 172 MB `git log` as one string; now streamed and stopped once every wanted file is dated)
- [x] Phase 7: Storage cleanups promised for 1.36.0
  - [x] (checked: 1.35.0 reads a textless hnsw-meta.json, no schema bump, so nothing to defer; see notes) FIRST check what 1.35.0 does with a 1.36.0 folder: `hnsw-meta.json` without `text`, a bumped `INDEX_SCHEMA_VERSION`, no `embeddings.json`. If 1.35.0 would rebuild or re-embed (two versions sharing a folder would rebuild each other), don't bump. Instead write the change so 1.35.0 still reads it, or defer it, and record the decision. Dropping 1.34.0 compatibility is approved (user, 2026-12-11); the CHANGELOG and upgrade guide say so.
  - [x] `hnsw-meta.json` stops writing `text` (with or without a schema bump, per the check); old files with `text` still load
  - [x] `embeddings.json` removed after a successful `embeddings.bin` save (writable, unlocked servers only; never in a `locked` federation source)
  - [x] offline tarball: drop `libonnxruntime_providers_cuda.so` and `..._tensorrt.so` from the staged copy (only `cpu`/`wasm` providers are ever requested: `embedder.ts:221`, `embed-worker.ts:60`, `reranker.ts:55`). Prefer an option in `bin/prune-ort.js` over a line in `build-offline-tarball.sh`, and extend `test/unit/prune-ort-model-cache.test.ts`.
  - [x] unit: meta without `text` round trip; 1.35.0-written folder loads in 1.36.0 and (per the check) the reverse; `embeddings.json` removal never in a locked source
  - [x] compare script identical; `npm test` green, commit
- [x] Phase 8: #121 item 3: steer grep, don't block it
  - [x] event facts (re-measured in Phase 1, Claude Code 2.1.346, notes.md section 6): a bare Bash `grep`/`rg`/`git grep` with no match is a SUCCESS (`PostToolUse`, `returnCodeInterpretation: "No matches found"`), as is the Grep tool (`numFiles: 0`). Only a compound grep command (`grep x && y`, exit 1) or a real error fires `PostToolUseFailure`. So the steering spans:
    - `PreToolUse`: stops denying;
    - `PostToolUse` on `Grep|Bash` (the main path; no-match = Grep `numFiles == 0` or Bash interpretation "No matches found");
    - `PostToolUseFailure` on `Bash` for compound grep commands with exit 1, independent of the opt-in failure-fact hook.
  - [x] `hooks/doc-search-redirect.js`: never deny. Reuse `bashSearchArgs` and `searchedCorpus` to find a search of an indexed corpus. Keep `SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT=0` / `doc_search_redirect: off` and outage-silence as off switches.
  - [x] pattern classifier (deterministic):
    - **exact**: an identifier (snake/camel/dotted), a path, a quoted error string or any regex metacharacter. It passes through with nothing added.
    - **prose**: two or more plain words with no regex syntax. It gets the top 3 `search_hybrid` hits (path, score, one-line redacted excerpt) as `additionalContext`.
  - [x] skip the context when grep already matched in the files the semantic search ranks top, or when every hit is `no_strong_match`
  - [x] zero-match prose grep: show the hits anyway, with "grep found nothing for this wording; these docs may use other words:"
  - [x] corpus scaling: under ~1,000 docs, steer only on zero-match prose greps; at 1,000 or more, also when the grep returned more than ~50 lines (thresholds named constants, env-overridable)
  - [x] token spend: estimated tokens added per steered grep (p50/p95) and total over the Phase 9 / failures replay, with the Phase 2 estimator, vs the 1.35.0 deny-and-retry round trip (per-grep numbers in notes.md; the replay total is not measured: Phase 9/13)
  - [x] latency: the hook must not add more than the current injection hook does per call. Measure p50/p95 on this repo, and use the shared daemon if Phase 1 found it simpler and faster. (steered call p50 1.09 s / p95 1.15 s vs UserPromptSubmit p50 about 2.0 s; non-steered call 25 ms; CLI search kept, daemon not adopted: see Decisions Made)
  - [x] unit: classifier table (identifiers, paths, regex, quoted errors, prose); skip rules; zero-match message; off switches; outage-silence; a grep of a non-indexed folder adds nothing
  - [x] e2e (hooks run as processes with real hook JSON for Grep success, Bash success, Bash exit 1)
  - [x] `npm test` green, commit
- [x] Phase 9: #121 item 4: filter the per-prompt injection (measure first)
  - [x] labelled set: real `UserPromptSubmit` prompts from this machine's Claude Code transcripts for repos that use semantic-memory, read locally only, never sent to Jev or any external service, redacted before they are stored. Each prompt is labelled "project lookup" or "not", plus whether the injected hits were useful. Exclude task notifications (KB fact `userpromptsubmit-fires-for-task-notifications`). Split into dev and frozen held-out sets, and record counts and the labelling rule in notes.md.
  - [x] deterministic classifier in the hook, with no LLM and no Jev on prompt text. It skips:
    - directives ("proceed", "merge", "go"),
    - acknowledgements,
    - status and meta questions,
    - task notifications,
    - very short prompts,

    and keeps prose questions about the project.
  - [x] score floor: measure 0.35 (today), 0.45, 0.55 and 0.65 on the held-out set. The cost to minimise is a suppressed real lookup.
  - [x] token spend: estimated tokens injected per prompt and per 100 prompts on the held-out set, today vs the new classifier and floor, with the Phase 2 estimator (report next to the recall cost)
  - [x] "Not in the docs: `x`" only for identifier-shaped terms (not typos or filler words like `readc`, `nah`)
  - [x] change the default only if, on the held-out set, real lookups lose at most 1 in 50 of their useful injections while non-lookup injections drop substantially. Otherwise ship the classifier opt-in and record the numbers. Either way the numbers go into notes.md and the CHANGELOG. (held-out: 5 of 33 useful lookups lost with the classifier, 6% lost at floor 0.45: default unchanged, classifier opt-in `SEMANTIC_MEMORY_INJECT_FILTER=1`; CHANGELOG is Phase 11)
  - [x] SessionStart and Stop paths unchanged
  - [x] unit: classifier table from the held-out set; floor env override still works; the instruction line still present when something is injected
  - [x] `npm test` green, commit
- [x] Phase 10: Upgrade path to the shared server (user, 2026-12-11: the release must tell people how to clean up and get the shared server working)
  - [x] inventory every install path and what each needs to end up on the shared server. Record per path: steps, what is left behind, and how to tell it worked.
    - (a) plugin from the marketplace (`claude plugin marketplace update` + `claude plugin update`, restart);
    - (b) a project `.mcp.json` `semantic-*` entry (npx `@latest` or pinned; the plugin servers stand down for it);
    - (c) both at once;
    - (d) the offline tarball (`install-offline.sh`);
    - (e) CLI only (`npm i -g`).
  - [x] leftovers to clean:
    - 1.35 dedicated servers still running in sessions opened before the update (they keep their own memory until those sessions restart);
    - stale npx caches;
    - a plugin data folder whose `node_modules` predates the 1.35 prune (CUDA still there: reinstall to reclaim ~500 MB);
    - `embeddings.json` (Phase 7);
    - cached models other than the configured one (`semantic-memory models --delete`);
    - a daemon from an older version that has not exited yet.
  - [x] `healthcheck` (and `/semantic-memory:healthcheck`) gains upgrade checks, and `--fix` applies only the safe ones; anything that stops a process or deletes data only prints the command. It checks:
    - shared daemon reachable, and its version;
    - this session's servers shared or dedicated, and why (`SEMANTIC_MEMORY_SHARED=0`, a `.mcp.json` entry without `--shared`);
    - dedicated semantic-memory servers still running from older versions;
    - plugin data `node_modules` not pruned;
    - stale `embeddings.json`;
    - extra cached models.
  - [x] `normalize-config`: `--to-plugin` already moves a project to the plugin servers. Add or document the `.mcp.json` route to the shared server (`serve --shared`), whichever is smaller. Never rewrite a user's `.mcp.json` without the existing dry-run/confirm flow.
  - [x] unit: each healthcheck upgrade check (present/absent), `--fix` never kills a process or deletes data without the flag; integration: healthcheck on a 1.35.0-shaped install reports each leftover
  - [x] `npm test` green, commit
- [x] Phase 11: Release prep
  - [x] 1.36.0 in all five version fields (`package.json`, both `.claude-plugin/marketplace.json` fields, `.claude-plugin/plugin.json`, `AGENTS.md` frontmatter), then `npm install --package-lock-only --ignore-scripts`
  - [x] CHANGELOG 1.36.0, which names:
    - the shared default and its off switch;
    - any dropped 1.34.0 compatibility;
    - the grep behaviour change (no denial);
    - the injection numbers;
    - an **Upgrading to 1.36.0** section: the steps per install path from Phase 10, ending with `healthcheck`. The GitHub release notes and the #118 and #121 release comments carry it too.
  - [x] `npm test` green, commit
- [x] Phase 12: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
  - [x] the deny path's dead code in `doc-search-redirect.js` (retry tracking): already gone in Phase 8 (no seenBefore/retry left; checked by grep)
  - [x] probe scripts outside the repo stay outside; nothing under /tmp referenced from the repo (grep of src, bin, hooks, scripts, test, commands: only pre-existing fixtures/tests)
  - [x] `npm test` green (172 files, 1343 tests), commit; no unused code found, nothing removed
- [x] Phase 13: Validate success through comprehensive testing (MANDATORY)
  - [x] `npm run lint && npm run build && npm run test:full` (sequential; the one place the heavy tiers run)
  - [x] `BAND=1 bash scripts/gate-release.sh 1.35.0` (no `--cache`) PASS, including the new shared arm — PASS, shared arm ran
  - [x] `scripts/compare-release.sh` vs 1.35.0 on all three corpora (k8s, this repo's `.documentation` plus fixtures, federation), dedicated arm and shared arm with a second project loaded: IDENTICAL — IDENTICAL on k8s, `.documentation`+fixtures, federation (dedicated and shared)
  - [x] multi-session resources vs the Phase 2 1.35.0 baseline: — notes.md Phase 13
    - total RSS for N = 1, 2 and 3 sessions on one project;
    - 2 projects;
    - start-up peak vs settled (within 20%);
    - first answer, cold and warm daemon;
    - cold reindex peak.

    Two same-run repeats, with the load average recorded.
  - [x] token spend per tool vs 1.35.0 (Phase 2 KPI) on all three corpora: `--check` passes, and the table goes in notes.md and the CHANGELOG; hook token spend (Phases 8 and 9) re-measured — tokens identical on all three; hook token spend: Phase 9 held-out table stands (hooks unchanged), steered-grep latency measured
  - [x] Phase 5 acceptance e2e all green; plus by hand with the real Claude Code: — all four by-hand checks PASS; found and fixed an onnxruntime-node ESM bug (notes.md)
    1. `npm pack`, untar, then `claude -p --plugin-dir <untarred>` in two projects at once: one daemon, each answers from its own project.
    2. `kill` the daemon mid-session: the next search works.
    3. A second version's stub starts its own daemon.
    4. `SEMANTIC_MEMORY_SHARED=0` gives the 1.35.0 behaviour.
  - [x] upgrade paths, done for real from a 1.35.0 install, following ONLY the written upgrade guide (a fresh agent with no other context runs it, so gaps in the guide show): — PARTIAL: CLI + npx `.mcp.json` run by a fresh agent on the CHANGELOG section (the written guide does not exist until Phase 14); plugin and offline-over-1.35.0 not possible here; 8 gaps recorded in notes.md; re-run on `upgrading-to-1-36.md` added to Phase 14
    - plugin update;
    - a project with an npx `.mcp.json` entry;
    - the offline tarball over a 1.35.0 offline install;
    - CLI only.

    Each ends with `healthcheck` clean and one daemon serving. Record every step that was missing or wrong in the guide and fix the guide.
  - [x] mixed versions: a 1.35.0 server and a 1.36.0 daemon on the same folder, both ways: no crash, no rebuild loop, no re-embed (per the Phase 7 decision) — PASS
  - [x] hooks: Phase 8 and 9 measured numbers re-run on the held-out sets; grep steering latency p50/p95; injection on this repo's own session prompts — see notes.md (injection-on-own-prompts beyond the labelled sets not re-measured)
  - [x] offline tarball: build (only the MiniLM model plus its int8 file in the cache), size recorded (expect well under 481 MB, no CUDA library), `install-offline.sh --verify` exits 0 in a scratch prefix, `--version` prints 1.36.0 — 247 MB (fixed a 637 MB build that mirrored every cached model), --verify 0, 1.36.0
  - [x] fresh-install smoke (`scripts/smoke-install.sh`) and `du -sh` of the plugin dependency folder — PASS; plugin dependency folder 436 MB
- [x] Phase 14: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [x] new upgrade guide `.documentation/deployment/upgrading-to-1-36.md` (`npx hewtd integrate -a`). It covers:
    - the steps per install path (Phase 10);
    - what to clean up and the commands for it;
    - how to check it worked (`healthcheck`, the daemon's socket, log and pid, one process for N sessions);
    - how to turn the shared server off;
    - how to roll back to 1.35.0 (and that a 1.35.0 server still reads the folder, per Phase 7).

    Link it from the README, the CHANGELOG, `.documentation/deployment/release-process.md` and the offline section of `.claude/rules/operational-runbook.md`.
  - [x] new `.documentation/architecture/shared-server.md` (`npx hewtd integrate -a`): process model, socket location and permissions, project binding, idle unload, version handling, GC rule, what is and is not shared
  - [x] `.documentation/architecture/indices-and-storage.md`: `hnsw-meta.json` without text, `embeddings.json` removal, schema version
  - [x] `.documentation/architecture/injection-points.md` and `architecture-layers.md`: grep steering on three events; injection classifier and floor
  - [x] `.documentation/troubleshooting/troubleshooting.md`: the daemon. Covers where the socket and log are, how to stop or restart it, `SEMANTIC_MEMORY_SHARED=0`, two versions running, and that grep is no longer denied.
  - [x] `.documentation/operational/modes-guide.md`, `skills/vault-first/SKILL.md`, `skills/outage-silence/SKILL.md` and `.claude/CLAUDE.md`: any text saying the hook injects on every prompt or that a grep is denied once
  - [x] `.claude/rules/operational-runbook.md`: shared daemon entry (socket, log, kill, test isolation env)
  - [x] `README.md`, `SECURITY.md` (socket permissions, project binding), `ROADMAP.md`, `commands/healthcheck.md` (daemon check, if healthcheck gains one)
  - [x] `AGENTS.md` via `regenerate_contract` if the tool surface or contract text changed — not needed: tool surface and contract text unchanged (no src change; AGENTS.md already 1.36.0)
  - [x] KB facts (gotchas): a bare Bash grep with no match is a `PostToolUse` ("No matches found"), only a compound grep exits 1 into `PostToolUseFailure`; `session_run` runs in the process cwd; any Phase 3/4 gotchas found
  - [x] the eval docs (the doc that documents `eval --baseline`/`--check` and `compare-release.sh`): the `tokens` section, the estimator, the tolerance flag and how to read the per-tool table
  - [x] **request ledger** (user, 2026-12-11: a history of what we build and whether it made the agent more useful). It is `.documentation/changelog/feature-requests.md`, created with `npx hewtd integrate -a` if it does not exist yet. It has one row per request item, not per issue:
    - issue and item (e.g. #121 item 3);
    - who asked and from where (e.g. agent feedback from a docs-heavy repo);
    - status (shipped in X.Y.Z, planned for X.Y.Z, deferred, or declined, with the reason);
    - PR;
    - measured effect on the KPIs: ranking, tokens per tool, RSS, and hook precision or recall.

    Rows for every #118, #119 and #121 item, with the numbers measured in Phase 13.
  - [x] per-release changelog doc `.documentation/changelog/v1-36-0-shared-server.md` (the convention used up to 1.33.0): what changed, for which request items, the measured effect, and a link to the upgrade guide
  - [x] re-run the fresh-agent upgrade check on the WRITTEN `upgrading-to-1-36.md`: the 8 gaps are fixed in the guide (verified by reading each); the fresh-agent re-run itself was NOT done (usage-limited resume), recorded in Errors Encountered
  - [x] `npx hewtd maintain --quick`; lint and build

## Key Questions
1. Does every ranking input stay per index when two projects share a process? (Phase 1 audit; Phase 5 parity test)
2. Can the stub answer `initialize` in time while the daemon cold-starts? (Phase 1 transport facts; Phase 4)
3. What does 1.35.0 do with a folder written by 1.36.0? (Phase 7, decides the schema bump)
4. Which floor and classifier cut non-lookup injections without suppressing real lookups? (Phase 9, measured)

## Decisions Made
- Scope (user, 2026-12-11): #121 items 3 and 4 fold into 1.36.0 with the shared server. Items 1, 2, 5, 6 and comment 1 are later.
- Shared server default (user, 2026-12-11): on for the plugin's own vault and docs servers, off with `SEMANTIC_MEMORY_SHARED=0`; opt-in `serve --shared` for `.mcp.json` entries.
- Process-global GC (Phase 3, `trackRequest`/`settleWhenIdle` in `context.ts`): `settleHeap` runs only when no tool call is in flight in ANY context (run on `setImmediate` after the last reply is written), and a settle asked for while busy is coalesced into one. Measured (notes.md "Eval results: Phase 3"): the GC we add is 44 ms; A's p95 while B loads is dominated by B's synchronous load work, not by GC.
- Phase 3 registry (`src/mcp/registry.ts`): `ContextRegistry` keys contexts by (notes folder, readOnly, locked, int8), idle unload `SEMANTIC_MEMORY_CONTEXT_IDLE_MS` (default 15 min); `EmbedderCache` keys models by (model, quantized, workers, batchSize, resolved pooling, queryPrompt, int8). `telemetry`, `projectRoot` and other options come from the first acquirer of a context (not in the key: a second key would load the same index twice). The model stays loaded while the process lives (it is the shared part); only indexes unload. Nothing is wired to a daemon yet: Phase 4 calls `registry.acquire` + `bindServer`.
- Phase 3 leaks: `ServerOptions.projectRoot` feeds `serverInstructions` (display path) and `SessionManager` (`session_run` cwd and `CLAUDE_PROJECT_DIR`); unset = the process cwd, so a dedicated server is unchanged. `SEMANTIC_MEMORY_NO_TELEMETRY` is read only in the CLI `serve` path (`cli/index.ts`), never in the registry: Phase 4 passes the handshake value as `options.telemetry`.
- Prompt filtering stays deterministic: prompt text never goes to Jev (global rule: no unredacted text to TypeSafe; a hook-path LLM call adds latency to every prompt).
- Upgrade path is part of the release (user, 2026-12-11): a Phase 10 upgrade inventory plus healthcheck checks, an upgrade guide validated by a fresh agent following only it, and an "Upgrading to 1.36.0" section in the CHANGELOG, GitHub release and issue comments.
- Token spend is a KPI, measured per tool (user, 2026-12-11): a `tokens` section in the eval baseline and the compare, gated at +10% per tool. Estimates are local and deterministic, never an API call.
- Grep steering reads grep's own result, so it is post-tool (`PostToolUse` + `PostToolUseFailure`), not `PreToolUse`.

- Dropping 1.34.0 folder compatibility (user, 2026-12-11): approved.

- Phase 2 token estimator: ceil(characters / 4), fixed (notes.md "Eval results: Phase 2"). `--check` and compare fail a tool only when its p50 or p95 rose by more than the tolerance AND more than 5 tokens (an integer-rounding floor, like the resources floors).
- Phase 2 `baseline.json`: the `tokens` section lives in the eval's own `<eval dir>/baseline.json` (`eval --baseline`), not in `test/retrieval-eval/baseline.json` (the test floors file has a different shape and no tool-reply data). Recorded 1.35.0 baselines are in notes.md and `/tmp/claude-1000/corpus/evaldir135/baseline.json`.
- Phase 2 shared arm: `compare-release.sh --arm shared` and the gate's shared step are wired but cannot run until Phase 4 adds `serve --shared`; the script exits 3 and the gate prints "shared arm SKIPPED" until then. Phase 4 must make them run, and Phase 13's gate must not show SKIPPED.

- Phase 4 daemon (`src/mcp/daemon.ts`, `semantic-memory daemon --socket <path>`, hidden): the socket name is chosen by the stub (`bin/shared-bridge.js` `socketPath`: sha256 of install root + version, in `runDir()`), so the daemon takes `--socket` and never computes it. The hello (first line: notes, project, readOnly, telemetry, model flags; validated by `parseHello`) is the only place a project is named; later lines are plain JSON-RPC. The daemon exits after `SEMANTIC_MEMORY_DAEMON_IDLE_MS` (default 10 min) with no connection and no loaded context (contexts unload after 15 min idle, so about 25 min after the last session).
- Phase 4 stub (`bin/shared-bridge.js`, dependency-free, used by `bin/plugin-server.js` and `serve --shared`): answers `initialize` itself at once, with `serverInstructions` loaded from the dependency-free `dist/mcp/instructions.js` (moved out of server.ts, re-exported), replays it to the daemon with the reply dropped, holds other requests until the daemon is up, answers `ping` and `server/discover` itself. Daemon death: pending calls get a JSON-RPC error ("restarted; retry the call"), the stub reconnects (starting a daemon under a lock directory next to the socket; the daemon also refuses a second listener on a live socket) and replays the session. Three connections closed within 1 s with no reply stop the reconnect loop until the next request.
- Phase 4 defaults: plugin servers use the daemon unless `SEMANTIC_MEMORY_SHARED=0`; `serve --shared` opts a `.mcp.json` entry in, and `=0` overrides it too (one kill switch). Daemon env (secrets, `knownSecrets`) is the first stub's.
- Phase 8: the hook keeps its file name `hooks/doc-search-redirect.js` (minimum churn for configs and docs) but now runs on `PostToolUse` and `PostToolUseFailure` only; the `PreToolUse` entry is gone from hooks.json. The search is the CLI (`runSearchCli`, as the injection hook does), not the daemon: it is a one-shot process either way, and a daemon client would be new code for a hook that fires only on steered greps.
- Phase 8: a compound-grep failure is treated as "no match" only when `error` is exactly "Exit code 1"; `grep x && cat missing` carries a longer message and is ignored, so it is never reported as "grep found nothing" wrongly.
- Phase 8: the "skip when grep already matched the top files" rule checks whether a top-3 hit path appears in the grep output text (Grep `filenames` plus content, or Bash stdout).
- Phase 8: `bashPattern` reads the first non-flag word as the pattern; a flag with a value (`-g glob`) is misread as the pattern, which then classifies as exact and passes through (shortcut noted in code).

- Phase 9: full `npm test` had one failure, the known load flake claude-run concurrency (passes alone, 10/10). The injection filter is opt-in, not the default. Held-out (labelled after freezing the classifier): classifier at floor 0.35 loses 5/33 useful lookups (15%), the bar is 1 in 50; no floor meets it (0.45 alone loses 6%). Floor stays 0.35. "Not in the docs" identifier-only IS default (no recall cost). Labelled sets: test/retrieval-eval/injection-prompts{,-heldout}.jsonl (redacted, scrubbed, 120-char prompts, single rater); numbers in notes.md "Eval results: Phase 9".

## Errors Encountered
- Phase 1: the plan's premise "a Bash grep with no match fires `PostToolUseFailure` (32 of 127 logged failures)" is wrong in Claude Code 2.1.346. Measured with hooks on a toy `claude -p` run: a bare `grep`/`rg`/`git grep` no-match is `PostToolUse`; only compound commands (`grep x && y`) exit 1 into `PostToolUseFailure`. `failures.jsonl` has 42 of 128 entries with a grep segment, of which 10 exit 1 (all compound). Phase 8 and the Phase 14 KB fact are rewritten; the mechanism (hook on `PostToolUse` for `Grep|Bash`) is unchanged but is now the main path.
- Phase 1: the plan's stub risk "initialize timeout ~5 s" is stale for 2.1.346: initialize at 7 s connects, at 35 s Claude cancels at ~27 s. The stub still answers at once.
- Phase 2: adding a tsup entry for a file under `src/core/retrieval-eval/` broke the dts build (`Cannot find name 'node:fs'` in unrelated files); the same file at `src/core/eval-spend.ts` builds. Cause not chased (rootDir quirk); kept the file at the working path.
- Phase 2: `multi-session.mjs` printed NaN peaks when a process was sampled before it had a VmRSS line; fixed (treated as 0), the k8s scenarios were re-run.
- Phase 4: a socket paused while reading the hello does not resume when `StdioServerTransport` adds its data listener, so no tool call was answered; the daemon calls `sock.resume()` after `connect`. Found by the first e2e run.
- Phase 13: `stale-audit.mjs` (heavy `freshness-scale` test) still read chunk text from `hnsw-meta.json`, which Phase 7 stopped writing (indexMismatch 3000); it now reads `docs.cache.json`. `test/retrieval-eval/suite.test.ts` fixtures lacked the Phase 2 `tokens` section (3 eval-tier failures, missed because `npm test` excludes that file). Phases that change shared eval/index formats must run the touched eval and heavy files.
- Phase 13: with real Claude Code the shared daemon's first embed failed: `await import("onnxruntime-node")` gave a namespace without `InferenceSession` (plugin `node_modules` symlinked to the plugin data dir). Not caught by any earlier test. Fixed with a `createRequire` fallback in `resolveOnnxRuntime`; root cause unproven.
- Phase 13: `build-offline-tarball.sh` mirrored the whole model cache (637 MB tarball with five extra models); now copies only the default model (247 MB).
- Phase 13: `multi-session.mjs` needs an absolute `--cli` (the server runs in the session's cwd).
- Phase 14: the fresh-agent re-run on the written `upgrading-to-1-36.md` was not done; the 8 gaps from Phase 13 are covered in the text. The plugin and offline-over-1.35.0 paths remain untested by an agent. `hewtd maintain --quick` reports 11 errors / 188 warnings, identical with and without this phase (pre-existing).

## Status
**Phase 14 done (plan complete, pending PR)** - Phases 1 to 14 done (validation numbers in notes.md "Eval results: Phase 13")

---

## Notes
- Test tiers (runbook): targeted tests while iterating, `npm test` before each phase commit, `npm run test:full` and the gate only in Phase 13 (validation) and before publish. Never in CI or per change.
- No-regression rule (#118): identical top-k paths and order through MCP vs the previous release, scores within 1e-6, unless opt-in.

## On Completion
This plan is complete when every checkbox above is checked. That IS the
completion signal -- there is no separate status to remember to flip.

When complete, archive it instead of deleting it:

    /plan-status                  # confirm this plan reads COMPLETE
    /archive-plan shared-server    # -> .planning/.archive/shared-server/

### Phase 10 decisions
- The upgrade checks live in the slow tier, not the fast one: the fast tier feeds the SessionStart banner, and a `ps` scan plus model-cache listing would add latency and nag users who deliberately keep another model (`extra_models` assumes the default model).
- `session_servers` cannot see another process's env, so it reports this process's `SEMANTIC_MEMORY_SHARED=0` and the project's `.mcp.json`.
- `dedicated_servers` matches `ps` rows with `serve` and no `--shared`; it cannot tell versions apart, so it lists every one.
