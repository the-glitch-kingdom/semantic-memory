---
title: onnxruntime-node's install downloads 260 MB of CUDA/TensorRT and ships every platform's binaries
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-09'
id: onnxruntime-node-install-downloads-cuda-and-every-platform
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/unit/prune-ort-model-cache.test.ts
provenance:
  - memory-footprint plan Phase 8 (#118)
sources:
  - bin/plugin-server.js
  - bin/prune-ort.js
  - test/unit/prune-ort-model-cache.test.ts
tags:
  - gotcha
  - onnxruntime
  - install
  - plugin
  - disk
---

# onnxruntime-node's install downloads 260 MB of CUDA/TensorRT and ships every platform's binaries

## Claim
A plain `npm install` of the plugin's dependencies is 939 MB: onnxruntime-node's postinstall downloads the CUDA/TensorRT providers (about 260 MB) and the package carries binaries for every OS and architecture (about 245 MB more). The plugin server now installs with `ONNXRUNTIME_NODE_INSTALL=skip` and runs `bin/prune-ort.js`, which keeps the running platform/arch under `onnxruntime-node/bin/napi-v*/`; a fresh install is 436 MB. A `napi` dir that lacks the running platform is left whole, and a prune failure is logged, not fatal. GPU use through the plugin install is gone by design (CPU MiniLM is unaffected).

## Instead
For GPU, install `@theglitchking/semantic-memory` with npm outside the plugin, without the skip variable. An existing plugin install keeps its full `node_modules` until its data folder is rebuilt (the trim runs only on a fresh install).

## How to verify
`npx vitest run test/unit/prune-ort-model-cache.test.ts`; `du -sh ~/.claude/plugins/data/semantic-memory-*/node_modules` on a fresh install.

## Consequences
Disk only; search results are identical.
