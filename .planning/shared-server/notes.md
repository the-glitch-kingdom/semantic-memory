# Notes: shared-server (1.36.0)

## Research Sources
- #118 body ("Fixes", fix 4) and comments: design constraints (2026-12-09T18:17:47Z) and no-regression requirements (18:19:21Z), copied below
- #121 body items 3 and 4, and its second comment (the grep-steering spec), summarised below
- 1.35.0 plan and notes: `.planning/.archive/memory-footprint/` (local, gitignored): RSS breakdown, code-graph garbage probe, compare harness
- k8s corpus: `/tmp/claude-1000/corpus/k8s-website` (kubernetes/website @81c1bdff7c7b8331d03409611e70fb252e3aceff, 24,997 chunks)

## #118 design constraints for fix 4 (verbatim from the reporter)

These are requirements for the shared-server fix, not suggestions. The goal is to share the process and the model, never the indexes.

1. **One index per project, never merged.** Each project keeps its own index folder and its own vectors in memory. A shared process may hold several projects' indexes side by side, each loaded from its own folder and searched on its own, but must never pool vectors from different projects into one index. Per-project indexes keep each corpus's structure and ranking intact.
2. **What may be shared:** the process, the embedding model, ONNX Runtime and the Node runtime. That is where the saving comes from (about 150 MB per extra project on top of the per-session saving).
3. **The index is fixed per session.** A session searches the index of the project folder it started in (`CLAUDE_PROJECT_DIR`). Changing directory inside a session must not switch or load another index. The server decides the project from the session's own start folder, never from a path passed in a request, and a session can reach only its own project's index plus the sources that project's config names.
4. **Load on use, unload when idle; no swapping.** Two sessions in two different repos at the same time is the normal case. A server that holds one index and swaps would reload (and spike) on every alternating request. Load an index on the first request from its project, keep it while in use, and unload it after an idle period.
5. **Cross-repo only through named federation sources, opt-in by default.** Federation keeps its current shape: each source is its own index, and only result lists are merged. Under a shared server, an opt-in source (`default: false`) should open on the first call that names it and cost only its own vectors (the model is already loaded). Please keep opt-in as the recommended setting for sibling repos in the docs, since a default source loads and is searched in every session of that project.
6. **Operational requirements:**
   - Writes to one vault from several sessions go through the one process, serialised.
   - A crash must not leave search down: each session's MCP stub restarts the shared process.
   - After a plugin update, a running shared process from the old version must notice the version change and restart.
   - The per-session MCP stub that Claude Code starts should stay small, since it only forwards requests.

**Acceptance additions for fix 4:**
- Two sessions in different projects, one shared process: each search returns results only from its own project's index and its named sources.
- `cd` into another repo inside a session does not change which index answers.
- An opt-in source shows "not opened" until a call names it.
- Killing the shared process mid-session: the next search succeeds after an automatic restart.


## #118 ranking inputs that must stay per index (verbatim)
**Ranking inputs that must stay per index under the shared server (fix 4):** BM25 corpus statistics (df, chunk count, mean length), the usage-boost selection log, `vault.schema.yml` settings (`path_class`, `ranking`, `usage_boost`, `federation`, decay), the link graph, and the HNSW index. None of these may be pooled or cached across projects. A second project's documents must never affect the first project's BM25 statistics or usage boost.
**Federation:** federated search results on the existing two-source eval set must be identical to 1.34.0, with the sources opened by a shared process.

## #121 items in scope
- **Item 3, steer grep, don't block it (body item 3 plus comment 2):**
  - never deny a grep;
  - exact patterns (identifier, path, quoted error, regex) pass through with nothing added;
  - prose patterns (two or more plain words, no regex) get the top 3 `search_hybrid` hits (path, score, one-line excerpt);
  - no hits are added when grep matched in the same files the semantic search ranks top, or when every hit is `no_strong_match`;
  - a zero-match prose grep shows the hits anyway: "grep found nothing for this wording; these docs may use other words:";
  - scale by corpus size: about 200 docs, steer on zero-match greps only; 1,000 or more, also on grep output over ~50 lines.
- **Item 4, filter the per-prompt injection in the hook:**
  - classify the prompt in the hook, and inject nothing on prompts that aren't project lookups;
  - add a score floor (the reporter suggests ~0.55; most hits injected in their session scored 0.30–0.50);
  - stop commenting on filler words ("Not in the docs: `nah`"). Seen here too: "Not in the docs: `readc`" for a typo.

## Findings so far (2026-12-11, orientation before planning)
- Plugin MCP servers: `.claude-plugin/plugin.json` `mcpServers` vault and docs, both `node bin/plugin-server.js <key>`. The project is `CLAUDE_PROJECT_DIR || cwd` (plugin-server.js:113), and the launcher re-execs `serve --notes <source>` in-process (line 124).
- `buildContext` already accepts `options.embedder` (src/mcp/context.ts:193), so a shared model can be injected. The embedder config is per project: model, int8, pooling, queryPrompt, and `loadEmbeddingOverrides(notesPath)`.
- Module-level state found by grep:
  - `redact.ts` `knownSecrets` (process env);
  - `telemetry.ts` `recentSearch` (keyed by vault path);
  - `code-graph.ts` `warned` (a Set).

  Files in `src/core` that read env, cwd or git: claude-run, cold, features, healthcheck, jev, redact, skill-*, usage-log. Phase 1 audits which are reached from `serve`.
- `server.ts:100` uses `process.cwd()` for a display path.
- Hooks (`hooks/hooks.json`):
  - `PreToolUse` Grep|Bash → `doc-search-redirect.js` (denies once, lets the identical retry through);
  - `PostToolUseFailure` Bash|mcp__ → `vault-context.js` (failure-fact search, opt-in: `SEMANTIC_MEMORY_FAILURE_HOOK=1`, floor 0.5; measured ~6/10 on target);
  - `UserPromptSubmit` and `SessionStart`/`Stop` → `vault-context.js` (`INJECT_MIN_SCORE` 0.35, top 3, the "Not in the docs" line at vault-context.js:255).
- **A Bash grep with no match exits 1 and fires `PostToolUseFailure`.** This repo's `.claude/.semantic-memory/failures.jsonl` has 32 such entries among 127. The Grep tool's no-match is a success.
- Offline tarball 1.35.0: 481 MB, with `onnxruntime-node` 306 MB uncompressed, of which `libonnxruntime_providers_cuda.so` is 259 MB. The build rsyncs the repo's own `node_modules` (which has the GPU download), then `prune-ort.js linux x64` removes only the other platforms. Only `cpu`/`wasm` providers are ever requested.

## Draft: #121 comment (post only with the user's OK)
> Thanks, this is a useful list, and the ugrep example is exactly the case we built the failure hook for.
>
> **Items 3 and 4 ship in 1.36.0**, with the shared server from #118:
> - **3:** grep is never denied. A prose pattern gets the top semantic hits appended, and a zero-match prose grep shows them with a note that the docs may use other words. Exact patterns pass through untouched. A Bash grep with no match ends as a tool *failure* in Claude Code, so the steering covers both events.
> - **4:** the injection is classified in the hook (deterministic, no model call on prompt text) and gets a higher score floor. Both are measured on labelled real prompts first, and the default changes only if real lookups don't lose their hits. "Not in the docs" will name only identifier-shaped terms.
>
> **Item 1 already exists but is opt-in** (`SEMANTIC_MEMORY_FAILURE_HOOK=1`). Measured on 553 real failures, about 6 in 10 shown facts were on target, below our bar for a default. That's why the ugrep fact didn't show. Improving its precision is the next step for it.
>
> Items 2, 5 and 6, and the roadmap in your first comment, are later releases. We'll likely split the comment into separate issues.

## Phase 1 findings (2026-12-11; code at 013fdc2, Claude Code 2.1.346)

### 1. Process-global state audit (serve path: `src/cli/index.ts:654` serve -> `src/mcp/server.ts` -> `src/mcp/context.ts` -> tools)
Module-level mutable state in `src/core` and `src/mcp` (grep for `let`, `new Map/Set/WeakMap`): only five hold state that changes at run time; the rest are constant tables.

| Item | Where | Verdict | Phase 3/4 action |
|---|---|---|---|
| `knownSecrets` (cache of secret-named env values + `~/.claude/settings.json` env) | `src/core/redact.ts:125`, filled at `:130` | process-global, built from the DAEMON's env, not the session's | safe to share (it is machine-level, not project-level); but the daemon's env is frozen at its first start, so a secret added later is missed until restart. Record only; no per-project copy needed |
| `recentSearch` Map | `src/core/telemetry.ts:90` | per vault (keyed by `vaultPath`) | safe. Two sessions on one vault share the ring, so a read in session B can be correlated to a search in session A (best-effort, time-bounded): acceptable, note in docs |
| `warned` Set | `src/core/code-graph.ts:43` | shared: a warning prints once per process, not per project | safe (stderr only). With a daemon, key by `root+msg` if per-project warnings matter; low value, skip |
| `registries` WeakMap<ServerContext, SourceRegistry> | `src/mcp/sources.ts:61` | per context | safe; one registry per project context, so sources open once per context. Dedupe across projects naming the same source folder is NOT done (see 4) |
| `settleHeap()` (`setFlagsFromString("--expose_gc")` + `gc()`) | `src/mcp/context.ts:33`; called `src/mcp/server.ts:84,87`, `context.ts:640` | process-global: a full GC pauses every project's queries | Phase 3 GC rule (idle in ALL contexts, once per load) |
| Constant Sets (`fields.ts:30`, `decay.ts:95`, `path-class.ts`, `federation.ts:31`, `bm25.ts:6` STOP, `identifiers.ts:9`) | various | immutable | safe |

Per-context already (created inside `buildContext`, `context.ts:186-235`): Indexer, fields, Embedder (unless injected), Reranker, GraphBuilder, TextSearch, Bm25Index, NoteCrud, FrontmatterManager, TagManager, SessionManager, documents, vectorIndex, manifest. BM25 stats, usage-boost log (`context.ts:763-802`, from `notesPath`), schema settings, graph and HNSW are all closure state of one `buildContext` call, so none can pool across projects by construction.

`process.env` reads reached from `serve`:
- `src/cli/index.ts:735`: `SEMANTIC_MEMORY_NO_TELEMETRY` is read once in the CLI and passed as `options.telemetry`. In a daemon it would be the daemon's env. **Must move:** the stub's handshake carries it (a whitelist of env names the session decides: `SEMANTIC_MEMORY_NO_TELEMETRY`, `CLAUDE_PROJECT_DIR`).
- `src/core/embedder.ts:16` `CACHE_DIR = homedir()/.semantic-sidekick/models`: machine-level, safe to share.
- `features.ts`, `usage-log.ts`, `claude-run.ts`, `jev.ts`, `skill-*`, `healthcheck*`: read env but are NOT imported by `src/mcp` (grep `usage-log|features.js` in `src/mcp` is empty); they run from hooks and the CLI. `usage-log` is called only by `hooks/usage-capture.js:94`. Safe, not part of the daemon.

`process.cwd()` / `chdir`: one use on the serve path, `src/mcp/server.ts:100` (`serverInstructions`: `relative(process.cwd(), notesPath)`), a display string in the `instructions`. **Must move:** under a daemon cwd is the daemon's, so the path shown would be wrong for the session. Pass the session's project root (from the handshake) into `serverInstructions`. No `chdir` anywhere in `src/core|mcp`.

**New finding, not in the plan: `session_run` spawns a shell in the process cwd and env.** `src/core/session.ts:210` `spawn(cmd, { shell: true })` has no `cwd` or `env`. Today the server's cwd is the project dir (Claude Code starts the plugin server with cwd = project dir, verified below), so verification commands run in the project. In a daemon they would run in the daemon's cwd. **Must move:** `SessionManager` (built at `context.ts:212`, `new SessionManager(deriveSessionDir(notesPath))`) gets the project root and passes it as `cwd` (and the session's env, or at least `CLAUDE_PROJECT_DIR`). Phase 3/4 acceptance: a `session_run` of `pwd` in two projects returns each project's own root.

git calls: all take an explicit folder, never the process cwd: `code-graph.ts:70,157,179,266,284` (`git -C root`), `git-dates.ts:23,52` (`git -C dir`), `cold.ts:38` (`cwd: dir`). Each context's root comes from its own `notesPath`. Safe. (`execSync`/`spawn` elsewhere is skill-*/claude-run/jev/healthcheck: not on the serve path.)

### 2. Embedder sharing
- A model instance is `Embedder` (`src/core/embedder.ts:132-147`). Its config: `model` (default `DEFAULT_MODEL` :15), `numWorkers` (`DEFAULT_WORKERS = 1`, :21), `batchSize` (16, :24), `quantized` (false, :28), and `overrides`: `pooling`, `queryPrompt`, `int8`. `settings` is resolved from the model dir's config files plus overrides (:147, `resolveEmbedSettings`).
- Per project, `buildContext` builds `new Embedder(options.model, options.workers, options.batchSize, options.quantized, { ...loadEmbeddingOverrides(notesPath), int8?, pooling?, queryPrompt? })` (`context.ts:193-200`) unless `options.embedder` is given. `loadEmbeddingOverrides(notesPath)` (`src/core/fields.ts:50-61`) reads `vault.schema.yml` `embedding:` `pooling`, `query_prompt`, `int8`. So the per-project inputs are exactly: model, quantized, workers, batchSize, and the RESOLVED (pooling, queryPrompt, int8). **Cache key** for Phase 3: `model | quantized | workers | batchSize | resolved pooling | queryPrompt | int8`. Resolve with the same call order the constructor uses (`resolveEmbedSettings(modelDir, overrides)`), so a project that spells out the model's own default and one that leaves it unset share one instance.
- `options.embedder` (`context.ts:194`) is sufficient for injection, and it is already how federation shares: `sources.ts:88` and `:115` pass `embedder: primary.embedder`. Side effect that exists today and should be kept: a federated source is embedded and queried with the PRIMARY's pooling/prompt/int8, not its own `vault.schema.yml`. Under a shared cache this is unchanged (the source's context gets the primary's instance).
- `Embedder.init()` is idempotent and shared (`embedder.ts:160-163`, comment "One shared embedder is initialised by several contexts at once"), so one instance across contexts is already supported.
- `embed-worker.ts` holds nothing between calls: `embedder.ts:401` creates a `new Worker` per `embed` batch when `numWorkers > 1`; worker data is `modelPath, modelName, cacheDir, runtimeLabel, batchSize, pooling` (`embed-worker.ts:7-14`) and the worker builds its own session, so workers are per call, not per project. Default is 1 worker, so the worker path is off.
- ONNX session sharing is by Embedder instance. Two projects with the same model but different pooling or prompt would load two sessions (the key above). Splitting the session from its pooling/prompt settings would share more but is not needed for the stated constraints: the shared-model saving is for the same config, which is the normal case (both use defaults). Decision for Phase 3: key on the full config; do not split session from settings.

### 3. Federation under one process
- `default: false` sources do not open until named: `sources.ts:79-81` `start()` builds only `federation().sources.filter(x => x.default)`, comment "opt-in sources stay closed until openOptIn". Opt-in sources open in `openOne` (`:99-123`) from `openOptIn` (`:162`), keyed by label in the `optIn` Map (`:99`).
- Before a call names it, `list()` (`:128-134`) reports state `"not opened"` (`:132`), which `get_stats`/`help` surface through `registry.list()`.
- Under a daemon: the registry is per `ServerContext` (`:61-63`), so each project's context opens its own sources. A source's index folder is `sourceIndexPath(primary.indexPath, s)` (`:88,:114`), i.e. under the PRIMARY's index folder, so two projects naming the same sibling folder have two separate index folders and two separate in-memory indexes (never merged, ranking inputs per primary). The cost is one copy of the source's vectors per project that names it. Decision: keep that (the constraints forbid pooling; sharing a source across projects is the daemon-level optimisation "keyed by its folder" in the plan, and is only valid for a `locked` source or an identical index folder). Phase 3 default: do not dedupe across projects; revisit only if the Phase 2 two-project measurement shows it matters.

### 4. Claude Code transport facts (empirical, toy stdio MCP server through `claude -p --mcp-config`, v2.1.346; scripts in the scratchpad, not in the repo)
| Question | Result |
|---|---|
| First message | a `server/discover` request (id `server-discover-probe-1`) arrives BEFORE `initialize`; the existing stub answers it with `-32601`, a `{}` result was also accepted. The stub must reply to unknown methods rather than hang |
| Start environment | `CLAUDE_PROJECT_DIR` = the project dir and cwd = the project dir (both identical in the toy run); consistent with the 1.34 notes (`.planning/.archive/plugin-mcp-server/notes.md:5`). The stub can read both at start |
| `initialize` window | answered after 7 s: connected and worked (reply at 7023 ms, tool call succeeded). Answered after 35 s: Claude sent `notifications/cancelled` at ~27 s (27023 ms) and the server never connected (NOTOOL). So in 2.1.346 the window is ~27-30 s, not ~5 s. The "~5 s" in `bin/plugin-server.js:13-15` comes from 2.1.340 ("version negotiation probe timed out"); do not rely on the longer window: keep the stub's answer under 1 s (plan) |
| `tools/list` may wait on the daemon | yes: a reply delayed 8 s was waited for and the later `tools/call` succeeded. No timeout seen up to 8 s (not probed higher) |
| `notifications/tools/list_changed` | honoured: the toy server returned `[]` then sent `list_changed` 3 s later, and Claude re-sent `tools/list` within 1 ms (`recv tools/list id=2` at 3029 ms). In `-p` mode the single-turn model had already decided (NOTOOL), so in non-interactive runs the tool must be present on the FIRST `tools/list`. The server must advertise `capabilities.tools.listChanged: true` (the current stub advertises `tools: {}` only, `plugin-server.js:35`) |
| Consequence for the stub | the stub may block `tools/list` until the daemon answers (up to seconds), which is better than answering an empty list and relying on `list_changed`. It must still answer `initialize` at once (daemon cold start can be 10+ s for the model plus a large index) and forward `tools/list` to the daemon |

### 5. How the hooks search today, and could they use the daemon
- `hooks/vault-context.js:122-135` `runSearchCli` = `execFile("node", [cliBin, "search", ...])` per source (or one federated call, `:156-173`), timeout 30 s. Each spawn loads Node, the model and the index.
- Measured on this repo, `.documentation` index (old 1.34-format files, warm OS cache, load average 0.15): `node dist/cli/index.js search --notes .documentation --limit 8 <query>` x5 = 1.10, 0.91, 0.93, 0.92, 1.04 s, peak RSS 332-340 MB per spawn (so every prompt spawns a ~335 MB process for a second).
- Whole `UserPromptSubmit` hook (`node hooks/vault-context.js`, vault + docs sources, distinct prompts, first run, not suppressed by the fingerprint): 2.03, 2.04, 2.17, 2.08, 2.00 s (p50 2.04 s). A repeated prompt is suppressed in ~0.04 s by the fingerprint check.
- Verdict: a call to the shared daemon would remove the model load and the ~335 MB spawn per prompt, and the injection would then cost an index query (tens of ms). It is the biggest latency win on the table. But it needs the daemon to expose a socket request the hook can use without MCP, and the hook must start/wait the daemon when it is absent. Record only (as planned). Adopt in Phase 8/9 only if the daemon protocol from Phase 4 makes a one-shot request trivial (a JSON-RPC `tools/call` over the same socket would). Baseline numbers for that comparison: hook p50 ~2.0 s, CLI search ~1.0 s.

### 6. Event facts for #121 item 3: the plan's premise is wrong for bare commands (checked, 2.1.346)
Toy run with `PostToolUse` and `PostToolUseFailure` hooks logging every payload (`claude -p --settings`):
| Call | Event | Detail |
|---|---|---|
| Bash `grep -r zzzznomatch f.txt` (no match, exit 1) | **PostToolUse** | `tool_response.returnCodeInterpretation: "No matches found"`, empty stdout |
| Bash `grep ... \| head -5` (no match) | PostToolUse | no interpretation |
| Bash `rg ...`, `git grep ...` (no match) | PostToolUse | `"No matches found"` |
| Bash `egrep -r ... .` (no match) | PostToolUse | no interpretation |
| Bash `grep ... && echo hit` (no match, last exit 1) | **PostToolUseFailure** | `error: "Exit code 1"` |
| Bash `cat nonexistent` | PostToolUseFailure | `error: "Exit code 1\n..."` |
| Grep tool, no match | PostToolUse | `tool_response: {mode:"content", numFiles:0, filenames:[], content:"", numLines:0}` |
| Grep tool, match (files_with_matches) | PostToolUse | `{mode, filenames:[...], numFiles:1}` |
Claude Code treats a simple `grep`/`rg`/`git grep` exit 1 as "no matches" (a success). Only compound commands (`grep ... && x`) and real errors (exit >= 2) fire `PostToolUseFailure`. The earlier claim "32 of 127 logged failures are no-match greps" does not hold: in `.claude/.semantic-memory/failures.jsonl` (128 entries now) 42 commands contain a grep/rg segment, but by exit code: 14 are 144, 12 are 2, 10 are 1 (all within compound commands, the bare ones would not be logged), 3 are 143, 3 other. **Phase 8 consequence:** steering is mainly `PostToolUse` on `Grep|Bash` (no match: Grep `numFiles == 0`, Bash `returnCodeInterpretation == "No matches found"` or empty stdout with a grep segment), and `PostToolUseFailure` on `Bash` only for compound grep commands with exit 1 (cheap to include, same handler). The "Grep tool never fails" part is right. The plan text for Phase 8 and the Phase 14 KB-fact item are corrected accordingly (see Errors Encountered).

### 7. Other pointers verified for later phases
- Hook table (`hooks/hooks.json`): `PreToolUse` `Grep|Bash` -> `doc-search-redirect.js`; `PostToolUseFailure` `Bash|mcp__.*` -> `vault-context.js`; `UserPromptSubmit`, `Stop`, `SessionStart` -> `vault-context.js`. `PostToolUse` already has an entry for `Read|Grep|Glob|Bash|mcp__...` -> `usage-capture.js`.
- `doc-search-redirect.js`: `bashSearchArgs` :44 and `searchedCorpus` :73 are exported and reusable; the deny-once state is `seenBefore` :88-101 (dead after Phase 8: Phase 12); `decide` :115; off switches `SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT` / `doc_search_redirect: off` (`redirectOff` :30).
- `vault-context.js`: `INJECT_MIN_SCORE` :212 (env `SEMANTIC_MEMORY_INJECT_MIN_SCORE`), "Not in the docs" line :255, `isNonHumanPrompt` :1166 (task notifications only), `handlePrompt` :1222 (short-prompt guard is `prompt.length < 8`).
- `bin/plugin-server.js`: project = `CLAUDE_PROJECT_DIR || cwd` :113, stub :22-47 (`initialize`, empty `tools/list`, `ping`), dependency wait `WAIT_MS` :17, handoff re-exec `serve --notes` :123-125.
- `.documentation/.semantic-sidekick-index/` on this repo still has a 15 MB `embeddings.json` and a 0-byte `embeddings.json.<pid>.<id>.tmp` (Nov 2026, 1.34-era): real specimens for Phase 7 (stale `embeddings.json`) and Phase 10 (healthcheck leftover check).
- Issues: #121 comment with the scope is posted (author TheGlitchKing, 2026-12-11; text matches the draft above). The archive deletion of `.planning/memory-footprint/` is in commit `78feb20` (the local copy lives in gitignored `.planning/.archive/memory-footprint/`).

## Append-Only Log

## Eval results: Phase 2 (2026-12-11; 1.35.0 dedicated = the baseline; machine shared with other users, load average recorded per row)

Servers: published 1.35.0 (`~/.cache/semantic-memory-eval/pkg-1.35.0`), `--read-only`, telemetry off, prebuilt 1.35.0-format indexes. Driver: this branch's build. k8s corpus `/tmp/claude-1000/corpus/base135` (a copy of k8s-website @81c1bdff, 24,997 chunks, notes `content/en/docs`); this repo's `.documentation` as a `git clone --local` (338 notes, with code graph). 1.35.0 `--reindex` of k8s: 7 min 43 s wall, 2,441 MB max RSS (load average 0.12 at start).

### Token KPI (what it counts, how)
- Counted: the text of every content item of the reply to each settled tool call (a retried "Indexing in progress" or stale reply is not counted), in the in-process arm and in `--via mcp`, by `src/core/eval-spend.ts`. `search_text` shows twice the calls of the other search tools in the eval because the grep oracle arm calls it too.
- **Estimator (fixed, never change without re-measuring every baseline): tokens = ceil(characters / 4)**, JavaScript string length. It is an estimate, not a tokenizer; JSON with paths runs nearer 3 characters a token, so absolute numbers are low and only deltas between releases mean anything.
- Gate: `eval --check` fails when a tool's p50 or p95 rose by more than `--token-tolerance` (default 0.1) AND by more than 5 tokens; `compare-release.sh` fails an arm on the same rule (`TOKEN_TOLERANCE`). A baseline without the section prints the table and says so (unit-tested).
- Check run: local build against the 1.35.0 baseline on k8s: every tool identical ("no tool's p50 or p95 rose by more than 10%").

### 1.35.0 per-tool tokens (p50 / p95 / total over the run; calls)
k8s, `eval --via mcp --settle`, 17-question smoke set (page titles; not a quality measure), 1,729 notes:

| tool | calls | tok p50 | tok p95 | tok max | tok total | tok per answered |
|---|---|---|---|---|---|---|
| search_hybrid | 17 | 1661 | 1993 | 1993 | 27876 | 1640 |
| search_semantic | 17 | 1586 | 1862 | 1862 | 26410 | 1554 |
| search_text | 34 | 726 | 774 | 782 | 13290 | 782 |
| search_graph | 17 | 220 | 251 | 251 | 3598 | 212 |
| forwardlinks / backlinks | 1729 each | 1 | 1 | 1 | 1729 each | 0 answered (no links in the corpus) |
| graph_statistics | 1 | 252 | 252 | 252 | 252 | 252 |

This repo's `.documentation` (+ code), `eval --via mcp --settle`, the six default sets (105 answerable questions, 144 search calls):

| tool | calls | tok p50 | tok p95 | tok max | tok total | tok per answered |
|---|---|---|---|---|---|---|
| search_hybrid | 144 | 2137 | 2542 | 2776 | 306424 | 2128 |
| search_semantic | 144 | 2088 | 2449 | 2643 | 298862 | 2075 |
| search_text | 288 | 26 | 987 | 1089 | 122993 | 872 |
| search_graph | 105 | 656 | 712 | 762 | 64026 | 610 |
| forwardlinks | 158 | 94 | 719 | 2132 | 33859 | 368 |
| backlinks | 158 | 96 | 859 | 1726 | 33302 | 295 |
| graph_path | 30 | 46 | 70 | 80 | 1370 | 46 |
| graph_statistics | 1 | 256 | 256 | 256 | 256 | 256 |

Also `compare-release.sh --prev 1.35.0 --arm same --fixtures --federation` on a clone of this repo (186 questions x 4 tools, plus 30 graph_path pairs, every note's links, one `list_notes`; 1.35.0 vs this branch, same index: IDENTICAL, 0 top-3 changes, tokens identical):
- `.documentation`: search_hybrid 1982 / 2477 (total 363,612), search_semantic 1939 / 2423, search_text 729 / 859, search_graph 615 / 708, graph_path 28 / 52, list_notes 27,158 (one call), graph_statistics 256.
- federation (41 questions, two sources): search_hybrid 1089 / 1210 (total 46,841), search_semantic 1071 / 1215, search_text 507 / 591, search_graph 387 / 399, graph_path 24 / 27, graph_statistics 259.

### Resources, 1.35.0 dedicated (one process a session), `scripts/multi-session.mjs`, a fresh server per session, sessions started one after another
"total" = RSS summed over every semantic-memory process of the scenario. "start-up peak" = the highest sampled (100 ms) total while that session started (it includes the sessions already running). Each row's load average is start -> end; other users' work on this machine moved it between 0.4 and 8, so first-answer times are not benchmarks, memory is.

| scenario | sessions | settled total MB | sampled peak total MB | first answer ms (per session) | start-up peak of total, MB (per session) | per-process MB | load |
|---|---|---|---|---|---|---|---|
| k8s N=1 (a) | 1 | 877 | 1157 | 7578 | 1157 | 877 | 7.03 -> 7.43 |
| k8s N=1 (b) | 1 | 870 | 1141 | 5130 | 1141 | 870 | 5.98 -> 4.72 |
| k8s N=2 (a) | 2 | 1718 | 1906 | 7876 / 7869 | 1175 / 1906 | 879+839 | 7.43 -> 8.18 |
| k8s N=2 (b) | 2 | 1738 | 2004 | 5111 / 5363 | 1161 / 2004 | 867+872 | 4.72 -> 4.42 |
| k8s N=3 (a) | 3 | 2643 | 2917 | 6796 / 7761 / 6082 | 1182 / 2034 / 2917 | 886+869+888 | 8.18 -> 6.98 |
| k8s N=3 (b) | 3 | 2592 | 2885 | 5262 / 5132 / 5085 | 1143 / 2004 / 2885 | 870+856+866 | 4.42 -> 4.48 |
| k8s + .documentation (a) | 2 projects | 1179 | 1209 | 5120 / 982 | 1146 / 1195 | 867+312 | 6.98 -> 5.98 |
| k8s + .documentation (b) | 2 projects | 1183 | 1212 | 5305 / 1010 | 1155 / 1203 | 875+308 | 4.48 -> 4.09 |
| .documentation N=1 | 1 | 348 | 348 | 1177 | 344 | 348 | 3.48 -> 3.40 |
| .documentation N=2 | 2 | 690 | 690 | 1029 / 1305 | 349 / 687 | 347+343 | 3.40 -> 4.78 |
| .documentation N=3 | 3 | 1033 | 1033 | 1324 / 1441 / 1394 | 343 / 687 / 1029 | 345+343+345 | 4.78 -> 6.50 |

Reading: a session costs the whole index again (k8s 0.87 GB settled, 1.15 GB while starting, +0.29 GB of start-up garbage that Phase 6 targets; `.documentation` 0.35 GB). N sessions cost N times that, linearly: k8s 0.87 / 1.73 / 2.62 GB for 1 / 2 / 3. The start-up peak of the total grows by about 0.87 GB per added session plus the 0.29 GB transient of the one that is starting (1.15 / 2.0 / 2.9 GB). Targets for Phase 13: a second and third session on the same project cost only their own stub plus no second copy of the vectors; two projects cost the sum of the two indexes plus ONE model.
Repeat-to-repeat spread of the settled total: <= 2% (k8s N=1 877/870, N=2 1718/1738, N=3 2643/2592); sampled peak totals within 5%.

### Process tree and the shared arm (plumbing; both become live in Phase 4)
- `eval --via mcp` reports the process that holds the index with its pid and role (`server`; `daemon` when `--daemon-pid <pid>` names one), the stub apart in `others`, and `totalSettledMb` (summed); the text report says which pid each number is. `totalSettledMb` is gated by `--check` like `settledMb` (20% and 20 MB).
- `scripts/multi-session.mjs` totals every process of N sessions, plus any process whose command line matches `--match` (a daemon is not its stub's child), so the same scenario runs unchanged on the shared server.
- `compare-release.sh --arm shared` (and `gate-release.sh`, which runs it when `serve --shared` exists and prints "shared arm SKIPPED" until then) serves local through `serve --shared` with a SECOND project loaded in the same run directory before the run and queried every 200 ms throughout; diffs shared vs the previous release and vs local dedicated, no band. Today it exits 3 ("no serve --shared yet"). The second-project mechanism itself was exercised with both sides dedicated on two fixture copies (12 queries answered while side b ran, IDENTICAL).
- Test isolation: `SEMANTIC_MEMORY_RUN_DIR` (resolved by `src/core/run-dir.ts`: override, else `$XDG_RUNTIME_DIR/semantic-memory`, else `~/.semantic-sidekick/run`) is set to a per-worker temp path by `test/clean-env.ts`, to a fresh directory per server by the eval driver (`--via mcp`), `compare-release.mjs` and `multi-session.mjs`. Phase 4's daemon must take its socket directory from `runDir()`.

## Eval results: Phase 3 (2026-12-11; shared core, not yet wired to a daemon)

**Same-index compare vs 1.35.0** (`compare-release.sh --prev 1.35.0 --arm same --fixtures --federation`, clone of this repo, dedicated path): IDENTICAL on both arms (186 + 41 questions, 0 top-3 changes, graph 0 differences, tokens identical per tool; the run header prints "1.35.0 vs 1.35.0" because package.json is not bumped yet). Load average was 36 at the start (other users), so no latency claim.

**A's latency while B loads** (one process, one `ContextRegistry`, in-memory MCP client on A's `bindServer`, `search_hybrid` every ~20 ms; A = this repo's `.documentation` clone, B = k8s `content/en/docs`, 24,997 chunks, both read-only; throwaway probe, load average 2-3):

| | queries | p50 ms | p95 ms | max ms |
|---|---|---|---|---|
| A alone | 40 | 8 | 14 (22 in the repeat) | 483 (first call) |
| A while B loads (4.3 s) | 9 | 10 | 692 (681 repeat) | 692 |
| A after B is ready (includes our settle) | 20 | 7 | 71 | 71 |

One model, two contexts, 907 MB RSS. `--trace-gc` on the repeat: V8's own GCs during the load cost up to 83 ms, our settle (after B ready and its code graph landed, deferred until idle) 44 ms. So the 690 ms stall is B's synchronous load work (index parse, vector load) on the shared event loop, not a GC: the plan's "a query never waits on a GC it did not cause" holds, but a query does wait on another project's LOAD (only 9 queries completed in 4.3 s). Phase 4/12 should treat moving a context's load off the main thread (or yielding in chunks) as the next lever if that matters; it is not in this plan's scope.

## Eval results: Phase 4
- Shared arm now runs: `compare-release.sh --prev 1.35.0 --corpus <clone of this repo> --notes .documentation --fixtures --federation --arm shared` (1m15s, load ~1): shared-prev IDENTICAL (186 questions, 0 top-3 changes, graph 0 differences, tokens identical per tool; 28 queries of the second project answered while side b ran), shared-dedicated IDENTICAL (29 queries), federation IDENTICAL (41 questions). Header still reads "1.35.0 vs 1.35.0" (package.json not bumped). Daemons from the run were killed by pid afterwards.
- Stub answers `initialize` with no daemon in < 1 s (asserted in test/e2e/shared-daemon.test.ts); two stubs started together start one daemon; `kill -9` of the daemon mid-session: the next calls succeed on a new daemon; the daemon exits by itself once its sessions and contexts are gone.
- Not measured here: stub memory and cold-daemon first-answer time (Phase 12/13 measure the multi-session totals), a `serve --shared` entry in a real Claude Code session (Phase 13).

## Eval results: Phase 5
`test/e2e/shared-acceptance.test.ts` (HEAVY list), 9 tests, all pass (~12 s): C1 to C5 against an in-process daemon (raw socket JSON-RPC), C6 (concurrent writes, kill heal, version-bumped stub with a copied install root and different `package.json` version) and ranking parity against real stub processes. Parity: dedicated `serve` (SHARED=0) vs shared stub on identical copies with a second project answering; search_hybrid/semantic/text, backlinks, forwardlinks, graph_path, graph_statistics equal, numbers within 1e-6. Not measured: parity on the k8s corpus (Phase 3 compare covered that, IDENTICAL).

## Eval results: Phase 6
Cause (measured, not inferred): on k8s/website `git log --since=365.days --name-only` in `gitLastChanged` prints 172 MB (1,148 commits). `execFile` buffered it as a Buffer, then one string, then `split("\n")` made a line array: ~330-400 MB of garbage that landed in the async `applyCode` step. Fix (`src/core/code-graph.ts`): spawn git and read the stream chunk by chunk, keeping only the partial last line, and kill git once every wanted file is dated (newest commit first, so the rest cannot change a date). `gitFiles`, `changedSince`, `ls-files` are small (13.6k files) and untouched.
Equivalence on k8s (13,576 files, and a 300-file subset): old buffered result vs new, identical maps, 880 ms for all files.
`scripts/multi-session.mjs`, k8s, one session, dedicated `serve`, interleaved, one at a time (MB; first answer ms; load start -> end):

| run | build | settled | start-up peak | peak/settled | first answer | load |
|---|---|---|---|---|---|---|
| a | 1.35.0 | 870 | 1149 | 1.32 | 5389 | 10.9 -> 9.1 |
| a | local | 605 | 715 | 1.18 | 2544 | 9.1 -> 7.9 |
| b | 1.35.0 | 873 | 1168 | 1.34 | 5264 | 7.9 -> 6.7 |
| b | local | 602 | 715 | 1.19 | 2609 | 6.7 -> 5.7 |

Target (start-up peak within 20% of settled): met, 1.18 and 1.19 (1.35.0: 1.32). Start-up peak -434 / -453 MB, settled -265 / -271 MB vs 1.35.0 (the settled fall is the uncollected garbage that the one-shot GC left behind). Load was 5-11 from other users: the first-answer drop (about half) is large enough to read, but not a benchmark.
Compare vs 1.35.0, same index (`compare-release.sh --arm same`): k8s `--base` + 17-question smoke set IDENTICAL (0 top-3 changes, graph 0 differences, tokens identical); this repo's `.documentation` clone with `--fixtures --federation` IDENTICAL (186 + 41 questions, entity cards and grounding included, graph 0 differences, tokens identical). The k8s corpus has few code refs, so entity cards and grounding are exercised by the `.documentation` run and the `gitLastChanged` equivalence check above.

Validation: lint and build clean; `npm test` 1 failure in the first run (load-dependent, file not captured), clean on a second run (170 files). No other change.

## Eval results: Phase 7

- Check: 1.35.0 (same `vector.ts`/`context.ts` code: `newVector()` calls `useDocs`, which strips text and reads it from `docs.cache.json`) loads a `hnsw-meta.json` without `text` and never reads `embeddings.json` when `embeddings.bin` exists. No `INDEX_SCHEMA_VERSION` bump, so neither version rebuilds the other's folder.
- Measured both ways: a fixture vault indexed by the 1.36.0 build (textless meta), then `search` by the 1.35.0 package: same top paths as local, `meta.json` byte-identical afterwards (no rebuild). The other way (1.35.0 folder, 1.36.0 serves) is the compare `--arm same` run: IDENTICAL on `.documentation` clone (186 questions) and federation (41), 0 top-3 changes.
- Code: `VectorIndex.save` writes `chunkMeta` as is; `save()` in `context.ts` removes `embeddings.json` once `embeddings.bin` exists (not for `locked` or `readOnly`); `bin/prune-ort.js` takes a 4th arg `gpu` that also drops `libonnxruntime_providers_cuda|tensorrt.*` of the kept platform, used by `build-offline-tarball.sh`.
- Dropped 1.34.0 compatibility (user-approved): a 1.34.0 server on a 1.36.0 folder finds no chunk text and no `embeddings.json`, so it re-embeds. 1.7.2/1.8 positional-key re-key still works from a genuine old `hnsw-meta.json` (text present there).
- Tarball size not measured here (Phase 13).

## Eval results: Phase 8 (grep steering; this repo's `.documentation` copy, 278 md files, index rebuilt in 44 s, load average 5.7)

- Hook: PostToolUse + PostToolUseFailure on Grep|Bash, never denies. Steered call = prose pattern, zero-match (or, at 1,000+ docs, over 50 lines), not skipped.
- 10 own prose zero-match Grep patterns on `.documentation`, 2 runs each (real hook process, real CLI search): steered 7 of 10 (the other 3 had only `no_strong_match` hits and added nothing).
- Latency per steered call: p50 1,090 ms, p95 1,151 ms (n=20; one CLI search, about 1.0 s, as Phase 1 measured). A call that adds nothing (not a search, exact pattern): p50 25 ms, p95 27 ms (n=10). The UserPromptSubmit hook was p50 about 2.0 s in Phase 1, so a steered grep adds less than one injection.
- Tokens added per steered grep (Phase 2 estimator): p50 214, p95 231 (7 blocks: 199 to 231).
- 1.35.0 deny-and-retry, per grep of an indexed folder, exact or prose: 89 tokens for the deny reason plus about 28 for the repeated tool call and one extra round trip. 1.36.0 adds 0 for exact patterns and for every grep that matched in a small corpus; 214 only for steered prose greps, which are the case where grep found nothing.
- Not measured: total over a real session replay (Phase 9 / 13 hold the labelled prompts); live Claude Code `additionalContext` display for PostToolUse was not run (Phase 13 by hand). The Phase 1 event table is the source for the payload shapes the tests use.

## Eval results: Phase 9 (#121 item 4, per-prompt injection filter)

**Data.** Every `<vault-context source="prompt">` block that the `UserPromptSubmit` hook injected, read locally from `~/.claude/projects/*/*.jsonl` (hook attachments hold the query, the hit paths and scores). Excluded: anything under kentro, the stock-trading and wealth repos (financial), `/tmp` scratch projects, task notifications (the hook already skips them: `isNonHumanPrompt`). 1,644 blocks, 1,611 unique (query, hit paths), 536 sampled (hash order, capped per repo so one repo is not 60%); the sample is split dev/held-out by hash of the prompt (258 / 278). Never sent to Jev or any service. Stored in `test/retrieval-eval/injection-prompts.jsonl` (dev) and `injection-prompts-heldout.jsonl`: the first 120 chars of the prompt (that is all the block keeps), redacted with `src/core/redact.ts` (broad), rows with URLs, emails, paths, domains, `[REDACTED]`, pasted content or personal names dropped, repos anonymised, no hit text. Final stored: dev 239 (29 useful lookups, 14 lookups with unhelpful hits, 196 non-lookups), held-out 255 (33 / 31 / 191).

**Labelling rule.** One rater (Claude), no Jev. `lookup` = the prompt asks something the project's docs could answer: how/why/where/what-did-we-decide/how-does-X-work/is-there-a-plan. `not-lookup` = directive or approval ("merge it", "approved"), acknowledgement, status or live-state question ("how many plans left", "is CI green"), question about the agent itself, action request ("can you investigate ..."), pasted material, new-design brainstorming without a docs question. `useful` = at least one of the 3 shown hits is on topic for the prompt (judged from path + snippet). Dev was labelled first and the classifier written from it; held-out was labelled after the classifier was frozen (not looked at before), and never used to choose a constant. Caveat: single rater, borderline cases (design questions) go both ways, and the 1-in-50 bar cannot be resolved by 33 held-out useful lookups (one loss = 3%).

**Classifier** (`isProjectLookup` in `hooks/vault-context.js`, no model): strip leading acknowledgements; fewer than 4 words: no. A sentence or clause (split on `. ? ! , ;` and " or ") that starts with a wh-word or "do we / does / is there / are we / should we / would it ..." and holds no "please / let's / can you": yes. Otherwise a prompt that has "please/let's/can you" or starts with a directive verb or "can we / are you / did you": no. Otherwise yes only if it has a "?" or "not sure / wonder / curious". Dev tuning: 4 rounds (start-anchored; sentence-level wh; clause split + " or "; "not sure" cue).

**Floor and classifier** (estimator ceil(chars/4), tokens of the injected block; tokens/100 prompts counts only prompts that still inject):

| set | arm | floor | useful lookups kept | non-lookups cut | tokens / 100 prompts |
|---|---|---|---|---|---|
| dev | today | 0.35 | 29/29 | 0% | 32,812 |
| dev | floor only | 0.45 | 25/29 (14% lost) | 40% | 21,426 |
| dev | floor only | 0.55 | 13/29 (55% lost) | 77% | 9,155 |
| dev | floor only | 0.65 | 6/29 (79% lost) | 90% | 3,876 |
| dev | classifier | 0.35 | 28/29 (3% lost) | 81% | 10,566 |
| held-out | today | 0.35 | 33/33 | 0% | 33,052 |
| held-out | floor only | 0.45 | 31/33 (6% lost) | 42% | 22,060 |
| held-out | floor only | 0.55 | 19/33 (42% lost) | 76% | 9,331 |
| held-out | floor only | 0.65 | 9/33 (73% lost) | 94% | 2,932 |
| held-out | classifier | 0.35 | 28/33 (15% lost) | 86% | 10,099 |
| held-out | classifier | 0.45 | 26/33 (21% lost) | 92% | 7,373 |
| held-out | classifier | 0.55 | 17/33 (48% lost) | 97% | 3,794 |
| held-out | classifier | 0.65 | 8/33 (76% lost) | 99% | 1,413 |

Median injected block: 325 tokens (dev), 331 (held-out). Useful lookups score low (0.4 to 0.6) as often as chatter does, so a higher floor loses lookups about as fast as it cuts noise; the classifier is the only lever that separates them. Held-out losses (5): "if we put the notes in a specific folder ... would that be ignored?", "would a reconcile skill be valuable ...", "can you use tailscale to get to the droplets?", "let's add it to the proper .env then i suppose right?", "i'm still not understanding why ... it fires up to reingest" (statement-shaped or request-shaped lookups). The stored prompt is the first 120 chars; the hook sees the whole prompt, so some clipped questions would be caught in real use (not measured).

**Decision.** Held-out useful-lookup loss is 15% with the classifier at the 0.35 floor, against the plan's bar of at most 1 in 50 (2%); no higher floor meets it either (6% at 0.45 with no classifier, and that cuts only 42% of non-lookups). So the default does NOT change: floor stays 0.35 and the classifier ships opt-in as `SEMANTIC_MEMORY_INJECT_FILTER=1` (it also skips the search, saving the ~1 to 2 s hook time on filtered prompts). Opt-in estimate on held-out: tokens per 100 prompts 33,052 to 10,099 (-69%), at 5 of 33 useful lookups lost. Re-test when the labelled set is larger or the rules improve.

**"Not in the docs"** now lists only identifier-shaped terms (`_ . / - ( )`, camelCase/PascalCase, ALL_CAPS 3+). This has no recall cost (it only drops a claim) so it IS the default. Over the stored sets, blocks carrying a "Not in the docs" line fall from 33 to 3 (dev) and 29 to 2 (held-out); the dropped terms are typos and filler (`seperate`, `ahh`, `reboot`, `noone`). Cost: a capitalised vendor name (`Hotjar`) is no longer reported as absent.

SessionStart and Stop paths are untouched (only `handlePrompt` and `formatContextBlock` changed). For the CHANGELOG (Phase 11): opt-in `SEMANTIC_MEMORY_INJECT_FILTER=1`, numbers above, the "Not in the docs" change. For Phase 14: configuration-reference (env var), injection-points.md. Phase 13 re-runs the held-out table on the final code.

## Eval results: Phase 10 (upgrade path)

Upgrade inventory (the written guide in Phase 14 follows this; every path ends with `semantic-memory healthcheck`, which must show `shared_daemon ... reachable` once a session has run, and nothing else warned):

| Path | Steps | Left behind | Worked when |
|---|---|---|---|
| (a) plugin | `claude plugin marketplace update`, `claude plugin update semantic-memory`, restart sessions | 1.35 dedicated servers of old sessions; plugin-data `node_modules` with CUDA (reuse of an unchanged dependency set keeps it): `node <plugin root>/bin/prune-ort.js <data>/node_modules linux x64 gpu`; `embeddings.json` | one `daemon --socket` process for all sessions; `shared_daemon` ok |
| (b) `.mcp.json` entry | `npx` form: next start fetches 1.36; add `"--shared"` to `serve` args, or `normalize-config --to-plugin` | stale npx cache (`rm -rf ~/.npm/_npx/*/node_modules/@theglitchking`), dedicated servers | `session_servers` ok |
| (c) both | the plugin stands down while a `semantic-*` entry exists: do (b) | as (a) and (b) | as (b) |
| (d) offline tarball | extract, `./install-offline.sh` (atomic swap, `--rollback` available); the tarball's prune now drops CUDA | `.previous/` | `install-offline.sh --verify` exit 0, `shared_daemon` ok |
| (e) CLI only | `npm i -g @theglitchking/semantic-memory@1.36.0`; no daemon unless `serve --shared` or the plugin | extra models (`semantic-memory models --delete`) | `--version` 1.36.0 |

Checks: `src/core/upgrade-checks.ts`, in the slow tier (so `--fast` and the SessionStart banner never pay for or show them). The CLI prints each warned check's command under the banner. `--fix` plans none of them: every cleanup stops a process or deletes data, so `planFixes` reports the command as skipped.
`normalize-config`: documented, not coded (`--to-plugin` already exists; hand-adding `--shared` is one word). Checked this machine: the plugin data folder still holds `libonnxruntime_providers_cuda.so`, so `plugin_deps_pruned` has a real specimen.

## Eval results: Phase 13 (validation, 2026-12-11; machine shared with other users, load average per row)

**Full tiers** (`npm run lint && npm run build && npm run test:full`): fast 172 files / 1343 tests pass; heavy 1 failure; eval 1 file failed. Both were real, found only here, fixed:
- `test/integration/freshness-scale.test.ts` (heavy): `scripts/retrieval-eval/stale-audit.mjs` compared chunk text of `hnsw-meta.json` with disk, but Phase 7 stopped writing text there (indexMismatch 3000). The audit now reads chunk text from `docs.cache.json`, the source a session serves. Passes.
- `test/retrieval-eval/suite.test.ts` (eval): three tests built reports without the `tokens` section Phase 2 added (`formatSpend(undefined)`). Fixtures gained `tokens: {}`. Phase 2/3 ran only `npm test`, which excludes this file. Passes.
- Found by hand with real Claude Code (below): `ort.InferenceSession` undefined in the shared daemon. Fixed in `src/core/embedder.ts`.
A final `lint && build && npm test && npm run eval` ran after the fixes (result under Status below).

**Gate** `BAND=1 bash scripts/gate-release.sh 1.35.0` (no `--cache`, load 3.2 at start, shared arm RAN, no SKIPPED): PASS. Plain and export, cli and mcp: hybrid @1 91/91 and 93/93, multi @1 20/20, multi @3/@8 28/28 and 31/31 (32/32 export), cov@3 0.811 and 0.823 equal, dominance 37 and 31 equal, negatives flagged 42/42, false flags 7/7, mcp vs cli 0 of 186 differ, first answer 917-959 ms, titled #1 139/139. Same-index 0 of 186 changed top-3, federation 0 of 41, shared-prev 0 of 186, shared-dedicated 0 of 186.

**Compare vs 1.35.0** (`compare-release.sh`): this repo's `.documentation` + fixtures + federation, dedicated and shared (second project loaded and queried throughout): IDENTICAL (in the gate). k8s (`--base` 1.35.0-format index, 17-question smoke set, 1,729 notes): same-index arm and shared arm (shared-prev, shared-dedicated, 17 queries of the second project answered during the run) all IDENTICAL, graph 0 differences, tokens identical per tool. `eval --via mcp --settle --check` on k8s against the 1.35.0 baseline: exit 0, every count equal, "no tool's p50 or p95 rose by more than 10%", first answer 5256 -> 2780 ms, peak 1164 -> 709 MB, settled 875 -> 648 MB.

**Tokens per tool** (p50 / p95, ceil(chars/4)), identical on all three corpora to the Phase 2 tables: k8s search_hybrid 1661/1993, search_semantic 1586/1862, search_text 643/650 (compare; 726/774 in the eval's grep-oracle arm), search_graph 220/251, graph_statistics 252; `.documentation`: search_hybrid 1982/2477, search_semantic 1939/2423, search_text 729/859, search_graph 615/708; federation: 1089/1210, 1071/1215, 507/591, 387/399. Rise: none on any tool.

**Resources** (`scripts/multi-session.mjs`, k8s read-only, two same-run repeats a/b per row, `--cli` absolute; shared = `serve --shared`, daemon matched with `--match`; settled total MB / sampled peak total / first answers ms / load start -> end):

| scenario | 1.35.0 (Phase 2, settled) | 1.36.0 dedicated | 1.36.0 shared |
|---|---|---|---|
| k8s N=1 | 877 / 870 | 604, 609 / 713, 718 / 2624, 2612 / 2.9->2.6, 2.5->2.2 | 696, 707 / 824, 827 / 2882, 2935 / 4.8->4.2, 3.9->3.9 |
| k8s N=2 | 1718 / 1738 | 1210, 1211 / 1319, 1319 / 2588+2696, 2673+2649 | 815, 817 / 851, 843 / 2890+362, 2902+367 |
| k8s N=3 | 2643 / 2592 | 1798, 1828 / 1906, 1935 / 2984+3405+2706 | 931, 914 / 964, 948 / 2878+359+372, 2998+396+364 |
| k8s + docs (2 projects) | 1179 / 1183 | 1992 (outlier: docs first answer 34.9 s at load 4-5), 948 | 842, 829 / 852, 852 / 2991+890, 2917+886 |
| .documentation N=3 | 1033 | 1029, 1025 | 633, 655 / 694, 687 / 1293+361+373, 1245+351+354 |

Shared k8s N=1: daemon 596-606 MB + stub 100-102 MB. Each extra session adds one stub (~105 MB, mostly node + SDK) and nothing for the index: 1 / 2 / 3 sessions = 0.70 / 0.82 / 0.92 GB against 0.88 / 1.73 / 2.62 GB for 1.35.0. Start-up peak vs settled (N=1): dedicated 718/609 = 1.18, shared 827/707 = 1.17 (1.35.0: 1.32); within 20%. First answer, cold daemon (session 1) 2.9 s on k8s (1.35.0 5.1-7.6 s, dedicated 1.36.0 2.6 s); warm daemon (sessions 2, 3) 0.35-0.40 s k8s, 0.35 s docs. The 1992 MB repeat is one dedicated run where the k8s server kept 1437 MB; its twin is 948 MB. Not explained, not chased; it is the dedicated path, which the release no longer changes.
Cold reindex of k8s (copy, `--reindex`, `/usr/bin/time -v`): 1.36.0 peak 1,940 MB, 9:04 wall at 650% CPU with load 1-10 (1.35.0 at load 0.12: 7:43 wall, 2,441 MB): memory -20%, wall time not comparable (contended machine). Index files: `hnsw-meta.json` 2.2 MB against 19.8 MB, other files byte-equal in size. Only one repeat of the reindex.

**Real Claude Code 2.1.346** (`npm pack`, untar, `claude -p --plugin-dir`, two scratch projects, `SEMANTIC_MEMORY_RUN_DIR` isolated, haiku; docs server `search_hybrid`):
1. Two projects at once: each answered from its own project (A: pelicans-guide, B: lighthouses-guide), one daemon. PASS.
2. `kill -9` the daemon, then a new session: the stub started a new daemon, answer correct. (A kill in the middle of one `-p` turn is not drivable by hand; covered by the Phase 5 e2e.) PASS.
3. Copy of the package with version 1.36.1-test: its own daemon on its own socket (two daemons, each answering). PASS.
4. `SEMANTIC_MEMORY_SHARED=0`: answered, no daemon started. PASS.
Found on the way: every shared daemon launched through the plugin failed its first embed with `Cannot read properties of undefined (reading 'create')` (the plugin package's `node_modules` is a symlink to the plugin data dir). In the daemon, `await import("onnxruntime-node")` returned an ESM namespace whose `InferenceSession` was undefined (a half-evaluated copy; `createRequire` of the same package was whole; `@huggingface/transformers` is statically imported first). It did not reproduce in the Phase 5 e2e, with the same stubs driven by hand, or in standalone node. Fix: `resolveOnnxRuntime` falls back to `createRequire(import.meta.url)("onnxruntime-node")` when the namespace has no `InferenceSession` (`src/core/embedder.ts`, `test/unit/onnx-runtime.test.ts`). Verified with the same four runs after the fix. Root cause of the half-evaluated copy is not proven.

**Mixed versions** (1.35.0 package from the eval cache, 1.36.0 build; fixture docs): a 1.35.0-built folder served by a `serve --shared` daemon read-only: answers, `embeddings.bin` and `hnsw.bin` sha256 unchanged, no "Embedding" lines. A 1.36.0-built folder (`hnsw-meta.json` has 0 `"text"` entries) served at the same time by a LONG-LIVED 1.35.0 server and a 1.36.0 shared stub: both answer the same path, two queries each, no crash, no re-embed, all index files byte-equal afterwards (sha256 of embeddings.bin, hnsw.bin, hnsw-meta.json, meta.json). A writable 1.35.0 and 1.36.0 writer on one folder was not tried.

**Hooks.** Grep steering (hook process, scratch project with plugin root, 15 runs): a steered call (prose pattern, no match, searches the index) p50 921 ms, p95 1196 ms (the one-shot CLI search; load 4); an exact-pattern pass-through p50 27 ms, p95 28 ms. The steered runs added no text because the 3-note scratch corpus has only `no_strong_match` hits (the skip rule), so the added-token cost is covered by the Phase 8 measure. Injection tables: `hooks/vault-context.js` has no change since Phase 9 (`git diff cc1fd76 HEAD -- hooks/` empty), the classifier is a pure function, and `test/unit/injection-filter.test.ts` (floors on the dev and held-out sets) passes in `npm test`, so the Phase 9 held-out numbers stand unchanged (classifier at floor 0.35: 28/33 lookups kept, 86% of non-lookups cut, 10,099 tokens per 100 prompts against 33,052 today). Not re-measured: injection on this repo's own session prompts beyond the labelled sets (they are mined from local transcripts, this repo's included).

**Offline tarball** (`build-offline-tarball.sh --allow-dirty`): the first build was 637 MB because it mirrored the builder's whole `~/.semantic-sidekick/models/` (five other models, 0.6 GB). The script now copies only the default model's two directories. Result: 247 MB (1m 21s with the build), model dirs hold MiniLM `model.onnx` + `model_quint8_avx2.onnx` + configs + tokenizer, no `*cuda*` or `*tensorrt*` file; `install-offline.sh --prefix <scratch>` installs 1.36.0, `--verify` exits 0 ("10221 files match"), `plugin/dist/cli/index.js --version` prints 1.36.0. Installed plugin `node_modules` 556 MB (extracted tarball 673 MB). Not done: installing over a real 1.35.0 offline install (no 1.35.0 tarball built).
**Fresh-install smoke** (`scripts/smoke-install.sh`): SMOKE PASS (v1.36.0). Plugin data dependency folder after a fresh plugin install: 436 MB (`@huggingface` 158 MB, `onnxruntime-web` 146 MB, `onnxruntime-node` 45 MB, no CUDA provider; the fresh install is already pruned).

**Upgrade paths, followed by a fresh agent** (`claude -p`, sonnet, given ONLY the CHANGELOG "Upgrading to 1.36.0" section; sandboxed to a scratch project with a real 1.35.0 npm install and an npx `.mcp.json` entry; the 1.36.0 tarball stood in for the registry): done: CLI/project dependency upgrade to the tarball, one daemon serving (pid, socket under the run dir), search answered, `healthcheck` ran. Not done by it: the `.mcp.json` edit (denied by the sandbox permission layer, so the `--shared` step was not exercised by the agent). Not done at all: the plugin path (no marketplace for an unpublished version) and the offline-over-1.35.0 path. Gaps the agent reported, for the Phase 14 guide (`upgrading-to-1-36.md`): (1) the project may also hold an npm dependency whose `.mcp.json` entry runs `./node_modules/.../bin/semantic-memory`: say to `npm i` 1.36.0 there; (2) an entry without a `serve` subcommand gets no `--shared`: say what to do (normalize-config or add `serve --shared`); (3) healthcheck still prints the fragile `npx-@latest` warning after `--shared`: name `normalize-config` as the fix for that; (4) tell how to tell a stale dedicated pid from a live session before running a printed `kill`; (5) healthcheck prints warnings only, so `shared_daemon ... reachable` is visible only with `healthcheck --json`: say "no shared_daemon warning" or use `--json`; (6) the first search after a cold daemon returns "Indexing in progress": say to retry; (7) the `rm -rf ~/.npm/_npx/...` step uses the real npm cache; (8) `<plugin root>` / `<plugin data>` placeholders: say to copy the command healthcheck prints. Because the real guide does not exist until Phase 14, the plan's "fresh agent follows the written guide" must be re-run on `upgrading-to-1-36.md` after Phase 14 writes it.

Final validation after the fixes: `npm run lint && npm run build && npm test && npm run eval` exit 0 (173 files / 1344 tests; eval 31 files / 300 pass, 6 expected fail), plus `npm run test:heavy` again (17 files, 211 pass, 1 skipped) because the embedder change post-dates the first heavy run.

## Eval results: Phase 14
Documentation only; no measurements. Docs pass: upgrade guide, shared-server architecture, request ledger, v1.36.0 changelog doc, troubleshooting daemon section, configuration-reference env vars, eval-guide token section, SECURITY/ROADMAP/README/CHANGELOG/runbook updates. Offline tarball size in docs now 247 MB.
