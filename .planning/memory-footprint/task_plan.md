# Task Plan: memory-footprint (#118, part 1 of 2) → 1.35.0

## Goal
Cut the docs server's start-up peak to within 20% of its settled RSS and settled RSS by >= 100 MB on a >= 10k-chunk corpus,
and the plugin dependency folder by >= 500 MB, with search results identical to 1.34.0 (same top-k paths and order through
MCP, scores within 1e-6), unless a change is opt-in. The shared server (fix 4) is 1.36.0, a separate plan; Rust is out of scope.

## Phases
- [x] Phase 1: Plan and research (code checks in notes.md; verification comment posted on #118)
  - [x] commit the staged `.planning/plugin-mcp-server` archive deletion with this plan
- [ ] Phase 2: No-regression harness and baselines first, so every later phase is checked against 1.34.0
  - [ ] a compare script (`scripts/compare-release.sh` or a `--probes-out` on eval, whichever is smaller): runs the held-out sets plus the two-source federation set through `eval --via mcp` on 1.34.0 (`--server`) and on the local build, same corpus, and diffs per question the top-k paths, order and scores (1e-6), plus `search_text` and `search_hybrid` snippets and `matchedChunk`
  - [ ] two arms, telemetry and usage boost off in both (`SEMANTIC_MEMORY_NO_TELEMETRY=1`): (a) **same-index**: 1.34.0 builds the index once, the folder is copied, and 1.34.0 and the local build each serve a copy (isolates fixes 1–3 from embedding/HNSW build noise and exercises migration); (b) **fresh-build**: each version builds its own index
  - [ ] `scripts/gate-release.sh`: new step, fails on ANY changed top-3 path between the previous release and local in the same-index arm (no band). The fresh-build arm keeps the existing band; if it differs, find out why (exact search below 100k vectors should be deterministic) before adding slack
  - [ ] a memory script: start a docs server on a corpus with >= 10k chunks, sample VmRSS/VmHWM from `/proc/<pid>/status` after the first `search_hybrid` and after ~60 s idle; record 1.34.0 (cold and warm start) in notes.md. Corpus: a frozen snapshot outside the repo (note its path and hash); a public docs tree is fine
  - [ ] RSS breakdown on 1.34.0 (heap snapshot or `process.memoryUsage()` split: heap, external/arrayBuffers, model): is the >= 100 MB settled goal reachable WITHOUT int8 (issue's own estimates for fixes 1–3 are ~40 + 10–30 MB; lazy load does not help a server measured after a query)? If not, post that on #118 now, with the numbers, not in Phase 10
  - [ ] `npm test` green, commit
- [ ] Phase 3: Binary float32 vectors (fix 1)
  - [ ] `saveEmbeddings`/`loadEmbeddings` (`src/core/embedder.ts`): ONE file written by temp + rename (header with keys and dims, then one float32 body); load = one `readFile`, one `Float32Array` over the buffer, `subarray` per key. No second file that can drift
  - [ ] migration: no binary file but `embeddings.json` present → load the JSON once and write the binary. **Keep `embeddings.json` for this release** (a 1.34.0 session can share the folder after a plugin update; deleting it would make that server re-embed everything); the JSON is no longer updated, and is removed in 1.36.0 or later
  - [ ] who migrates: only a writable, unlocked server, through the existing serialised save path under `index.lock`; `options.locked` sources and `--read-only` servers read the JSON in place and write nothing (federation checksums a frozen folder)
  - [ ] when: migration runs on the first reconcile that needs vectors (a changed or new chunk), NOT on an unchanged warm start; an unchanged warm start must not load the vector cache at all (`src/mcp/context.ts` ~426: skip `getVectors()` when nothing was parsed). Acceptance "an older `embeddings.json` still loads" = it is read when needed, never re-embedded
  - [ ] the vector cache is not kept resident after a reconcile that loaded it (reload on the next change)
  - [ ] unit: bit-identical round trip vs the JSON path; migration from a 1.34.0 `embeddings.json`; crash between temp and rename; empty map; `rekeyPositional` (v1.7/1.8 keys) still works
  - [ ] compare script: identical vs 1.34.0; `npm test` green, commit
- [ ] Phase 4: One copy of the vectors (fix 2)
  - [ ] `VectorIndex` (`src/core/vector.ts`): drop the `unit` array of per-chunk `Float32Array`s. First check whether hnswlib's `cosine` space already stores normalised points (`getPoint`); if so exact search reads them, else keep ONE contiguous normalised `Float32Array`
  - [ ] scores must match 1.34.0 within 1e-6 and top-k order exactly: if normalising at index time moves a tie, keep normalising at query time
  - [ ] unit: exact search identical before/after on a fixture; above `EXACT_MAX_VECTORS` unchanged
  - [ ] compare script: identical; `npm test` green, commit
- [ ] Phase 5: Chunk text in one place (fix 3)
  - [ ] `hnsw-meta.json` stops storing `text`; `VectorIndex` takes chunk text from the documents (`docChunks`, `src/core/vector.ts:22`) on load. Old `hnsw-meta.json` with `text` still loads
  - [ ] mixed versions: a 1.34.0 server reading a 1.35.0-written folder must not crash (`m.text` reads in `vector.ts` ~163) or re-embed. First check what 1.34.0 does with a missing `text` and with a newer `INDEX_SCHEMA_VERSION` (if it rebuilds on a newer version, two versions sharing a folder rebuild each other's index: then don't bump, or keep writing `text` for a release). Decide and record it in Decisions
  - [ ] unit: `search_hybrid`/`search_text` snippets, `matchedChunk` and `matched` field text unchanged; meta chunks (`kind: "meta"`) included
  - [ ] compare script: identical (snippets included); `npm test` green, commit
- [ ] Phase 6: Lazy model load and int8 opt-in (fix 5)
  - [ ] warm load (`tryLoadCachedIndex`, `src/mcp/context.ts:366`) no longer calls `embedder.init()`; the first embed (query or reconcile with new chunks) does. Check what `vectorKey` needs (`getModel`, `getPooling`: pooling comes from the fetched configs) before init and keep keys identical
  - [ ] int8 MiniLM opt-in: a real file exists (`onnx/model_quint8_avx2.onnx`, `onnx/model_qint8_avx512.onnx`; `onnx/model_quantized.onnx` is a 404). The DEFAULT MUST STAY fp32: the CLI's `--no-quantized` makes `quantized` true by default, so fixing the MiniLM mapping alone would switch every fresh install to int8. Separate opt-in (setting + flag), int8 vectors keyed apart (like `cls`) so switching re-embeds and never mixes
  - [ ] unit: first-query results with lazy load identical to an eager load; int8 off → same model file and keys as 1.34.0; int8 on → different keys, embeds, searches
  - [ ] measure int8 on the held-out sets and report it in notes.md (it stays opt-in regardless)
  - [ ] compare script: identical (int8 off); `npm test` green, commit
- [ ] Phase 7: Install trim and model-cache prune (fix 6)
  - [ ] measure first, on a fresh plugin install: the prune below must clear 500 MB (estimate: CUDA 260 + other platforms ~245 = ~505 MB, tight). If short, look at `@huggingface/transformers` (158 MB: web/dist bundles unused under Node?) before promising more
  - [ ] `bin/plugin-server.js` dependency install: `ONNXRUNTIME_NODE_INSTALL=skip` in the npm env (onnxruntime-node 1.30.0's postinstall then skips the CUDA/TensorRT EP download, 260 MB; no prune code for those). Only one copy installed (no nested `onnxruntime-node` under transformers, checked 2026-12-09)
  - [ ] after a successful install, prune the bundled `onnxruntime-node/bin/napi-v*/<platform>/<arch>` dirs other than the running one. Keep `onnxruntime-web` (WASM fallback, `src/core/embed-worker.ts`). Verify the native runtime still loads after the prune
  - [ ] `scripts/build-offline-tarball.sh`: same prune (target fleet is linux x64)
  - [ ] model cache: remove `model.onnx.<pid>.<ts>.tmp` files whose pid is not running (at `Embedder.init`, before a download), and a CLI command to list/prune cached models other than the configured one (dry-run by default; never the configured model)
  - [ ] unit: prune keeps the current platform's files; tmp sweep never removes a live pid's file; prune refuses the configured model
  - [ ] fresh-install smoke (`npm pack`, plugin data dir from scratch): `du -sh` of the dependency folder drops >= 500 MB, search works, `eval --via mcp` on the trimmed install identical
  - [ ] `npm test` green, commit
- [ ] Phase 8: Release prep: bump 1.35.0 in all five fields (`package.json`, both `.claude-plugin/marketplace.json` fields, `.claude-plugin/plugin.json`, `AGENTS.md` frontmatter) + `npm install --package-lock-only --ignore-scripts`, CHANGELOG `## [1.35.0]`
- [ ] Phase 9: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
  - [ ] memory-sampling scratch and corpus copies outside the repo; the JSON embeddings save path if nothing calls it after migration
- [ ] Phase 10: Validate success through comprehensive testing -- we need to validate success thoroughly through comprehensive testing of our changes (MANDATORY)
  - [ ] unit: every unit test named in Phases 3–7
  - [ ] regression (#118): memory script on the >= 10k-chunk corpus, same run, 1.34.0 vs local: peak within 20% of settled; settled down >= 100 MB; cold reindex peak RSS reported (reporter's baseline 2.16 GB, must not rise)
  - [ ] no-regression table from #118, through MCP vs 1.34.0: top-k paths/order identical and scores within 1e-6 on all held-out sets; `search_hybrid`/`search_text` output identical incl. snippets and `matchedChunk`; two-source federation results identical; lazy-load first query identical; binary vectors bit-identical to JSON
  - [ ] migration end to end: a 1.34.0 index folder (JSON embeddings) served by the local build: unchanged warm start loads no vectors; first change migrates once under `index.lock`, no re-embed, results identical; locked and read-only sources write nothing
  - [ ] mixed versions: 1.34.0 and the local build alternately serving the same folder (both orders): no crash, no full re-embed, results identical
  - [ ] failure paths: truncated/corrupt binary file → rebuild, not a crash; missing `hnsw-meta` text with old index; prune when the platform dir is missing
  - [ ] fresh-install smoke on the trimmed plugin install (Phase 7)
  - [ ] `npm run lint`, `npm run build`, `npm run test:full` (indexing and embedding changed), `BAND=1 bash scripts/gate-release.sh 1.34.0` including the new top-3 step
- [ ] Phase 11: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [ ] index file layout doc in `.documentation/` (find with search: `embeddings.json`, `hnsw-meta.json`): binary vectors, migration, text no longer in `hnsw-meta.json`
  - [ ] int8 opt-in setting: README configuration, `src/core/help/topics.ts`, schema default (`schema-default.ts`) if a vault setting
  - [ ] model-cache prune command: README, CLI reference doc, help topic; `.claude/rules/operational-runbook.md` (`.tmp` files now swept; offline tarball size note)
  - [ ] release gate doc / `docs/measure-and-tune.md` (if it describes the gate): the new 1.34.0 top-3 step
  - [ ] troubleshooting: plugin install trim (what was pruned, how a non-x64 platform is handled)
  - [ ] KB facts (gotchas): CLI `--no-quantized` defaults quantized on, MiniLM's `model_quantized.onnx` 404s and falls back to fp32; `vitest run --exclude` ignored when projects set their own `exclude` (carried over from #115)
  - [ ] CHANGELOG 1.35.0, `npx hewtd maintain --quick`

## Key Questions
1. Does hnswlib-node's `cosine` space store normalised points (so `getPoint` is already unit length)? Phase 4.
2. Do two separate index builds give identical exact-search top-3 (no HNSW noise below 100k vectors)? Phase 2.
3. Does `vectorKey`'s pooling need `embedder.init()` (fetched sentence-transformers configs)? Phase 6.
4. Can a 1.34.0 server and a 1.35.0 server share one index folder (plugin update while another session runs) without crashing or re-embedding? Phases 3, 5; tested in 10.
5. Is the >= 100 MB settled saving reachable without int8? Phase 2.
6. Which int8 file: `quint8_avx2` runs on any x64 with AVX2; `qint8_avx512` may need AVX-512. Phase 6.

## Decisions Made
- Split (user, 2026-12-09): 1.35.0 = fixes 1–3, lazy model load, int8 opt-in, fix 6, the 1.34.0 top-3 gate step; 1.36.0 = shared server (fix 4); Rust out of scope until 1.35.0 is measured.
- `onnxruntime-web` stays: WASM fallback, and a dependency of `@huggingface/transformers` anyway.
- int8 is opt-in only (reporter's requirement); default stays fp32 with 1.34.0's keys.
- `embeddings.json` is kept (not updated) through 1.35.0 so a 1.34.0 server sharing the folder keeps working; removed in a later release.
- Migration happens on the first reconcile that needs vectors, not on an unchanged warm start (that start must not load the cache at all).
- CUDA/TensorRT via `ONNXRUNTIME_NODE_INSTALL=skip` at install, not by deleting files.
- Harness first (Phase 2) so each fix is proven identical when it lands, not only at the end.

## Errors Encountered
- (none yet)

## Status
**Phase 1 complete.** Next: Phase 2.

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
