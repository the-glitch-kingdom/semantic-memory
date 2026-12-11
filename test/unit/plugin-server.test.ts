import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, readFile, cp, lstat } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// @ts-expect-error plain JS hook module
import { pluginSources } from "../../hooks/reconcile.js";

const REPO = resolve(__dirname, "../..");
const semantic = (notes: string, extra: string[] = []) => ({ command: "node", args: ["x", "--notes", notes, ...extra] });

let proj: string;
let cfg: string;
beforeEach(async () => {
  proj = await mkdtemp(join(tmpdir(), "ps-proj-"));
  cfg = await mkdtemp(join(tmpdir(), "ps-cfg-"));
});
afterEach(async () => {
  await rm(proj, { recursive: true, force: true });
  await rm(cfg, { recursive: true, force: true });
});
const env = () => ({ CLAUDE_PLUGIN_ROOT: REPO, CLAUDE_CONFIG_DIR: cfg, HOME: cfg });
const writeMcp = (servers: Record<string, unknown>) => writeFile(join(proj, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
async function enableHewtd() {
  await mkdir(join(proj, ".documentation"), { recursive: true });
  await mkdir(join(proj, ".claude"), { recursive: true });
  await writeFile(join(proj, ".claude/settings.json"), JSON.stringify({ enabledPlugins: { "hit-em-with-the-docs@m": true } }));
}

describe("pluginSources: which plugin servers serve a project", () => {
  it("serves nothing outside the plugin (no CLAUDE_PLUGIN_ROOT)", () => {
    expect(pluginSources(proj, { HOME: cfg })).toEqual([]);
  });

  it("a fresh project gets the vault server under its plugin tool name", () => {
    expect(pluginSources(proj, env())).toEqual([
      { key: "vault", name: "plugin_semantic-memory_vault", path: join(proj, ".claude/.vault"), readOnly: false },
    ]);
  });

  it("docs whenever .documentation exists", async () => {
    await mkdir(join(proj, ".documentation"));
    expect(pluginSources(proj, env()).map((s: any) => [s.key, s.name, s.readOnly])).toEqual([
      ["vault", "plugin_semantic-memory_vault", false],
      ["docs", "plugin_semantic-memory_docs", true],
    ]);
  });

  it.each([
    ["semantic-memory", "./.claude/.vault"],
    ["semantic-vault", "../elsewhere"],
    ["semantic-memory-docs", "./.documentation"],
  ])("stands down when .mcp.json has its own %s server", async (name, notes) => {
    await enableHewtd();
    await writeMcp({ [name]: semantic(notes) });
    expect(pluginSources(proj, env())).toEqual([]);
  });

  it("other .mcp.json servers do not count", async () => {
    await writeMcp({ github: { command: "gh-mcp" }, "semantic-thing": { command: "x" } });
    expect(pluginSources(proj, env()).map((s: any) => s.key)).toEqual(["vault"]);
  });

  it("a server switched off in /mcp (~/.claude.json disabledMcpServers) is left out", async () => {
    await enableHewtd();
    await writeFile(join(cfg, ".claude.json"), JSON.stringify({ projects: { [proj]: { disabledMcpServers: ["plugin:semantic-memory:vault"] } } }));
    expect(pluginSources(proj, env()).map((s: any) => s.key)).toEqual(["docs"]);
  });
});

// Talks MCP to bin/plugin-server.js over stdio: initialize, then tools/list.
function handshake(script: string, args: string[], extraEnv: Record<string, string>, timeoutMs = 20_000) {
  return new Promise<{ init: any; tools: any[]; stderr: string }>((res, rej) => {
    const p = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...extraEnv }, cwd: proj });
    let out = "";
    let asked = 0;
    let stderr = "";
    const timer = setTimeout(() => { p.kill(); rej(new Error(`no answer: ${stderr}`)); }, timeoutMs);
    p.stderr.on("data", (d) => (stderr += d));
    p.stdout.on("data", (d) => {
      out += d;
      const msgs = out.split("\n").slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)); // complete lines only: a long tools/list arrives in chunks
      if (msgs.length === 1 && msgs[0].id === 1 && !asked++) p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
      if (msgs.length >= 2) { clearTimeout(timer); p.kill(); res({ init: msgs[0].result, tools: msgs[1].result.tools, stderr }); }
    });
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) + "\n");
  });
}

describe("bin/plugin-server.js", () => {
  it("stands down with zero tools when the project's .mcp.json has its own semantic server", async () => {
    await writeMcp({ "semantic-memory": semantic("./.claude/.vault") });
    const r = await handshake(join(REPO, "bin/plugin-server.js"), ["vault"], { ...env(), CLAUDE_PROJECT_DIR: proj });
    expect(r.init.serverInfo.name).toBe("semantic-memory");
    expect(r.tools).toEqual([]);
    expect(existsSync(join(proj, ".claude/.vault"))).toBe(false);
  });

  it("docs with no .documentation: zero tools, quietly", async () => {
    const r = await handshake(join(REPO, "bin/plugin-server.js"), ["docs"], { ...env(), CLAUDE_PROJECT_DIR: proj });
    expect(r.tools).toEqual([]);
    expect(r.init.instructions).toBeUndefined();
  });

  // A plugin root as Claude Code installs it: no node_modules. The fake dist records the argv it was handed.
  async function fakeRoot() {
    const root = join(cfg, "plugin");
    await mkdir(join(root, "bin"), { recursive: true });
    await mkdir(join(root, "hooks"), { recursive: true });
    await mkdir(join(root, "dist/cli"), { recursive: true });
    await cp(join(REPO, "bin/plugin-server.js"), join(root, "bin/plugin-server.js"));
    await cp(join(REPO, "hooks/reconcile.js"), join(root, "hooks/reconcile.js"));
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "fake", version: "9.9.9", type: "module", dependencies: {}, scripts: { postinstall: "touch POSTINSTALL_RAN" } }));
    await writeFile(join(root, "dist/cli/index.js"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(cfg, "argv.json"))}, JSON.stringify(process.argv.slice(2)));\nprocess.exit(0);\n`);
    return root;
  }

  it("first start: installs the dependencies into CLAUDE_PLUGIN_DATA without the package scripts, links them, starts serve", async () => {
    const root = await fakeRoot();
    const data = join(cfg, "data");
    const p = spawn(process.execPath, [join(root, "bin/plugin-server.js"), "vault"], {
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: proj, CLAUDE_CONFIG_DIR: cfg, HOME: cfg, SEMANTIC_MEMORY_SHARED: "0" },
      cwd: proj,
    });
    const code = await new Promise((r) => p.on("exit", r));
    expect(code).toBe(0);
    expect(JSON.parse(await readFile(join(cfg, "argv.json"), "utf8"))).toEqual(["serve", "--notes", join(proj, ".claude/.vault")]);
    expect(existsSync(join(proj, ".claude/.vault"))).toBe(true);
    expect((await readFile(join(data, "install.status"), "utf8")).trim()).toBe("0");
    expect(JSON.parse(await readFile(join(data, "package.json"), "utf8")).scripts).toBeUndefined();
    expect(existsSync(join(root, "POSTINSTALL_RAN")) || existsSync(join(data, "POSTINSTALL_RAN"))).toBe(false);
    expect((await lstat(join(root, "node_modules"))).isSymbolicLink()).toBe(true);
    expect(existsSync(join(data, ".installing"))).toBe(false);
  }, 60_000);

  // The built package as the plugin: default is the shared daemon (a socket in the run directory), =0 a server of its own.
  const real = (extra: Record<string, string>) =>
    handshake(join(REPO, "bin/plugin-server.js"), ["vault"], {
      CLAUDE_PLUGIN_ROOT: REPO, CLAUDE_PROJECT_DIR: proj, CLAUDE_CONFIG_DIR: cfg, HOME: cfg,
      SEMANTIC_MEMORY_DAEMON_IDLE_MS: "300", SEMANTIC_MEMORY_CONTEXT_IDLE_MS: "50", ...extra,
    }, 60_000);

  it("serves through the shared daemon by default, and SEMANTIC_MEMORY_SHARED=0 gives a dedicated server", async () => {
    const run = join(cfg, "run");
    const shared = await real({ SEMANTIC_MEMORY_RUN_DIR: run });
    expect(shared.tools.length).toBeGreaterThan(30);
    expect(shared.init.instructions).toContain("indexes");
    expect(readdirSync(run).some((f) => f.endsWith(".sock") || f.endsWith(".log"))).toBe(true);
    const run2 = join(cfg, "run2");
    const dedicated = await real({ SEMANTIC_MEMORY_RUN_DIR: run2, SEMANTIC_MEMORY_SHARED: "0" });
    expect(dedicated.tools.length).toBe(shared.tools.length);
    expect(existsSync(run2)).toBe(false);
  }, 90_000);

  const launch = (root: string, data: string, extra: Record<string, string> = {}) =>
    handshake(join(root, "bin/plugin-server.js"), ["vault"], {
      CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: proj, CLAUDE_CONFIG_DIR: cfg, HOME: cfg, ...extra,
    }, 30_000);

  it("standing down, the vault server still installs and links the dependencies (for the plugin's CLI)", async () => {
    const root = await fakeRoot();
    await writeMcp({ "semantic-memory": semantic("./.claude/.vault") });
    const r = await launch(root, join(cfg, "data"), { SEMANTIC_MEMORY_DEPS_WAIT_MS: "20000" });
    expect(r.tools).toEqual([]);
    expect(r.init.instructions).toBeUndefined();
    expect((await lstat(join(root, "node_modules"))).isSymbolicLink()).toBe(true);
    expect(existsSync(join(cfg, "argv.json"))).toBe(false); // never handed over to serve
  });

  it("a failed install is reported as failed, with npm's exit code and the log", async () => {
    const root = await fakeRoot();
    const bin = join(cfg, "fakebin");
    await mkdir(bin);
    await writeFile(join(bin, "npm"), "#!/bin/sh\necho boom\nexit 3\n", { mode: 0o755 });
    const r = await launch(root, join(cfg, "data"), { PATH: `${bin}:/usr/bin:/bin`, SEMANTIC_MEMORY_DEPS_WAIT_MS: "5000" });
    expect(r.tools).toEqual([]);
    expect(r.init.instructions).toMatch(/could not install its dependencies \(npm exit 3; log: .*install\.log\)/);
    expect(await readFile(join(cfg, "data/install.log"), "utf8")).toContain("boom");
    expect(existsSync(join(cfg, "data/.installing"))).toBe(false);
  });

  it("install still running past the wait: zero tools, instructions say to reconnect in /mcp", async () => {
    const root = await fakeRoot();
    const data = join(cfg, "data");
    await mkdir(join(data, ".installing"), { recursive: true }); // another session holds the install lock
    const r = await handshake(join(root, "bin/plugin-server.js"), ["vault"], {
      CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: proj, CLAUDE_CONFIG_DIR: cfg, HOME: cfg, SEMANTIC_MEMORY_DEPS_WAIT_MS: "0",
    });
    expect(r.tools).toEqual([]);
    expect(r.init.instructions).toMatch(/installing its dependencies.*\/mcp/s);
    expect(existsSync(join(root, "node_modules"))).toBe(false);
  });
});

describe("hooks follow the plugin servers (no .mcp.json)", () => {
  const saved = { ...process.env };
  beforeEach(async () => {
    Object.assign(process.env, env());
    await enableHewtd();
    await mkdir(join(proj, ".claude/.vault"), { recursive: true });
    await mkdir(join(proj, ".documentation/features"), { recursive: true });
  });
  afterEach(() => {
    for (const k of ["CLAUDE_PLUGIN_ROOT", "CLAUDE_CONFIG_DIR", "HOME"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("findNotesSources and vaultTool name the plugin servers", async () => {
    // @ts-expect-error plain JS hook module
    const { findNotesSources, vaultTool } = await import("../../hooks/vault-context.js");
    expect(findNotesSources(proj, { configuredOnly: true })).toEqual([
      { name: "plugin_semantic-memory_vault", path: join(proj, ".claude/.vault"), readOnly: false },
      { name: "plugin_semantic-memory_docs", path: join(proj, ".documentation"), readOnly: true },
    ]);
    expect(vaultTool(proj, "synthesize_note")).toBe("mcp__plugin_semantic-memory_vault__synthesize_note");
  });

  it("doc-search-redirect points a zero-match prose docs grep at the plugin docs server", async () => {
    // @ts-expect-error plain JS hook module
    const { decide } = await import("../../hooks/doc-search-redirect.js");
    const input = { hook_event_name: "PostToolUse", tool_name: "Grep", cwd: proj, session_id: "s1", tool_input: { pattern: "rotate the key", path: ".documentation" }, tool_response: { numFiles: 0, filenames: [] } };
    const ctx = await decide(input, {}, async () => [{ path: "a.md", score: 0.7, snippet: "x" }]);
    expect(ctx).toContain("mcp__plugin_semantic-memory_docs__search_hybrid");
  });

  it("usage capture attributes a plugin search tool call to its source", async () => {
    // @ts-expect-error plain JS hook module
    const { classify } = await import("../../hooks/usage-capture.js");
    // @ts-expect-error plain JS hook module
    const { findNotesSources } = await import("../../hooks/vault-context.js");
    const c = await classify(
      { tool_name: "mcp__plugin_semantic-memory_vault__search_hybrid", tool_input: { query: "q" } },
      proj,
      findNotesSources(proj, { configuredOnly: true }),
    );
    expect(c?.kind).toBe("search");
    expect(c?.source.name).toBe("plugin_semantic-memory_vault");
  });

  it("with the vault server switched off in /mcp the hooks use no plugin source (never the docs folder as write path)", async () => {
    await writeFile(join(cfg, ".claude.json"), JSON.stringify({ projects: { [proj]: { disabledMcpServers: ["plugin:semantic-memory:vault"] } } }));
    // @ts-expect-error plain JS hook module
    const { findNotesSources } = await import("../../hooks/vault-context.js");
    expect(findNotesSources(proj, { configuredOnly: true })).toEqual([]);
  });

  it("a project with its own .mcp.json semantic server keeps it, no plugin sources", async () => {
    await writeMcp({ "semantic-vault": semantic("./.claude/.vault") });
    // @ts-expect-error plain JS hook module
    const { findNotesSources, vaultTool } = await import("../../hooks/vault-context.js");
    expect(findNotesSources(proj, { configuredOnly: true }).map((s: any) => s.name)).toEqual(["semantic-vault"]);
    expect(vaultTool(proj, "x")).toBe("mcp__semantic-vault__x");
  });
});
