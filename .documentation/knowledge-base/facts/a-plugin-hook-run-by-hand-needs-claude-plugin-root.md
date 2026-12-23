---
title: A plugin hook run by hand finds no notes folder without CLAUDE_PLUGIN_ROOT
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-23'
id: a-plugin-hook-run-by-hand-needs-claude-plugin-root
confidence: high
last_verified: '2026-12-23'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && node -e "import('./hooks/reconcile.js').then((m) =>
  process.exit(m.pluginSources(process.cwd(), { HOME: process.env.HOME }).length === 0 ? 0 : 1))"
provenance:
  - memory-at-the-right-moment plan (#126), Phase 10 latency bench
sources:
  - hooks/reconcile.js
  - hooks/pre-edit.js
tags:
  - gotcha
  - hooks
  - testing
audience:
  - developers
version: 1.0.0
estimated_read_time: 1 minute
---

# A plugin hook run by hand finds no notes folder without CLAUDE_PLUGIN_ROOT

## Claim
In a project served by the plugin (no `semantic-*` entry in `.mcp.json`), the hooks find the notes folders through `pluginSources` (`hooks/reconcile.js`), which returns nothing unless `CLAUDE_PLUGIN_ROOT` is set. Claude Code always sets it for plugin hooks, so a hook piped JSON by hand, from a bench script or a test, silently prints nothing: the pre-edit hook showed 0 notes for 19 cited files until it was set.

## Instead
Set `CLAUDE_PLUGIN_ROOT=<plugin folder>` (the repo root when testing a checkout) when running a hook by hand, or pin one folder with `SIDEKICK_VAULT_PATH`. An empty hook output from a hand run is not evidence the hook is broken until this is set.

## How to verify
The `verify_command` exits 0: `pluginSources` is empty with no `CLAUDE_PLUGIN_ROOT`.
