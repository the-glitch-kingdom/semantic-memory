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
