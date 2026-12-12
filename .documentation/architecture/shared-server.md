---
title: The shared server (daemon and stub)
tier: reference
domains:
  - architecture
audience:
  - developers
tags:
  - daemon
  - shared-server
  - mcp
  - memory
  - v1.36.0
status: active
last_updated: '2026-12-11'
version: 1.36.0
purpose: How one semantic-memory daemon serves every session and project of an
  install in 1.36.0, the process model, socket and permissions, project binding,
  idle unload, version handling, the GC rule, and what is and is not shared.
load_priority: 7
estimated_read_time: 5 minutes
sources:
  - src/mcp/daemon.ts
  - src/mcp/registry.ts
  - src/mcp/instructions.ts
  - src/mcp/context.ts
  - bin/shared-bridge.js
  - bin/plugin-server.js
  - src/core/run-dir.ts
  - src/core/redact.ts
  - SECURITY.md
word_count: 824
last_validated: '2026-12-11'
backlinks: []
---

# The shared server (daemon and stub)

Issue #118 part 2. Before 1.36.0 every Claude Code session started its own MCP server: its own copy of the embedding model, BM25, vectors and code graph (about 0.9 GB each on a 25k-chunk corpus). 1.36.0 starts one **daemon** per install and version and gives each session a small **stub**. Upgrade steps: [upgrading-to-1-36](../deployment/upgrading-to-1-36.md).

## Process model

```
Claude Code session A --stdio--> stub A --\
Claude Code session B --stdio--> stub B ---+--Unix socket--> daemon --> ContextRegistry (one context per project folder)
                                                                  \--> EmbedderCache (one model per resolved config)
```

- **Stub** (`bin/shared-bridge.js`, no dependencies, about 105 MB RSS because of node). Claude Code starts it as the MCP server. It answers `initialize`, `ping` and `server/discover` itself at once (the real instructions come from the dependency-free `dist/mcp/instructions.js`), holds every other request until the daemon is up, replays `initialize` to the daemon with the reply dropped, and forwards the rest. If the daemon dies, pending calls get a "restarted; retry the call" error, the stub starts a new daemon (under a lock directory) and replays the session. Three connections closed within 1 s with nothing said stop the reconnect loop until the next request.
- **Daemon** (`src/mcp/daemon.ts`, hidden `semantic-memory daemon --socket <path>`). Each connection gets its own `bindServer` over a lease from the `ContextRegistry` (`src/mcp/registry.ts`).
- Used by the plugin's `vault` and `docs` servers by default (`bin/plugin-server.js`) and by a `.mcp.json` entry with `serve --shared`. `SEMANTIC_MEMORY_SHARED=0` turns it off everywhere and also overrides `--shared`.

## Socket, log and permissions

The socket directory is `SEMANTIC_MEMORY_RUN_DIR`, else `$XDG_RUNTIME_DIR/semantic-memory`, else `~/.semantic-sidekick/run` (`src/core/run-dir.ts`; tests give every server its own directory). The directory is mode 0700, the socket 0600, so only the same user can connect. Files: `d-<hash>.sock`, `d-<hash>.sock.log` (the daemon's log, with `[daemon] <pid> listening`), `d-<hash>.sock.lock` while starting. The hash is a sha256 of the install root plus the version: **one daemon per install and version**, so a new version never talks to an old daemon. The stub chooses the name and passes `--socket`; the daemon refuses a second listener on a live socket.

## Project binding

The first line of a connection is a hello (JSON: notes folder, project root, `readOnly`, `telemetry`, model flags), validated by `parseHello`. It is the only place a project is named. Later lines are plain JSON-RPC, so a tool request can never pick another project's folder (tested: a request naming another path is ignored). The daemon passes `projectRoot` into `serverInstructions` and `SessionManager`, so `session_run` runs in the project root with `CLAUDE_PROJECT_DIR` set, not in the daemon's cwd. `SEMANTIC_MEMORY_NO_TELEMETRY` reaches the daemon only as `telemetry: false` in the hello.

## What is shared and what is not

| Per project (never pooled) | Shared |
|---|---|
| BM25 index and corpus statistics | the embedding model, keyed by model, quantized, workers, batch size, resolved pooling, query prompt and int8 (`EmbedderCache`) |
| vectors and the HNSW index | the process, its event loop and the GC schedule |
| usage-boost log, schema, graph, code graph | |
| documents, federation sources | |

`ContextRegistry` keys a context by notes folder plus readOnly, locked and int8. `telemetry` and `projectRoot` come from the first acquirer. Federation: a source that is `default: false` stays closed until a query names it. Every ranking input is closure state of one `buildContext` call, so two projects cannot influence each other's ranking (tested: documents, BM25 and graph instances differ; ranked results through the stub equal a dedicated server within 1e-6).

## Idle unload and exit

Contexts are refcounted. After `SEMANTIC_MEMORY_CONTEXT_IDLE_MS` (default 15 min) without a lease a context is flushed and unloaded and reloads on the next use; an unload still flushing blocks a new context on that folder. The model is never dropped while the process lives. The daemon exits after `SEMANTIC_MEMORY_DAEMON_IDLE_MS` (default 10 min) with no connection and no loaded context, so about 25 min after the last session. A daemon from an older version idles out by itself.

## The GC rule

`settleHeap` (the one-shot GC that makes settled RSS deterministic) now runs only when no tool call is in flight in ANY context, on `setImmediate` after the last reply is written; a settle asked for while busy is coalesced. Every tool call goes through `trackRequest`, so a new non-tool request path must call it too. Measured: the GC we add is about 44 ms; a query still waits on another project's synchronous index load (project A's p95 14 ms alone vs about 690 ms while B loads), which is not GC.

## Measured (k8s website docs, 25k chunks, summed RSS of every process)

| sessions | 1.35.0 | 1.36.0 shared |
|---|---|---|
| 1 | 877 MB | 700 MB |
| 2 | 1,718 MB | 816 MB |
| 3 | 2,643 MB | 922 MB |

First answer: cold daemon 2.9 s, warm daemon about 0.36 s. Details: [v1.36.0 notes](../changelog/v1-36-0-shared-server.md).

## Limits

- `knownSecrets` for redaction is fixed at the env of the stub that first started the daemon; a secret added later is missed until the daemon restarts.
- A second project's index load blocks the event loop for every session on the daemon (see the GC rule).
- Windows is not covered: the socket directory and `ps`-based healthcheck rows assume Linux/macOS.
- Troubleshooting: [the daemon](../troubleshooting/troubleshooting.md#v1360-shared-server-issues-issues-118-121). Security: `SECURITY.md` "The shared server".
