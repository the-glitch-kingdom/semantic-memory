# Notes: plugin-mcp-server (#116)

## Empirical checks (Claude Code 2.1.340, 2026-12-09, toy plugin via `--plugin-dir`)
- Server id `plugin:<plugin>:<server>`; tools `mcp__plugin_<plugin>_<server>__<tool>`.
- `${CLAUDE_PLUGIN_ROOT}` / `${CLAUDE_PROJECT_DIR}` substituted in args; env has CLAUDE_PROJECT_DIR, CLAUDE_PLUGIN_ROOT,
  CLAUDE_PLUGIN_DATA (`~/.claude/plugins/data/<plugin>-<marketplace>`); cwd = project dir.
- No per-server approval like `.mcp.json` (gated on folder trust per `claude mcp list --help`); tool calls still need permission.
- `.mcp.json` server of the same name: both start, tools `mcp__vault__ping` and `mcp__plugin_tplug_vault__ping`.
- `.claude/settings.local.json` `disabledMcpServers` does NOT disable it; `~/.claude.json` `projects[<path>].disabledMcpServers: ["plugin:tplug:vault"]` (what `/mcp` writes) does.
- A server with zero tools connects cleanly; its `instructions` reach the model.
- Fresh install (empty CLAUDE_CONFIG_DIR, `claude plugin install`): cache dir has dist but no node_modules and no npm-cache;
  `bin/semantic-memory` dies `Cannot find package 'commander'`. Works on this machine only through an old
  `~/.claude/plugins/node_modules -> npm-cache/node_modules` (May 2026).
- `npm install --omit=dev --ignore-scripts` inside the plugin root: `Cannot read properties of null (reading 'edgesOut')`;
  `npm rebuild` there runs the root postinstall (link-skills → runPostinstall registers hooks). So: install into DATA.
- Prod deps with install scripts: onnxruntime-node (postinstall), protobufjs (postinstall); root postinstall excluded by a script-free package.json.
