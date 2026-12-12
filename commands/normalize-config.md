---
description: Rewrite fragile npx-@latest entries in .mcp.json to the stable form, or (--to-plugin) move the project to the plugin's own MCP servers
allowed-tools: Bash(node:*), Bash(npx:*)
---

From the project root, run `node "${CLAUDE_PLUGIN_ROOT}/bin/semantic-memory" normalize-config $ARGUMENTS`
(if that fails with ERR_MODULE_NOT_FOUND, use `npx --no @theglitchking/semantic-memory normalize-config $ARGUMENTS`),
and report the result to the user.

- No arguments: rewrites `npx @latest` entries to the node-against-node_modules form. `.mcp.json.bak` is the backup;
  the MCPs need a toggle in `/mcp` to pick up the change.
- `--to-plugin` (v1.34): removes this package's `.mcp.json` entries for `./.claude/.vault` and `./.documentation`, so
  the plugin's own servers (`plugin:semantic-memory:vault` / `docs`) serve the project, and adds the plugin-named
  twin (`mcp__plugin_semantic-memory_vault__…`) of each project permission rule that named a removed server.
  Refuses, changing nothing, while another `semantic-*` entry would remain (the plugin stands down while one exists).
  Suggest `--to-plugin --dry-run` first. Afterwards: `/reload-plugins` or restart Claude Code.

**Getting onto the shared server (1.36):** `--to-plugin` is the route: the plugin's servers share one daemon by default
(`SEMANTIC_MEMORY_SHARED=0` turns that off). To keep a project's own `.mcp.json` entry instead, add `"--shared"` to its `serve`
args by hand; this command never rewrites an entry for that. `healthcheck` reports an entry without it (`session_servers`).
