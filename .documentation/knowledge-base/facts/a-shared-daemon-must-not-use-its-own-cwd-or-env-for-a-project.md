---
title: A shared daemon must not use its own cwd or env for a project
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-11'
id: a-shared-daemon-must-not-use-its-own-cwd-or-env-for-a-project
confidence: high
last_verified: '2026-12-11'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run
  test/unit/registry.test.ts
provenance:
  - shared-server plan (#118,
sources:
  - src/mcp/server.ts
  - src/core/session.ts
  - src/mcp/daemon.ts
  - src/core/redact.ts
tags:
  - gotcha
  - daemon
audience:
  - all
version: 1.0.0
estimated_read_time: 1 minute
word_count: 112
last_validated: '2026-12-11'
backlinks: []
---

# A shared daemon must not use its own cwd or env for a project

## Claim
The daemon is started by whichever stub came first, so its cwd, `CLAUDE_PROJECT_DIR` and secrets are that session's. `session_run` spawned a shell with no cwd or env, `serverInstructions` read `process.cwd()`, and `SEMANTIC_MEMORY_NO_TELEMETRY` was read only in the CLI `serve` path. Served from a daemon each would use the wrong project. `knownSecrets` in `redact.ts` stays frozen at the daemon's start env.

## Instead
Pass the project through the connection hello (`projectRoot`, `telemetry`): `SessionManager(dir, cwd)` runs `session_run` in the project root with `CLAUDE_PROJECT_DIR` set, and `serverInstructions` takes `projectRoot`. Never read process-global state for per-project behaviour in code that runs inside the daemon.

## How to verify
`npx vitest run test/unit/registry.test.ts` (the `session_run` cwd and instructions path cases).
