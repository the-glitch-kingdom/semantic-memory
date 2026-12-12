---
title: v1.36.0 - shared server, grep steering, injection filter
tier: reference
domains:
  - changelog
audience:
  - developers
  - admin
tags:
  - v1.36.0
  - shared-server
  - hooks
  - memory
status: active
last_updated: '2026-12-11'
version: 1.36.0
purpose: What the shared-server plan changed for issues
load_priority: 5
estimated_read_time: 3 minutes
backlinks: []
sources:
  - src/mcp/daemon.ts
  - src/mcp/registry.ts
  - hooks/doc-search-redirect.js
  - hooks/vault-context.js
  - src/core/upgrade-checks.ts
word_count: 404
last_validated: '2026-12-11'
---

# v1.36.0 - shared server, grep steering, injection filter

Issues #118 (part 2) and #121 (items 3, 4). Upgrade: [upgrading-to-1-36](../deployment/upgrading-to-1-36.md). Design: [shared-server](../architecture/shared-server.md). Ledger: [feature-requests](./feature-requests.md).

## What changed

| Request item | Change | Measured effect |
|---|---|---|
| #118 part 2 | one daemon per install and version, a stub per session (`serve --shared`; the plugin's servers by default) | 1 / 2 / 3 sessions: 700 / 816 / 922 MB against 877 / 1,718 / 2,643 MB; ranking and reply tokens identical to 1.35.0 |
| #118 | code-graph load streams the 365-day `git log` | start-up peak over settled 1.17 against 1.32 |
| #118 | `hnsw-meta.json` without chunk text, `embeddings.json` removed after the bin save, offline tarball without CUDA/TensorRT | `hnsw-meta.json` 2.2 MB against 19.8 MB; cold reindex peak 1.94 GB against 2.44 GB; tarball 247 MB |
| #121 item 3 | a grep is steered, never denied: `PostToolUse` and `PostToolUseFailure` on `Grep\|Bash`; prose pattern with no match (or over 50 lines at 1,000+ docs) gets the top 3 hits | steered call p50 921 ms, p95 1,196 ms (one CLI search); pass-through about 27 ms |
| #121 item 4 | opt-in `SEMANTIC_MEMORY_INJECT_FILTER=1` classifier; "Not in the docs" lists only identifier-shaped terms | held-out: classifier loses 15% (5/33) of useful lookups and cuts 86% of non-lookups, so it is opt-in; floor 0.45 loses 6%, cuts 42% |
| upgrade path | six `healthcheck` upgrade checks (printed commands, never run), upgrade guide | see the guide |
| token KPI | eval `tokens` section, `--token-tolerance`, per-tool table in `compare-release` | none rose on any tool |

## Gotchas found on the way

- A bare Bash grep with no match is a `PostToolUse` ("No matches found"), only a compound grep exits 1 into `PostToolUseFailure` ([fact](../knowledge-base/facts/a-bare-grep-with-no-match-is-a-posttooluse-not-a-failure.md)).
- `session_run` ran in the process cwd, wrong once one process serves many projects ([fact](../knowledge-base/facts/a-shared-daemon-must-not-use-its-own-cwd-or-env-for-a-project.md)).
- Under real Claude Code `import("onnxruntime-node")` returned a namespace without `InferenceSession` in the daemon; `resolveOnnxRuntime` falls back to `createRequire`. Root cause unproven.
- The Phase 2 and 7 changes to shared eval and index formats broke eval-tier and heavy tests that `npm test` excludes: run the touched eval and heavy files in such a phase.

## Not done

Not run: the plugin update path against a published version, an offline install over a real 1.35.0 offline install, a writable 1.35.0 plus writable 1.36.0 writer on one folder. A second project's synchronous index load still raises the first project's p95.
