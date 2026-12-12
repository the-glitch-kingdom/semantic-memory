---
title: Upgrading to 1.36.0
tier: guide
domains:
  - deployment
audience:
  - developers
  - admin
tags:
  - upgrade
  - shared-server
  - daemon
  - v1.36.0
status: active
last_updated: '2026-12-11'
version: 1.36.0
purpose: Step-by-step upgrade from 1.35.0 to 1.36.0 for each install path
  (plugin, project .mcp.json, offline tarball, CLI), what to clean up, how to
  check the shared daemon, how to turn it off and how to roll back.
load_priority: 7
estimated_read_time: 4 minutes
sources:
  - src/core/upgrade-checks.ts
  - bin/shared-bridge.js
  - bin/plugin-server.js
  - src/core/run-dir.ts
  - scripts/install-offline.sh
word_count: 776
last_validated: '2026-12-11'
backlinks: []
---

# Upgrading to 1.36.0

1.36.0 serves every session of an install from ONE background process, the shared daemon ([architecture](../architecture/shared-server.md)). Search results are the same as 1.35.0. What changes is memory (about 105 MB per extra session instead of one full server), the hooks (a grep is steered, not denied) and the index folder (smaller `hnsw-meta.json`, no `embeddings.json`).

Sessions opened before the update keep their 1.35.0 servers, and their memory, until they restart. Restart them.

## Pick your install path

Find which applies: `ls .mcp.json` and look for a `semantic-*` entry; `claude plugin list` for the plugin.

| You have | Go to |
|---|---|
| the Claude Code plugin, no `semantic-*` entry in `.mcp.json` | [Plugin](#plugin) |
| a `semantic-*` entry in `.mcp.json` (npx, global or local) | [Project .mcp.json entry](#project-mcpjson-entry) |
| both | the `.mcp.json` steps: the plugin's servers stand down while a `semantic-*` entry exists |
| the offline tarball | [Offline tarball](#offline-tarball) |
| only the CLI (`semantic-memory search ...`) | [CLI only](#cli-only) |

## Plugin

1. `claude plugin marketplace update`, then `claude plugin update semantic-memory`.
2. Restart your Claude Code sessions (or `/reload-plugins`).
3. The first session starts the daemon. Its first search may answer "Indexing in progress": retry in a few seconds (the index loads once per project, 2.9 s on a 25k-chunk corpus).
4. Run `semantic-memory healthcheck`. If `plugin_deps_pruned` warns (installs from before 1.35 keep the CUDA libraries, about 500 MB), **copy the command it prints** (it holds your real plugin root and data folder; do not type the placeholders `<plugin root>` / `<plugin data>`): `node <plugin root>/bin/prune-ort.js <plugin data>/node_modules linux x64 gpu`.

## Project .mcp.json entry

1. Where `.mcp.json` runs the package from the project (`./node_modules/@theglitchking/semantic-memory/bin/semantic-memory`), upgrade it: `npm i @theglitchking/semantic-memory@1.36.0`. Where it runs `npx ...@latest`, clear the cache first (the real npm cache, wherever `npm config get cache` points): `rm -rf "$(npm config get cache)"/_npx/*/node_modules/@theglitchking`.
2. Opt the entry into the daemon. Either:
   - add `"--shared"` to the `serve` args, e.g. `"args": ["@theglitchking/semantic-memory", "serve", "--notes", "./.documentation", "--read-only", "--shared"]`. `normalize-config` never adds it for you. An entry that has no `serve` argument at all (it runs the bare binary) does not take `--shared`: change it to `serve --notes <folder> --shared` or use the second route; or
   - run `semantic-memory normalize-config --to-plugin`, which hands the project to the plugin's servers (shared by default). Adding `--shared` does not clear the `npx-@latest` warning `healthcheck` prints for an entry that still uses `npx ...@latest`; run `semantic-memory normalize-config` (no argument) to rewrite that entry to the stable form, or `--to-plugin` to remove it.
3. Restart your sessions.

## Offline tarball

1. Extract the 1.36.0 tarball and run `./install-offline.sh` (the previous install is kept in `.previous/`).
2. `./install-offline.sh --verify` must exit 0. `<prefix>/plugin/dist/cli/index.js --version` prints 1.36.0.
3. The tarball is 247 MB and holds no CUDA/TensorRT library.

## CLI only

`npm i -g @theglitchking/semantic-memory@1.36.0`. There is no daemon unless you use `serve --shared` or the plugin.

## Check it worked

1. `semantic-memory healthcheck` prints warnings only. A clean run prints no `shared_daemon` warning; to see `shared daemon 1.36.0 reachable`, run `semantic-memory healthcheck --json`.
2. One daemon, one socket: the socket directory is `$SEMANTIC_MEMORY_RUN_DIR`, else `$XDG_RUNTIME_DIR/semantic-memory`, else `~/.semantic-sidekick/run`; `ls` it. It shows `d-<hash>.sock` and `d-<hash>.sock.log`; the log has `[daemon] <pid> listening`. `pgrep -af "semantic-memory.* daemon"` shows one process however many sessions are open.
3. Memory: N sessions = one daemon (about 600 MB on a 25k-chunk corpus) plus about 105 MB of stub per session.

## Clean up

`healthcheck` prints a command for each warning and runs none (`--fix` too). Before running a printed `kill <pid>` check it is not a live session: `ps -o pid,etime,args -p <pid>`; a dedicated 1.35.0 server of a session you still use is live, so close that session instead. A stale one has no parent Claude Code process (`ps -o ppid= -p <pid>` is 1).

- `dedicated_servers`: 1.35.0 servers from sessions opened before the update. They go when those sessions restart.
- `shared_daemon` (older daemon): exits on its own about 25 min after its last session (15 min context idle + 10 min daemon idle).
- `stale_embeddings_json`: a writable 1.36.0 server removes `embeddings.json` on its next save; or `rm` the printed path. A 0-byte `embeddings.json.*.tmp` is a killed write and is safe to remove.
- `extra_models`: `semantic-memory models --delete` removes cached models other than the configured one. If you serve a different model, keep it (`models --model <name>` lists the rest).
- `plugin_deps_pruned`: see [Plugin](#plugin).

## Turn the shared server off

`SEMANTIC_MEMORY_SHARED=0` in the environment (for example `~/.claude/settings.json` `env`): every server is a dedicated process as in 1.35.0, and it also overrides `serve --shared`. Tune the daemon with `SEMANTIC_MEMORY_DAEMON_IDLE_MS` (default 10 min) and `SEMANTIC_MEMORY_CONTEXT_IDLE_MS` (default 15 min).

## Roll back to 1.35.0

1. Set `SEMANTIC_MEMORY_SHARED=0` (or remove `--shared`), install 1.35.0 (`claude plugin update` to it, `npm i ...@1.35.0`, or `./install-offline.sh --rollback`), restart sessions.
2. A 1.35.0 server reads a folder written by 1.36.0 without a rebuild or re-embed (measured both directions with a long-lived server; index files stayed byte-equal). A **1.34.0** server does not: it finds no chunk text and no `embeddings.json` and re-embeds.
3. Stop a running daemon if you want its memory back: `kill <pid>` (from `healthcheck` or the log); sessions that still talk to it restart it on their next call.

## If something is wrong

See [troubleshooting](../troubleshooting/troubleshooting.md#v1360-shared-server-issues-issues-118-121). Release details: [CHANGELOG](../../CHANGELOG.md), [v1.36.0 notes](../changelog/v1-36-0-shared-server.md).
