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

## Eval results: Phase 3
Corpus (outside the repo, never written): `/tmp/claude-1000/corpus/k8s-website`, a `git clone --depth 20` of github.com/kubernetes/website at commit `81c1bdff7c7b8331d03409611e70fb252e3aceff` (2026-12-09), notes folder `content/en/docs` (1,729 notes, 23 MB), **24,997 chunks** (model all-MiniLM-L6-v2, 384 d). `.git` present. 1.34.0 = the plugin-cache build `~/.claude/plugins/cache/semantic-memory-marketplace/semantic-memory/1.34.0` (same as the published 1.34.0 package; `scripts/compare-release.sh --prev <version>` packs it from npm for the gate). `base134/` is its pre-indexed copy (1.34.0 `--reindex`: 13 min 52 s wall, 2,875 MB max RSS).

Harness: `scripts/compare-release.mjs` (diff engine: for each question of the sets, the whole reply of search_hybrid / search_semantic / search_text / search_graph, limit 8, numbers within 1e-6, plus forwardlinks/backlinks of every note, 30 graph_path pairs, graph_statistics; `--wait-source` for federation, `--warm` builds an index) and `scripts/compare-release.sh` (arms: `same` = prev builds the index once, `cp -a`, each serves a copy; `fresh` = each builds its own; `--federation`; `--fixtures`; `--base` reuses a built copy). Exit 1 on any difference. Sensitivity check: one doc edited in one copy -> 5 search diffs, back-link diffs, stats diff reported ("DIFFERENT").
Sets: the 8 held-out sets of `gate-release.sh` (186 distinct questions) and, for federation, `golden-federation(-heldout).jsonl` (41 questions, docs-vault primary + vault source).

| arm | corpus | result |
|---|---|---|
| same-index, 1.34.0 vs local (version still 1.34.0) | k8s, 24,997 chunks | IDENTICAL: 0 of 186 replies differ in all four tools, 0 top-3 changes |
| same-index | this repo `.documentation` clone @1cd132a (2,074 chunks), fixtures | IDENTICAL; 385 forward links, 30 graph_path pairs |
| same-index federation | docs-vault + vault, 41 questions | IDENTICAL; 24 forward links |
| fresh-build (each version indexes itself) | this repo, 2,074 chunks | IDENTICAL, scores included |
| fresh-build | k8s, 24,997 chunks | IDENTICAL, scores included (both builds took 20 min together) |

So exact search below 100k vectors is deterministic across separate builds on both corpora (open question 2): the gate's fresh-build arm needs no slack for this; the existing mcp-vs-cli band in `gate-release.sh` stays as is. `gate-release.sh` gains the same-index step (clone of the repo, `--fixtures --federation --arm same`), failing on ANY changed top-3 path of search_hybrid/search_semantic, no band; not run end to end here (25 min), its pieces were run separately. Note: the harness proves the local build equals 1.34.0 only because local is currently 1.34.0 code plus the Phase 2 graph fix (no graph change on these corpora).

1.34.0 baseline, `eval --via mcp --settle --baseline --cold` (smoke set: 17 questions made from page titles, `/tmp/claude-1000/corpus/evaldir/k8s-smoke.jsonl`; search numbers on it are not a quality measure): first answer 5,695 ms (2.8 s with a quiet machine in the RSS runs), start-up peak 1,044 MB, peak 1,044 MB, settled (end of run) 865 MB, CPU 41 s, load average 0.4 to 1.0; cold reindex of a copy: 469 s wall, peak 2,352 MB, CPU 3,318 s. Hybrid @1/@3/@8 = 15/16/16 of 17, semantic 13/15/15, text 0, search_graph 13/15/15. Graph: truth 0 edges (see Errors), server reports 1,729 nodes, 542 edges (other types), 1,670 orphans; forwardlinks/backlinks p95 0.2 ms. `baseline.json` is in `/tmp/claude-1000/corpus/evaldir/` (not in the repo).

### RSS breakdown, 1.34.0 server on the 24,997-chunk corpus (`--read-only`, unchanged warm start; probe scripts in `/tmp/claude-1000/corpus/tools/`)
- Time series (RSS MB): 135 at 0.5 s (node), 570-610 at 1-2 s (model + ORT ~175, docs cache and meta parsed), 640-720 at 3-4 s, **jump to 1,032-1,050 at ~5 s and it stays there**; `heapUsed` goes 250 -> 668 MB in that jump and falls to 229-233 MB at the first GC (a forced `gc()` at 11 s takes RSS 1,032 -> 848). So the un-GC'd settled RSS is 1,032 MB and the GC'd one 848 MB; V8 does not collect the 420 MB itself.
- The 420 MB is allocation garbage, most likely the BM25 build over all chunks at load (inferred from a cpu profile, not isolated by removing it: `Bm25 addDoc` tokenizer regex `COMPOUND`, `VectorIndex.load` getPoint loop 431 ms self, `gitLastChanged` 320 ms; no large `JSON.parse` at that moment: only `loadDocsCache` 34.7 MB and `hnsw-meta.json` 18.9 MB at 0.8-1.0 s). Not removed by fixes 1-3 (experiment E2 below).
- After GC (848 MB): V8 heap 227 MB (docs cache chunk text, hnsw-meta text, BM25 tf maps, docs), arrayBuffers 37 MB (the `unit` copy: ONE copy, the `embeddings.json` Map is not resident on an unchanged warm start), the rest ~570 MB native/anon: model + ORT 174 MB (measured alone: RSS 89 -> 263 MB after `Embedder.init()`, unchanged by embeds), hnswlib index ~42 MB, malloc arenas, `libonnxruntime` 21 MB mapped.
- Experiments on a throwaway copy of the 1.34.0 dist in `/tmp/claude-1000/corpus/exp/`: E1 (skip `getVectors()` when nothing parsed): no change (settled 1,064 vs 1,050 un-GC'd, 847 vs 848 GC'd): fix 1 saves nothing on this path, only on a start with changed files (there the Map adds ~38 MB buffers plus a ~140 MB string/parse transient, seen in a run on a copy that reconciled). E2 (no `unit`, `keepUnit=false`): arrayBuffers 36.8 -> 0.2 MB, GC'd settled 848 -> 816 MB (-32), the 420 MB garbage jump unchanged (peak 1,003).
- Verdict on open question 7: fixes 1-3 give ~55-65 MB of retained settled RSS (32-37 fix 2 + <= 30 fix 3 + ~0 fix 1), under the 100 MB goal; lazy model load saves ~175 MB only until the first query (a server measured after a query has it). Reaching >= 100 MB without int8 needs the BM25-build garbage dealt with (build per document in a way that does not allocate 420 MB, or yield and release before serving; it is also what makes the start-up peak ~equal to the settled number) or int8 (~65 MB of the 87 MB model file). Flag on #118.
- Reporter's numbers (13,687 chunks): settled 570-620 MB, start-up peak 1.05-1.15 GB; ours scale (25k chunks: 1,032 un-GC'd).

## Eval results: Phase 4
- `embeddings.bin` (src/core/embedder.ts): u32 header length, JSON header `{keys, dims}`, padding to 4 bytes, one float32 body; temp + rename. Load = one `readFile`, one `Float32Array` over the buffer (copied only if the pooled buffer offset is unaligned), `subarray` per key. A truncated file throws in `loadEmbeddings`; `getVectors` (context.ts) catches it and re-embeds (logged on stderr).
- Migration: no `.bin` but `embeddings.json` -> JSON read once, `vectorsDirty` set (not for `locked` sources), the next save writes the `.bin`. `embeddings.json` is left untouched and no longer updated (remove in 1.36.0 or later). Only `locked` sources are read-only for vectors: `--read-only`/federation sources with `readOnly` still reconcile and save like any server (the flag only affects telemetry and citations), so they migrate too; frozen (`locked`) folders never load vectors and write nothing.
- Warm start: an unchanged tree returns from `sync` before `getVectors()`, so the cache is not loaded (test: embeddings-migration.test.ts spies `loadEmbeddings`). After a save the map is dropped (`vectorsLoaded=false`) and reloaded on the next change.
- Tests that read/rewrote `embeddings.json` now use test/helpers/embeddings.ts (`readEmbeddings`, `writeLegacyEmbeddings` which also removes the `.bin`, i.e. simulates a 1.34.0 folder). scripts/retrieval-eval/stale-audit.mjs reads the `.bin` through `loadEmbeddings`.
- compare-release.sh --prev 1.34.0 --corpus . --notes .documentation --fixtures --federation --arm same (1.34.0 built the JSON index, local served a copy): same-index 186 questions x 4 tools, 338 notes, 385 forward links, 30 graph_path pairs: 0 differences, top3-changed 0, IDENTICAL. Federation 41 questions: IDENTICAL. (Not run on the 25k-chunk k8s corpus; the unchanged-start path loads no vectors so it cannot differ there; the changed-file path is covered by the migration test, not the compare.)
- Memory: not re-measured here. Expected, from Phase 3: ~0 on an unchanged warm start; with changed files the JSON string/parse transient (~140 MB) is gone and the vectors are not kept after the save.
- lint, build, `npm test` green (162 files, 1257 tests).

## Eval results: Phase 5
- compare-release.sh --prev 1.34.0 --corpus . --notes .documentation --fixtures --federation (same-index arm): 186 questions x 4 tools, 385 forward links, 30 graph_path pairs: IDENTICAL, top3-changed 0; federation 41 questions IDENTICAL.
- `getPoint` scan of 25k x 384: 416 ms/query (rejected). `searchKnn` ef=25k: 14 ms/query, exact on 20 random queries.
- Memory (the ~32-37 MB `unit` copy removed) not re-measured this phase; the k8s corpus (25k chunks) exact-query p95 not re-measured either (Phase 11).

## Eval results: Phase 6
- compare-release.sh --prev 1.34.0 --corpus . --notes .documentation --fixtures --federation (same-index): 186 questions x 4 tools, 385 forward links: IDENTICAL, top3-changed 0 (snippets, matchedChunk, matched included); federation 41 questions IDENTICAL.
- Mixed version: 1.34.0 `search` on a folder this build reindexed: same top hits, scores within 1e-7. With `text` removed from hnsw-meta.json it fails (see Decisions Made).
- Memory saving (the in-memory `text` strings, up to ~19 MB of hnsw-meta.json, shared with the docs cache strings only when identical objects; the JSON-parsed copies are separate) not re-measured this phase; Phase 11.

## Eval results: Phase 8
Fresh `npm install --omit=dev` of the package dependencies (linux x64, scratch dir): 939 MB. With `ONNXRUNTIME_NODE_INSTALL=skip` 679 MB (-260, CUDA/TensorRT). Prune of darwin/arm64 86, linux/arm64 25, win32/arm64 70, win32/x64 64 = 245 MB more. Through the real `bin/plugin-server.js` flow on an `npm pack` extract: 436 MB, saving 503 MB (just over the 500 MB bar; no `@huggingface/transformers` trimming needed). Native onnxruntime-node loads, reindex and `search` work on the trimmed install. `onnxruntime-web` (146 MB) kept.
Decisions: prune lives in `bin/prune-ort.js` (shipped with `bin`, run by the install shell and by build-offline-tarball.sh on the staged copy); a platform with no shipped dir is left untouched. Prune failure is logged only. `semantic-memory models [--model X] [--delete]` lists/removes cached models other than the configured one (dry run default; `<owner>/<name>` tokenizer dir goes with its model); it cannot know a model set only in vault.schema.yml, so `--model` names it. `sweepTmp` runs in `Embedder.load()`.

## Eval results: Phase 11
Machine shared and loaded (load average 5-35 during the runs); first-answer times are not benchmarks.

**Validation.** `npm run lint`, `npm run build`, `npm run test:full` (fast 165 files / 1265 tests; heavy 16 files / 202 passed, 1 skipped; eval 31 files / 300 passed, 6 expected fail) and `BAND=1 bash scripts/gate-release.sh 1.34.0` (no --cache) all pass, run twice: once on the Phase 10 code (heavy failed 2 tests, fixed: they called `embedder.embed` after a lazy warm start) and again after the fix 2 revert below. Gate (second run): hybrid @1 / multi @1 / multi @3 / @8, cov@3, dominance, negatives flagged, false flags identical to 1.34.0 on cli and mcp, with and without export; mcp vs cli 0 of 186 differ; titled #1 139/139; same-index top-3 changes 0 of 186; federation 0 of 41.

**Fix 2 reverted (finding).** Same-index compare on the k8s corpus (24,997 chunks) with the Phase 5 code: search_hybrid 6 of 186 replies differ (1 in top 3), search_semantic 9 (0 in top 3), search_graph 7 (2 in top 3). Brute force over `getPoint` vs `searchKnn` (ef = node count) on one of the queries: the top-24 docs differ by two (labels 15400, 15476 never returned): the HNSW graph does not reach every node on templated pages. Many identical-score chunks (0.3556505 x dozens) also made a 2k window arbitrary; re-scoring in double and widening the window fixed the ties but not the unreachable nodes. Restored the `unit` copy and the 1.34.0 scan: same-index compare on k8s IDENTICAL (0 of 186, 4 tools, 0 top-3 changes). This repo's `.documentation` (186 questions, 385 links, 30 graph_path, fresh-build arm too) and federation (41 questions): IDENTICAL.

**Resources, k8s corpus (24,997 chunks, git checkout), `eval --via mcp --settle --baseline [--cold]`, driver = local build, server = 1.34.0 or local, pre-indexed copy of the same 1.34.0 index each, same machine, runs interleaved:**
| run | build | first answer | start-up peak | peak | settled |
|---|---|---|---|---|---|
| fix 2 in (Phase 10 code), cold run | 1.34.0 | 10,459 ms | 1,587 MB | 1,695 MB | 1,695 MB |
| | local | 9,124 ms | 1,494 MB | 1,526 MB | 1,526 MB |
| fix 2 in, repeat | 1.34.0 / local | 6,264 / 4,644 ms | 1,156 / 1,102 | 1,156 / 1,102 | 1,148 / 1,013 |
| final code (fix 2 out), cold run | local | 5,314 ms | 1,168 MB | 1,168 MB | 1,147 MB |
| final code, repeat x2 | 1.34.0 / local | 6,031 / 4,805, 6,110 / 5,005 ms | 1,156 / 1,168, 1,155 / 1,167 | same | 1,148 / 1,149, 1,145 / 1,147 |
Cold reindex of a copy of the notes, same run for the first pair: 1.34.0 496 s, peak 2,415 MB; local (fix 2 in) 561 s, 1,885 MB; local (final) 428 s, 1,940 MB. So the cold peak is down about 475 MB (20%), and the reporter's 2.16 GB baseline does not rise. Search counts on the smoke set equal in both builds (hybrid @1/@3 0.88/0.94).
- Peak within 20% of settled: yes in every run (peak = settled to 2%). Start-up peak is equal to settled (not +20%): the BM25-build garbage dominates (Phase 3).
- Settled down >= 100 MB: NOT met. Final code: 1,148 vs 1,148 and 1,145 vs 1,147 MB. The ~30 MB expected from fix 3 and the vector-cache fix are hidden inside the un-collected garbage (V8 does not collect it before the end of the run; Phase 3: forced GC drops 1,032 to 848 MB). The earlier "down 135-169 MB" readings had fix 2 in and one reading each; they are not reproduced by the final code. The remaining routes are int8 (opt-in) and removing the BM25-build garbage, which this plan does not do.

**Graph / no-regression through MCP vs 1.34.0** (compare-release.sh, `--arm both` on this repo's `.documentation` + fixtures + federation; same-index on k8s): top-k paths and order, scores within 1e-6, snippets, matchedChunk, entity cards, `related`, forwardlinks/backlinks of every note, 30 graph_path pairs, graph_statistics: all IDENTICAL (see above). Lazy-load first query and binary-vs-JSON vectors are covered by `test/integration/lazy-model-int8.test.ts`, `embeddings-file.test.ts`, `embeddings-migration.test.ts` (all green) and by the compare (1.34.0 built the JSON index, local served it).

**Migration end to end** (copy of the repo with a 1.34.0-built index, scratch /tmp): an unchanged warm start by the local build wrote no `embeddings.bin` (vectors never loaded). After one doc edit the local build wrote `embeddings.bin` (2.8 MB), left `embeddings.json` byte-identical (md5 unchanged), no `index.lock` left, exit 0, no full re-embed. 1.34.0 then served the folder (exit 0), edited again under 1.34.0 (exit 0; it updated the JSON, the `.bin` is now one change stale) and again under local (exit 0); the 43-question compare on the resulting folder, 1.34.0 vs local: IDENTICAL. Locked/read-only sources: `embeddings-migration.test.ts` and `embeddings-file.test.ts`; real federation compare (docs-vault + vault) IDENTICAL.
**Failure paths:** truncated `embeddings.bin` (1,000 bytes) + a doc edit: local warm start exit 0, cache rebuilt (only the changed chunk re-embedded; the other cached vectors are gone from the `.bin` until a rebuild, harmless), no crash. Missing-text hnsw-meta and prune-with-no-platform-dir: `vector-chunk-text.test.ts`, `prune-ort-model-cache.test.ts`.
**Fresh-install smoke** (final `npm pack`, plugin data dir from scratch, `bin/plugin-server.js`): install status 0, `node_modules` 436 MB (full 939 MB), log "pruned 4 onnxruntime-node platform dirs", only `linux/x64` left, CLI 1.35.0, native runtime loads, `search` returns the expected hit.

## Eval results: Phase 12
Documentation only; nothing measured. Docs touched: indices-and-storage (new section "Vector file migration and memory"), configuration-reference (`embedding.int8`, `exclude_hubs: []`, `embeddings.bin`), cli-reference (`--int8`, `models`, `eval --cold/--tolerance`), retrieval-eval-guide (graph arm, resources, entity probes, compare-release), release-process (same-index gate step), troubleshooting (v1.35 section), README (status row, settings), docs/measure-and-tune.md (section 7), operational-runbook, help topics (`eval`, `embedder`), 5 KB facts. AGENTS.md regenerated from branch code (tool inventory unchanged; only the timestamp moved). Legacy docs (`.documentation/legacy/*`) still say `embeddings.json`; left as historical.

## Eval results: Phase 10
Machine heavily loaded during the final runs (load average 22-35 at the start of each run, 2-3 in an earlier pair); first-answer times are not benchmarks. `eval --via mcp --settle --baseline`, k8s corpus (24,997 chunks), 17-question smoke set, pre-indexed copy per build, runs interleaved, one at a time.

Finding: the load garbage is NOT the BM25 build. A heap-over-time probe shows the BM25 reset at ~2 s (heap 337 -> 250 MB after a GC) and the 330-400 MB jump later, at 3.4-4.2 s, in the async `applyCode` step (code graph: `loadCodeData`, `fallbackCode`, `gitFiles`, `patchStale`, grounding), which runs after `reconcileNow` resolves. So the GC hook waits on `ctx.codeReady()` (new, `lastCodeLoad`, now also set on the warm load); a first version that collected right after the reconcile ran at 2 s, before the garbage, and changed nothing (settled 1,152 / 1,172 MB). The BM25 allocation change was not attempted (not the source; scores stay untouched). Code-graph garbage at the source: not small (git/export parsing), left for 1.36.0.

| run | build | first answer | start-up peak | peak | settled | load start |
|---|---|---|---|---|---|---|
| a | 1.34.0 | 6,020 ms | 1,033 | 1,117 | 1,117 | 35.6 |
| a | local | 5,064 ms | 1,165 | 1,165 | 874 | 30.9 |
| b | 1.34.0 | 5,767 ms | 1,035 | 1,035 | 859 | 26.9 |
| b | local | 5,210 ms | 1,159 | 1,159 | 870 | 25.5 |
(MB). Earlier pair at load 2-3, GC hook too early: 1.34.0 1,116 / 872 settled, local 1,152 / 1,172.
- Settled down >= 100 MB: met in run a (1,117 -> 874), not in run b (859 vs 870): 1.34.0's V8 collects the garbage on its own in some runs (bimodal, both seen in Phases 3 and 11), the local build always does. Honest claim: settled RSS is now ~870 MB every run, up to ~240 MB under the un-collected 1.34.0 case.
- Start-up peak within 20% of settled: NOT met (1,165 vs 874 = +33%); the GC cannot lower a peak. The peak is 1.34.0's +12% (1,033 -> 1,160) in the local build, in both repeats (not explained; same load code, noise from load average 22-35 not excluded).
- Compare vs 1.34.0 (same-index, `scripts/compare-release.sh`): k8s (186 questions, 4 tools, graph) IDENTICAL, 0 top-3; this repo `.documentation` + fixtures IDENTICAL (385 links, 30 paths); federation (41) IDENTICAL.
- `npm run lint`, `npm run build`, `npm test` (166 files, 1266 tests) pass.

## Eval results: Phase 12 (re-run)
After Phase 10 (GC). Load average 5-8 during the runs. One heavy job at a time.
- `npm run lint`, `npm run build`, `npm run test:full`: fast 166 files / 1266 tests; heavy 16 files / 202 passed, 1 skipped; eval 31 files / 300 passed, 6 expected fail. No flakes.
- `BAND=1 bash scripts/gate-release.sh 1.34.0` (no --cache): PASS. Hybrid @1 91 / 93 (export), multi @1 20, multi @3 28, @8 31 / 32, cov@3 0.811 / 0.823, dominance 36 / 30, negatives flagged 42, false flags 7: all equal to 1.34.0 on cli and mcp; mcp vs cli 0 of 186 differ; titled #1 139/139; same-index top-3 changes 0 of 186; federation 0 of 41.
- compare-release.sh vs 1.34.0: k8s (24,997 chunks, same-index, 186 questions, 4 tools) IDENTICAL; this repo's `.documentation` + fixtures (389 links, 30 graph_path), same-index and fresh-build, IDENTICAL; federation (41) IDENTICAL. 0 top-3 changes, 0 graph differences.
- #118 resources, k8s corpus, `eval --via mcp --settle --baseline`, pre-indexed copy of the same 1.34.0 index per build, same run, interleaved:
| run | build | first answer | start-up peak | peak | settled | cold reindex wall / peak |
|---|---|---|---|---|---|---|
| cold | 1.34.0 | 8,532 ms | 1,587 | 1,599 | 1,599 | 463 s / 2,418 MB |
| cold | local | 9,720 ms | 1,518 | 1,518 | 1,148 | 395 s / 1,964 MB |
| repeat | 1.34.0 | 8,737 ms | 1,587 | 1,602 | 1,602 | - |
| repeat | local | 9,897 ms | 1,513 | 1,513 | 1,142 | - |
  - Settled down >= 100 MB: MET in both runs (-451 and -460 MB), because 1.34.0 did not collect its load garbage in either run here (it sometimes does: 859 MB in Phase 10 run b). The local build settles at ~1,145 MB after GC every time.
  - Peak within 20% of settled: NOT met (1,513-1,518 vs 1,142-1,148 = +32%); the one-shot GC cannot lower the start-up peak. The peak is 5% below 1.34.0's in this run (1.34.0 index not yet reconciled here, so absolute MB are higher than Phase 10's 1,033/870 runs: a different 1.34.0 index state, not comparable across tables).
  - Cold reindex peak 1,964 vs 2,418 MB (-19%), under the reporter's 2.16 GB baseline; wall 395 s vs 463 s.
  - Search first answer is ~1 s slower for local (9.7 vs 8.5 s) under the GC wait; not a benchmark (shared machine).

## Eval results: Phase 13
Docs only. CHANGELOG, indices-and-storage.md, troubleshooting.md updated to the Phase 12 numbers (settled ~1,145 vs 1,600 MB, -450; peak +32ot met); KB fact load-garbage-stays-resident-until-a-one-shot-gc added. hewtd maintain --quick: same 11 older errors.

## Review fix after Phase 13 (2026-12-09)
- The GC now also waits for the code graph started by a warm reconcile (code stamp moved) and by a warm forced rebuild (`fullIndex` finally waits on `lastCodeLoad`); before, it could run ahead of that garbage. Doc comment: the garbage is mostly the code-graph load, not BM25.
- `npm test` 166/1266 pass; `npm run test:full` (sequential) passes. A `vitest related` run that started every heavy and eval file at once had one failed file; the sequential run did not, so this is treated as a load artifact.
