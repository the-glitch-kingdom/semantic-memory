import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// v1.37 (#126): the PreToolUse hook shows the facts and docs that cite a file before it is edited. Real stdin payloads through
// `node hooks/pre-edit.js`; the sidecar comes from a real (small) index build.

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const HOOK = join(ROOT, "hooks", "pre-edit.js");
const CLI = join(ROOT, "dist", "cli", "index.js");

const FACT = `---
title: The retry helper swallows 429 errors
tier: fact
status: active
tags: [gotcha]
---

# The retry helper swallows 429 errors

## Claim
\`src/retry.ts\` retries a 429 forever instead of failing, so callers hang.

## Instead
Pass \`maxAttempts\` explicitly.
`;

describe("PreToolUse pre-edit hook", () => {
  let project: string;
  let runDir: string;
  const git = (...a: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: project });
  const run = (input: object, env: Record<string, string> = {}, raw?: string) => {
    const r = spawnSync("node", [HOOK], {
      input: raw ?? JSON.stringify({ cwd: project, session_id: "s1", ...input }),
      encoding: "utf8", cwd: project, timeout: 15_000,
      env: { ...process.env, CLAUDE_PROJECT_DIR: project, SEMANTIC_MEMORY_EDIT_HOOK: "1", ...env },
    });
    expect(r.status).toBe(0); // never blocks
    expect(r.stderr).toBe("");
    return r.stdout.trim() ? (JSON.parse(r.stdout).hookSpecificOutput as { hookEventName: string; additionalContext: string }) : null;
  };
  const edit = (file: string, tool = "Edit", sid = "s1") => ({ tool_name: tool, session_id: sid, tool_input: { file_path: join(project, file) } });

  beforeAll(async () => {
    project = await mkdtemp(join(tmpdir(), "sm-pre-edit-"));
    runDir = await mkdtemp(join(tmpdir(), "sm-pre-edit-run-"));
    await mkdir(join(project, ".documentation", "knowledge-base", "facts"), { recursive: true });
    await mkdir(join(project, ".documentation", "changelog"), { recursive: true });
    await mkdir(join(project, "src"), { recursive: true });
    await writeFile(join(project, "src", "retry.ts"), "export const retry = 1;\n");
    await writeFile(join(project, "src", "other.ts"), "export const other = 1;\n");
    await writeFile(join(project, ".documentation", "knowledge-base", "facts", "retry-429.md"), FACT);
    await writeFile(join(project, ".documentation", "guide.md"), "---\ntitle: Guide\npurpose: How the retry helper is wired.\n---\n# Guide\n\nSee `src/retry.ts`.\n");
    await writeFile(join(project, ".documentation", "changelog", "1.0.md"), "# 1.0\n\nChanged `src/retry.ts`.\n");
    await writeFile(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { "semantic-memory-docs": { command: "node", args: [CLI, "--notes", "./.documentation", "--read-only"] } } }));
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "init");
    const r = spawnSync("node", [CLI, "--notes", join(project, ".documentation"), "--reindex"], { encoding: "utf8", env: { ...process.env, SEMANTIC_MEMORY_RUN_DIR: runDir }, timeout: 120_000 });
    expect(r.status).toBe(0);
  }, 150_000);
  afterAll(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(runDir, { recursive: true, force: true });
  });

  it("the index save wrote the path -> docs sidecar", async () => {
    const side = JSON.parse(await readFile(join(project, ".documentation", ".semantic-sidekick-index", "code-refs.json"), "utf8"));
    expect(Object.keys(side.files)).toEqual(["src/retry.ts"]);
    expect(side.docs["knowledge-base/facts/retry-429.md"]).toMatchObject({ fact: true, instead: true });
  });

  it.each(["Edit", "Write", "MultiEdit"])("%s: shows the gotcha fact first, then the doc, never the changelog", (tool) => {
    const out = run(edit("src/retry.ts", tool, `s-${tool}`))!;
    expect(out.hookEventName).toBe("PreToolUse");
    const items = out.additionalContext.split("\n").filter((l) => l.startsWith("- "));
    expect(items).toHaveLength(2);
    expect(items[0]).toContain(".documentation/knowledge-base/facts/retry-429.md");
    expect(items[1]).toContain(".documentation/guide.md: How the retry helper is wired.");
    expect(out.additionalContext).not.toContain("changelog");
    expect(out.additionalContext).toContain('source="pre-edit"');
  });

  it("shows a file once per session", () => {
    expect(run(edit("src/retry.ts", "Edit", "once"))).not.toBeNull();
    expect(run(edit("src/retry.ts", "Edit", "once"))).toBeNull();
    expect(run(edit("src/retry.ts", "Edit", "once-2"))).not.toBeNull();
  });

  it("adds nothing for an uncited file, a note itself or a lockfile", () => {
    for (const f of ["src/other.ts", ".documentation/guide.md", "package-lock.json"]) expect(run(edit(f, "Edit", `x-${f}`))).toBeNull();
  });

  it("the off switch and outage-silence silence it", async () => {
    expect(run(edit("src/retry.ts", "Edit", "off"), { SEMANTIC_MEMORY_EDIT_HOOK: "0" })).toBeNull();
    expect(run(edit("src/retry.ts", "Edit", "unset"), { SEMANTIC_MEMORY_EDIT_HOOK: "" })).toBeNull(); // opt-in: off by default
    await mkdir(join(project, ".claude", ".semantic-memory"), { recursive: true });
    await writeFile(join(project, ".claude", ".semantic-memory", "mode"), "outage-silence");
    expect(run(edit("src/retry.ts", "Edit", "outage"))).toBeNull();
    await rm(join(project, ".claude", ".semantic-memory", "mode"));
    expect(run(edit("src/retry.ts", "Edit", "outage"))).not.toBeNull();
  });

  it("exits 0 quietly on bad input, a corrupt sidecar and a project that is not a repo", async () => {
    expect(run({}, {}, "not json")).toBeNull();
    expect(run({}, {}, "")).toBeNull();
    const side = join(project, ".documentation", ".semantic-sidekick-index", "code-refs.json");
    const good = await readFile(side, "utf8");
    await writeFile(side, "{corrupt");
    expect(run(edit("src/retry.ts", "Edit", "bad"))).toBeNull();
    await writeFile(side, good);
    const bare = await mkdtemp(join(tmpdir(), "sm-pre-edit-bare-"));
    try {
      const r = spawnSync("node", [HOOK], { input: JSON.stringify({ cwd: bare, session_id: "z", tool_name: "Edit", tool_input: { file_path: join(bare, "a.ts") } }), encoding: "utf8", cwd: bare, env: { ...process.env, CLAUDE_PROJECT_DIR: bare, SEMANTIC_MEMORY_EDIT_HOOK: "1" } });
      expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    } finally { await rm(bare, { recursive: true, force: true }); }
  });
});
