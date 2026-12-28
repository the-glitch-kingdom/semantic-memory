// v1.37 (#125-#127): the hooks run as Claude Code runs them, from hooks/hooks.json with real stdin, and never break a session.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
type Hook = { command: string; timeout?: number };
const HOOKS: Record<string, { matcher?: string; hooks: Hook[] }[]> = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")).hooks;

// Claude Code matches the matcher against the whole tool name; no matcher means every call
const commandsFor = (event: string, tool?: string) =>
  (HOOKS[event] ?? []).filter((b) => !b.matcher || (tool !== undefined && new RegExp(`^(?:${b.matcher})$`).test(tool))).flatMap((b) => b.hooks);
const scripts = (event: string, tool?: string) => commandsFor(event, tool).map((h) => h.command.match(/hooks\/([\w-]+\.js)/)?.[1]);

describe("hooks.json routes the v1.37 events", () => {
  it.each(["Edit", "Write", "MultiEdit"])("PreToolUse %s runs pre-edit.js", (tool) => {
    expect(scripts("PreToolUse", tool)).toEqual(["pre-edit.js"]);
  });
  it("PreToolUse on other tools runs nothing of ours", () => {
    for (const tool of ["Read", "Bash", "NotebookEdit", "EditX"]) expect(scripts("PreToolUse", tool)).toEqual([]);
  });
  it("a failed Bash or MCP call reaches the failure hook; SessionStart and SessionEnd reach the card and its marker", () => {
    expect(scripts("PostToolUseFailure", "Bash")).toContain("vault-context.js");
    expect(scripts("PostToolUseFailure", "mcp__x__search")).toContain("vault-context.js");
    expect(scripts("SessionStart")).toContain("vault-context.js");
    expect(scripts("SessionEnd")).toContain("vault-context.js");
  });
});

describe("every matching hooks.json command exits 0 quietly with no index (#125-#127 failure paths)", () => {
  let base: string;
  const dirs: Record<string, string> = {};
  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "hooks-json-"));
    for (const d of ["home", "run", "plain", "readonly"]) mkdirSync((dirs[d] = join(base, d)));
    chmodSync(dirs.readonly, 0o555);
  });
  afterAll(() => {
    chmodSync(dirs.readonly, 0o755);
    rmSync(base, { recursive: true, force: true });
  });

  const PAYLOADS: [string, string | undefined, object][] = [
    ["PreToolUse", "Edit", { tool_name: "Edit", tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" } }],
    ["PreToolUse", "Write", { tool_name: "Write", tool_input: { file_path: "src/a.ts", content: "x" } }],
    ["PreToolUse", "MultiEdit", { tool_name: "MultiEdit", tool_input: { file_path: "src/a.ts", edits: [] } }],
    ["PostToolUseFailure", "Bash", { tool_name: "Bash", tool_input: { command: "npm run build" }, error: "Error: Cannot find module 'left-pad'\nExit code 1" }],
    ["SessionStart", undefined, { source: "startup" }],
    ["SessionStart", undefined, { source: "resume" }],
    ["SessionStart", undefined, { source: "compact" }],
    ["SessionEnd", undefined, { reason: "exit" }],
  ];

  it.each(["plain", "readonly"])("in a %s folder that is not a repo", (kind) => {
    const cwd = dirs[kind];
    for (const [event, tool, payload] of PAYLOADS) {
      for (const h of commandsFor(event, tool)) {
        const r = spawnSync("sh", ["-c", h.command], {
          cwd,
          input: JSON.stringify({ hook_event_name: event, session_id: "s1", cwd, ...payload }),
          encoding: "utf8",
          timeout: (h.timeout ?? 60) * 1000,
          env: {
            ...process.env,
            CLAUDE_PLUGIN_ROOT: ROOT,
            CLAUDE_PROJECT_DIR: cwd,
            HOME: dirs.home,
            SEMANTIC_MEMORY_RUN_DIR: dirs.run,
            SEMANTIC_MEMORY_FAILURE_HOOK: "1",
            SEMANTIC_MEMORY_EDIT_HOOK: "1",
            SEMANTIC_MEMORY_CARD_NO_GH: "1",
          },
        });
        const where = `${event} ${JSON.stringify(payload).slice(0, 60)} → ${h.command}`;
        expect(r.status, `${where}\n${r.stderr}`).toBe(0);
        const out = r.stdout.trim();
        if (!out) continue;
        const json = JSON.parse(out); // whatever a hook prints must be valid hook JSON
        expect(json.hookSpecificOutput?.permissionDecision, where).not.toBe("deny");
        expect(json.decision, where).not.toBe("block");
        if (event !== "SessionStart") expect(json.hookSpecificOutput?.additionalContext ?? "", where).toBe("");
      }
    }
  }, 120_000);
});
