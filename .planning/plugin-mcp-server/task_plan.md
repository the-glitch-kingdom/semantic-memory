# Task Plan: plugin-mcp-server (#116)

## Goal
The plugin ships its own MCP servers (vault + docs), so `/plugin` upgrades hooks and server together; projects that
already wire a semantic-* server in `.mcp.json` see no change, and a migration command moves them over.

## Phases
- [x] Phase 1: Plan and research (empirical checks on Claude Code 2.1.340, see notes.md)
- [x] Phase 2: Plugin server + dependency bootstrap
  - [x] `hooks/reconcile.js`: one shared rule `pluginSources(projectRoot, env)`: plugin hook/server env, project has no semantic-* `.mcp.json` server with `--notes`, not switched off in `~/.claude.json` `projects[root].disabledMcpServers`; vault always, docs whenever `.documentation` exists
  - [x] `bin/plugin-server.js` (dependency-free): stand down (zero tools) when `pluginSources` leaves the server out; install deps into `${CLAUDE_PLUGIN_DATA}` (script-free package.json, lock dir, detached npm) + `node_modules` symlink in the plugin root; wait <= 3 s (Claude Code drops a server silent for ~5 s), else zero-tool stub whose instructions say to reconnect; then run `serve --notes … [--read-only]`, creating `.claude/.vault` if missing
  - [x] `.claude-plugin/plugin.json` `mcpServers` `vault` and `docs`
  - [x] `npm test` green, commit
- [x] Phase 3: Hooks follow the plugin servers
  - [x] `findNotesSources` adds the plugin sources (names `plugin_semantic-memory_vault|docs`), so `vaultTool`, usage-capture and doc-search-redirect name the plugin tools
  - [x] `doc-search-redirect.js`: no longer requires `.mcp.json`
  - [x] `fastDriftCheck`: no `mcp_json_entry` finding when the plugin serves the project
  - [x] `findCliBin`: the plugin's own CLI when the vault is a plugin source (CLI matches the server that writes the index)
  - [x] `reconcile`: adds no `.mcp.json` entry when running as the plugin and the project has no semantic-* server of its own; never deletes entries
  - [x] unit tests for each, `npm test` green, commit
- [x] Phase 4: Migration
  - [x] `normalize-config --to-plugin`: remove our own entries serving `./.claude/.vault` / `./.documentation`, rewrite `mcp__<old>__` permission rules in `.claude/settings{,.local}.json` to `mcp__plugin_semantic-memory_<vault|docs>__`, backups, `--dry-run`, no local install needed; refuses while another semantic-* entry would keep the plugin standing down
  - [x] `healthcheck` `mcp_json_entry`: ok when there is no semantic-* entry (the plugin serves)
  - [x] `commands/normalize-config.md`: the plugin-root invocation and `--to-plugin`
  - [x] tests, `npm test` green, commit
- [x] Phase 5: Release prep: bump 1.34.0 in all five fields + lockfile, CHANGELOG
- [x] Phase 6: Cleanup -- remove junk and unused code this work created: scratch/test scripts, debug files, probe logging, one-off test functions, commented-out code, dead code from abandoned approaches (MANDATORY)
  - [x] scratch plugin/projects under the session scratchpad (`p116/`), no `plugins/data/tplug-inline`
- [x] Phase 7: Validate success through comprehensive testing -- we need to validate success thoroughly through comprehensive testing of our changes (MANDATORY)
  - [x] unit: `pluginSources` (own server present → none; disabled → none; docs only with hewtd + folder; no plugin env → none)
  - [x] unit: launcher stand-down / stub responds to initialize + tools/list with zero tools
  - [x] unit: `findNotesSources` / `vaultTool` plugin names; redirect without `.mcp.json`; reconcile skip; `normalize-config --to-plugin` entries + permission rewrite
  - [x] regression: projects with an existing `.mcp.json` semantic-* entry keep their sources and reconcile output byte-for-byte
  - [x] end-to-end (cold start connects in 3.1 s with the installing instruction, install 25 s exit 0; clean project search_hybrid; docs project docs search_hybrid; .mcp.json project stands down and `/semantic-memory:normalize-config --to-plugin --dry-run` runs the plugin CLI via ${CLAUDE_PLUGIN_ROOT}; /mcp-off project starts no vault server): `npm pack`, fresh `CLAUDE_CONFIG_DIR`-style plugin dir with no node_modules → launcher installs deps into data dir; real `claude -p --plugin-dir` session calls `mcp__plugin_semantic-memory_vault__search_hybrid` in (a) a clean project, (b) one with a `.mcp.json` entry (plugin stands down, zero tools), (c) one disabled in `~/.claude.json`
  - [x] `npm run lint`, `npm run build`, `npm run test:full` (hooks changed: fast 1228, heavy 202, eval 300 + 6 expected fail, all green), `BAND=1 bash scripts/gate-release.sh 1.33.0` (PASS, every metric identical)
- [x] Phase 8: Documentation pass -- a full hit-em-with-the-docs pass to create/update/deprecate as many docs as needed to capture all our changes: new procedures, tools, troubleshooting steps, gotchas, KB articles, etc. Never include secrets or passwords (MANDATORY)
  - [x] README.md install/upgrade section (plugin serves the MCP server; opt-out via `/mcp`; migration)
  - [x] `.documentation/` install / upgrade / MCP configuration docs that describe `.mcp.json` wiring (find with search)
  - [x] `src/core/help/topics.ts` install topic
  - [x] `skills/semantic-first/SKILL.md` server names
  - [x] `.claude/rules/operational-runbook.md` known issue: first session after install may show the stub while deps install
  - [x] KB facts (gotchas): Claude Code 2.1.340 installs no npm deps for npm-sourced plugins; vitest CLI `--exclude` ignored with projects
  - [x] CHANGELOG 1.34.0, `npx hewtd maintain --quick`

## Key Questions
1. Do plugin servers get `${CLAUDE_PROJECT_DIR}`? Yes, and cwd = project dir (verified).
2. Opt-out per project? Only `/mcp` toggle (`~/.claude.json` `projects[path].disabledMcpServers: ["plugin:semantic-memory:vault"]`); settings `disabledMcpServers` does nothing (verified).
3. Same name in `.mcp.json`? Both run, distinct tool names (verified), so the plugin must stand down itself.
4. Do deps resolve on a fresh install? No (verified, ERR_MODULE_NOT_FOUND commander) → bootstrap needed.

## Decisions Made
- docs plugin server whenever `.documentation` exists, no hewtd condition: simpler rule, and `--to-plugin` never drops a docs server the plugin would not replace.
- Two plugin servers (vault, docs) instead of turning on `federation.project_docs`: parity with today's layout, no change to federation semantics or hook search.
- Stand-down rule: the project has ANY semantic-* `.mcp.json` server with `--notes` → the plugin serves nothing (both servers zero tools, hooks use `.mcp.json`). One rule, in `hooks/reconcile.js`, used by launcher, hooks and reconcile.
- Stand down / not ready = a zero-tool MCP server (connects cleanly, instructions reach the model), not an exit (shows failed).
- Deps in `${CLAUDE_PLUGIN_DATA}` with a script-free package.json (root `postinstall` registers hooks; `npm install` inside the plugin root fails with `edgesOut`), linked into the plugin root as `node_modules`.
- reconcile never deletes `.mcp.json` entries on SessionStart; removal is the explicit `normalize-config --to-plugin`.

## Errors Encountered
- Review before PR: a standing-down vault server never linked the deps, so the plugin CLI (normalize-config --to-plugin) had none: the vault server now installs them first. Also: dangling-link-only removal, spawn error handled, failed install reported, hooks skip plugin sources when the vault server is off, /vault and /contract allow the plugin tools.
- First e2e session: Claude Code dropped the vault server after ~5 s without an initialize answer (launcher waited 20 s for deps): wait cut to 3 s.
- redaction-write-points copies vault-context.js alone; it now imports ./reconcile.js: the test copies the sibling too.
- Load flakes in `npm test` (pass alone): vault-docs-federation prompt-hook ordering.
- npm token in `.env` returns 401: ask the user for a new one at publish time.

## Status
**COMPLETE**: PR, merge, publish 1.34.0
