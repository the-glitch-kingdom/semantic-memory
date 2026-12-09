---
title: Claude Code installs no npm dependencies for an npm-sourced plugin
tier: fact
domains:
  - troubleshooting
status: active
last_updated: '2026-12-09'
id: claude-code-installs-no-npm-dependencies-for-an-npm-sourced-plugin
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest run test/unit/plugin-server.test.ts
provenance:
  - issue #116 (v1.34.0), checked on Claude Code 2.1.340 with an empty CLAUDE_CONFIG_DIR
sources:
  - bin/plugin-server.js
  - .claude-plugin/plugin.json
tags:
  - gotcha
  - plugin
  - mcp
  - install
---

# Claude Code installs no npm dependencies for an npm-sourced plugin

## Claim
`claude plugin install` of a marketplace entry with `"source": "npm"` (Claude Code 2.1.340) unpacks the package into
`~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/` with no `node_modules`, so a plugin MCP server that imports
its dependencies dies with `ERR_MODULE_NOT_FOUND` (`Cannot find package 'commander'`). It can look fine on an older
machine: a `~/.claude/plugins/node_modules -> npm-cache/node_modules` left by earlier Claude Code versions resolves
them, possibly at other versions. Two more traps: `npm install` inside the plugin folder fails (`Cannot read
properties of null (reading 'edgesOut')`), and `npm rebuild` there runs the package's own `postinstall`. And a stdio
server that has not answered `initialize` within ~5 s is dropped ("version negotiation probe timed out").

## Instead
Install the dependencies into `${CLAUDE_PLUGIN_DATA}` from a script-free `package.json` (dependencies only), link
`node_modules` into the plugin folder, and answer `initialize` within 3 s: with no tools while the install runs (it
continues detached), the real server once it is done. `bin/plugin-server.js` does this.

## How to verify
`npx vitest run test/unit/plugin-server.test.ts` (fake plugin root with no `node_modules`). End to end: an empty
`CLAUDE_CONFIG_DIR`, `claude plugin marketplace add` + `claude plugin install`, then
`node <cache dir>/bin/semantic-memory --notes /tmp/v --stats` fails on 1.33.0.

## Consequences
The first start after an install, or after an upgrade that changes the dependencies, shows the server with no tools
until it is reconnected in `/mcp`. The dependencies take ~940 MB per data folder.
