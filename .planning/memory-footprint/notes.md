# Notes: memory-footprint (#118)

## Issue
#118 (TheGlitchKing, 2026-12-09): the docs server settles at ~570–620 MB and peaks at 1.05–1.15 GB (1,654 files, 13,687 chunks).
Three follow-up comments: shared-server design constraints (→ 1.36.0), no-regressions table per fix, and a 1.34.0 baseline
(212 answerable + 47 negatives in 7 private sets; all @1/@3/@8 = 109/144/159; cold reindex peak 2,156 MB). The reporter
re-runs `eval --via mcp --settle --check` (band 1) on every release. Verification comment posted 2026-12-09.

## Code checks (1.34.0, main 494f6ea)
- `src/core/embedder.ts:447` `saveEmbeddings`: `{ key, data: Array.from(vec) }` JSON; `loadEmbeddings` reads the whole file as a string, parses it, copies into a `Map<string, Float32Array>`.
- `src/mcp/context.ts:243` `getVectors()` loads that Map lazily, but the reconcile at `:426` calls it unconditionally after the parse step, and the first reconcile after a warm load always runs (`stale = true`), so every start parses `embeddings.json`. The Map (`vectors`, `:221`) is never released.
- `src/core/vector.ts:248` `load`: `readIndexSync` (copy 2) and, below `EXACT_MAX_VECTORS` = 100,000, `this.unit` = `unitOf(getPoint(label))` per chunk (copy 3).
- `hnsw-meta.json` `ChunkMeta.text` (`vector.ts:15`) duplicates `docs.cache.json` chunks; search uses it for `snippet`, `matchedChunk` and `matched` (`vector.ts:163–171`).
- `tryLoadCachedIndex` (`context.ts:366`) calls `embedder.init()` before serving: model and ORT load at start.
- `DEFAULT_QUANTIZED = false` (`embedder.ts:27`) but the CLI `--no-quantized` (`src/cli/index.ts:654`) makes commander default `quantized: true`. For MiniLM, `ONNX_QUANTIZED_MODEL_PATHS` points at `onnx/model_quantized.onnx`, a 404 on Hugging Face, so a fresh install falls back to fp32; with `model.onnx` cached the quantized attempt is skipped (`:163`).
  - HF HEAD 2026-12-09: `onnx/model_qint8_avx512.onnx` 200, `onnx/model_quint8_avx2.onnx` 200, `onnx/model_O4.onnx` 200, `Xenova/all-MiniLM-L6-v2` `onnx/model_quantized.onnx` 200.
- `onnxruntime-web` is the fallback runtime (`embed-worker.ts:51`, `embedder.ts:61`) and a dependency of `@huggingface/transformers` (which pins `onnxruntime-node` 1.30.0 and `onnxruntime-web` 1.31.0-dev).
- Plugin data dir here: `onnxruntime-node` 548 MB = `bin/napi-v6/{darwin 86M, linux 329M, win32 134M}`; linux/x64 holds `libonnxruntime_providers_cuda.so` 260 MB and tensorrt 1.1 MB; linux/arm64 ~25 MB.
- Model cache `sentence-transformers--all-MiniLM-L6-v2` = 446 MB: `model.onnx` 87 MB plus seven `model.onnx.<pid>.<ts>.tmp` (2026-11-18 ×2, 12-04 ×2, 12-07 ×2, 12-08 ×1; pairs of adjacent pids = two servers racing). `downloadFile` (`embedder.ts:74`) unlinks its temp on error but not when the process is killed.
- Release gate (`scripts/gate-release.sh`) already compares the local mcp vs cli `probes` (top3/related/entity) with a band; eval JSON carries `probes[q].top3` per question (`src/core/retrieval-eval/suite.ts:127`), no scores.
- Eval already supports `--via mcp --server <cli>` (`src/cli/retrieval-eval.ts:26`).

## Out of scope
- Fix 4 (shared server) → 1.36.0, its own plan, after 1.35.0 ships.
- Rust (napi-rs stage 1, full server stage 2): revisit with measurements after 1.35.0.
- npx/npm-installed consumers: their `node_modules` belongs to npm; the prune runs only in the plugin data dir and the offline tarball.

## #119 folded in (user, 2026-12-09)
#119 (TheGlitchKing, 2026-12-09 18:53): eval graph arm + resource section in `--baseline`/`--check`; no-`.git` warning;
project-supplied entity probes; question on INDEX.md. Their 1.34.0 graph baseline (git checkout, 1,253 live notes,
1,521 truth links): forward/back links P/R 1.000/0.972 (41 of 42 misses = hand-written INDEX.md, 1 false truth edge),
graph_path 29/30, graph_statistics 1,548 nodes / 9,760 edges / 369 orphans, search_graph 93/134/149, entity cards 8/8.
- Code: entity probes hard-coded `IDENTIFIERS` (`src/core/retrieval-eval/suite.ts:65`); `Baseline` (`suite.ts:189`) holds search arms only; no-git → `loadCodeData` null (`src/core/code-graph.ts:329`).
- INDEX.md: dropped from the graph by name via `graph.exclude_hubs` (`src/core/graph.ts:14`, default schema `src/core/schema-default.ts:139`), meant for generated hubs; hand-written ones lose their edges. Configurable; documented only as a schema comment.
- #118 baseline corrected (2026-12-09 18:49) to a git checkout: hybrid 111/142/160, p95 113 ms, first answer 8.8 s, peak RSS (whole eval tree) 1,162 MB.
- #119 comment (2026-12-09 19:04): reporter set `graph: { exclude_hubs: [] }`: link recall 0.972 → 0.999 (1,519/1,521), precision 1.000, graph_path/search_graph/search_hybrid/related_at1/entity cards unchanged, nodes 1,548 → 1,559. Asks: (1) document `exclude_hubs`; (2) opt-in to drop only generated hubs (or document `[]`); (3) graph arm reports edges removed by `exclude_hubs`. Remaining misses: 1 false truth edge (their parser), 1 link between two hand-written `INDEX.md` in different folders: likely `pathLookup` basename last-wins (`graph.ts:66–72`), a wikilink `[[INDEX]]` resolves to the wrong `INDEX.md` or to itself (dropped).


## Eval results: Phase 2
No ranking change (search arms untouched; `search_graph` is a new arm). Measurements are on fixtures, not the gate corpora; 1.34.0 baselines on the git corpus are Phase 3.
- docs-vault fixture (34 notes, 19 link edges, 40 questions), in-process and `--via mcp`: forwardlinks/backlinks precision 1.000 recall 1.000; graph_path 30/30 found, real, shortest; graph_statistics 34 nodes, 220 edges (all types), 2 orphans; truth 34 nodes, 19 link edges; search_graph @1/@3/@8 = 26/35/35 of 35.
- Through `--via mcp --server` = 1.34.0's plugin-cache CLI (`~/.claude/plugins/cache/semantic-memory-marketplace/semantic-memory/1.34.0/dist/cli/index.js`), baseline recorded by the local build: `--check` exit 0, graph lists unchanged, 30 frozen pairs unchanged, resources 1393 ms -> 1420 ms first answer, peak 313 -> 309 MB (load average 9.8 to 12: the machine was busy, numbers are not a benchmark). Resources through MCP on the fixture: first answer ~1.4 s, start-up peak 306 MB, settled 313 MB, cpu 13 s; `--cold` (copy of the notes) 3 s wall, 453 MB peak.
- Same-name fix: no edge changes on this repo's `.documentation` (384 forward edges) or docs-vault (with archive handling); the pre-fix repro is in the unit test.
- Acceptance (`test/integration/eval-graph-check.test.ts`, code-graph-vault with a git repo): baseline, unchanged `--check` exit 0, planted link exit 1 ("graph forwardlinks: FAIL"), removed entity card exit 1 ("entity cards: FAIL, lost ..."); no-`.git` warning shown on docs-vault.
- `npm run lint && npm run build && npm test`: 160 files, 1251 tests pass. Eval files run by name: suite.test, operating-targets.test, docs-eval, multi-hub-fixture pass.
