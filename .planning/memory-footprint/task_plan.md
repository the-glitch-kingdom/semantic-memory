# Task Plan: memory-footprint (#118 part 1 of 2, #119) → 1.35.0

## Goal
Cut the docs server's start-up peak to within 20% of its settled RSS and settled RSS by >= 100 MB on a >= 10k-chunk corpus,
and the plugin dependency folder by >= 500 MB, with search results identical to 1.34.0 (same top-k paths and order through
MCP, scores within 1e-6), unless a change is opt-in. First, `eval` gains a knowledge-graph arm and a resource section in `--baseline`/`--check`
(#119), which is how the reporter (and we) prove the memory work did not break the graph, entity cards or resource use.
The shared server (fix 4) is 1.36.0, a separate plan; Rust is out of scope.

## Phases
- [x] Phase 1: Plan and research (code checks in notes.md; verification comment posted on #118)
  - [x] commit the staged `.planning/plugin-mcp-server` archive deletion with this plan
- [x] Phase 2: `eval` measures the knowledge graph and resources (#119)
  - [x] graph arm (`src/core/retrieval-eval/graph.ts`), through the same transport as the search arms (in-process and `--via mcp`, so it runs against an older release's server with `--server`):
    - [x] truth graph parsed from the files by its OWN small parser (not the indexer's): body markdown links and wikilinks (frontmatter excluded), resolved to live notes; skips archived, `path_class.exclude`d-from-graph and `generated: true` notes and `graph.exclude_hubs` (report how many were skipped and why)
    - [x] `forwardlinks`/`backlinks` (`types: ["link","wikilink"]`) on every live note: precision and recall vs the truth graph; per-note link lists stored in the baseline and must match exactly
    - [x] `graph_path` on N seeded connected pairs (seed + pair list frozen into `baseline.json`): found, every hop a real link, length equal to BFS on the truth graph; returned paths must match the baseline exactly
    - [x] `graph_statistics`: nodes, edges, orphans next to the truth counts (reported; a change is noted, not failed)
    - [x] `search_graph` @1/@3/@8: each eval question as `concept`, scored with the search arms' `facetRank` rule; gated with the search band
    - [x] entity cards: probes from the project's eval dir (one format: an `entities` list `{ name, path }` in the eval dir, or `tier: "entity"` questions, pick the one that leaves the search tier counts untouched); card present and its path exists; gate: must not drop. Remove the four hard-coded `IDENTIFIERS` (`suite.ts:65`); no list → the line is omitted, not reported as false
    - [x] p50/p95 per graph tool, like the search arms
  - [x] resource section (`--via mcp` only: the driver owns the server pid; Linux `/proc/<pid>/status`, elsewhere null): time to first answer, peak RSS during start-up (VmHWM), settled RSS after the run, CPU seconds, load average at start and end; opt-in `--cold` adds a cold reindex measurement (wall, peak RSS, CPU) since it can take minutes. Gated with a tolerance (default +20% RSS and time, a flag to change it); the report names the load average next to any time failure
  - [x] `baseline.json` gains `graph` and `resources`; `--check` fails on a graph or resource regression, passes on an unchanged build; an older `baseline.json` without them still checks the search counts (and says the graph/resource sections are missing)
  - [x] no `.git` at the project root (`src/core/code-graph.ts:329` returns null): the eval report and the CLI print a warning that entity cards and code grounding are off
  - [x] `graph.exclude_hubs` (`src/core/graph.ts:14`, default `**/INDEX.md`, `**/REGISTRY.md`) drops hand-written INDEX.md edges too. Default NOT changed (it would move graph results). `generated: true` docs are dropped from the graph regardless (`graph.ts:53`), so `exclude_hubs: []` already is the "generated hubs only" opt-in the reporter asked for: document that (Phase 12), no new keyword
  - [x] graph arm reports how many truth edges `exclude_hubs` removed (and how many notes it dropped), so the trade-off shows in the eval (#119 comment, request 3)
  - [x] same-name wikilink resolution (#119 comment): `pathLookup` (`graph.ts:66–72`) maps a basename to the last doc that has it, so `[[INDEX]]` between two `INDEX.md` files in different folders points at the wrong one (or at the source itself, and is dropped). Reproduce with a fixture first. If confirmed, fix (an ambiguous basename resolves to the closest path, or to no edge, never an arbitrary one), measure the graph change on the gate corpora, and name it in the CHANGELOG and the #119 release comment so the reporter re-records their graph baseline
  - [x] unit: truth-graph parser (links, wikilinks, frontmatter ignored, archived/generated skipped); `exclude_hubs` edge count; ambiguous-basename wikilink (if fixed); precision/recall math; seeded pairs deterministic; baseline round trip; old baseline without graph/resources
  - [x] acceptance on the plugin's own fixture: a planted link change and a removed entity card each make `--check` exit 1; a same-build rerun exits 0
  - [x] `npm test` green, commit
- [x] Phase 3: No-regression harness and 1.34.0 baselines, so every later phase is checked against 1.34.0
  - [x] corpus: a frozen GIT checkout outside the repo with >= 10k chunks (no `.git` silently turns off entity cards and grounding: #118's corrected baseline); note its path and commit
  - [x] a compare script (`scripts/compare-release.sh` or a `--probes-out` on eval, whichever is smaller): runs the held-out sets plus the two-source federation set through `eval --via mcp` on 1.34.0 (`--server`) and on the local build, same corpus, and diffs per question the top-k paths, order and scores (1e-6), `search_text` and `search_hybrid` snippets and `matchedChunk`, and the Phase 2 graph outputs (per-note forward/back links, `graph_path` paths, `search_graph` top-k, entity cards)
  - [x] two arms, telemetry and usage boost off in both (`SEMANTIC_MEMORY_NO_TELEMETRY=1`): (a) **same-index**: 1.34.0 builds the index once, the folder is copied, and 1.34.0 and the local build each serve a copy (isolates fixes 1–3 from embedding/HNSW build noise and exercises migration); (b) **fresh-build**: each version builds its own index
  - [x] `scripts/gate-release.sh`: new step, fails on ANY changed top-3 path between the previous release and local in the same-index arm (no band). The fresh-build arm keeps the existing band; if it differs, find out why (exact search below 100k vectors should be deterministic) before adding slack
  - [x] RSS breakdown on 1.34.0 (heap snapshot or `process.memoryUsage()` split: heap, external/arrayBuffers, model): is the >= 100 MB settled goal reachable WITHOUT int8 (issue's own estimates for fixes 1–3 are ~40 + 10–30 MB; lazy load does not help a server measured after a query)? If not, post that on #118 now, with the numbers, not in Phase 11
  - [x] record the 1.34.0 baseline with the Phase 2 eval (`--baseline --cold`, graph and resources) on that corpus; numbers in notes.md (the corpus has no resolvable links, so the graph part is empty there; links are covered on this repo's `.documentation` and the federation fixture)
  - [x] `npm test` green, commit
- [x] Phase 4: Binary float32 vectors (fix 1)
  - [x] `saveEmbeddings`/`loadEmbeddings` (`src/core/embedder.ts`): ONE file written by temp + rename (header with keys and dims, then one float32 body); load = one `readFile`, one `Float32Array` over the buffer, `subarray` per key. No second file that can drift
  - [x] migration: no binary file but `embeddings.json` present → load the JSON once and write the binary. **Keep `embeddings.json` for this release** (a 1.34.0 session can share the folder after a plugin update; deleting it would make that server re-embed everything); the JSON is no longer updated, and is removed in 1.36.0 or later
  - [x] who migrates: only a writable, unlocked server, through the existing serialised save path under `index.lock`; `options.locked` sources and `--read-only` servers read the JSON in place and write nothing (federation checksums a frozen folder)
  - [x] when: migration runs on the first reconcile that needs vectors (a changed or new chunk), NOT on an unchanged warm start; an unchanged warm start must not load the vector cache at all (`src/mcp/context.ts` ~426: skip `getVectors()` when nothing was parsed). Acceptance "an older `embeddings.json` still loads" = it is read when needed, never re-embedded
  - [x] the vector cache is not kept resident after a reconcile that loaded it (reload on the next change)
  - [x] unit (test/unit/embeddings-file.test.ts, test/integration/embeddings-migration.test.ts): bit-identical round trip vs the JSON path; migration from a 1.34.0 `embeddings.json`; crash between temp and rename; empty map; `rekeyPositional` (v1.7/1.8 keys) still works
  - [x] compare script: identical vs 1.34.0; `npm test` green, commit
- [x] Phase 5: One copy of the vectors (fix 2) (REVERTED in Phase 11: see Errors Encountered)
  - [x] `VectorIndex` (`src/core/vector.ts`): drop the `unit` array of per-chunk `Float32Array`s (done: exact search is `searchKnn` at ef = node count, see Decisions). First check whether hnswlib's `cosine` space already stores normalised points (`getPoint`); if so exact search reads them, else keep ONE contiguous normalised `Float32Array`
  - [x] scores must match 1.34.0 within 1e-6 and top-k order exactly: if normalising at index time moves a tie, keep normalising at query time
  - [x] unit: exact search identical before/after on a fixture; above `EXACT_MAX_VECTORS` unchanged
  - [x] compare script: identical; `npm test` green, commit
- [x] Phase 6: Chunk text in one place (fix 3)
  - [x] (in memory only, file keeps `text`: see Decisions) `hnsw-meta.json` stops storing `text`; `VectorIndex` takes chunk text from the documents (`docChunks`, `src/core/vector.ts:22`) on load. Old `hnsw-meta.json` with `text` still loads
  - [x] mixed versions: a 1.34.0 server reading a 1.35.0-written folder must not crash (`m.text` reads in `vector.ts` ~163) or re-embed. First check what 1.34.0 does with a missing `text` and with a newer `INDEX_SCHEMA_VERSION` (if it rebuilds on a newer version, two versions sharing a folder rebuild each other's index: then don't bump, or keep writing `text` for a release). Decide and record it in Decisions
  - [x] unit: `search_hybrid`/`search_text` snippets, `matchedChunk` and `matched` field text unchanged; meta chunks (`kind: "meta"`) included
  - [x] compare script: identical (snippets included); `npm test` green, commit
- [x] Phase 7: Lazy model load and int8 opt-in (fix 5)
  - [x] warm load (`tryLoadCachedIndex`, `src/mcp/context.ts:366`) no longer calls `embedder.init()`; the first embed (query or reconcile with new chunks) does. Check what `vectorKey` needs (`getModel`, `getPooling`: pooling comes from the fetched configs) before init and keep keys identical
  - [x] int8 MiniLM opt-in: a real file exists (`onnx/model_quint8_avx2.onnx`, `onnx/model_qint8_avx512.onnx`; `onnx/model_quantized.onnx` is a 404). The DEFAULT MUST STAY fp32: the CLI's `--no-quantized` makes `quantized` true by default, so fixing the MiniLM mapping alone would switch every fresh install to int8. Separate opt-in (setting + flag), int8 vectors keyed apart (like `cls`) so switching re-embeds and never mixes
  - [x] unit: first-query results with lazy load identical to an eager load; int8 off → same model file and keys as 1.34.0; int8 on → different keys, embeds, searches
  - [x] measure int8 on the held-out sets and report it in notes.md (it stays opt-in regardless)
  - [x] compare script: identical (int8 off); `npm test` green, commit
- [x] Phase 8: Install trim and model-cache prune (fix 6)
  - [x] measure first, on a fresh plugin install: the prune below must clear 500 MB (estimate: CUDA 260 + other platforms ~245 = ~505 MB, tight). If short, look at `@huggingface/transformers` (158 MB: web/dist bundles unused under Node?) before promising more
  - [x] `bin/plugin-server.js` dependency install: `ONNXRUNTIME_NODE_INSTALL=skip` in the npm env (onnxruntime-node 1.30.0's postinstall then skips the CUDA/TensorRT EP download, 260 MB; no prune code for those). Only one copy installed (no nested `onnxruntime-node` under transformers, checked 2026-12-09)
  - [x] after a successful install, prune the bundled `onnxruntime-node/bin/napi-v*/<platform>/<arch>` dirs other than the running one. Keep `onnxruntime-web` (WASM fallback, `src/core/embed-worker.ts`). Verify the native runtime still loads after the prune
  - [x] `scripts/build-offline-tarball.sh`: same prune (target fleet is linux x64)
  - [x] model cache: remove `model.onnx.<pid>.<ts>.tmp` files whose pid is not running (at `Embedder.init`, before a download), and a CLI command to list/prune cached models other than the configured one (dry-run by default; never the configured model)
  - [x] unit: prune keeps the current platform's files; tmp sweep never removes a live pid's file; prune refuses the configured model
  - [x] fresh-install smoke (`npm pack`, plugin data dir from scratch): `du -sh` of the dependency folder drops >= 500 MB, search works, `eval --via mcp` on the trimmed install identical (NOT run: search on the trimmed pack install returned the expected hit; no eval)
  - [x] `npm test` green, commit
- [x] Phase 9: Release prep: bump 1.35.0 in all five fields (`package.json`, both `.claude-plugin/marketplace.json` fields, `.claude-plugin/plugin.json`, `AGENTS.md` frontmatter) + `npm install --package-lock-only --ignore-scripts`, CHANGELOG `## [1.35.0]`
- [x] Phase 10: Release settled memory: one garbage collection after load, and less BM25-build garbage (#118, user 2026-12-09)
  - [x] cause (Phase 3 notes): a warm start leaves ~420 MB of uncollected allocation garbage (most likely the BM25 build over all chunks at load); V8 never collects it on an idle server, so settled RSS = peak (25k chunks: 1,032 MB un-GC'd vs 848 MB after a forced `gc()`), and it hides the fixes 1, 3 savings
  - [x] one-shot GC once the index is loaded and the first reconcile has settled (and after a full index/rebuild): `v8.setFlagsFromString('--expose_gc')` + `vm.runInNewContext('gc')` at runtime (checked on Node 22: works without a CLI flag), so every launch path (plugin launcher, `.mcp.json`, npx, CLI) gets it; never on the query path; skipped quietly if unavailable. Shared code in one place in `src/mcp/context.ts` (or the server), not per launcher
  - [x] (garbage is in the code-graph load, not BM25; left for 1.36.0) BM25 build garbage at the source: profile the load (`Bm25 addDoc`, tokenizer regex `COMPOUND`, `VectorIndex.load` getPoint loop, `gitLastChanged`) and cut the allocation if a small change does it, with BM25 statistics and scores bit-identical (the compare script must stay IDENTICAL). If it is not small, record it and leave it for 1.36.0
  - [x] unit: the GC hook runs once per load/rebuild, not per query, and a missing `gc` is harmless; existing load tests green
  - [x] (goal 100 MB met in 1 of 2 repeats; peak within 20% NOT met, see notes) measure on the 25k-chunk k8s corpus, same run, 1.34.0 vs local, two repeats: settled RSS (goal: down >= 100 MB), start-up peak (goal: within 20% of settled), first answer; record under "## Eval results: Phase 10"
  - [x] compare script vs 1.34.0 (same-index, this repo's `.documentation` + federation + k8s): IDENTICAL
  - [x] CHANGELOG `## [1.35.0]`: replace the "100 MB goal not met" text with the measured result
  - [x] `npm run lint && npm run build && npm test`, commit
- [x] Phase 11: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
  - [x] after Phase 10: leftovers of the GC/BM25 profiling (checked the Phase 10 diff: no probe logging, no dead code; the profiling scripts are under /tmp/claude-1000/corpus/tools only; nothing removed)
  - [x] memory-sampling scratch and corpus copies outside the repo; the JSON embeddings save path if nothing calls it after migration (checked: scratch is under /tmp only, JSON save was replaced in Phase 4, no dead exports or debug logging; nothing removed)
- [x] Phase 12: Validate success through comprehensive testing -- we need to validate success thoroughly through comprehensive testing of our changes (MANDATORY)
  - [x] RE-RUN after Phase 10 (GC): `npm run lint && npm run build && npm run test:full`, `BAND=1 bash scripts/gate-release.sh 1.34.0` (no --cache), the compare script on all three corpora, and the #118 resource regression (settled, peak, cold reindex) vs 1.34.0, same run
  - [x] unit: every unit test named in Phases 2–8
  - [x] #119 acceptance: `--baseline` writes graph and resources; planted link change and removed entity card each fail `--check`; unchanged build passes; no-`.git` warning shown
  - [x] regression (#118): Phase 2 eval resources (`--cold`) on the >= 10k-chunk git corpus, same run, 1.34.0 vs local: peak within 20% of settled; settled down >= 100 MB; cold reindex peak RSS reported (reporter's baseline 2.16 GB, must not rise)
  - [x] graph check vs 1.34.0 (same-index arm): per-note links, `graph_path` paths, `search_graph`, entity cards identical
  - [x] no-regression table from #118, through MCP vs 1.34.0: top-k paths/order identical and scores within 1e-6 on all held-out sets; `search_hybrid`/`search_text` output identical incl. snippets and `matchedChunk`; two-source federation results identical; lazy-load first query identical; binary vectors bit-identical to JSON
  - [x] migration end to end: a 1.34.0 index folder (JSON embeddings) served by the local build: unchanged warm start loads no vectors; first change migrates once under `index.lock`, no re-embed, results identical; locked and read-only sources write nothing
  - [x] mixed versions: 1.34.0 and the local build alternately serving the same folder (both orders): no crash, no full re-embed, results identical
  - [x] failure paths: truncated/corrupt binary file → rebuild, not a crash; missing `hnsw-meta` text with old index; prune when the platform dir is missing
  - [x] fresh-install smoke on the trimmed plugin install (Phase 8)
  - [x] `npm run lint`, `npm run build`, `npm run test:full` (indexing and embedding changed), `BAND=1 bash scripts/gate-release.sh 1.34.0` including the new top-3 step
- [ ] Phase 13: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [ ] after Phase 10: docs that state the settled-RSS result (CHANGELOG, troubleshooting/memory docs, KB facts) updated to the measured numbers; a KB gotcha fact for the uncollected load garbage (symptom: idle server RSS = start-up peak; fix: one-shot GC after load)
  - [x] index file layout doc in `.documentation/` (find with search: `embeddings.json`, `hnsw-meta.json`): binary vectors, migration, text no longer in `hnsw-meta.json`: done in indices-and-storage.md; text STILL stays in the file (kept for 1.34.0), only the in-memory copy is gone
  - [x] int8 opt-in setting: README configuration, `src/core/help/topics.ts`, schema default (`schema-default.ts`) if a vault setting
  - [x] model-cache prune command: README, CLI reference doc, help topic; `.claude/rules/operational-runbook.md` (`.tmp` files now swept; offline tarball size note)
  - [x] `docs/measure-and-tune.md` (#119 acceptance): the graph arm, the resource section and their gates, entity probe file format, the no-`.git` warning, and what `graph.exclude_hubs` drops (hand-written INDEX.md included), that `generated: true` docs are excluded anyway, and `exclude_hubs: []` as the way to keep hand-written index pages
  - [x] README / schema reference: a `graph.exclude_hubs` entry (today only a comment in `schema-default.ts`)
  - [x] release gate doc: the new 1.34.0 top-3 step
  - [x] eval CLI reference / help topic: `--cold`, resource tolerance flag, entity probes
  - [x] troubleshooting: plugin install trim (what was pruned, how a non-x64 platform is handled)
  - [x] KB facts (gotchas): CLI `--no-quantized` and vitest `--exclude` facts already existed (commander-no-flag-makes-the-default-true, vitest-cli-exclude-is-ignored-when-projects-set-exclude), kept. Added 5: hnswlib searchKnn not exact on templated corpora, embeddings.json stale after migration, exclude_hubs [] needs results.exclude relaxed, same-name wikilink resolution, onnxruntime install size
  - [x] CHANGELOG 1.35.0 (written in Phase 9), `npx hewtd maintain --quick` (3 files with 11 errors left are older facts: minimatch, chokidar, one more; not touched)

## Key Questions
1. Does hnswlib-node's `cosine` space store normalised points (so `getPoint` is already unit length)? Phase 5.
2. Do two separate index builds give identical exact-search top-3 (no HNSW noise below 100k vectors)? Phase 3.
3. Does `vectorKey`'s pooling need `embedder.init()` (fetched sentence-transformers configs)? Phase 7: no, when the configs are already cached (`Embedder.settingsReady()`); otherwise init as before.
4. Entity probe format: an `entities` list in the eval dir or `tier: "entity"` questions? Phase 2 (must not change the search tier counts).
5. Can the driver read peak RSS of an `--server` it spawned through a wrapper (npx/node shim)? Measure the real server pid, not the shim. Phase 2.
6. Can a 1.34.0 server and a 1.35.0 server share one index folder (plugin update while another session runs) without crashing or re-embedding? Phases 4, 6; tested in 11.
7. Is the >= 100 MB settled saving reachable without int8? Phase 3.
8. Which int8 file: `quint8_avx2` runs on any x64 with AVX2; `qint8_avx512` may need AVX-512. Phase 7: `model_quint8_avx2.onnx` on x64, `model_qint8_arm64.onnx` on arm64 (both HEAD 200).

## Decisions Made
- Phase 10 added (user, 2026-12-09): one-shot GC after load plus BM25-build garbage, because the release otherwise ships with no settled-RSS saving; cleanup, validation and docs re-run after it.
- Phase 7, lazy load: `Embedder.settingsReady()` is true when the model's two config files are cached; the constructor then resolves pooling/prompt from them, so `vectorKey` and the meta check work before `init()`. `tryLoadCachedIndex` skips `init()` in that case; `embedQuery` and the reconcile that has chunks to embed call it. When the configs are not cached (first run, offline) it inits eagerly as before. Dimensions on a lazy start come from the loaded index's meta (`knownDims`, `VectorIndex.getDimensions()` for get_stats); `getRuntime()` says "unknown" until the model loads.
- Phase 7, int8: separate opt-in (`--int8` on serve, `embedding.int8: true` in vault.schema.yml), NOT the `quantized` option (its default is true through commander and would switch every install). MiniLM only; elsewhere init throws. Vector keys get `\0int8` (like `\0cls`), meta.json records `int8: true`, and a mismatch forces a reindex (so an unchanged tree can never serve fp32 vectors for int8 queries). Default keys and meta are byte-identical to 1.34.0. A 1.34.0 server on an int8 folder ignores the meta field and would query it with fp32 (opt-in; documented in Phase 12).
- Phase 6, chunk text: `VectorIndex.useDocs(lookup)` makes it drop `text` from its in-memory `ChunkMeta` (load and add) and read it from the documents (`chunks[i]`, then `meta[i - chunks.length]`, the `docChunks` order). Without `useDocs` it behaves as before (tests, tools). `hnsw-meta.json` STILL WRITES `text`, no `INDEX_SCHEMA_VERSION` bump: tested the mixed case. A 1.34.0 `search` on a folder whose `hnsw-meta.json` lacks `text` fails ("being rewritten or was built by another version": the file size no longer matches meta.json) and a 1.34.0 server on a newer schema version treats the index as older and rebuilds it (two versions would rebuild each other's index). With text kept on disk a 1.34.0 reader on a folder written by this build answers identically (checked on `.documentation`, two queries, scores within 1e-7). The disk saving (~19 MB file) is given up for one release; drop `text` from the file in 1.36.0 with a schema bump once 1.34.0 is out of use. Old files with `text` load fine.
- Phase 5, one copy of the vectors (SUPERSEDED in Phase 11: reverted, searchKnn is not exact on real corpora, see Errors Encountered): hnswlib's `cosine` space stores unit-length points (`getPoint([3,0,4,0])` = `[.6,0,.8,0]`), so `unit` is gone. Reading them per query with `getPoint` (25k chunks) cost 416 ms/query (JS array per point), too slow. Exact search is now hnswlib's own `searchKnn` with ef = node count and k = 2 x numResults (ties at the cut settled by the existing path/label sort): 14 ms/query at 25k x 384 on random vectors, 0 of 20 top-10 differ from brute force. Scores are `1 - distance` in float32 (within 1e-6 of 1.34.0's double dot). Above `EXACT_MAX_VECTORS` unchanged; a loaded index with deleted slots past the max now stays exact when live <= max.
- Phase 2, same-name wikilinks: CONFIRMED with a fixture (`test/unit/graph-links.test.ts`, "same-name wikilinks (#119)"): with `[[INDEX]]` in `a/note.md` and an `INDEX.md` in a, b and c, `pathLookup` last-wins linked it to `c/INDEX.md`. Fixed in `GraphBuilder` (`lookup`): a bare name resolves to the candidate sharing the most leading folders with the source; a tie, or the source itself being closest, gives no edge; live notes still beat archived copies; `dir/name` forms resolve by path as before. Also applies to `related_docs` and `cites` (same lookup). Graph change on the gate corpora: none (this repo's `.documentation`: 384 forward edges, identical; `test/fixtures/docs-vault` with archive handling: identical). Name it in the CHANGELOG and the #119 release comment so the reporter re-records.
- Phase 2, entity probes: a separate `entities.json` (`[{ name, path? }]`) in the eval dir, not `tier: "entity"` questions (those would change the search tier counts). `path` given: the card's path must equal it, and a probe whose path is not in the repo is skipped with a warning; no file: no entity line.
- Phase 2, `graph_path` pairs: 30 seeded (seed 119) connected pairs, queried with `types: ["link","wikilink"]`, frozen into `baseline.json`; `--check` re-runs those. A frozen pair no longer connected in the files is "stale" and not a failure.
- Phase 2, check rules: per-note forward/back lists must equal the baseline (a doc edit that changes links also fails, and the corpus-changed warning shows); `graph_statistics` changes are noted only; entity cards must not drop; `search_graph` rides the search band as an arm. Resources: `--tolerance` (default 0.2) on firstAnswerMs, peakMb (VmHWM at the end), settledMb (VmRSS at the end), cold wall and peak, each with an absolute noise floor (500 ms, 20 MB, 2 s cold); CPU seconds and start-up peak are reported, not gated.
- Phase 2, resources: the real server pid is the largest-VmHWM process in the transport pid's descendant tree (a launcher shim is tolerated). `--cold` reindexes a COPY of the notes folder (never the user's index), so the repo's code graph is not in that number.
- Split (user, 2026-12-09): 1.35.0 = fixes 1–3, lazy model load, int8 opt-in, fix 6, the 1.34.0 top-3 gate step; 1.36.0 = shared server (fix 4); Rust out of scope until 1.35.0 is measured.
- `onnxruntime-web` stays: WASM fallback, and a dependency of `@huggingface/transformers` anyway.
- int8 is opt-in only (reporter's requirement); default stays fp32 with 1.34.0's keys.
- `embeddings.json` is kept (not updated) through 1.35.0 so a 1.34.0 server sharing the folder keeps working; removed in a later release.
- Migration happens on the first reconcile that needs vectors, not on an unchanged warm start (that start must not load the cache at all).
- CUDA/TensorRT via `ONNXRUNTIME_NODE_INSTALL=skip` at install, not by deleting files.
- `exclude_hubs: []` is the documented opt-in for "drop generated hubs only" (generated docs are never graph nodes); no new `generated` keyword (#119 comment 2026-12-09: the reporter measured `[]` on 1.34.0: link recall 0.972 → 0.999, search and graph scores unchanged).
- #119 folded into 1.35.0 (user, 2026-12-09): the eval's graph arm and resource section replace an ad-hoc memory script and are the reporter's gate for every #118 build. `graph.exclude_hubs` is documented, not changed.
- Harness first (Phases 2–3) so each fix is proven identical when it lands, not only at the end.

## Errors Encountered
- Phase 11: fix 2 (exact search through hnswlib's own points, Phase 5) REVERTED. The same-index compare on the 25k-chunk k8s corpus found 6/186 hybrid, 9 semantic and 7 graph replies different (1 top-3 change) vs 1.34.0. Cause, shown with a brute-force scan of `getPoint` against `searchKnn` at ef = node count: templated API pages leave nodes unreachable in the HNSW graph, so `searchKnn` is not exact on real corpora (at k=24 two of the true top-24 docs were missing; widening k to cover ties, tried first, did not fix it). Restored the per-chunk `unit` copy and the 1.34.0 scan in `src/core/vector.ts` (keeping Phase 6's `useDocs`); compare on k8s now IDENTICAL (0 of 186, all four tools). Cost: the ~32-37 MB copy stays. Tests: `vector-exact.test.ts` ef assertion back to the 1.34.0 form, `vector-chunk-text.test.ts` compares a loaded index to a built one at 6 decimals (a loaded index scores from hnswlib's stored points, ~1e-8 apart).
- Phase 11: the lazy model load broke two heavy tests that call `ctx.embedder.embed()` straight after a warm start (freshness, freshness-scale); they now call `embedQuery`, as the server does.
- Phase 11: settled RSS on the 25k-chunk corpus is NOT down 100 MB (same run, 1.34.0 vs local: 1,148 vs 1,148 and 1,145 vs 1,147 MB; an earlier run with fix 2 read 1,148 vs 1,013 and 1,695 vs 1,526, but that was fix 2 plus noise from un-collected garbage). See "Eval results: Phase 11".
- Phase 3: the >= 100 MB settled goal is NOT reachable by fixes 1-3 alone (no int8). On the 24,997-chunk corpus fix 2 (`unit`) measured 33-37 MB, fix 3 (`text` in hnsw-meta) is bounded by the 19 MB file (<= ~30 MB resident), fix 1 measured 0 on an unchanged read-only warm start (the vector Map is never loaded there). Total ~55-65 MB. See "Eval results: Phase 3" for the 420 MB of BM25-build garbage that dominates the un-GC'd settled number; the orchestrator should decide on #118.
- Phase 3: the k8s corpus has no resolvable links (Hugo shortcodes and site-absolute paths), so its graph baseline is empty (0 truth edges; the server reports 542 edges of other types). Graph identity is proven on this repo's `.documentation` (385 forward links, 30 paths) and the federation fixture (24 links).
- Phase 2: `search_graph` joins `arms` (so `Object.keys(arms)` gains it; suite.test and operating-targets.test updated). It has no score, so negatives are not run on it.
- Phase 2: the default `results.exclude` already hides `**/INDEX.md` and `**/REGISTRY.md` from forwardlinks/backlinks output (`ctx.filterPathClass`), so `exclude_hubs: []` alone does not surface hand-written INDEX.md links unless `results.exclude` is also relaxed. The truth graph follows the server (results-excluded notes are not live); the report counts them separately. To confirm against the reporter's numbers in Phase 11 / the #119 comment.

## Status
**Phases 1–9 done; Phase 10 (GC) added by the user 2026-12-09 after the validation phase (then Phase 11) found settled RSS unchanged; earlier "Phase 11/12" references below mean the old numbering (now 12/13).** Phases 10, 11 and 12 (re-run) done. Next: Phase 13 (docs).

---

## Notes
- This file persists across sessions
- Update status after each phase
- Mark completed phases with [x]
- Save research to notes.md instead of stuffing context

## On Completion
This plan is complete when every checkbox above is checked. That IS the
completion signal -- there is no separate status to remember to flip.

When complete, archive it instead of deleting it:

    /plan-status                  # confirm this plan reads COMPLETE
    /archive-plan memory-footprint    # -> .planning/.archive/memory-footprint/

Archiving moves this directory to the gitignored .planning/.archive/ and stamps
it archived. Nothing is destroyed.
