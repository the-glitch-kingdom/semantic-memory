// The developer's own switches (in ~/.claude/settings.json env, inherited from Claude Code) must not reach the
// tests: with SEMANTIC_MEMORY_JEV=1 and a real TYPESAFE_API_KEY a hook test would call the real Jev.
// Tests that need a feature set it explicitly (and Jev tests use a fake key and a fake jev-loop).
// A session run inside Claude Code as a plugin also hands over CLAUDE_PLUGIN_*, which switch the hooks to the plugin servers.
for (const k of ["CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA", "CLAUDE_CONFIG_DIR", "SEMANTIC_MEMORY_JEV", "SEMANTIC_MEMORY_SKILL_LOOP", "SEMANTIC_MEMORY_FAILURE_HOOK", "TYPESAFE_API_KEY", "JEV_LOOP_DIR"]) delete process.env[k];

// A test never reaches a live shared daemon of this machine, nor leaves a socket behind for one: its own run directory (src/core/run-dir.ts).
// Per worker; only a path (the daemon creates the directory if a test starts one), removed on exit if it exists.
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const runDir = join(tmpdir(), `sm-test-run-${randomUUID().slice(0, 8)}`);
process.env.SEMANTIC_MEMORY_RUN_DIR = runDir;
process.on("exit", () => rmSync(runDir, { recursive: true, force: true }));
