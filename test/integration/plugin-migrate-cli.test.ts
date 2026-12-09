import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// `normalize-config --to-plugin` through the built CLI, in a project with no local install (the plugin-only case).
const CLI = resolve(__dirname, "../../dist/cli/index.js");
const local = (notes: string, ...extra: string[]) => ({ command: "node", args: ["./node_modules/@theglitchking/semantic-memory/bin/semantic-memory", "--notes", notes, ...extra] });

describe("normalize-config --to-plugin (CLI)", () => {
  let proj: string;
  beforeEach(async () => { proj = await mkdtemp(join(tmpdir(), "pmc-")); });
  afterEach(async () => { await rm(proj, { recursive: true, force: true }); });
  const run = (...args: string[]) => spawnSync("node", [CLI, "normalize-config", "--to-plugin", ...args], { cwd: proj, encoding: "utf8", timeout: 30_000 });
  const mcp = async () => JSON.parse(await readFile(join(proj, ".mcp.json"), "utf8"));

  it("moves the project to the plugin servers, with a backup and the permission twins", async () => {
    await writeFile(join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { "semantic-memory": local("./.claude/.vault"), other: { command: "x" } } }));
    await mkdir(join(proj, ".claude"));
    await writeFile(join(proj, ".claude/settings.json"), JSON.stringify({ permissions: { allow: ["mcp__semantic-memory__search_hybrid"] } }));
    const dry = run("--dry-run");
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("remove .mcp.json entry semantic-memory");
    expect(Object.keys((await mcp()).mcpServers)).toContain("semantic-memory");
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(Object.keys((await mcp()).mcpServers)).toEqual(["other"]);
    expect(await readFile(join(proj, ".mcp.json.bak"), "utf8")).toContain("semantic-memory");
    const settings = JSON.parse(await readFile(join(proj, ".claude/settings.json"), "utf8"));
    expect(settings.permissions.allow).toEqual(["mcp__semantic-memory__search_hybrid", "mcp__plugin_semantic-memory_vault__search_hybrid"]);
  });

  it("refuses when an entry the plugin cannot replace would keep it standing down", async () => {
    const before = JSON.stringify({ mcpServers: { "semantic-memory": local("./.claude/.vault"), "semantic-vault": local("../elsewhere") } });
    await writeFile(join(proj, ".mcp.json"), before);
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("semantic-vault");
    expect(await readFile(join(proj, ".mcp.json"), "utf8")).toBe(before);
  });
});
