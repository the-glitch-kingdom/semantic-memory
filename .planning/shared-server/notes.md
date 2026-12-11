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

## Append-Only Log
