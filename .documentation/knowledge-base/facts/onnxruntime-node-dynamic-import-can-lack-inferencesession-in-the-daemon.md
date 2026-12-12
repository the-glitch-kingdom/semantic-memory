---
title: import("onnxruntime-node") can return a namespace without
  InferenceSession in the daemon
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-11'
id: onnxruntime-node-dynamic-import-can-lack-inferencesession-in-the-daemon
confidence: high
last_verified: '2026-12-11'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run
  test/unit/onnx-runtime.test.ts
provenance:
  - shared-server plan (#118,
sources:
  - src/core/embedder.ts
  - test/unit/onnx-runtime.test.ts
tags:
  - gotcha
  - onnxruntime
audience:
  - all
version: 1.0.0
estimated_read_time: 1 minute
word_count: 116
last_validated: '2026-12-11'
backlinks: []
---

# import("onnxruntime-node") can return a namespace without InferenceSession in the daemon

## Claim
Under real Claude Code every plugin-launched shared daemon failed its first embed with "Cannot read properties of undefined (reading 'create')": `await import("onnxruntime-node")` returned an ESM namespace whose `InferenceSession` was undefined (the plugin package's `node_modules` is a symlink to the plugin data dir; `@huggingface/transformers` is imported first). `createRequire` of the same package was whole. It did not reproduce in the e2e, by hand or in standalone node. The root cause is unproven.

## Instead
`resolveOnnxRuntime` falls back to `createRequire(import.meta.url)("onnxruntime-node")` when the namespace has no `InferenceSession`. Test shared-server changes with a real `npm pack` plus `claude -p --plugin-dir` run, not only the e2e.

## How to verify
`npx vitest run test/unit/onnx-runtime.test.ts`; by hand: pack, untar, `claude -p --plugin-dir <dir>` with the docs server and call `search_hybrid`.
