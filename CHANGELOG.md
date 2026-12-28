# Changelog

All notable changes to semantic-memory (formerly semantic-sidekick) will be documented here.

## [Unreleased]

## [1.37.0] - 2026-12-28

Issues #125, #126 and #127: recorded knowledge at the three moments an agent needs it without knowing to ask (after a failure, before an edit, at a restart or compaction). Each was measured on labelled real sessions before any default changed; only the session card is on by default. No MCP tool output changed. Nothing blocks a tool call.

No end-to-end gain in answer accuracy or cost is claimed for this release. The effects measured per hook are in the table below.

### Added

- #127: **where-things-stand card** on SessionStart for `startup`, `resume` and `compact` (on by default; off: `SEMANTIC_MEMORY_SESSION_CARD=0`). It shows the date, the branch and its last commit, open PRs on the branch (`gh`, 2 s timeout, skipped when missing; `SEMANTIC_MEMORY_CARD_NO_GH=1` skips it), the active plan and phase, and since the last session: docs changed, facts added, PRs merged. It replaces the `<vault-state-since>` block and the seeded "<repo> <branch>" search; the drift check, speaker profile and curated digest stay, and `clear` keeps the old output. A `SessionEnd` hook writes the last-session marker (`.claude/.semantic-memory/last-session.json`, atomic). About 125 tokens; 59 ms without `gh`, about 0.5 s with it.
- #126: **pre-edit hook** (opt-in: `SEMANTIC_MEMORY_EDIT_HOOK=1`). A `PreToolUse` hook on `Edit|Write|MultiEdit` shows up to 3 lines of the facts (gotchas with `## Instead` first) and docs that cite the file about to be edited, once per file per session. It never denies. It reads a new `code-refs.json` sidecar in the index folder (written at index save, never loads the model): p50 31 ms, p95 40 ms on a 1.3k-doc corpus, about 125 tokens per showing. Skips files nothing cites, generated files and the notes folder.
- `eval-failures --gate phrase` (and `--phrase-words`, default 5) replays the failure hook's new evidence rule.

### Changed

- The real-corpus and long-term evals run on this repo's docs and date frozen at the commit their floors were measured on, so only code moves their scores. No floor changed.
- #125: the failure hook (still opt-in, `SEMANTIC_MEMORY_FAILURE_HOOK=1`) shows a fact only with evidence that it names this failure: a shared run of 5 error words, or a bare exit code other than 1/2 named with the command's program, on facts scoring at least 0.50. It skips errors under 10 characters and bare exit codes 1 and 2 before searching, and says what the fact names.

### Measured (labelled real sessions; facts that existed at the failure)

| | 1.36.0 | 1.37.0 |
|---|---|---|
| Failure hook, dev: right / shown | 22 / 293 (7.5%) | 18 / 19 |
| Failure hook, held-out: right / shown | 8 / 116 | 4 / 5 |
| Failures that get a fact | 41.9% | ~1.5% (~90 tokens each) |
| Pre-edit notes on target (dev / held-out) | n/a | 44% / 48% |
| Restarts that re-discover state in their first 10 tool calls | 71% after compaction, 54% after resume | field numbers in #138 |

Why the defaults: the failure hook stays opt-in because the held-out set has only 20 answerable failures, short of the 40-shown minimum for the 95% bar. The pre-edit hook is opt-in because a replay shows no token saving to pay for its ~900 tokens per editing session (net-saving rule). The card is on because the calls it answers after a restart cost about 1,440 tokens per session against at most ~460 it adds; #138 checks the restart re-ask rate after a week and turns it off if the rate does not fall.

## [1.36.0] - 2026-12-11

Issue #118 part 2 (one server for all sessions) and #121 items 3 and 4 (grep steering, per-prompt injection). Search results are meant to be identical to 1.35.0 (`scripts/compare-release.sh`, dedicated and shared arms). Measured at release validation (k8s website docs, 25k chunks, read-only; 1.35.0 baseline from the same scripts):

| RSS summed over every process | 1.35.0 | 1.36.0 dedicated | 1.36.0 shared |
|---|---|---|---|
| 1 session | 877 MB | 605 MB | 700 MB (daemon 600 + stub 100) |
| 2 sessions | 1,718 MB | 1,210 MB | 816 MB |
| 3 sessions | 2,643 MB | 1,813 MB | 922 MB |
| 2 projects (k8s + this repo's docs) | 1,179 MB | 948 MB (one repeat 1,992 MB) | 835 MB |

Start-up peak over settled: 1.32 (1.35.0), 1.18 (1.36.0). A second and third session on the same project answer their first search in about 0.36 s (warm daemon); the first session pays the index load (2.9 s on k8s). Cold reindex of k8s: peak 1.94 GB against 2.44 GB, `hnsw-meta.json` 2.2 MB against 19.8 MB. Reply tokens per tool are identical to 1.35.0 on all three corpora (k8s, this repo's docs, federation); top-3 paths identical on the same index (`gate:release`, dedicated and shared arms). The offline tarball is 247 MB with no CUDA/TensorRT library.

### Added

- #118: shared server. One `semantic-memory daemon` per install and version holds every project's index and ONE embedding model; each session runs a small dependency-free stub (`bin/shared-bridge.js`) that answers `initialize` at once, starts the daemon when needed and forwards requests over a Unix socket (0700 directory, 0600 socket; the first line of a connection names the project, so a tool request can never pick another project). Each project keeps its own BM25, usage log, schema, graph and vectors; contexts unload after `SEMANTIC_MEMORY_CONTEXT_IDLE_MS` (default 15 min) and the daemon exits after `SEMANTIC_MEMORY_DAEMON_IDLE_MS` (default 10 min) with nothing loaded. If the daemon dies, the next call restarts it. Log: next to the socket. `serve --shared` opts a `.mcp.json` entry in. Socket directory: `SEMANTIC_MEMORY_RUN_DIR`, else `$XDG_RUNTIME_DIR/semantic-memory`, else `~/.semantic-sidekick/run`.
- #121: `SEMANTIC_MEMORY_INJECT_FILTER=1` (opt-in) skips the per-prompt search for prompts that are not project lookups (deterministic classifier, no model call).
- `healthcheck` upgrade checks (slow tier only): `shared_daemon`, `session_servers`, `dedicated_servers`, `plugin_deps_pruned`, `stale_embeddings_json`, `extra_models`. `--fix` never stops a process or deletes data; it prints the command.
- Eval: a `tokens` section (estimator ceil(chars/4), per-tool p50/p95/max) in `eval --baseline` and `--check` (`--token-tolerance`, default 0.1), process-tree resources (`--daemon-pid`), `compare-release.sh --arm shared`, `scripts/multi-session.mjs`.

### Changed

- **The plugin's servers use the shared daemon by default.** `SEMANTIC_MEMORY_SHARED=0` turns that off (dedicated server per session, as in 1.35.0) and also overrides `serve --shared`. `knownSecrets` for redaction is fixed at the env of the stub that first started the daemon.
- #121: a grep of the indexed docs is no longer denied. The `PreToolUse` deny-once is gone; after a prose grep (two or more plain words) that found nothing, or at 1,000+ docs one that returned more than 50 lines, a `PostToolUse` (and, for compound commands, `PostToolUseFailure`) hook adds the top 3 doc hits. Identifiers, paths, quoted errors and single words pass through untouched. Off switches are unchanged (`SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT=0`).
- #121: "Not in the docs" in the injected block lists only identifier-shaped terms, so filler and typos are no longer reported as missing. A capitalised vendor name (`Hotjar`) is no longer reported as absent.
- `hnsw-meta.json` no longer stores chunk text, and `embeddings.json` is removed once `embeddings.bin` is saved. **Dropped 1.34.0 compatibility:** a 1.34.0 server on a folder written by 1.36.0 finds no chunk text and no `embeddings.json` and re-embeds. 1.35.0 reads a 1.36.0 folder without a rebuild.
- The offline tarball also drops the CUDA and TensorRT onnxruntime providers.
- `session_run` runs in the project root (needed once one process serves many projects).

### Fixed

- The code-graph load streams the 365-day `git log` (172 MB on k8s) instead of buffering it, which was the start-up garbage behind the 1.35.0 start-up peak.

### Injection numbers (held-out, 33 useful lookups and 191 non-lookups; the default is unchanged: floor 0.35, no filter)

| arm | useful lookups lost | non-lookups cut | tokens per 100 prompts |
|---|---|---|---|
| today (0.35) | 0 | 0% | 33,052 |
| floor 0.45 | 6% | 42% | 22,060 |
| classifier, opt-in | 15% (5/33) | 86% | 10,099 |

The classifier missed the bar for a default (at most 1 lost in 50), so it is opt-in; a higher floor loses lookups as fast as it cuts noise.

### Upgrading to 1.36.0

Full guide per install path, with rollback: [.documentation/deployment/upgrading-to-1-36.md](.documentation/deployment/upgrading-to-1-36.md).

Sessions opened before the update keep their 1.35 dedicated servers (and their memory) until they restart. Every path ends with `semantic-memory healthcheck`: `shared_daemon` should read reachable once a session has run, with nothing else warned. The CLI prints the command for each warning; none is run for you.

- **Plugin:** `claude plugin marketplace update`, `claude plugin update semantic-memory`, restart sessions. If `plugin_deps_pruned` warns, reclaim about 500 MB: `node <plugin root>/bin/prune-ort.js <plugin data>/node_modules linux x64 gpu`.
- **Project `.mcp.json` entry:** the next start fetches 1.36.0. Add `"--shared"` to the `serve` args, or run `normalize-config --to-plugin`. Clear a stale npx cache: `rm -rf ~/.npm/_npx/*/node_modules/@theglitchking`.
- **Both plugin and `.mcp.json`:** the plugin's servers stand down while a `semantic-*` entry exists, so follow the `.mcp.json` steps.
- **Offline tarball:** extract, `./install-offline.sh` (`--rollback` is available; `--verify` should exit 0).
- **CLI only:** `npm i -g @theglitchking/semantic-memory@1.36.0`. There is no daemon unless you use `serve --shared` or the plugin.
- **Cleanup:** `semantic-memory models --delete` removes cached models other than the configured one; a stale `embeddings.json` goes at the next save by a writable 1.36.0 server (or `rm` it). Opt out of sharing with `SEMANTIC_MEMORY_SHARED=0`.

## [1.35.0] - 2026-12-09

Issue #118 part 1 (memory footprint) and #119 (eval graph arm and resources). Search results are identical to 1.34.0 (same top-k paths and order, scores within 1e-6, checked through MCP with `scripts/compare-release.sh`), except the graph change named under Fixed. One garbage collection after a warm load or a rebuild (never on the query path) makes the settled RSS deterministic: on a 25k-chunk corpus 1.35.0 settled at about 1,145 MB every run, against 1,600 MB for 1.34.0 in two same-run measurements (-451 and -460 MB). 1.34.0 sometimes collects that garbage itself (859 MB in one earlier run), so the saving is up to about 450 MB against an un-collected 1.34.0 and none against a lucky one. The start-up peak is not lower than settled (about 1,515 MB, +32%): a GC cannot lower a peak, and that garbage comes from the code-graph load, left for 1.36.0. The cold reindex peak is 19% lower (2,418 MB to 1,964 MB). Further saving needs the opt-in int8 model or the 1.36.0 shared server.

### Added

- #119: `eval --baseline` and `--check` measure the knowledge graph: per-note `forwardlinks`/`backlinks` precision, recall and exact lists against a truth graph the eval parses itself, seeded `graph_path` pairs, `graph_statistics` beside the truth counts, `search_graph` in the search arms, entity cards from an optional `entities.json` (`[{name, path?}]`) in the eval dir, and p50/p95 per graph tool. The report says how many edges `graph.exclude_hubs` removed. A project with no `.git` gets a warning that entity cards and code grounding are off. The four hard-coded entity identifiers are gone.
- #119: `eval --via mcp` samples the real server process (Linux `/proc`): time to first answer, start-up peak, peak and settled RSS, CPU seconds, load average. `--cold` also reindexes a copy of the notes folder and reports wall time and peak. `--tolerance <fraction>` (default 0.2) sets the resource gate, plus an absolute noise floor. An older `baseline.json` without these sections still checks the search counts. Any edit that changes a link fails the per-note list check: re-record the baseline after intentional link edits.
- #118: `semantic-memory models [--model X] [--delete]` lists cached models other than the configured one (dry run by default). Dead `model.onnx.<pid>.<ts>.tmp` files are swept before a model download.
- #118: `scripts/compare-release.sh` diffs a published release against the local build through MCP (top-k, scores, snippets, `matchedChunk`, entity cards, links, `graph_path`, `graph_statistics`, federation). `scripts/gate-release.sh` gains a same-index step that fails on any changed top-3 path of `search_hybrid` or `search_semantic`, with no band.
- Opt-in settings (all off by default; defaults keep 1.34.0's model file and vector keys):
  - #118: `serve --int8` or `embedding.int8: true` in `vault.schema.yml` uses the int8 MiniLM (`model_quint8_avx2.onnx` on x64, `model_qint8_arm64.onnx` on arm64). It has its own vector keys, `meta.json` records `int8`, and switching it reindexes, so int8 and fp32 vectors are never mixed. Do not share a folder with a 1.34.0 server when it is on: 1.34.0 would query int8 vectors with fp32 queries.
  - #119: `graph.exclude_hubs: []` keeps hand-written `INDEX.md` and `REGISTRY.md` links in the graph (generated hubs stay out). Not new; documented. The default `results.exclude` also hides those files from `forwardlinks` and `backlinks`.

### Changed

- #118: vectors live in one binary `embeddings.bin` (float32), written by temp file and rename and not kept in memory after a save. A 1.34.0 `embeddings.json` is read once and migrated on the first save that changes something (never for `locked` sources). `embeddings.json` is left in place for 1.34.0 sessions sharing the folder; it goes stale (1.34.0 re-embeds chunks added after the migration) and is removed in 1.36.0 or later. A damaged `.bin` is logged and re-embedded.
- #118: chunk text is read from the documents, not kept a second time in memory. `hnsw-meta.json` still writes `text` so a 1.34.0 `search` can read the folder; dropping it needs a schema bump (1.36.0).
- #118: the embedding model loads on the first embed, not at warm start, when its config files are cached. `get_stats` shows runtime `unknown` until then.
- #118: the plugin's dependency install skips the onnxruntime CUDA/TensorRT download (`ONNXRUNTIME_NODE_INSTALL=skip`) and prunes other platforms' onnxruntime binaries: a fresh install is about 500 MB smaller (939 MB to 436 MB). GPU use through the plugin install is gone; CPU MiniLM is unaffected. Existing installs keep their full `node_modules` until the data folder is rebuilt. The offline tarball gets the same prune.

### Fixed

- #119: a bare-name wikilink (`[[INDEX]]`) shared by notes in several folders resolved to an arbitrary one (the last indexed), sometimes the source itself, so the edge was dropped or wrong. It now resolves to the candidate sharing the most leading folders with the source; a tie, or the source being closest, gives no edge. This changes `forwardlinks`, `backlinks`, `graph_path`, `graph_statistics`, `related_docs` and `cites` for vaults with same-name notes (none changed on this repo's `.documentation`). Re-record your eval `baseline.json` graph section after upgrading.

## [1.34.0] - 2026-12-09

Issue #116: the plugin ships its own MCP servers, so `/plugin` upgrades hooks and server together.

### Added

- #116: `.claude-plugin/plugin.json` declares two MCP servers, `vault` (`./.claude/.vault`) and `docs` (`./.documentation`, read-only, only when that folder exists). Their tools are `mcp__plugin_semantic-memory_vault__*` and `mcp__plugin_semantic-memory_docs__*`. They run from the installed plugin version, so `/plugin` update (then `/reload-plugins` or a restart) moves hooks and server together; no separate `npm update`.
- #116: the plugin server installs its own npm dependencies on first start after an install or upgrade (Claude Code installs none for an npm-sourced plugin), into `~/.claude/plugins/data/semantic-memory-*/`, linked into the plugin folder. It waits at most 3 s (Claude Code drops a stdio server that has not answered within ~5 s); a longer install (about 25 s with a warm npm cache, ~940 MB) carries on in the background while the server connects with no tools and tells Claude to reconnect it in `/mcp`. Unchanged dependencies are reused across upgrades. The vault server installs them even in a project where it stands down, so the plugin's CLI (`normalize-config --to-plugin`) works there. A failed install says so, with npm's exit code; the next start retries. Log: `install.log` in that data folder.
- #116: a project whose `.mcp.json` already has a `semantic-*` server with `--notes` keeps it: the plugin's servers stand down there (no tools), so upgrading changes nothing. Switch the plugin server off for one project with the `/mcp` toggle.
- #116: `normalize-config --to-plugin [--dry-run]` moves a project over: it removes this package's `.mcp.json` entries for `./.claude/.vault` and `./.documentation` (local, global or npx form, with `.mcp.json.bak`) and adds the plugin-named twin of each project permission rule that named them. It refuses while another `semantic-*` entry would remain. Needs no local install.

### Changed

- #116: hooks (vault context, doc-search redirect, usage capture) use the plugin server names when the plugin serves the project, and search with the plugin's own CLI there. SessionStart reconcile no longer adds a `.mcp.json` entry when the plugin serves the project, and never removes one. `healthcheck` no longer warns about a `.mcp.json` with no `semantic-*` entry. `/vault` and `/contract` allow the plugin-named tools.
- CI: every check green in under 2 minutes (was 35 min). The jobs are named for what they test: Type check, Unit tests, two Integration jobs, End-to-end and regression tests, and Fresh-install smoke test. CI runs only the fast test tier. The heavy tier (`npm run test:heavy`, tests that build real corpus indexes) and the retrieval eval (`npm run eval`) run out of band, in a plan's final validation and before every publish; `npm run test:full` runs all three in order. `npm test` is now the fast tier, about 2 min locally.

## [1.33.0] - 2026-12-08

Issues #110, #106, #108, #109 (docs-tree hygiene), #107, #111, #108 (ranking-limit-and-diversity) and #105 (vault-docs-federation). Details: `.documentation/changelog/v1-33-0-docs-tree-hygiene.md`.

### Fixed

- #110: the index dir (`.semantic-sidekick-index/`) now writes its own `.gitignore` (`*`) on first use, so a read-only server on a git docs tree no longer leaves an untracked folder. An existing older index dir gains the file on the next start.

### Added

- #110: healthcheck `docs_server_writes` (warn) flags a docs-tree server without `--read-only`, and a legacy `<notes>/.claude/.semantic-memory/selection.jsonl` under a `--read-only` entry. It deletes nothing.
- #106: `--reindex` and `--stats` print a `not searchable: N (...)` line; `--stats --verbose` lists each path and reason; `get_stats.unsearchable` carries the counts (omitted when all 0); lint rule `generated_but_findable` (warn) flags a `generated: true` doc that still has purpose, symptoms or keywords.

- #107: a `--read-only` server's usage boost counts only selections that followed a search returning that note (`correlated: true`), so uncorrelated reads no longer re-rank it. Eval servers (`eval`, in-process and `--via mcp`) run with telemetry off, so no usage boost: the `via` server is launched with env `SEMANTIC_MEMORY_NO_TELEMETRY=1` (any server honours it; not a flag, so `--server <older build>` still launches). The `eval` report prints a `usage boost: off` line.

- #111: opt-in `ranking.diversity` in `vault.schema.yml` (`enabled: true`, `threshold`, default 0.8, off by default). A result whose best chunk is at least `threshold` cosine to a higher kept result folds into that result's `also_in`, so several same-topic notes no longer push the canonical doc out of the top 3. Runs after `fold` in every search arm and each federated source; the page is topped up from the tail when it comes up short after fold and collapse, so the limit-independence above holds with it on.

- #108: opt-in `corpus_stats: false` on a `path_class` rule keeps the folder searchable but out of the BM25 corpus statistics (df, chunk count, mean length), so a large generated-table folder no longer shifts unrelated keyword scores. A term only that folder holds scores with the highest idf. Off unless set; the flag set is part of the parser inputs, so toggling it re-parses.

### Changed

- #105: opt-in `federation.project_docs: true` adds the project's docs tree as federation source `docs` (default off). The prompt hook, when the write vault's federation covers every other configured source, makes one federated `search --source primary --source <labels>` call, so the merged list is calibrated and carries the federation's labels; otherwise, or if that call fails, the old per-source merge runs. `dist/core/federation.js` is now a build entry.

- #107: a search is limit-independent up to 30. The first docs always come from the fixed 24-candidate pool (so a limit up to 8 ranks as before); a limit the head cannot fill appends the docs of a fixed 90-candidate pool the head lacks, scaled to score below it. `search(q, k)` is the first k of `search(q, 30)` for `search_hybrid`, `search_semantic` and CLI `search`, reranker and federation included. Past 30 results the guarantee stops. The default limit (10) no longer widens the pool.

### Documentation

- #107, #111, #108: tuning guide, configuration and MCP references, schema defaults and help topics cover the limit guarantee to 30, `ranking.diversity` and `corpus_stats: false`; new KB gotcha on `path_class` and corpus statistics; details in `.documentation/changelog/v1-33-0-ranking-limit-and-diversity.md`.
- #105: federation guide section "Vault and docs tree in one list" (both directions, `project_docs`, cost, tradeoffs, gotchas); configuration reference, injection points, README, the `federated-search` help topic and the `semantic-first` skill; details in `.documentation/changelog/v1-33-0-vault-docs-federation.md`.
- #108, #109: how `path_class` and `load_priority` multipliers interact with BM25 stats and the candidate pool, and a recipe for a reference tree that mirrors the code.

Default ranking at limit 8 is unchanged by the ranking entries: `BAND=1 bash scripts/gate-release.sh 1.32.0` shows every count identical. Diversity and `corpus_stats` are opt-in; limits above 8 now rank limit-independently (#107), and a `--read-only` server's usage boost is narrower (correlated reads only).

## [1.32.0] - 2026-11-14 — gaps facets

Issue #101. Details: `.documentation/changelog/v1-32-0-gaps-facets.md`.

### Added

- `eval --gaps-out` entries carry `id`, `tier`, `blind`, `facets`, `missing_facets`, `nearest_doc` and `expected` beside the five gaps.v1 fields (hewtd 3.4.1 `reconcile --gaps` reads them).
- Coverage diagnosis lines end with `nearest: <path> k/n` or `nearest: none`.
- A stderr warning for each facet that looks copied from a code line, and the facet-shape rule in `BLIND-SETS.md` and `docs/measure-and-tune.md`.

Ranking is unchanged: `gate:release` against 1.31.1 passes.

## [1.31.1] - 2026-11-14 — two-part questions and bare refs

Issues #91 (part 2) and #98. Details: `.documentation/changelog/v1-31-1-two-part-and-bare-refs.md`.

### Added

- `ranking.lexical_agreement` (default 0, off): scales a note's BM25 share in fusion by `min(1, cosine / best cosine) ^ lexical_agreement`. At 0.4 it fixes the #91 repro but failed the held-out gate, so it is opt-in.

### Fixed

- #98: a bare filename ref (`export_audit_log.py`, no `/`) in the stale-export re-check is resolved by basename, as hewtd does. It was compared as a root path, so it read as dead after the export went stale (or never showed drift).
- `fuseScores` clamps a negative cosine ratio at 0 (it gave NaN with the setting on).

Default ranking is unchanged: `gate:release` against 1.31.0 passes.

## [1.31.0] - 2026-11-14 — operating targets

Issue #96. Details: `.documentation/changelog/v1-31-0-operating-targets.md`.

### Added

- `semantic-memory eval init` writes `targets.json`, `BLIND-SETS.md` and a question template; `eval` reports a Targets table (`all` and `blind` columns, `met` judged on blind cases, `not validated` without a blind set, a `1/n` noise line) and a per-miss Diagnosis (`coverage`, `ranking`, `grounding`).
- `eval --no-oracle` and `eval --gaps-out <file>` (coverage misses as `gaps.v1` for `hewtd reconcile --gaps`). `--json` gains `targets` and `diagnosis`.
- The `optimize-search` skill and the guide `docs/measure-and-tune.md`; help topics `eval` and `optimize-search`.

### Changed

- For sets marked `blind`, a case whose facet matches no doc is a coverage miss and counts in baseline floors. `eval generate` writes `blind: false`.
- The default eval dir is `<repo root>/.claude/.semantic-memory/eval/` (gitignored), as `--help` says. It used to be derived from `--notes`, so `--notes .documentation` wrote into `.documentation/.claude/…`; an eval dir already there is still used.

No ranking change: `gate:release` against 1.30.1 gives identical counts.

## [1.30.1] - 2026-11-14 — small fixes

Issues #36, #35, #34, #27, #28. Details: `.documentation/changelog/v1-30-1-small-fixes.md`.

### Fixed

- `synthesize_note` auto-links no longer touch inline code or paths, and link only `related_notes` that exist in the vault; others are listed as code text under `## Related` (#36).
- `lint_vault` skips schema checks on generated `INDEX.md` and `log.md`, recognised by banner (#35).
- Healthcheck `hook_registration` finds a plugin install through `installed_plugins.json` when `CLAUDE_PLUGIN_ROOT` is unset (#34).
- `lint_vault` `broken_links` resolves `[[target]]` by frontmatter `id` / `incident_id` and incident folder slug (#27).
- `docs/corpora-json.md` and `docs/smart-middle-activation.md` say they are superseded and were never implemented (#28).

No ranking change: `gate:release` against 1.30.0 gives identical counts.

## [1.30.0] - 2026-11-11 — stale code graph

Issue #95. Details: `.documentation/changelog/v1-30-0-stale-code-graph.md`.

### Fixed

- A hewtd `graph.json` older than HEAD no longer reports deleted or edited cited files as live: refs to files changed since the export's `source_commit` (working tree included) are re-checked on disk. Affected docs read `grounding.source: "export+live"` and `stale: true`. Cost on 300 changed files: about +19 ms per code load. Default ranking counts are identical to 1.29.0 (`gate:release`).
- Locked sources (cold generations) no longer get grounding from today's code graph.

### Added

- `get_stats.codeGraph`: `export_commit`, `behind_head`, `files_changed_since`.
- Healthcheck finding `code-graph-stale` (more than 20 commits behind, or an unknown commit): run `npx hewtd index`.

## [1.29.0] - 2026-11-11 — long-term memory

Issue #93 (search side; rotation is hit-em-with-the-docs 3.2.0). Details: `.documentation/changelog/v1-29-0-long-term-memory.md`.

### Added

- Opt-in and locked sources: `federation.sources[].default: false` (searched only when a call names it) and `locked: true` (indexed once, never reconciled, nothing written into the folder); `related_repos: opt-in`; `federation.cold_storage: false` to turn off cold generations.
- hit-em-with-the-docs `cold_storage` generations become locked opt-in sources `cold-<date>`, label `long-term` for all. Checked against the manifest checksum (`checksum` over tracked files or `disk_checksum`, hewtd's definition); `secrets_findings` files are not indexed or readable.
- `sources` on `search_hybrid`, `search_semantic` and `search_text`; hits carry `source` and `historical`. MCP `reindex {source}`, `get_stats` `sources`, `read_note` on opt-in labels.
- CLI `search --source <label>` (repeatable) and `--reindex`.
- SessionStart cold-generation notice, a prompt trigger for "search long-term memory" (it waits up to 10 s; a first build that takes longer runs in the background while Claude is told long-term memory is being indexed), a `cold-generations` healthcheck finding.
- Help topics `long-term-memory`, `tune-ranking`, `stable-results`, `index-readiness`; `test/unit/cli-help.test.ts`; the long-term recall eval and `COLD_COPY=1` for `eval-against-release.sh`.

### Changed

- Default search is unchanged: `gate:release` against 1.28.0 gives identical counts with and without a cold generation configured.
- `--help` text: stale version tags and doubled defaults removed, `--notes` marked required, `search --limit` says the MCP default is 10. Help topics `getting-started`, `federated-search`, `add-index`, `eval` and `query-routing` brought up to 1.28.

## [1.28.0] - 2026-11-10 — whole-answer ranking

Issues #90 and #91 (part 1). Part 2 of #91 ships off and the issue stays open. Details: `.documentation/changelog/v1-28-0-whole-answer-ranking.md`.

### Fixed

- #90: a cold build was marked ready before the code graph landed, so the first answers ranked with unfinished grounding. `fullIndex()` now awaits the code load before saving and before search tools answer; until then they answer "Indexing in progress". By hand on `.documentation`: the first real answer equals the answer 10 s later (0 of 10 differ). Warm swaps keep #73's serve-then-stale.

### Changed

- #91 part 1: an identifier tier after fusion orders candidates that hold more of the query's corpus-present identifiers first (MCP `search_hybrid`, CLI `search`). Top-3 all identifier docs: 8/8 on both new identifier sets (1.27.1: 0/8). `gate:release` against 1.27.1 passes: hybrid @1/@3 identical, dominance 33 vs 34 (no export) and 23 vs 25 (export).

### Added

- `ranking.clause_weight` (default 0, off): per-clause chunk matching for multi-part questions. At weight 1 it fixed the multi-clause fixture but failed the held-out gate (no-export hybrid @1 72 vs 73, export 76 vs 78), so it ships off. #91 stays open; an anonymised multi-part repro is welcome.
- Eval sets `identifier-tier`, `whole-answer` (train and held-out), the multi-clause and identifier fixtures, floors in `baseline.json` `newSets`, and both held-out sets in `gate-release.sh`.
- Knowledge-base facts on readiness flags set before score inputs land and on the measured-negative clause coverage.

## [1.27.1] - 2026-11-10 — decay day clock

Issue #88. Details: `.documentation/changelog/v1-27-1-decay-day-clock.md`.

### Fixed

- Decay measured age from `Date.now()` in milliseconds, so a note's score moved in the 10th decimal between calls and near-tied notes could swap between calls, limits and builds. `decayForDoc` now defaults to `decayClock()`, the end of the current UTC day: a score is fixed for the day. Ranking counts are unchanged against 1.27.0 (`gate:release`, 0 of 166 mcp/cli differences).

### Added

- Knowledge-base facts on exact vector search returning k chunks (not k docs) and on per-call clocks in ranking.

## [1.27.0] - 2026-11-09 — limit-stable ranking

Issue #85. Details: `.documentation/changelog/v1-27-0-limit-stable-ranking.md`.

### Changed

- The prefix rule now holds up to limit 8: limits 1-8 rank like limit 8 (same order and scores) for `search_hybrid`, `search_semantic` and CLI `search`. Both arms fetch `max(24, limit * 3)` candidates; above 8 the pool grows. The MCP default `limit` is 10, so a call with no `limit` is not a prefix of `limit: 5`.
- Two builds of the same files rank identically: vector search is exact below 100,000 chunks (ties by path, then label), and `reconcile` sorts its parse list. The cause was insertion order: files were queued in stat/read completion order, so HNSW was built in I/O-timing order.
- Measured against 1.26.0 (held-out gate sets; 1.26.0's own build-to-build gap was 0, so the band is 1): `gate:release` passes. hyb@1, multi@1/3/8, cov@3, negatives and false flags are identical in both arms; dominance is 36 vs 35 without export and 26 vs 26 with it. Exact search returns the k nearest chunks, as HNSW does: a first version that returned k docs widened the vector pool and raised dominance to 39.
- `scripts/gate-release.sh` accepts `BAND=<n>`.

### Fixed

- `hooks/reconcile.js` header comment describes `semantic-memory-docs` and the legacy `semantic-sidekick` name.

## [1.26.0] - 2026-11-09 — default server names

Issue #81 follow-up. Details: `.documentation/changelog/v1-26-0-default-server-names.md`.

### Changed

- New installs get `semantic-memory` (vault) and `semantic-memory-docs` (docs) in `.mcp.json`, not `semantic-vault` and `semantic-sidekick`. `hooks/reconcile.js` adds nothing for a folder some entry already serves, whatever its name.
- `hooks/vault-context.js` falls back to `semantic-memory`; slash commands list their tools under both names; the smoke test asserts the new key.

### Upgrade

Existing projects need no action: their entries are kept as they are and the old names stay recognized. To rename by hand, change the key in `.mcp.json`, then replace `mcp__semantic-vault__` with `mcp__semantic-memory__` (and `mcp__semantic-sidekick__` with `mcp__semantic-memory-docs__`) in permission allowlists and CLAUDE.md references, and restart the session.

## [1.25.1] - 2026-11-09 — semantic-first skill refresh

Issue #81. Details and misses: `.documentation/changelog/v1-25-1-semantic-first-refresh.md`.

### Changed

- `skills/semantic-first/SKILL.md` is the reporter's shorter draft (about 534 words, down from about 1,968). It names the servers by role, with both name pairs as examples, and covers `missing_terms`, `undocumented`, `passing_terms`, `no_strong_match`, `decay`, `entity` and `related`.
- `vault-first`, `research-mode` and `outage-silence` name tools bare, on "the vault server", not `mcp__semantic-vault__<tool>`.
- `hooks/vault-context.js` prints the writable server's `.mcp.json` name in its six messages (falls back to `semantic-vault`). The server instructions name `passing_terms`.

### Fixed

- `skill-eval trigger` counts a run that called the skill and then hit the 2-turn cap as a trigger. It used to discard those runs as errors, which biased trigger rates down and wasted runs on retries. Hitting the cap without a skill call counts as a no-trigger vote.

### Removed

- `skills/semantic-first/references/vault-frontmatter.md`: it documented `tier`, `source` and `owner`, which `synthesize_note` never writes.

### Added

- `test/unit/skill-surfaces.test.ts` and `test/e2e/skill-result-fields.test.ts` tie every tool, parameter, field and string the skills name to the release.

### Measured

Trigger check: 25 prompts, the old skill against the new one, measured in the same run after the fix. On should-trigger prompts, 7/15 for the old skill against 10/15 for the new, with 0/10 false triggers for both. The new description gains 5 repo-prose prompts and loses 2 research prompts ("best CRM…", "compare SQLite FTS5 and BM25…"). On research prompts alone it is 2/5, against 4/5.

### Missed targets

Research prompts trigger less often (above). `commands/*.md` and one CLI help string still hard-code `mcp__semantic-vault__`; they are planned for 1.26.0.

### Tooling (no package change)

- `npm test` excludes `test/retrieval-eval/`, which `npm run eval` runs, so each test file runs once. CI ran the eval files twice, about 3.5 of 12 minutes.
- Four load-timing tests retry twice by themselves.
- The hook-failure budget check compares against an error run under the same load, instead of a fixed 3 s.
- `scripts/eval-against-release.sh --cache` reuses a published version's package, index and results, keyed on version, flags, tree, fixtures and sets. The gate never uses it.
- `gate:release` allows one question of mcp/cli difference (HNSW noise) and prints the differing questions.

## [1.25.0] - 2026-11-09 — Abstention counts searchable docs and spelling variants

Issue #78. Numbers and misses: `.documentation/changelog/v1-25-0-abstention-variants.md`.

### Fixed

- `missing_terms` and `passing_terms` count presence only in docs a search can return, so a name only an INDEX.md or REGISTRY.md hub mentions is flagged.
- A name spelled `auto-fill`, `auto_fill`, `AutoFill` or `Smart Retry` in the docs is present for `autofill` / `retrybudget`-style queries; a name equal to a file name ignoring case, `-` and `_` is `undocumented`, not missing.

### Measured

Same run, 232 questions, against 1.23.0 / 1.24.0: false flags on answerable absent-terms controls 0 against 5 / 5 (train) and 0 against 4 / 4 (held-out). Negatives flagged are unchanged (25 and 30). Real-corpus sets unchanged (1 false flag each). Top-5 ranking identical to 1.24.0.

### Missed targets

The reporter's trees and sets are not in the repo, so the #78 acceptance checks were not run on their data. Lowercase prose pairs (`auto fill`) are still not variants. `gate:release` failed once on a 1-of-166 HNSW top-3 difference and passed on re-run.

## [1.24.0] - 2026-11-09 — Multi-doc recall measurement

Issue #76. Numbers and misses: `.documentation/changelog/v1-24-0-multi-doc-recall.md`.

### Added

- `cov@k` and `dominance` in `eval`, `eval --json` and `eval-against-release.sh`; a multi-hub fixture and train and held-out sets.
- `gate:release` checks the multi-hub held-out set: multi @3 and @8, `cov@3` and dominance against the previous release.

### Fixed

- Grounding that landed while the index was saving never reached the cache the CLI reads (`src/mcp/context.ts`).

### Measured

Same run, 12 sets, 61 multi questions, against 1.15.0 / 1.22.0 / 1.23.0: multi @8 47 against 51 / 47 / 47, `cov@8` .89 against .94 / .89 / .89, dominance 55 against 52 / 55 / 55, multi @1 22 against 20 / 22 / 22. Ranking is unchanged from 1.23.0. A distinct-doc pool and an export dead-ref filter were built and withdrawn (no multi gain, worse dominance and export hyb@1).

### Missed targets

Multi @8 is not back to 1.15.0, `cov@8` is below 1.15.0, and no doc stays under 3 top-3 slots on any version (one real catch-all doc). The reporter's 12/14 and `cov@1` targets could not be measured without their tree.

## [1.23.0] - 2026-11-09 — Abstention for product and tool names

Issue #74. Numbers and misses: `.documentation/changelog/v1-23-0-abstention-product-names.md`.

### Added

- **`missing_terms` flags absent product and tool names** (`Hotjar`, `tRPC`, `k8s`, `kubelet`), not only code-shaped identifiers, over MCP, the CLI and federation. A shipped word list keeps plain English out.
- **`passing_terms`**: a name in at most one doc and in none of the top 3 results. It also sets `no_strong_match`.
- `gate:release` checks the held-out absent-terms set (negatives flagged and false flags).

### Measured

Absent-terms negatives flagged, same run: train 26/29 against 13 (1.15.0) and 7 (1.22.0), held-out 27/27 against 15 and 7. False flags on the answerable controls: 0 on 45, against 3 (1.15.0) and 0 (1.22.0). On the other answerable sets 1.23.0 flags 15 against 14 and 13: `wildcard` and `dotfiles`, plus `refetching` in golden-decay.

### Missed targets

The reporter's own sets are not available, so their 6/7 and 9/10 targets are not measured. Passing-mention names: 1 of 3 on train. `react-query`, `sharding` and `ingress` stay unflagged by design.

## [1.22.0] - 2026-11-09 — MCP metadata gap and long sections

Issue #73. Numbers and misses: `.documentation/changelog/v1-22-0-mcp-metadata-gap-long-sections.md`.

### Fixed

- **Doc metadata is installed with the vector index**, so the first answer after a start or reconcile has titles, `load_priority`, decay, filters and doc-only `related`. Grounding, code edges and the entity card follow once the code graph loads (answers carry `_meta.stale` meanwhile).
- **Chunks are 1000 characters with a sentence of overlap** (was 2000). Index schema 11, one-time re-embed.

### Changed

- `gitLastChanged` is one `git log --since=365.days`; files untouched for over a year are undated. `get_stats` reports `codeGraph: { source, loadMs }`.

### Added

- **`eval --via mcp`** (`--server`, `--cwd`, `--settle`, `--wait-for-ready`); `gate:release` now checks the stdio path (no export, export, slow git) and cli/mcp parity. Long-section fixtures and sets.

### Measured

Hybrid @1, all eight sets, same run: 97 against 95 (1.15.0) and 90 (1.21.0); with an export 99 against 95 and 94. First answers with `git log` slowed: titled 129/129 against 0/129 on 1.21.0.

### Missed targets

Hard long-section sets are not back at 1.15.0 (10/12 against 11/12 train, 12/12 held-out). The reporter's d0 loss did not reproduce here; their tree decides after publish.

## [1.21.0] - 2026-11-08 — Hub doc ranking

Issue #71. Numbers and misses: `.documentation/changelog/v1-21-0-hub-doc-ranking.md`.

### Changed

- **Grounding ranks by dead refs only** (`drift_penalty` defaults to 1; `< 1` opts drift back in; `decay.code: false` turns it off). Schemas installed by 1.16 to 1.20 keep 0.97 until edited.
- **Doc-level chunk**: a doc scores as the max of its best section and a whole-doc chunk; anchors unchanged. Index schema 10.
- **PascalCase identifiers** count when the code graph knows them; grounding inputs are de-noised; `negative: true` eval rows are scored as negatives; `eval` prints `decay.code` and `related` per #1.

### Added

- **`npm run gate:release`** and `scripts/eval-against-release.sh`: compare held-out hybrid and multi @1 with a published release; required before `npm publish`.

### Measured

Held-out hybrid @1 22/37 against 18 (1.15.0) and 19 (1.20.0); multi 7/10 against 5 and 6. Train 24/39 against 25 and 25.

### Missed targets

Train hybrid @1 (24 vs 25) and multi @1 (7/13 vs 9/13) are below 1.15.0; negatives flagged on held-out 13/17 vs 15/17 for 1.15.0 (as 1.20.0). The reporter's loss did not reproduce here; their tree decides after publish.

## [1.20.0] - 2026-11-08 — User help

Details and misses: `.documentation/changelog/v1-20-0-user-help.md`.

### Added

- **`help`**: `semantic-memory help [topic...]`, the MCP tool `help({ topic? })` (45 tools; 21 read-only) and `/help` answer 15 how-do-I topics from one source (`src/core/help/topics.ts`); unknown topics suggest the closest.
- **`search --paths`**: prints unique doc paths, one per line, for hit-em-with-the-docs `reconcile`'s `search_command`.

### Measured

No retrieval change; `npm run eval` 132 passed, 5 expected fail.

## [1.19.0] - 2026-11-08 — Federated search

Issue #62. Numbers and misses: `.documentation/changelog/v1-19-0-federated-search.md`; usage: `.documentation/operational/federation-guide.md`.

### Added

- **Federation**: `federation.sources` in `vault.schema.yml`, plus hit-em-with-the-docs `related_repos` siblings (on by default when its config exists; `related_repos: false` opts out). `search_hybrid` merges this vault and every source; items carry `source`; `read_note` takes `source`. Sources are read-only and indexed under `<index>/sources/`.

### Measured

Single-source output equals v1.18.0 on the snapshot queries. Federated found@3 on the two-source set: 20/21 and 20/20 against 12 (train) and 13 (held-out) for the best index alone. p95 10.5 / 16.3 / 19.5 ms with 0 / 1 / 3 sources.

### Missed targets

On the small vault source federated @1 is one case below that source alone (7 vs 8, 6 vs 7). Only `search_hybrid` and `read_note` are federated; a source skipped at the first search stays skipped until restart.

## [1.18.0] - 2026-11-08 — Query routing

Issue #61. Numbers and misses: `.documentation/changelog/v1-18-0-query-routing.md`.

### Added

- **Query type**: a rules-only classifier labels each `search_hybrid` query `identifier | fact | flow` (`query_type` on result #1 and in the usage log); `mode` overrides it.
- **`reading_path`** on result #1 for flow questions: up to 5 docs in reading order (overview first, then links), each with its section, from a bounded personalized-PageRank walk (`GraphBuilder.walk`). Results are never reordered; path members obey the search filters.

### Measured

Against v1.17.0 in the same run, fact-tier @1 is unchanged on all four splits. Multi `#1 + path` with flow forced: fixture 11/12 and 5/7, real 9/9 and 6/6 (targets 10, 5, 8, 6, all met). Latency p95 at most 16.4 ms with the path on every call.

### Missed targets

**As shipped (mode auto) the multi-tier target is not met on 3 of 4 splits** (5/12, 2/7, 8/9, 4/6): most multi questions are two facts and classify as fact, so they get no path (they keep `related` as before, so nothing is lost against 1.17.0). Pass `mode: "flow"` to get the path. Flow recall is tested on about 8 rows.

## [1.17.0] - 2026-11-08 — Section results

Issue #60. Numbers and misses: `.documentation/changelog/v1-17-0-section-results.md`.

### Added

- **Section chunks** (index schema 9): split at headings with the heading trail in the embedded text. **The first start after upgrading re-embeds once.**
- Results carry `section`, `anchor` and `code`; `granularity: "section" | "doc"` on `search_semantic` / `search_hybrid`; `read_note` `section: "#anchor"`.
- **Folding**: a copy or pointer folds under its owner (`also_in`), from `.hewtd/graph.json` `duplicates` / `points_to`, or by identical section text without it.

### Measured

Section anchor@1 3/12 and 4/12 to 12/12 on train and held-out; owner first in 4/4 and 2/2 fold cases. Doc answer@1 against v1.16.0's packing in the same run (semantic / hybrid): fixture train 42/43 to 40/41, fixture held-out 25/26 to 23/24, real train 19/19 to 18/21, real held-out 13/18 to 11/18.

### Missed targets

Existing @1/@3 dropped on some fixture splits (floors lowered to the measured values) and real held-out negatives flagged by `no_strong_match` fell from 7-8/8 to 5/8. Without the export a pointer is not folded. A short section carried into the next chunk reports the later section's anchor; `code` per section is not resolved against the code graph.

## [1.16.0] - 2026-11-08 — Code graph

Issue #58. Design: `.documentation/architecture/code-graph.md`; numbers and misses: `.documentation/changelog/v1-16-0-code-graph.md`.

### Added

- **Code in the graph**: `code:` and `symbol:` nodes (`cites_code`, `defined_in`) from `.hewtd/graph.json` v1 (hit-em-with-the-docs 2.21.0+) or, without it, from code spans and links matched against git. `backlinks` / `forwardlinks` accept files and symbols.
- **Grounding**: docs citing changed or missing files rank slightly lower (`decay.code`) and carry a `grounding` block.
- **`entity`** card on result #1 and **`undocumented`** names for identifier queries (MCP and CLI).
- Index schema 8 (`codeRefs`): a re-parse, no re-embedding.

### Measured

Fixture answer@1 4-6/9 to 9/9, twin pairs 2-3/6 to 6/6 (12/12 on the fallback), undocumented located 2/2 per split. Nothing tuned on held-out. On a full clone of this repo (real-corpus questions, train + held-out, same index, `decay.code` on vs off): hybrid answer@1 31 to 33 and @3 45 to 47 of 54; semantic answer@1 30 to 29 and @3 37 to 36. 59 of 127 docs carry grounding (58 with drift, 11 with dead refs).

### Missed targets

Clean-top-3 share did not rise on held-out (a demoted dead twin stays in the top 3); the 751-doc tree was not available; on this repo the semantic arm lost one answer@1 case with grounding on. The entity card does not reorder prose matches. Fallback: prose routes can count as dead, and symbol cards have no file without the export. A pre-release check on this repo found fallback dead-ref false positives (`file.ts:208`, `file.js:Name`, `src/`, globs, gitignored runtime paths); fixed before release.

## [1.15.0] - 2026-11-07 — Usage capture and search gaps

Issue #59, plan A. Full numbers and misses: `.documentation/changelog/v1-15-0-usage-capture-gaps.md`.

### Added

- **Usage-capture hook** (`hooks/usage-capture.js`, PostToolUse): records "searched, then read X" and "searched, then grepped" in `.claude/.semantic-memory/usage.jsonl`. No file contents, responses or grep patterns; queries redacted; no `selection` events, so ranking is unchanged. Off: `SEMANTIC_MEMORY_USAGE_CAPTURE=0` or `usage_capture: off`.
- **`semantic-memory gaps [--json]`**: searches that ended in no doc; `--json` is hit-em-with-the-docs' `gaps.v1`.
- **`semantic-memory usage-set`**: writes `eval/usage.jsonl` for `eval`.
- Healthcheck warning `usage_log_ignored`.

### Removed

- `scripts/retrieval-eval/mine-selection.mjs` (replaced by `usage-set`).

### Missed targets

Search `weak` flag not recorded; `gaps` is noisy (counts searches answered from the snippet); the hook is tested on captured payloads, not a fresh live run. The docs added here lowered the real-corpus eval floors (no code change): real train hybrid answer@1 21 to 18, and the held-out false-flag gate allows one case. `gaps --json` was checked end to end with `hewtd reconcile --gaps` 2.21.0.

## [1.14.0] - 2026-11-07 — Identifier abstention

Issue #57. Full numbers and misses: `.documentation/changelog/v1-14-0-identifier-abstention.md`.

### Added

- **`missing_terms`** on search results (`search_hybrid`, `search_semantic`, `search` CLI, prompt hook): identifiers in the query (snake_case, ALL_CAPS with an underscore, camelCase, paths, dotted names, backticked spans) that no indexed doc contains. `no_strong_match` is now the score rule OR a missing identifier; plain-English queries are unchanged. The hook says "Not in the docs".

### Measured

Identifier negatives flagged, fixture train / held-out and real train / held-out: 3/8, 3/8, 2/8, 1/8 before; 8/8 in all four after. No false flags on any answerable golden question.

### Missed targets

External blind-set run (4 of 7 / at most 2 of 34) not done; bare ALL_CAPS and `*.py` are not detected (left out on purpose: acronyms and globs are too common in prose).

## [1.13.0] - 2026-11-07 — Built-in retrieval eval

Issue #56. Full numbers and misses: `.documentation/changelog/v1-13-0-builtin-eval.md`.

### Added

- **`semantic-memory eval --notes <dir>`** measures hybrid, semantic, text and grep arms on your own vault through the live search path (@1/@3/@8, found@k, MRR, p50/p95, tiers, negatives per kind, all vs clean). It never re-embeds the index or writes search logs (notes changed since the last index are indexed first, as on a server start).
- **`--baseline` / `--check` / `--band`** floors with a noise band (default 1 question). `--baseline` with `--check` is refused.
- **`eval generate`** writes blind, validated questions with the host agent.

### Measured

Real corpus held-out (27): hybrid @1/@3/@8 17/24/26, semantic 12/16/24; a swapped floor fails `--check`. CLI matches the repo test within one question.

### Missed targets

External blind-kit run not done; generation quality with a real `claude` unmeasured and thresholds untuned; offline tarball 922 MB (check before publishing); default eval dir is gitignored so floors there are not shared.

## [1.12.0] - 2026-11-07 — Code stays in the indexed text, pooling and query prompt from the model config, git decay by body change

Issues #51 to #54. Full tables, misses and upgrade note: `.documentation/changelog/v1-12-0-index-text-pooling-body-dates.md`.

### Changed

- **Indexed text keeps code (#52).** Inline code, fenced code and table cells stay in the text used for BM25, vectors and `search_text`; `snake_case_name` is one token. Code-vault answer first (10 cases per split): search_text 2 to 10, hybrid 9 to 10 (train) and 6 to 10 (held-out), semantic 9 to 10 and 5 to 10.
- **Pooling and query prompt (#53)** come from the model's own config, with `embedding.pooling` / `embedding.query_prompt` and `serve --pooling` / `--query-prompt` overrides. Only queries get the prompt. MiniLM is unchanged and stays the default; bge-small and arctic-s did not beat it on our splits.
- **Git decay date is the last body change (#54).** A frontmatter-only commit no longer resets a note's age (400-day body plus a touch today now decays as 400 days). Computed at index time, no per-query git calls. A note edited since its last commit still takes `decay.missing_penalty`.
- **Fixes (#51).** A numeric or date `title` no longer throws `s.toLowerCase is not a function` in `search_hybrid`; refresh errors log their stack; "graph proximity" removed from the `search_hybrid` description.
- **Index schema 7: the first start after upgrading re-embeds everything once** (the old index answers with the `[stale: ...]` marker meanwhile). A CLS-model user gets one more reindex.

### Measured

Hybrid answer @1 (v1.11.0 to v1.12.0): fixture train 38 to 43, fixture held-out 25 to 26, real train 21 to 22, real held-out 15 to 17. Semantic: 39 to 42, 23 to 25, 15 to 19, 13 to 12.

### Missed targets

Paraphrase @1 within one question (#52) is not met: real held-out semantic paraphrase 8 to 6, fixture-train semantic 18 to 17, real-train hybrid 5 to 4 (floors lowered). Real-train hybrid negatives flagged 12/12 to 9/12 (known failure). Cold index time roughly doubled on a code-heavy docs tree. nomic-embed prefixes are not supported. A body unchanged for over 20 commits is dated at the 20th.

## [1.11.0] - 2026-11-07 — Notes with no `last_verified` age by git, graph boost removed, stale marker the agent can see

Issues #48 and #49. Full tables, misses and opt-out: `.documentation/changelog/v1-11-0-boost-decay-fallback.md`.

### Changed

- **Decay default changed.** A note with a missing, unparseable or future `last_verified` is aged by `decay.missing_last_verified` (default `git`, the last commit date; also `mtime`, `penalty`, `fresh`) and `decay.missing_penalty` (0.85). Opt out with `missing_last_verified: fresh`. The `decay` block gains `source` and is attached whenever a fallback is used. The CLI `search` now applies decay like `search_hybrid`.
- **Graph boost removed** (it was x1.3, never tuned; 1.0 was better on train).
- **Stale marker in the text:** `search_*` responses end with a separate `[stale: ...]` text block (content[0] stays the JSON) while an older index answers; the CLI sets `stale: true` on hits. `_meta.stale` is not shown to the model.
- Index schema 6: one re-parse, vectors kept. `lint_vault` counts notes with no `last_verified`.

### Measured

Hybrid answer @1 (v1.10.0 to v1.11.0): fixture train 39 to 38, fixture held-out 22 to 25, real train 21 to 22, real held-out 13 to 15. Decay fixture train 4/6 to 6/6.
Kept after measuring: `meta_weight` 0.8 and the 0.36 abstention cutoff (0.45 falsely flags 22% / 31% / 11% of answerable questions). Floors lowered: fixture-train @1 39 to 38 and exact @1 12 to 11, fixture held-out multi @3 6 to 5. Answer @1 on the real corpus is still under the 0.80 goal.

## [1.9.0] - 2026-11-06 — Search finds the right doc first, and the index matches the files

Issue #41: on a docs corpus `search_hybrid` was no better than grep, backlinks equalled forwardlinks, archived copies
outranked live docs, and edits never reached the vectors. Full tables: `.documentation/changelog/v1-9-0-retrieval-graph-quality.md`;
tuning: `.documentation/operational/retrieval-tuning-guide.md`.

### Added

- **BM25 lexical arm** fused with the vector arm by reciprocal rank in `search_hybrid`; graph boost seeded from the top 5 semantic hits.
- **Typed link graph**: markdown links, `cites`, `same-incident` and `supersedes` edges beside wikilinks and `related_docs`; `types` filter on `backlinks`, `forwardlinks`, `graph_path`, `search_graph`.
- **`confidence`, `no_strong_match`** (top confidence under 0.50), `related` on the #1 result, `full: true` for the old payload.
- **Pull-based reconcile** with `manifest.json`, content-hash vectors, `schemaVersion`/`generation`, atomic saves and `index.lock`.
- **Opt-in cross-encoder rerank** (`rerank.enabled`, off), `graph.exclude_hubs`, `path_class.exclude`.
- **Retrieval eval** (`npm run eval`, CI floor in `baseline.json`), stale-vector audit and real-corpus scripts under `scripts/retrieval-eval/`.

### Changed

- `search_semantic`/`search_hybrid` return a ~600-char excerpt plus `confidence` instead of whole chunks (mean payload 5,983 B to 4,132 B on the fixture, 16,711 B to 6,391 B on a real corpus).
- `search_graph` seeds semantically and no longer favours hubs; tag edges and `INDEX.md`/`REGISTRY.md` are off by default.
- Archived notes are excluded by default (`**/archive/**`, matched with `dot: true`).
- The CLI `search` fuses BM25 too, so hooks and `search_hybrid` agree.
- `--no-watch` and the `Watcher` export are deprecated no-ops until v2.0.0. Index schema version 3: one re-parse after upgrade, vectors kept.

### Fixed

- Edits never reaching vectors (reuse keyed `path:index` with no text check), orphan vectors, a full reindex on any change, changes during a reindex dropped, staleness judged by chunk count only, non-atomic saves and no cross-process lock.
- A debounced save lost when stdin closed; `ready` reported before the index was committed.
- One inotify watch per file and directory (629 held for 537 files).

### Measured

Fixture (21 docs): hybrid answer @1 19/33 to 23/35 (25/35 with `related`), archive hits 8 to 0, negatives flagged 6/6, backlinks precision 0.271 to 1.000, recall 0.791 to 1.000.
Real corpus (137 docs): @1 13/24 to 15/24, @8 21 to 23, negatives flagged 0/6 to 6/6. Cold start 1,352 to 431 ms, 10 docs edited while down 8.6% stale vectors to 0%, warm start 1,409 to 844 ms, inotify watches 629 to 0.
Target missed: answer @1 stayed under the 0.80 goal (62.5% real corpus, 66% fixture); the answer is usually rank 2 to 5.

## [1.8.0] - 2026-11-03 — The skill loop judges existing skills, and can apply its own changes

1.7's reviewer could draft a new skill, or patch a learned skill that was used and then failed; duplicates were only
discouraged by the prompt, dead steps were never retired, and every change waited for a person.

### Added

- **The reviewer sees the skills a session touches.** Up to 4 skills it used or shares words with are in the brief
  in full, with their dead references (paths they name that no longer exist) and a failed `## Verify`. The prompt
  prefers patching to creating; up to 3 drafts per review.
- **`archive` drafts** retire a whole skill, with a one-line `why`.
- **Dedup in code.** A new skill whose name matches, or whose words overlap ≥ 0.5 (Jaccard), with any loaded skill
  or waiting draft is rejected, naming the one it duplicates.
- **Retiring dead entries.** A patch may drop or correct steps a dead reference shows are gone. The curator queues
  one skill-only maintenance review when skills have new dead references or a failed Verify.
- **Auto mode** (`skill-loop auto on|off [--repo]`, `SEMANTIC_MEMORY_SKILL_LOOP_AUTO`, `skill_loop_auto`), off by
  default: the worker applies its own new / patch / archive for learned skills as actor `reviewer`, ledgered and
  undone with `skill-loop rollback`. SessionStart lists each change once with its ledger id.
- **Suggestions for hand-written skills.** A patch or archive of a skill the loop did not write becomes a `suggest`
  draft (frontmatter kept byte for byte), never applied by the loop, shown with its diff at SessionStart and in
  `skill-loop review`. Approval is refused for linked skills (usually into `node_modules`).

### Changed

- A patch keeps the provenance its skill was built from.

### Fixed

- **More than 5 skill-loop `claude` runs at once.** `acquireSlot` created a slot file, then wrote its pid; a reader in
  between deleted the live slot. Slots are now hard-linked from a temp file that already holds the pid.

## [1.7.2] - 2026-10-28 — Sessions use the indexed docs

A check of real sessions found the semantic search was rarely used. In RE-InvestorHub, 1 of 6 sessions in two weeks
called it, never on the docs server, and its prompt hook had stopped searching the docs at all.

### Fixed

- **The prompt hook searches every `semantic-*` server.** It matched only `semantic-vault`, `semantic-sidekick`
  and `semantic-memory`, so a docs server named `semantic-memory-docs` was skipped. Any `semantic-*` entry with
  `--notes` now counts, in the hook and in the healthcheck's `mcp_json_entry` check.
- **Task notifications and subagent hand-backs are no longer searched.** `UserPromptSubmit` fires for them too, and
  searching their XML injected noise (210 times in real transcripts).
- **Archived docs are no longer injected.** Hits under an `archive/` folder (history, by hit-em-with-the-docs'
  rule) are dropped. They were in 83 of 141 injected blocks on real prompts. The score floor stays 0.35: on those
  prompts no floor separated lookups from directives.

### Added

- **A grep of an indexed docs folder is redirected once.** A new `PreToolUse` hook (Grep, Bash) denies a
  `grep`/`rg`/`ag`/`ack`/`git grep` whose path is a folder an `.mcp.json` server indexes, and names that server's
  `search_hybrid` and `search_text`. The identical call retried goes through. Read, Glob, `find`, single files,
  outage-silence mode and repos without a server are never blocked. Off: `SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT=0`,
  or `doc_search_redirect: off` in `.claude/.semantic-memory/config`.
- **The server says what it indexes.** Its MCP `instructions` name the folder and say to search there first;
  Claude Code loads them at session start even while the tools are deferred.
- **`search_hybrid` skips tool search.** It carries `_meta` `anthropic/alwaysLoad`, so Claude can call it without
  looking it up first (Claude Code 2.1.285 or later).

## [1.7.1] - 2026-10-28 — Skill loop queue fixes

These three fixes come from the skill loop's first days of real use.

### Fixed

- **Sessions in temporary directories are no longer reviewed.** Benchmark and test runs that start real `claude`
  sessions in `mkdtemp` directories (jev-loop's speed checks) were queued like real work. On 2026-10-27 they used
  all 10 of the day's reviews, so real sessions waited a day. A repo under the system temp directory (`os.tmpdir()`,
  `/tmp`, `/var/tmp`) now gets no job. `SEMANTIC_MEMORY_SKILL_LOOP_ALLOW_TMP=1` turns this back on for scratch repos
  and tests.
- **A worker started from a cron session now finds `claude`.** The detached worker inherits the session's PATH. Under
  cron that PATH has no `~/.local/bin`, so the review failed with `spawn claude ENOENT` and the job stayed queued. The
  worker now looks for `claude` on PATH, then in `~/.local/bin/claude` and `~/.claude/local/claude`.
  `SEMANTIC_MEMORY_CLAUDE_BIN` still wins over all of these.
- **A resumed session's new evidence is reviewed.** A session was reviewed once, when it first ended, and never
  again, so a correction given after a `--resume` was lost. When a reviewed session ends again with failures or
  corrections recorded after its review, it gets one follow-up review. That review sees only the evidence and the
  part of the transcript after the last review. Tool-call volume alone never re-queues a session.

## [1.7.0] - 2026-10-26 — The skill loop and jev mode

Two new features, **both off by default**, each with its own switch. With both off, 1.7.0 behaves like 1.6.1.

### The skill loop (`SEMANTIC_MEMORY_SKILL_LOOP=1`, `/skill-loop on|off|status`)

semantic-memory now learns *procedures* as well as facts. After a session with something to learn from (a failed
command, a correction, a long session), a background review drafts a skill, or a patch to a learned skill that was
used and then failed. Nothing lands until you approve it.

- **Quiet.** `SessionEnd` only writes a job and starts a detached worker; the session never waits. One worker per
  repo, at most 10 reviews a day across all repos (`SEMANTIC_MEMORY_SKILL_LOOP_DAILY_RUNS`).
- **Fenced reviewer.** Each review is one `claude -p` with Read/Grep/Glob only: no Bash, no MCP servers, no hooks,
  no subagents, nothing outside the repo, no session file. It answers JSON; semantic-memory writes the draft after
  redaction and lint. At most 5 skill-loop `claude` processes run at once on the machine
  (`SEMANTIC_MEMORY_SKILL_LOOP_CONCURRENCY`, 1–5).
- **Evidence.** Hooks record skill use (PostToolUse `Skill`, and `/name`), failed commands and corrections to
  redacted logs under `.claude/.semantic-memory/`.
- **Scope.** Directory or project by rule (the paths a skill names). Global only by promotion, when the same lesson
  exists in two repos, and only on approval. Private repos (`SEMANTIC_MEMORY_PRIVATE_PATHS`, default
  `~/workspace/kentro`) stay project and are never indexed.
- **Review.** `/skill-loop review` shows each draft's evidence, scope, Verify command and (for patches) diff:
  approve, reject, or `--eval` it. Every change is in a ledger with exact bytes, so `skill-loop rollback <id>` undoes
  one change.
- **Curator.** Weekly when the repo is quiet: learned skills unused 14 days go stale, 30 days are archived (never
  deleted; `skill-loop restore <name>`). Pinned and hand-written skills are never touched. Merging is opt-in.
- **Skill format.** A normal `SKILL.md` plus a `skill_loop:` frontmatter block (scope, status, triggers, applies_to,
  provenance, cites); `semantic-memory skills lint` and `lint_vault({checks: ["skills"]})` check it.
- **Skill evals.** `semantic-memory skill-eval trigger|task|tune`: does the skill trigger on its own prompts and
  stay quiet on near-misses, does it beat doing the task without it, can its description be better. A TypeScript
  rewrite of the method in Anthropic's skill-creator, with its prompts adapted (Apache-2.0, see
  `THIRD_PARTY_NOTICES.md`).

### Jev mode (`SEMANTIC_MEMORY_JEV=1`, `/jev-mode on|off|status`)

semantic-memory can use Jev (TypeSafe's yes/no model) for closed-set decisions, always through jev-loop's
`router.ask` (redaction, cache, ledger, budget): `hooks/jev-bridge.py`. Callers `semantic-memory-hook` (the failure hook, with its own
ceiling `SEMANTIC_MEMORY_JEV_DAILY_TOKENS`, default 500,000 a day), `semantic-memory-judge` and
`semantic-memory-skill-loop`. jev-loop counts all three as batch callers (capped by its daily batch cap, cached)
until it lists `semantic-memory-hook` among its live callers.

- **Failure hook veto.** In jev mode a fact the failure hook picked is suppressed when Jev is confident it does not
  fit (<= 0.05), inside the hook's 1.5 s budget; an error injects nothing. Measured on 1,171 labelled pairs: Jev's
  no's were 99.7% right, but it never said yes at >= 0.95, so a yes-gate would inject nothing. Replayed, the veto
  removed only wrong facts (12 wrong, 0 right at score 0.30) and none at the shipped 0.50, where precision stays
  61%: well below the 95% bar, so jev mode does not turn the hook on by itself.
- **Failure-eval judge.** `scripts/eval-failures/judge-jev.mjs`, `calibrate-jev.mjs`, and
  `eval-failures --gate jev`.
- **Skill loop.** The scope question (could this be general?) and duplicate checks before a merge.

### Also

- Every semantic-memory hook exits at once under `SEMANTIC_MEMORY_REVIEWER=1` (set on every skill-loop `claude` run).
- `healthcheck` reports both switches.

### Validation

- 664 tests (545 in 1.6.1). With both switches off, every hook's output matches 1.6.1 byte for byte. Golden eval and
  failure eval unchanged. A real end-to-end run (sessions → review → draft → eval → approve → use) found three bugs,
  fixed here. Details: `.documentation/changelog/v1-7-0-skill-loop-and-jev-mode.md`.

## [1.6.1] - 2026-10-24 — Release audit fixes (1.5.2 → 1.6.0)

A full validation of 1.5.2, 1.5.3 and 1.6.0 through the published packages and real entry points (fresh install, plugin update, upgrade from 1.5.1 state, a stdio MCP server, the read-only docs server, the live watcher, the hooks as real processes, the offline tarball) found seven defects. Each has a regression test.

### Fixed

- **A note with invalid frontmatter was indexed with its YAML block as a heading after the first parse.** gray-matter caches parses by content when called without options, including a parse that threw, which then comes back unparsed and without an error. The 1.5.2 body-only fallback therefore only held for the first parse in a process; the startup cache load plus rebuild, the watcher and `reindex` all parse again. The same cache made `update_frontmatter` on such a note throw once and then **write a second frontmatter block** on retry, and shared one mutable `data` object between callers, so one update's edits showed up in the next parse of identical content. `src/core/matter.ts` bypasses the cache and every caller uses it.
- **Frontmatter `api_key: <value>` was written unmasked.** `redactDeep` checked each value without its key, and a bare random value has no context for the secret-named rule. Object fields are now checked as `key=value`. Values under other keys are unchanged.
- **`manage_lexicon add` now reports its redaction count** (`redacted`), like every other write tool.
- **A search made while the cache was still loading said "Index not built. Run reindex first."** It now says indexing is in progress. That advice was never right: with no vector index, the server is always loading or building one.
- **`--read-only` servers no longer expose `log_event`**, which appended to `log.md` in a folder another tool owns. The read-only surface is 20 tools. Hooks log through the CLI to the writable vault and are unaffected.
- **Every MCP server start re-downloaded the 90 MB embedding model, and an offline install could not start the embedder at all.** This dates back to 0.4.2. The server defaults to the quantized model (`--no-quantized` turns it off), MiniLM has no quantized ONNX file (404), and the fp32 fallback ran before the cache was checked. The server now uses the cached `model.onnx`. Downloads killed mid-way had also left `model.onnx.<pid>.<ts>.tmp` files behind (5.4 GB on one machine), and `build-offline-tarball.sh` copied them into the tarball (5.7 GB instead of about 0.5 GB). It now skips `*.tmp`. To reclaim the space: `rm ~/.semantic-sidekick/models/*/model.onnx.*.tmp`.
- **A filtered `lint_vault({checks: [...]})` reported the error and warning counts of the full lint**, for example 16 errors next to 2 secrets findings. Counts now match the returned findings.

### Verified, unchanged

- The v1.6 failure eval re-runs to the same numbers (32/38 ranked first). The golden eval holds (recall@1 86%, MRR 0.929). 545 tests pass.
- `npm audit --omit=dev`: only zod, whose fix is zod 4 (see 1.5.2).

### Docs

- New: `.documentation/deployment/release-process.md`, which replaces the archived pre-1.0 `marketplace-registration.md`, and `.documentation/changelog/v1-6-1-release-audit.md`.
- Rewritten: the installation guide (it still named the pre-rebrand package `@theglitchking/semantic-sidekick`) and the hooks reference (four hook events, per-session capture, multi-folder search).
- Updated: README (stale "33 tools" and "Phases 1–4" sections), SECURITY.md, and the configuration, MCP-tools, CLI and frontmatter references.
- New troubleshooting entries for every defect above, plus redaction surprises and the post-publish tarball 404.
- Three new knowledge-base gotcha facts (gray-matter's cache, commander's `--no-` default, `hewtd archive` overwriting).
- The hewtd scaffold `.documentation/README.md` was archived.
- Known clash: in a hit-em-with-the-docs tree, `symptoms:` is hewtd's playbook object schema, so the string `symptoms:` this plugin indexes fail `hewtd audit`. The failure-lookup guide says what to do instead.

## [1.6.0] - 2026-10-24 — Failure-time fact lookup (opt-in) and the failure eval

Issue #29's proposal: surface the right knowledge-base fact when a tool call fails, with the injection threshold *measured* rather than guessed. It was measured — and fell short of the 95%-precision bar — so the hook ships **off by default**.

### Added

- **`PostToolUseFailure` hook (opt-in: `SEMANTIC_MEMORY_FAILURE_HOOK=1`).** On a failed Bash or MCP call it searches every `semantic-*` notes path with a normalized query and injects the first knowledge-base fact (`facts/*.md`) scoring ≥ 0.50 (`SEMANTIC_MEMORY_FAILURE_MIN_SCORE`) as a `<vault-fact source="tool-failure">` block — one fact, at most once per session, snippet redacted. Skips interrupts, user denials, other tools and outage-silence mode. When off it exits before any lookup (~30 ms); when on ~0.6 s. Issue #29's `pkill -f` / exit-144 fact is found from the raw failure (score 0.77).
- **`semantic-memory eval-failures --cases --judgments [--query raw|normalized]`** — replays failed tool calls through the hook's search and reports how often the right fact ranks first, precision and coverage per score threshold, the lowest threshold that holds a target precision, and the unlabelled top hits to judge next (`--unjudged-out`, `--hits-out`). Generic JSONL inputs; metrics in `src/core/failure-eval.ts`.
- **`failureQuery(error, command)`** (`src/core/failure-query.ts`) — keeps the error lines, error class, exit code and program/subcommand; strips paths (to basename), ids, timestamps, hex, URLs (to host), long numbers, stack frames and ANSI.
- `scripts/eval-failures/` — build a local labelled set from jev-loop failure logs and each repo's fact commit history (`build-set.mjs`), pack unjudged hits for judging (`judge-pack.mjs`), and turn judgments into eval inputs (`make-cases.mjs`). The data stays under `~/.semantic-memory/eval/`; it is never committed.

### Measured (553 real failures across 14 repos, 1,214 judged pairs)

- Normalizing the failure is the big win: the right fact ranked first for 32 of 38 failures with a known answer, vs 19 with the raw text.
- Blending in keyword matches made ranking worse at every weight; not shipped.
- No setting reached 95% precision: ~95% of failures have no relevant doc, and similarity barely separates "the answer" from "same topic". Best useful point: facts only, score ≥ 0.50 → ~61% of injections on target, firing on ~3.6% of failures.
- `symptoms:` works: a prose fact scored 0.44 for its own error (not injected) and 0.75 with `symptoms: ["Exit code 144"]` (injected). None of the 341 facts measured had one — writing them is the main lever.

### Changed

- `src/cli/search.ts`: `openSearch()` loads a corpus once and searches it many times (same scoring as before); `runSearch()` is a one-shot wrapper. New standalone build entry `dist/core/failure-query.js` for the hook.

### Deferred

- Paging facts back in after compaction (`SessionStart` with `source: "compact"`): no data to measure it yet.

## [1.5.3] - 2026-10-24 — Secret redaction

Patch release. Until now nothing stopped an API key, token or password that passed through the plugin from being written to disk in the clear — and vault notes are usually committed to git. Every write point now masks secrets first, and `lint_vault` can find the ones already there.

### Security

- **Redaction at every write point** (`src/core/redact.ts`), two layers: the exact values of secret-named env vars on the machine (process env + `~/.claude/settings.json` `env`), then patterns — PEM private keys, `user:pass@` URL credentials, `Bearer`/`Basic` headers, secret-named `name=value` / `name: value` / JSON pairs, `--token VALUE` flags, vendor key prefixes (`sk-`/`pk-`/`rk-`, `ghp_`, `github_pat_`, `glpat-`, `xox*-`, `GOCSPX-`, `hvs.`, `AKIA`/`ASIA`, `AIza`, `whsec_`, `re_`, `hf_`, `npm_`), JWTs.
  - **Notes** (create/update, `apply_patch`, synthesize, ingest, promote, `update_frontmatter`, dossiers, speaker profile, lexicon aliases, `log.md`) use a *precise* set tuned so ordinary content survives: commit SHAs, UUIDs, hashes, paths, `pk_customer_orders`, `max_tokens`, `monkey: …`, code such as `api_key = os.getenv` (a name=value only counts when the value looks random: a digit, or 16+ letters) and placeholders (`<your-key>`, `${API_TOKEN}`, `process.env.X`, `changeme`, `xxxx`) are untouched. `update_note` redacts only the incoming text.
  - **Logs and state** (search queries in `selection.jsonl`, `session.json` task / `session_run` command and output tail, the hook's capture-pending excerpt) also mask long base64 and letter-and-digit tokens.
  - The hook imports the redactor from `dist/core/redact.js`; if it cannot load, the capture excerpt is withheld rather than stored raw.
  - Tool results say how many secrets were redacted (`… (2 secrets redacted)`, or `redacted: N` in JSON results), never which.
- **`lint_vault({ checks: ["secrets"] })`** — opt-in check that reports notes already containing a secret: path, line and kind, never the value; nothing is rewritten. A secret that was ever committed must be **rotated**: redaction cannot remove it from git history.
- Known limit: a secret written as plain prose ("the password is hunter2") is not caught.

### Changed

- `NoteCrud.create()` returns `{ path, redacted }` instead of the path string; `NoteCrud.update()` returns the same shape (was `void`). Only affects code using `@theglitchking/semantic-memory` as a library.

### Tests

- Full suite **516 green** (440 in 1.5.2). One integration test per write point through the real MCP tools (all fail without the change), a sweep of the whole vault for the fake values, false-positive cases for ordinary note content, linear-time checks on 1 MB pathological inputs.

## [1.5.2] - 2026-10-24 — Docs index freshness (issue #29)

Patch release. In the standard two-server setup (`semantic-vault` → `.claude/.vault`, `semantic-sidekick` → `.documentation --read-only`) the docs index went stale after it was first built and the hooks never searched the docs. Fixes for every cause found, plus the dependency audit.

### Fixed

- **Stale cached index is rebuilt at startup.** A cache whose `meta.totalChunks` no longer matches the notes on disk loaded as `"stale"` and was served forever; startup only reindexed when the cache failed to load. It now rebuilds in the background and serves the stale index meanwhile.
- **File watcher works under chokidar 5.** `watch("**/*.md")` is a literal path since chokidar 4 dropped globs, so no event ever fired and edits during a session were never reindexed. The watcher now watches the notes folder and filters (`node_modules`, `.semantic-sidekick-index`, `.git`, non-markdown).
- **One bad doc no longer fails the whole index.** `indexAll()` rejected if any file failed, so a single doc with invalid YAML frontmatter (e.g. an unquoted colon in `purpose:`) left the entire corpus unindexed. Invalid frontmatter now indexes the body with empty frontmatter; any other per-file error skips that file. Both are reported on stderr.
- **Hooks search every `semantic-*` notes path.** The prompt hook and the SessionStart search used only the first `.mcp.json` entry, normally an (often empty) vault. They now search every entry's `--notes` path in parallel and merge hits by score; with more than one corpus each hit is labelled with its server. Writes (log events, dossiers, session digests, speaker profile) stay on one path: the first entry without `--read-only`. `SIDEKICK_VAULT_PATH` still means a single path. Hook latency on a two-server project: ~670 ms → ~800 ms.
- **Capture prompts stay in their own session.** `capture-pending.json` is per project, so a cue typed in one session showed up in another concurrent session's Stop prompt, and any SessionStart or Stop wiped every session's items. Items now carry `session_id`; each session asks about and clears only its own. Items from before 1.5.2 go to whichever session reads them first; other sessions' items older than a week are pruned.
- **Watcher tests can fail again.** They treated their own timeout as "filesystem events not available" and passed while the watcher was dead.

### Changed

- **Dependency audit:** 30 findings (1 critical, 19 high; 22 in production) → 3 (1 in production). `overrides` re-pinned to current patches (several 1.5.1 pins had become the vulnerable versions); in-range updates including `@modelcontextprotocol/sdk` 1.32.2, `@huggingface/transformers` 4.3.1, `onnxruntime-node` 1.30.0, `vitest` 4.1.12. Still open, breaking-only fixes: `zod` (every 3.x is affected; the fix is zod 4, which changes the MCP tool schemas) and dev-only `esbuild` (low).

### Tests

- Full suite **440 green** (was 418); build and lint clean; golden retrieval eval unchanged (recall@1 86%, MRR 0.929). Each fix has a test that fails on 1.5.1.

## [1.5.1] - 2026-07-12 — Dependency audit hardening (supply chain)

Patch release: clears the transitive `npm audit` findings surfaced after upgrading from the 1.2.x line, with **no runtime or API change**. Every advisory was unreachable in practice — this is a local **stdio** MCP server plus hook scripts processing the user's **own** files: the `hono`/`express-rate-limit`/`ip-address`/`qs`/`fast-uri` cluster is the MCP SDK's HTTP-server transport, which this plugin never instantiates (stdio only); `protobufjs`/`@xmldom/xmldom` are the local embedding runtime; `js-yaml`/`brace-expansion` parse your own notes/globs.

### Changed

- **`overrides` block pins patched, SAME-MAJOR transitive versions** — `protobufjs 7.6.5`, `@protobufjs/utf8 1.1.2`, `@xmldom/xmldom 0.9.10`, `brace-expansion 5.0.7`, `qs 6.15.3`, `ip-address 10.2.0`, `express-rate-limit 8.5.2`, `hono 4.12.29`, `@hono/node-server 1.19.14`. No breaking bumps. `js-yaml` (3.15.0) and `fast-uri` (3.1.3) resolve to their patched in-range versions on a fresh install — no override needed.
- **Result: `npm audit --omit=dev` (the production tree consumers install) = 0 vulnerabilities.** The one remaining full-audit item (`esbuild`, low) is a dev-only tsup/vitest tool whose advisory is a *Windows dev server* file-read — it never ships in the package (`files` excludes it) and never runs in a consumer.

### Notes for consumers

npm ignores a **dependency's** `overrides` in downstream installs — only the *root* project's overrides apply. So a project that gates CI on `npm audit` after installing this plugin should either run `npm audit fix` (all fixes are in-range, non-breaking, no `--force`) or mirror the `overrides` block above. `js-yaml` and `fast-uri` are deliberately **not** force-bumped to their next majors: doing so breaks `gray-matter` frontmatter parsing and `ajv`/MCP tool-input validation (empirically — forcing the majors failed 76 tests), and the DoS vectors require attacker-controlled input this plugin never accepts.

### Tests

- Full suite **418 green** with the pinned overrides; `npm run build` clean; production audit 0.

## [1.5.0] - 2026-07-11 — Expert-character layer (v1.5.0: Phases 8–11)

Where v1.4.0 taught the plugin *how this human talks about the system*, v1.5.0 gives it the other two traits of a resident expert: it organizes memory by **component** (not by file) and **learns from its own usage**. Tool surface 42 → 44 (`manage_dossier`, `manage_profile`; read-only unchanged at 21). Additive throughout; `usage_boost.enabled: false` reproduces byte-identical pre-v1.5 ranking.

### Added

- **Entity dossiers** (`src/core/dossier.ts`, **`manage_dossier`**). Per-component living notes at `<vault>/dossiers/<slug>.md` (`dossier` note type) with fixed sections — Purpose / Failure modes / Knobs & commands / Incident log / Current state. Knowledge accretes **in place** (incidents append, current-state is revised; never a new note per event). `manage_dossier` actions: `init | append_incident | set_state | get | list`. CLI: `semantic-memory dossier init <entity> [--alias …] [--seeded-from …]` / `dossier list`. Dossier `aliases:` fold into the lexicon compiler so Tier-1 expansion routes to them.
- **Two-hop retrieval** (`resolveDossierForPrompt` + `formatDossierHead` in `vault-context.js`). When an utterance names a tracked entity/alias, the dossier head (Purpose + Current state + a read-the-Incident-log pointer) is injected **first**, ahead of semantic hits — utterance → entity → dossier. Finally makes the graph load-bearing at query time.
- **Usage-feedback ranking** (`src/core/usage-boost.ts`, `applyUsageBoost`). Consumes the v1.3.1 selection log: repeatedly-cited notes earn a bounded boost `min(cap, 1 + citations·per_citation)` (default `cap: 1.5`, `per_citation: 0.1`, `usage_boost` block in `vault.schema.yml`), composed **multiplicatively** with decay + path-class + `load_priority` at the shared `context.ts` rank site. TTL-cached (15s) citation snapshot; boosted results carry a `usage: {citations, multiplier}` block. The cap stops a feedback runaway.
- **Decoys lint** (`findDecoys`, `lint_vault({checks:["decoys"]})`). Notes retrieved 3+ times but never cited are **surfaced for review, never auto-down-ranked** — down-rank on evidence, never on ambiguous inference (decision Q5).
- **Session paging.** Stop: the session-close prompt drafts a durable digest (decisions / resolutions / task-state) via `synthesize_note` as a reviewable **proposal** (`proposal_subdir: "sessions"`), graduated by `synthesize_promote` (decision Q10). SessionStart: `buildSessionStartDigest` pages in a curated block (active task + last session digest + dossier current-states + mode) instead of a broad whole-vault sweep when there's durable state; falls back otherwise.
- **Speaker profile** (`src/core/profile.ts`, **`manage_profile`**). `profile` note type at `<vault>/profile/speaker.md` (evergreen), fixed sections — Severity calibration / Chronic omissions / Verbosity preference / Shorthand & terms. Injected at SessionStart (`<vault-speaker-profile>`, capped, silent until filled). `manage_profile` actions: `init | get | update_section`. CLI: `profile init|show`. Updated via a correction cue ("when I say X I mean Y") folded into the existing capture-cue machinery, routed to `manage_profile` rather than `synthesize_note`. One human, one profile.

### Decisions (locked at kickoff, 2026-07-11)

Q5 — decoys stay lint-only. Q9 — conditional tool registration stays default OFF (`tools/list_changed` reliability unverified). Q10 — session digest is an automatic draft filed as a proposal. Q11 — learned aliases stay propose-and-confirm regardless of `evidence_count`.

### Tests

- New: `dossier`, `two-hop-dossier`, `usage-boost`, `lint-decoys`, `profile` unit suites; `dossier-mcp`, `usage-boost-ranking`, `profile-mcp` integration; `phase10/session-paging`, `phase11/speaker-profile` hook suites. Regression shape snapshots made citation-independent.
- Tool counts 42 → 44 (read-only unchanged at 21). Golden eval: zero regression (recall@1=86% recall@3/@5=100% MRR=0.929). **418 tests green; fresh-install smoke PASS.**

## [1.4.0] - 2026-07-10 — Resident-expert bridge (v1.4.0: Phases 1–7)

The human→LLM bridge arc: learn how *this human* talks about the system, map that phrasing to concrete artifacts, and pay down the plugin's own token overhead. Tool surface 41 → 42 (`manage_lexicon`). Additive throughout; default ranking behavior is unchanged except for the new archive down-weight (opt-out).

### Added

- **Golden retrieval eval harness** (`test/retrieval-eval/`, `npm run eval`). Pure metrics engine (recall@k, MRR, per case-class) + a class-tagged golden set driven through the real `search_semantic` stack. The measurement foundation — every ranking/expansion change now shows a delta. Baseline captured at recall@1=86%, MRR=0.929.
- **Path-class ranking** (`src/core/path-class.ts`). `archive/**` → 0.3× down-weight (configurable via `path_class` in `vault.schema.yml`), composed multiplicatively with decay + `load_priority` at the same rank site. Directly fixes retired-doc copies dominating results.
- **Injection hygiene** in `formatContextBlock` (the `<vault-context>` render point): score-gates weak prompts (`SEMANTIC_MEMORY_INJECT_MIN_SCORE`, default 0.35), dedupes archive twins by basename, caps at top-3, and shrinks the instructions from ~150 to ~45 words — cutting per-prompt token overhead at the source while preserving the cite-or-deflect scoping.
- **Lexicon corpus** — learned human→artifact aliases. `alias` note type under `<vault>/lexicon/`, a derived `lexicon-cache.json`, and **`manage_lexicon`** (`action: add|lookup|list|remove|compile`, one tool). CLI: `semantic-memory lexicon list|compile|add`. Repeat observations bump `evidence_count` + confidence.
- **Alias capture loop** — propose-and-confirm: a `vault-first` skill instruction offers a `manage_lexicon add` when the LLM resolves the user's vague phrasing to a concrete artifact (never auto-adds). Conflict detection via opt-in `lint_vault({checks:["alias_conflicts"]})` (a phrase mapping to >1 target is surfaced, never auto-resolved).
- **Verbatim symptom capture + symptom-keyed indexing.** `synthesize_note` gains a `symptoms` param → `symptoms:` frontmatter; the indexer adds each verbatim symptom phrase as its own chunk pointing at the note (synthetic child chunks, no index-format change). A note surfaces on a terse symptom query even when its prose never uses those words — the asymmetric-retrieval fix.
- **Query expansion (two tiers).** Tier 1 (deterministic, in `vault-context.js`): `expandQueryViaLexicon` appends alias canonical targets to a user utterance before embedding. Tier 2 (LLM-side): a `vault-first` instruction to rewrite a terse utterance with conversation context and re-search once before concluding "not in vault".
- **Token-frugal tool surface.** `read_note` gains a `section` param (return one heading's section, not the whole file). Conditional tool registration (`tools.conditional` in `vault.schema.yml`, **default OFF** per the risk of mid-session mode switches): when enabled, outage-silence mode registers only the core search/read surface.

### Deferred within the arc (documented)

Near-duplicate collapse at index time (injection-layer basename dedup covers the observed case), rolling-topic query expansion (`topic.json` — start dumb, KQ7), and compact-search-output as the default shape. v1.5.0 (dossiers, usage-feedback ranking, session paging, speaker profile) is the next arc.

### Tests

- New unit suites: eval-metrics, path-class, injection-hygiene, lexicon, lint-alias-conflicts, query-expansion, section, tools-config. New integration: symptom-keyed retrieval, archive down-weight, section reads, conditional registration. Golden eval wired into `npm run eval`.
- Tool-surface + output snapshots updated additively (manage_lexicon; alias_conflicts enum/byRule; read_note `section` + synthesize_note `symptoms` params). Tool counts 41 → 42 (read-only unchanged at 21). **371 tests green; fresh-install smoke PASS.**

## [1.3.2] - 2026-07-10 — Fix hook double-registration (double vault-context injection)

### Fixed

- **`vault-context.js` no longer fires twice per prompt.** On a plugin install the plugin's own `hooks/hooks.json` registers SessionStart/UserPromptSubmit/Stop — but this repo's committed `.claude/settings.json` *also* registered the same three events (legacy dogfooding scaffolding from the Phase 2 era, before the plugin was marketplace-installable). With the plugin enabled, both sources fired, so `vault-context.js` ran twice and the `<vault-context>` block was injected **twice on every prompt** (~1.5k tokens of duplicated overhead per turn). Removed the redundant `hooks` block from `.claude/settings.json`; the plugin's `hooks/hooks.json` is now the single source of truth.

### Added

- **`hook_double_registration` healthcheck finding** (fast tier). Detects the same hook event declared in BOTH `.claude/settings.json` and the plugin's `hooks/hooks.json` and warns that each hook fires twice, pointing at the fix. Only fires in a plugin context (`CLAUDE_PLUGIN_ROOT` present); a silent no-op for npm-dependency installs, which legitimately register via `settings.json`. This is the durable guard so the double-injection can't silently recur on any install — the item flagged as v1.4 Phase 0.

### Tests

- New: `test/unit/healthcheck-double-hook.test.ts` (warns on overlap; no-op without `CLAUDE_PLUGIN_ROOT`; no warn on disjoint events). 331 tests green.

## [1.3.1] - 2026-07-10 — Selection-logging telemetry (the v1.4 precursor)

Ships the two pieces deferred out of v1.3.0 so retrieval can learn from its own outcomes. v1.3.1 only **observes** — there is no ranking change (usage-feedback ranking is v1.4). Strictly local, append-only, opt-out.

### Added

- **Selection logging** (`src/core/telemetry.ts`) → `.claude/.semantic-memory/selection.jsonl` (local, append-only JSONL, gitignored, never leaves the machine). Two event kinds: a `search` event (`{tool, query, results:[{path, score, decay?}]}`) logged by `search_semantic`/`search_hybrid` — reusing the decay multiplier already computed — and a `selection` event (`{note_path, via, correlated}`) logged by `read_note`. `correlated: true` marks a read that followed a search which returned that path (best-effort, 60s in-process window). Awaited so the signal is durable; `appendEvent` never throws and respects the opt-out, so it can never fail the tool. Config: `telemetry.enabled` in `vault.schema.yml` (default true; `false` disables all logging). **No network** — enforced by a unit test that greps the module.
- **`lint_vault({checks:["decay_candidates"]})`** — new opt-in lint rule. Cross-references the selection log (notes that appeared in recent search results) against each note's current decay multiplier, and flags notes retrieved frequently but decayed to ≤0.5 ("retrieved N× recently but decayed to M — verify_note or revise"), sorted most-retrieved first. Index-free (no embedder); a silent no-op when there's no selection log. Never in the default report, same as `code_symbols`.
- **`semantic-memory selection-stats --notes <path>`** — CLI rollup of the log: searches, selections, most-cited notes, and retrieved-but-never-cited notes (`--json` for raw).

### Fixed

- **`regenerate_contract` no longer hardcodes the contract version** (`src/mcp/tools/contract.ts` had `pluginVersion: "1.1.0"` frozen, so AGENTS.md was stamped 1.1.0 on every regeneration — the same class of freeze bug as the `plugin.json` fix in 1.2.2). Now resolves the real version by walking up from the module's runtime location to the package's own `package.json` (matched by name), robust to tsup bundling/splitting. (Landed on main ahead of this release; AGENTS.md was regenerated to 1.3.0.)

### Deferred (still, to v1.4+)

- Backlink hotness (wired but flag-off) and the **usage-feedback ranking** that consumes this log — the latter is v1.4 Phase 9. v1.3.1 deliberately produces the signal without acting on it, so the log can accumulate real data before ranking tunes against it.

### Tests

- New: `test/unit/telemetry.test.ts` (append/read, opt-out, fire-and-forget-never-throws, correlation window, stats rollup, no-network grep); `test/unit/lint-decay-candidates.test.ts` (flags retrieved-but-decayed, spares fresh, opt-in gating, no-log no-op).
- Extended: `test/integration/mcp-server.test.ts` (search→read lands both events; the selection is `correlated`).
- Updated: tool-surface + tool-output regression snapshots (additive `decay_candidates` enum value + byRule key). 328 tests green.

## [1.3.0] - 2026-07-10 — Confidence decay: age-aware retrieval ranking

Replaces age-blind ranking with smooth, type-aware confidence decay. Notes age out of relevance gracefully; explicitly-verified notes reset the clock; agents see decay state and can re-verify. Opt-out via one config line.

### Added

- **Decay engine (`src/core/decay.ts`).** Pure, side-effect-free: `multiplier = 0.5^(age_days / half_life)`, keyed on time since `last_verified`. Per-type half-life (`decision`/`note` 365d, `gotcha` 180d, `source` never, `proposal` 14d), floored at 0.1 (notes down-weight, never disappear). Fails open (multiplier 1.0) on any uncertainty — disabled config, missing/invalid/**future** `last_verified` — so decay can only down-rank a note we're confident is old.
- **Decay applied at search time.** `search_semantic` and `search_hybrid` multiply decay into the score after the existing `load_priority` boost (composes, never replaces). `search_text` (exact-match intent) and `search_graph` (graph distance is the signal) are deliberately unaffected.
- **`decay` block surfaced in results.** Decayed results (multiplier < 1) carry `{ multiplier, age_days, effective_half_life, reason }`; fresh results stay clean.
- **`verify_note` MCP tool** (tool count 40 → 41). Stamps `last_verified` to today WITHOUT touching content or any other field, logs a `verify` event, and returns the note's new decay multiplier. The explicit clock-reset.
- **`evergreen` frontmatter.** `evergreen: true` pins a note at multiplier 1.0 while its `last_verified` is within 365 days; past that it decays normally (the evergreen claim itself expires, forcing periodic re-affirmation).
- **CLI introspection.** `semantic-memory decay-config --notes <path>` prints the active config (defaults vs. `vault.schema.yml` override); `semantic-memory decay-trace <note> --notes <path>` prints the full calculation for one note.
- **Config in `vault.schema.yml`.** A documented `decay:` block ships in the default schema. `decay.enabled: false` restores byte-identical pre-v1.3 ranking.

### Fixed

- **Unquoted-date frontmatter no longer silently disables decay.** YAML parses `last_verified: 2019-01-01` (unquoted) into a `Date`, not a string, so a naive `typeof === "string"` check dropped it and every such note read as "no last_verified (fail open)". New `normalizeVerifiedDate()` coerces string **or** Date at all read sites (search, `verify_note`, `decay-trace`). Caught by the `decay-trace` smoke test during development.

### Semantics note: `last_verified` vs. edits

Decay keys on `last_verified`, which is stamped only at note creation (`synthesize_note`, `ingest_source`) and by `verify_note` — **no edit path bumps it**. So ordinary edits do not reset the decay clock, which is the intended v1.3 correctness property. The separate `last_modified` frontmatter field from the original plan (Phase 2) is therefore not required for correct decay and is deferred; it can be added later for edit-recency use cases without affecting decay.

### Deliberately deferred (documented, not dropped)

- **Backlink hotness boost (Phase 7)** — the engine supports it (`hotness_boost` config), but it ships **flag-off by default**; hub notes (index.md) distort the signal, so it must be earned via telemetry before defaulting on.
- **`decay_candidates` lint (Phase 8)** and **selection-logging telemetry (Phase 10)** — both need query-log history / weeks of passive collection to be meaningful, and telemetry is the dependency for the v1.4 usage-feedback ranking. Staged as a v1.3.x follow-up.

### Tests

- New: `test/unit/decay.test.ts` (12 cases — half-life curve, floor, per-type, never-decay, fail-open, evergreen + expiry, hotness, Date-normalization regression).
- Extended: `test/integration/mcp-server.test.ts` (verify_note round-trip; `search_semantic` attaches a `decay` block to an old-`last_verified` note).
- Updated: tool-surface regression snapshots (additive `verify_note` tool + decay-aware search descriptions); tool-count assertions 40 → 41 (read-only mode unchanged at 21 — `verify_note` is write-gated).

## [1.2.3] - 2026-07-10 — Complete the v1.2 hygiene line: `--fix`, code-symbol drift, CI smoke

Ships the three v1.2 roadmap items that slipped when 1.2.1/1.2.2 were preempted by defect fixes. All three are additive; no tool is removed and default behavior is unchanged unless a flag is passed.

### Added

- **`healthcheck --fix` — auto-remediation of safe drift.** `/healthcheck --fix` (and the `semantic-memory healthcheck --fix` CLI) now applies **safe, idempotent, non-destructive** fixes for fixable findings and re-runs drift detection to show the post-fix state. Actions: re-link skills (`skill-link`), reconcile `.mcp.json` (`mcp-reconcile`), reindex the vault (`reindex`), and migrate legacy state (`state-migrate`). Findings that touch user-authored content — stale notes, broken wikilinks, hand-edited `AGENTS.md` — are reported for human review, never auto-changed. The decision logic lives in a pure, unit-tested planner (`src/core/healthcheck-fix.ts`); the CLI executes the plan. The `legacy_state_files` finding's `fixable_via` changed from `none` to `state-migrate`.
- **`lint_vault({checks: ["code_symbols"]})` — code-path drift detection.** New opt-in lint rule: scans note inline-code spans for repo-relative file-path references and flags ones whose first segment IS a real directory in the repo but whose full path no longer exists (a stale reference to a moved/deleted file). Anchoring on an existing first segment keeps false positives low — paths belonging to other repos are skipped. Fails open (silent no-op) outside a code repo. **Opt-in only:** never part of the default `lint_vault` report or the healthcheck slow tier, so existing behavior is byte-stable. Scope note: this validates *path* references; fine-grained symbol-name checking needs a real symbol index and is deferred to the v1.4 lexicon arc, which will extend this same `code_symbols` rule.
- **Fresh-install CI smoke test.** New `scripts/smoke-install.sh` + `.github/workflows/ci.yml` `smoke` job: `npm pack` → install the tarball into a throwaway consumer project → assert (1) `bin --version` reports the current version, (2) the CLI loads all subcommands, (3) every runtime file is actually in the tarball, and (4) the SessionStart `reconcile` wiring populates `.mcp.json` on a fresh install. This mechanically prevents the v1.1.0-class packaging bug (the highest-ROI item on the v1.2 roadmap).

### Fixed

- **Drift detection now runs on healthy installs.** The `healthcheck` CLI command called `process.exit(0)` immediately after the install smoke-test succeeded, so the drift-detection `postAction` hook (added in v1.1) never ran on a clean install — it only surfaced when the smoke-test failed. The command is now a single coherent action: smoke-test → drift → optional `--fix` → emit, exiting once at the end. The `formatDriftBanner` line advertising `/healthcheck --fix` is no longer a promise for a flag that doesn't exist.

### Tests

- New: `test/unit/healthcheck-fix.test.ts` (planner: safe-action mapping, human-review routing, ok-finding filtering).
- New: `test/unit/lint-code-symbols.test.ts` (drift on a stale path, no-flag on an existing path, other-repo skip, URL/glob rejection, opt-in gating, fail-open outside a code repo).
- Updated: tool-surface regression snapshots (additive `code_symbols` enum value + description on `lint_vault`).

## [1.2.2] - 2026-06-27 — Plugin-aware hook-registration check + manifest version sync

### Fixed

- **`hook_registration` drift no longer false-positives on plugin-style installs.** The check (both the SessionStart fast path in `hooks/vault-context.js` and the CLI `checkHookRegistration` in `src/core/healthcheck.ts`) only inspected the project's `.claude/settings.json`. When semantic-memory is installed as a Claude Code plugin, its SessionStart/UserPromptSubmit/Stop hooks live in the plugin's own `hooks/hooks.json` (resolved via `CLAUDE_PLUGIN_ROOT`) and fire correctly, so the check warned about "missing" hooks that were in fact registered. Both sites now treat events declared in the plugin's `hooks/hooks.json` as registered. Npm-dependency installs (no `CLAUDE_PLUGIN_ROOT`) are unaffected and still require the hooks in `settings.json`.
- **Plugin manifest version sync.** `.claude-plugin/plugin.json` was frozen at `1.0.1` while `package.json`, git tags, and `marketplace.json` advanced — Claude Code reads the plugin version from `plugin.json`, so `claude plugin update` always reported "already at latest (1.0.1)" and never pulled newer code. Bumped `plugin.json` to match, and corrected its stale `homepage`/`repository` URLs (they pointed at the old `semantic-sidekick` repo).

## [1.2.1] - 2026-06-11 — Capture-cue false-positive fixes

Fixes two classes of false positives in the Stop-hook capture nudge (`hooks/vault-context.js`), where the cue scanner over-fired and asked to synthesize moments that carried no new knowledge.

### Fixed

- **Conversational "gotcha" no longer fires the cue.** The `gotcha` cue was a bare-word match (`\bgotcha\b`), so filler acknowledgments like "Gotcha, ok…" tripped it. It now requires noun-context (`a/the gotcha`, `gotcha:`, `gotchas`, `gotcha is/was/here/with`). `workaround`/`hack` are unchanged.
- **Quoted machinery no longer re-primes the cue.** Cue detection ran over the entire raw prompt, so pasting tool output back — especially this hook's own `<vault-capture-prompt>` block, which contains the words "gotcha"/"workaround"/"hack" and the cue regexes themselves — re-primed `capture-pending` in a self-referential loop. New `stripQuotedMachinery()` removes self-emitted `<vault-*>` blocks, fenced code, and inline-code spans before matching, so only the user's own prose is scanned.

### Tests

- Extended `test/phase4/mode-hook.test.ts` with four regression cases: conversational "gotcha" does not prime; noun-context "the gotcha is…" does; pasting a `<vault-capture-prompt>` block does not re-prime; and a real cue alongside fenced machinery still primes (the strip is surgical, not total).

## [1.2.0] - 2026-05-09 — State consolidation under .claude/.semantic-memory/

Consolidates every transient state file under one namespace. Renames the legacy `.sidekick-*` files to drop the obsolete prefix. All legacy paths remain readable through v1.x via fallback; v2.0 will remove the fallback.

### Changed (state file paths)

The three v1.1-era state files in `hooks/vault-context.js` move:

| Old path | New path |
|---|---|
| `.claude/.sidekick-mode` | `.claude/.semantic-memory/mode` |
| `.claude/.sidekick-fingerprints.json` | `.claude/.semantic-memory/fingerprints.json` |
| `.claude/.sidekick-capture-pending.json` | `.claude/.semantic-memory/capture-pending.json` |

Reads check the new path first; if absent, fall back to the old path. Writes always go to the new path. The `bin/semantic-memory migrate-state` command does the explicit move for users who want the legacy files cleaned up immediately.

`session.json` and `healthcheck-cache.json` were already correctly placed under `.claude/.semantic-memory/` since v1.1 — no change.

### Added

- **`bin/semantic-memory migrate-state`** — one-shot CLI command that atomically moves the three legacy state files. Idempotent. `--dry-run` previews; `--force` resolves conflicts (when both old and new exist) by preferring the new path and deleting the old.
- **`legacy_state_files` healthcheck finding** — fast-tier check that detects legacy `.sidekick-*` files and surfaces a `warn` with a pointer to `migrate-state`. Pure read-only detection; never auto-migrates.

### Backwards compatibility

Three statements that remain true after v1.2.0 ships:

1. **All legacy paths continue to be readable through v1.x.** Users who never run `migrate-state` see no behavioral change.
2. **No state files are silently moved or deleted.** Migration is opt-in via `bin/semantic-memory migrate-state`; healthcheck only warns.
3. **v2.0 will remove the legacy-path read fallback** — committed in this CHANGELOG entry. Users have all of v1.x to migrate. Storage paths (`.semantic-sidekick-index/`, `~/.semantic-sidekick/models/`) are NOT affected by this change; those are preserved through v1.x per the v1.0 promise.

### Tests

- New: `test/unit/migrate-state.test.ts` (idempotency, dry-run, conflict refusal, force resolution)
- Extended: `test/unit/healthcheck.test.ts` (legacy state file detection)
- Updated: `test/phase4/mode-hook.test.ts` (verifies writes land at new path)

## [1.1.2] - 2026-05-09 — Add ROADMAP.md (docs-only)

Adds a public-facing `ROADMAP.md` at the repo root tracking the committed near-term direction. Captures v1.2 (state consolidation, `/healthcheck --fix`, fresh-install CI smoke, code-symbol drift), v1.3 (confidence-decay), and v2.0 (close the migration window — remove deprecation shims, move the vector index out of the vault, drop legacy fallbacks). Also documents what's deferred and what we've actively decided NOT to ship.

`ROADMAP.md` is now in the published npm tarball alongside `README.md` and `CHANGELOG.md`. No code changes; pure documentation.

The detailed per-version task plans live under `.planning/v1*-*` (gitignored runtime state); ROADMAP.md is the durable summary.

## [1.1.1] - 2026-05-08 — Hotfix: complete the rebrand wiring

v1.1.0 published with the rebrand-to-`semantic-memory` half-finished: the npm package, marketplace entry, and tool surface all moved to the new name, but the postinstall, SessionStart reconcile, slash commands, and CLI helpers were still hardcoded to the legacy `@theglitchking/semantic-sidekick` package path. Fresh `npm install @theglitchking/semantic-memory@1.1.0` installs failed to register hooks correctly and slash commands hit ancient code from the legacy npm package (still on the registry at 0.2.x).

### Fixed

- **Postinstall (`scripts/link-skills.js`)** — `runPostinstall` now passes `packageName: "@theglitchking/semantic-memory"`, `pluginName: "semantic-memory"`, and `hookCommand` pointing at the new node_modules path. Hooks now register correctly on fresh installs.
- **SessionStart reconcile (`hooks/reconcile.js`)** — `findLocalBin` checks the rebranded package path first, falls back to the legacy path for machines mid-migration. `isOurEntry` recognizes both old and new shapes when removing stale `.mcp.json` entries.
- **SessionStart hook (`hooks/session-start.js`)** — `runSessionStart` delegate now passes the new package name + plugin name + config file.
- **vault-context hook (`hooks/vault-context.js`)** — vault path discovery now matches `semantic-memory` server entries in `.mcp.json` (was only matching `semantic-vault` and `semantic-sidekick`). CLI bin discovery prefers the new path with legacy fallback.
- **Slash commands** — all 7 (`/healthcheck`, `/status`, `/normalize-config`, `/policy`, `/mode`, `/update`, `/relink`) now invoke `@theglitchking/semantic-memory` instead of the legacy package.
- **CLI helpers (`src/cli/index.ts`)** — `PKG_NAME`, `findLocalBin`, `runRelink`, `isLocalForm` updated. Error messages reference the new path. `registerUpdateCommands` passes the new plugin name + config file.

### Storage paths preserved (unchanged)

- `<vault>/.semantic-sidekick-index/` — vector index location, kept for backwards-compat with existing v1.0.x indices
- `~/.semantic-sidekick/models/` — model cache location, kept for backwards-compat

These intentionally retain the legacy `semantic-sidekick` name in the path — renaming would invalidate every existing user's index and force a re-download of the embedding model. The path-name mismatch with the package name is a one-time cost; we eat it.

### Backwards compatibility

All legacy fallbacks preserved. Users with `@theglitchking/semantic-sidekick` still installed (from v0.x or v1.0 pre-rebrand) continue to work — `findLocalBin`, `runRelink`, hook discovery, and `isOurEntry` all check both paths. The DOCS_KEY entry name in `.mcp.json` stays as `"semantic-sidekick"` for existing-user compatibility.

### How v1.1.0 slipped through

Phase 9's automated validation ran tests against `createServer()` directly with in-memory MCP clients — it never simulated a fresh `npm install` from the published tarball. The bug only fires at install time and slash-command invocation time, both of which were on the manual-smoke-deferred list. The hotfix re-emphasizes that "manual smoke against an existing v1.0.x install" needs to happen BEFORE publish, not after.

## [1.1.0] - 2026-05-08 — brain-absorption

Adapts four targeted strengths from `JimmyMcBride/brain` into semantic-memory: AGENTS.md contract artifact, hard-gated verification sessions, multi-agent skill bundler, distill/synthesize unification — plus a server.ts refactor that makes future additions cheap, a deprecation-shimmed tool consolidation, and an opt-in SessionStart drift-detection layer.

### Added

- **AGENTS.md contract artifact** at the project root with managed-block markers (`<!-- semantic-memory:begin contract -->`...`<!-- end -->`). Frontmatter records `generated_by`, `version`, `last_generated`. The block lists Active Modes, Required Workflow, Tool Surface (live + deprecated), and Memory Policy. Local Notes tail outside the markers is preserved verbatim across regenerations. New tools: `regenerate_contract`, `inspect_contract`. New slash command: `/contract`.
- **Hard-gated verification sessions.** New module `src/core/session.ts` owns `<project>/.claude/.semantic-memory/session.json`. New MCP tools: `session_start`, `session_run`, `session_finish`, `session_status`. `session_finish` refuses without recorded verifications unless `verified: false` AND a non-empty `reason` is provided. State is opt-in; sessions auto-record `notes_touched` from `apply_patch` / `synthesize_note` / `synthesize_promote` operations.
- **Distill ↔ synthesize_note unification.** `synthesize_note` gains `proposal: boolean` (writes to `proposals/<date>-<slug>.md` with `status: proposal`), `proposal_subdir` (override), and `from_session: boolean` (auto-pulls task context, verifications, and touched notes from the active session). New tool `synthesize_promote` atomically moves a reviewed proposal to its canonical destination.
- **Multi-agent skill bundler.** New CLI subcommand tree `bin/semantic-memory skills {targets,install,uninstall,list}` for codex, copilot, and pi. Each install writes a `.semantic-memory-skill-manifest.json` with sha256s for stale/drift detection. Non-destructive by default; `--force` overrides. Existing Claude flow via `claude-plugin-runtime` postinstall is unchanged.
- **SessionStart drift detection.** Fast-tier checks (file-system probes only) for `.mcp.json` server entry, hook registration, AGENTS.md managed-block presence, and session staleness. Inline JS in `hooks/vault-context.js` — no spawn cost. Healthy installs see nothing; drifted installs see a single `<vault-drift>` block at session start with a pointer to `/healthcheck`.
- **Manual `/healthcheck` deep audit.** New module `src/core/healthcheck.ts` provides fast and slow tiers (slow includes full `lint_vault`). 5-minute result cache. CLI command `semantic-memory healthcheck` accepts `--fast` and `--json`. The `--fix` flag is reserved for v1.2.

### Changed

- `src/mcp/server.ts` (1039 lines, 33 tools in one file) split into per-domain modules under `src/mcp/tools/*.ts` with a shared `src/mcp/context.ts`. server.ts shrinks to 96 lines (composition root + lifecycle). **Tool surface unchanged** — every tool name, schema, and handler is preserved bit-for-bit, gated by the existing regression snapshot suite.
- `lint_vault` accepts a new optional `checks: ("schema"|"provenance"|"stale"|"broken_links")[]` filter. Omit for the existing full report. Additive schema change.
- `manage_tags` `action` enum widens to include `"rename"`, with new optional `from` / `to` fields. `action='rename'` calls the existing `tagManager.renameVaultWide`. Additive schema change.
- `.claude/CLAUDE.md` now opens with a pointer to `AGENTS.md` as the primary contract; CLAUDE.md remains for repo-specific augmentation.

### Deprecated (callable through v1.x via shim, removed in v2.0.0)

- `find_schema_violations` → use `lint_vault({checks: ["schema"]})`
- `find_missing_provenance` → use `lint_vault({checks: ["provenance"]})`
- `find_stale` → use `lint_vault({checks: ["stale"]})`
- `find_broken_links` → use `lint_vault({checks: ["broken_links"]})`
- `read_multiple_notes` → call `read_note` in a loop or via batched MCP calls
- `rename_tag` → use `manage_tags({action: "rename", from, to})`

All shims emit `[DEPRECATED — removed in v2.0.0; use ...]` prefix in their tool descriptions, visible to agents in the MCP tool list.

### Tool-surface delta

```
v1.0.1 → v1.1.0
  +regenerate_contract  +inspect_contract     (Phase 3)
  +synthesize_promote                          (Phase 4)
  +session_start +session_run +session_finish
  +session_status                              (Phase 5)
  = 33 → 40 tools (write mode)
  = 21 → 21 tools (read-only mode, unchanged)
```

### Backwards-compatibility contract

Four statements that remain true after v1.1.0 ships:

1. **Every existing MCP tool name remains callable.** Eliminated tools become deprecation shims that delegate to their survivors. No automation needs to change in v1.x.
2. **Hook output is unchanged when no session is active and no drift exists.** The Stop hook only adds new prompts when a session is open; the SessionStart hook only adds drift output when actual drift is detected.
3. **AGENTS.md generation is opt-in.** Existing repos see no new files until they call `regenerate_contract` or run `/contract`.
4. **Drift detection is silent on healthy installs.** Auto-check at SessionStart adds <100ms latency and emits zero output when no drift is present.

Storage layout (`.semantic-sidekick-index/`, `~/.semantic-sidekick/models/`) preserved per the v1.0 promise. No re-index, no model re-download required when upgrading from v1.0.x.

### Tests

Suite expanded from 211 (v1.0.1) to 277 tests across 31 files. New coverage:
- `test/unit/agents-contract.test.ts` (7 tests)
- Extended `test/unit/synthesize.test.ts` (6 new tests for proposal mode)
- `test/unit/session.test.ts` (24 tests)
- `test/phase5/stop-hook-session.test.ts` (5 tests)
- `test/unit/skills-bundler.test.ts` (12 tests)
- `test/unit/healthcheck.test.ts` (12 tests)

All pre-existing tests pass unchanged. Snapshot diffs are verified additive-only across all phases.

## [1.0.1] - 2026-05-08 — Republish (no functional changes)

### Republish only

`@theglitchking/semantic-memory@1.0.0` was published briefly then unpublished while the publish strategy was being reviewed. npm tombstones unpublished version slots, so the same version cannot be republished. This patch bumps to **1.0.1** with no functional changes — content is byte-identical to what 1.0.0 would have shipped.

If you somehow have `@theglitchking/semantic-memory@1.0.0` installed (cached from the brief publish window), bump to `1.0.1` directly. No migration steps required between 1.0.0 and 1.0.1.

## [1.0.0] - 2026-05-07 — Rebrand to `semantic-memory`

### Renamed (publication identity)

- **npm package**: `@theglitchking/semantic-sidekick` → `@theglitchking/semantic-memory`
- **Claude Code plugin name**: `semantic-sidekick` → `semantic-memory`
- **Marketplace name**: `semantic-sidekick-marketplace` → `semantic-memory-marketplace`
- **MCP server name**: `semantic-sidekick` → `semantic-memory` (announced in initialize handshake)
- **CLI binary**: `bin/semantic-memory` is the new primary; `bin/semantic-sidekick` is preserved as an alias during the transition

### Why

`semantic-sidekick` framed the plugin as a "vault helper" because that's what it was at v0.x. v1.0.0 introduces a multi-corpus architecture: vault, code, plans, docs, research, project-map. The plugin is no longer a sidekick — it's the unified memory layer for Claude Code. The new name reflects the actual scope.

### Preserved (no migration required for existing installs)

- **Internal storage layout** is unchanged: `<project>/.semantic-sidekick-index/` continues to be the index directory, `~/.semantic-sidekick/models/` continues to be the model cache. Existing users do NOT need to re-index or re-download models when they upgrade.
- **All 33 existing MCP tools** remain registered under the same names with the same input schemas and the same output structures. The regression-snapshot suite (`test/regression/`) gates this guarantee — every tool's surface is bit-for-bit preserved.
- **The `--read-only` mode** continues to suppress the same 12 write tools (21-tool surface).
- **All existing slash commands, hooks, skills, and capture flow** are unchanged.
- **`bin/semantic-sidekick` shell command** continues to work as an alias for `bin/semantic-memory`.
- **Configuration files** (`.claude/semantic-sidekick.json`, `.claude/.semantic-sidekick-update-cache.json`) keep their names. The claude-plugin-runtime `pluginName: "semantic-sidekick"` is preserved so update tracking continues without state loss.

### Phase 2.0.0a (this release) — what shipped

This is the **mechanical rebrand** portion of Phase 2.0.0 of the unified memory-layer plan tracked in `~/workspace/the-glitch-kingdom/persistent-planning/.planning/layered-planning-with-mcp-and-hewtd-frontmatter/task_plan.md`. It includes:

- All publication-identity renames listed above
- Preview docs for the planned multi-corpus architecture (`docs/corpora-json.md`, `docs/smart-middle-activation.md`)
- README rebrand framing
- Bin alias for `semantic-memory`

### Phase 2.0.0b (next release) — what's coming

The actual multi-corpus refactor — registry-driven indexer, per-corpus search verbs (`search_vault`, `search_code`, ...), `search_all` cross-corpus verb, smart-middle first-run detection, `corpora.json` schema implementation — ships in a follow-up PR. Until that lands, semantic-memory's runtime behavior is identical to semantic-sidekick 0.2.5.

### Migration for existing users

```bash
# Uninstall the old plugin
/plugin uninstall semantic-sidekick

# Install the new one (same marketplace repo, new plugin name)
/plugin marketplace add https://github.com/TheGlitchKing/semantic-sidekick
/plugin install semantic-memory@semantic-memory-marketplace
```

Or for npm/global installs:

```bash
npm uninstall -g @theglitchking/semantic-sidekick
npm install -g @theglitchking/semantic-memory
```

Or as a project devDependency:

```bash
npm uninstall @theglitchking/semantic-sidekick
npm install --save-dev @theglitchking/semantic-memory
```

Existing on-disk state (the index, model cache, hooks, skills, slash commands) requires no changes. The new package reads from the same paths as the old one.

### Inter-PR dependencies (this release)

- Hard-depends on: nothing (the regression-snapshot baseline already lives on main and gates this release)
- Soft-coupled with: hit-em-with-the-docs#3 (HEWTD 2.2.0 — `tier: "plan"` schema extension); persistent-planning#1 (3.0.0 lg-mode). Neither blocks this release; both ship coordinated for a coherent ecosystem-wide v1.0 launch.

## [0.2.5] - 2026-04-28

### Fixed
- **`<vault-context>` hook injected an unconditional cite-or-deflect imperative
  on every prompt.** The injected block ended with `Instructions: Read the top
  hits ... cite filenames in your response. If none of these actually answer
  the question, say "not in vault" and name the nearest misses.` That string is
  more specific and immediate than the CLAUDE.md rule that says "ignore on
  non-lookup prompts," so models in consumer projects (e.g. RE-InvestorHub)
  obeyed the inline string and blurted citations like
  `Vault citation: keycloak-custom-image.md unrelated — not in vault for this`
  on debugging, status, and directive prompts.

  Fix: rewrote the Instructions string in `hooks/vault-context.js` to be
  conditional and aligned with the CLAUDE.md cite-or-deflect rule — apply only
  on project prose lookups; ignore silently on meta/tool/debugging/status/
  directive/conversational prompts; explicitly forbid the "X unrelated"
  narration. Also gated `main()` on script invocation so the hook can be
  imported by tests, and added a regression test asserting the new shape.
  Suite: 189/189.

## [0.2.4] - 2026-04-26

### Fixed
- **Stop hook emitted invalid output shape on early-exit paths.** The `183aa30`
  fix patched `emitStop()` and the catch block to write `{}` instead of the
  SessionStart-shaped `{hookSpecificOutput: {hookEventName: "Stop"}}` envelope
  (Stop's schema rejects `hookSpecificOutput`). But two earlier short-circuits
  in `main()` — when `findVaultPath` or `findCliBin` returns null — were still
  routing through the generic `emit()` helper, which wrote the broken envelope
  unconditionally. This surfaced in projects where Claude opened in a subdir
  without a local `.mcp.json` or local `node_modules/@theglitchking/...`,
  producing `Stop hook error: Hook JSON output validation failed — (root):
  Invalid input` on every response.

  Fix: introduced `emitNoop(eventName)` helper that branches on Stop and writes
  `{}` for it. Wired into both early-exits and the catch block. Two regression
  assertions added to `test/phase4/mode-hook.test.ts` covering the no-vault
  and no-CLI-bin paths. Suite: 188/188.

## [0.2.3] - 2026-04-22

### Fixed
- **`vault-first` skill + CLAUDE.md rule over-triggered "not in vault"
  deflection.** The rule was written as "cite or deflect on every answer";
  in practice the UserPromptSubmit hook injects `<vault-context>` on *every*
  prompt (including meta-questions, debugging, yes/no, directives, and
  conversational turns), so Claude was opening every response with "not in
  vault" regardless of whether the prompt was actually a vault-eligible
  project lookup.

  Fix: the cite-or-deflect rule now explicitly applies only when the *user's
  question shape* is a project/operational lookup. Meta/tool/debug/status/
  directive prompts → silently ignore the injected block. The filter is the
  user's intent, not the hook's output. Updated in both `skills/vault-first/SKILL.md`
  and the CLAUDE.md rule block.

## [0.2.2] - 2026-04-22

### Fixed
- **Docs MCP (`semantic-sidekick`) was silently removed by reconcile on every
  SessionStart when `hit-em-with-the-docs` was enabled per-project but not
  globally.** `reconcile.js:hewtdEnabled()` only checked `~/.claude/settings.json`;
  per-project enablement (project `.claude/settings.json` or `.claude/settings.local.json`)
  was ignored. Since isOurEntry recognized the docs entry as ours, the reconcile
  removal path deleted it on every boot.
- Fix: `hewtdEnabled(projectRoot)` now checks all three scopes (user, project,
  project-local) and returns true if hewtd is enabled in any of them. The docs
  MCP now persists correctly for project-scope installs.

## [0.2.1] - 2026-04-22

### Fixed (critical)
- **SessionStart hook no longer crashes with `ERR_MODULE_NOT_FOUND` when
  installed via `/plugin install`.** Claude Code's plugin extractor unpacks
  the npm tarball but does not run `npm install` — so `hooks/session-start.js`'s
  static `import { runSessionStart } from "@theglitchking/claude-plugin-runtime"`
  failed at load time, producing the reported errors:

      SessionStart:resume hook error
      Failed with non-blocking status code: node:internal/modules/cjs/loader:1386
      Failed with non-blocking status code: node:internal/modules/package_json_reader:314

  Fix: rewrite `session-start.js` so the critical path (reconcile .mcp.json,
  ensure .claude/.vault) uses zero external deps — `reconcile.js` is pure
  node built-ins. The `claude-plugin-runtime` integration (auto-update policy)
  is now a best-effort dynamic import — skipped silently when not resolvable.
  The hook always emits a valid SessionStart response and never blocks the
  session, even if every optional component is missing.

## [0.2.0] - 2026-04-22

### Phase 1 — Activation layer
- `vault-first` skill at `skills/vault-first/SKILL.md` with cite-or-deflect contract.
- SessionStart + UserPromptSubmit hooks backed by `hooks/vault-context.js`. Seeded search on session start; fingerprinted per-prompt injection with suppression of recent duplicates.
- CLAUDE.md vault-first rule block enforcing cite-or-deflect at system-prompt level.
- New `semantic-sidekick search` CLI subcommand (hybrid / text-only / JSON output) — hooks shell out instead of running an MCP client.
- 10-prompt conversational test suite at `test/phase1/run.js`. Pass criterion ≥7/10; current ≥9/10.

### Phase 2 — Structure + capture
- Minimal default schema (`src/core/schema-default.ts`) with four types (note, decision, gotcha, source) + provenance fields + lint policy. Bootstrappable via `install_schema` MCP tool or `semantic-sidekick install-schema` CLI.
- `apply_patch` MCP tool — atomic multi-note ChangeSet with pre-check, schema validation, reverse-order rollback, dry-run.
- `synthesize_note` MCP tool — answer + sources → filed note with auto-wikilinks, routed through apply_patch.
- Lint suite: `find_schema_violations`, `find_missing_provenance`, `find_stale`, `lint_vault` (full report). MCP tools + `semantic-sidekick lint` CLI + `scripts/pre-commit-lint.sh` template.
- Stop hook with capture-cue detection (`\bbecause\b`, `\bthe fix was\b`, etc.) → `decision: "block"` prompt at session close.
- Parsed-doc cache (`.semantic-sidekick-index/docs.cache.json`) — hook latency dropped ~6s → ~0.7s (9x).

### Phase 3 — Ingest + maintenance
- `ingest_source` MCP tool — source + extracted units → atomic ChangeSet with derived_from wiring. Auto-logs `kind=ingest` on success.
- Structured `log.md` at vault root: human bullet line + machine-readable `yaml event` blocks per entry. `log_event` + `log_query` MCP tools.
- Hierarchical INDEX.md auto-regen on apply_patch (creates/deletes/moves). Overflow signal at 100 entries.
- `find_broken_links` lint — cross-note wikilink validation, skips code blocks.
- `regenerate_index` MCP tool for manual regen.

### Phase 4 — Routing + transitions
- `research-mode` skill — aggressive vault behavior for sustained investigation; every source filed; synthesis mandatory on exit.
- `outage-silence` skill — incident mode; suppresses auto-vault; forces postmortem on exit.
- `/mode` slash command — explicit mode setter (ground truth). Writes `.claude/.sidekick-mode`.
- `/vault <query>` slash command — explicit vault search, works in any mode including outage-silence.
- CLAUDE.md routing rule — visible `[research]` / `[outage]` prefix, transition-capture contract.
- Mode-aware hooks: UserPromptSubmit suppresses in outage-silence; Stop branches per mode (research-synthesis / outage-postmortem / vault-first generic).
- SessionStart resets mode to `vault-first` (relevance-decay at session boundary).

### Phase 4.5 — Auto-logging + state-delta preload
- `apply_patch` / `synthesize_note` / `ingest_source` auto-log `kind=error` on failure, `kind=synthesis` / `kind=ingest` on success.
- Hook crashes auto-log `kind=error` with stack excerpt (no longer stderr-only and lost).
- SessionStart injects `<vault-state-since date="…">` block — 14-day log.md summary + 6 most recent entries. Future-Claude boots with "what past-me did this week."
- Mode drift (session ended in non-default mode) auto-logs `kind=mode_change` at next SessionStart.
- New CLI subcommands `log-event` + `log-query` so hooks and CI scripts write/read log.md without importing core.

### Plugin packaging
- `.claude-plugin/plugin.json` + `marketplace.json` updated for Phase 1–4.5 scope (category: knowledge).
- `hooks/hooks.json` declares SessionStart + UserPromptSubmit + Stop hooks against `${CLAUDE_PLUGIN_ROOT}/hooks/vault-context.js`.
- `package.json` `files[]` now ships `skills/{vault-first,research-mode,outage-silence}` and `scripts/pre-commit-lint.sh`.

### Fixes
- Stop hook output shape corrected — uses top-level `decision` / `reason` instead of `hookSpecificOutput` (which Claude Code rejects for Stop).
- CLI `lint --json` stdout flush fixed — large JSON payloads were truncating mid-array when `process.exit` ran before flush.
- `src/core/index.ts` exports all Phase 2/3 public APIs (applyPatch, buildSynthesizeChangeSet, buildIngestChangeSet, lintVault, logEvent/logQuery, schema helpers).

### Tests
- 186/186 tests passing (from 139 at 0.1.0).
- 47 new tests across schema, patch, synthesize, lint, ingest, log, index-regen, mode-hook, state-delta, auto-logging.

### Docs
- Full operator's manual in `.documentation/`: INDEX + 14 topic docs + 4 per-phase change logs. See `.documentation/INDEX.md`.

## [0.1.0] - 2026-04-21

### Forked from semantic-pages 0.10.0
Initial fork. Package renamed, bin renamed (`semantic-sidekick`), MCP server identifier changed, index directory changed (`.semantic-sidekick-index`). All retrieval functionality inherited unchanged from semantic-pages.

### Planned (per `.planning/semantic-sidekick/task_plan.md`)
- **Phase 1**: Activation layer — SessionStart + UserPromptSubmit hooks, `vault-first` skill with conversational cue detection, CLAUDE.md rule. Hypothesis test: does the vault get used without explicit invocation?
- **Phase 2**: Structure — `vault.schema.yml`, provenance frontmatter, `apply_patch` MCP tool, `synthesize_note`, cheap lint.
- **Phase 3**: Ingest + maintenance — `ingest_source`, structured log, hierarchical indexes.
- **Phase 4**: Routing — mode skills (research / default / outage), signal weighting, transition capture.
- **Phase 5**: Advanced — contradiction detection, situation snapshots, calibration loop.

### Heritage
Upstream substrate tracked at `git@github-glitch:TheGlitchKing/semantic-pages.git` (remote `upstream`, push disabled). Substrate fixes are cherry-picked from upstream; semantic-sidekick does not push back.
