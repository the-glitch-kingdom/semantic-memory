import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../src/mcp/server.js";
import { loadFederation } from "../../src/core/federation.js";
import { cleanupTempDir } from "../setup.js";

// #105: the standard install layout is a read-write vault (.claude/.vault) next to a read-only docs tree (.documentation).
// One federated list over both must work through search_hybrid and the prompt hook.

const ROOT = resolve(import.meta.dirname, "..", "..");
const HOOK = join(ROOT, "hooks", "vault-context.js");
const CLI = join(ROOT, "dist", "cli", "index.js");

const DOCS_ONLY_Q = "how do we rotate the zephyr signing key?";
const VAULT_ONLY_Q = "what did we decide about the marmalade cache eviction?";
const BOTH_Q = "how do we configure the quartz retry backoff?";

// Decay tilts hybrid toward BM25 as dates age; these fixtures carry no last_verified, and decay is off in every tree so the order cannot drift with the calendar.
const NO_DECAY = "decay:\n  enabled: false\n";

/** A project with .git (so projectRoot finds it), a vault and a docs tree, each with a doc for BOTH_Q. */
async function makeProject(vaultSchema: string, docsSchema = "") {
  const project = await mkdtemp(join(tmpdir(), "sm-vdf-"));
  const vault = join(project, ".claude", ".vault");
  const docs = join(project, ".documentation");
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(vault, { recursive: true });
  await mkdir(join(docs, "runbooks"), { recursive: true });
  await writeFile(join(vault, "vault.schema.yml"), NO_DECAY + vaultSchema);
  await writeFile(join(docs, "vault.schema.yml"), NO_DECAY + docsSchema);
  await writeFile(join(vault, "marmalade-cache.md"), "# Marmalade cache eviction\n\nWe decided the marmalade cache evicts least recently used entries first, after the incident.\n");
  await writeFile(join(vault, "quartz-retry-notes.md"), "# Quartz retry notes\n\nMy notes on the quartz retry backoff: we configure it with a base delay and jitter.\n");
  await writeFile(join(docs, "runbooks", "rotate-zephyr-key.md"), "# Rotating the zephyr signing key\n\nTo rotate the zephyr signing key, run the zephyr rotate command and restart the relay.\n");
  await writeFile(join(docs, "runbooks", "quartz-retry-backoff.md"), "# Configuring the quartz retry backoff\n\nConfigure the quartz retry backoff in quartz.toml: set retry.base and retry.max, then reload.\n");
  await writeFile(join(docs, "README.md"), "# Docs\n\nIndex of runbooks.\n");
  return { project, vault, docs };
}

async function connect(notes: string, readOnly = false) {
  const server = await createServer(notes, { watch: false, waitForReady: true, readOnly });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: "vdf", version: "1.0.0" });
  await client.connect(ct);
  const hybrid = async (query: string, limit = 8): Promise<any[]> => {
    const res: any = await client.callTool({ name: "search_hybrid", arguments: { query, limit } });
    return JSON.parse(res.content[0].text);
  };
  /** Federated sources index in the background: ask until `label` answers. */
  const until = async (label: string) => {
    for (const end = Date.now() + 120_000; Date.now() < end; await new Promise((ok) => setTimeout(ok, 300))) {
      if ((await hybrid(BOTH_Q)).some((r) => r.source === label)) return;
    }
    throw new Error(`source ${label} never answered`);
  };
  return { server, client, hybrid, until };
}

describe("vault + docs tree in one list (guard: today's schema-listed source)", () => {
  const dirs: string[] = [];
  afterAll(async () => { await Promise.all(dirs.map(cleanupTempDir)); });

  it("vault primary, docs listed in federation.sources: one labelled list, a docs-only answer can rank #1", async () => {
    const p = await makeProject("federation:\n  sources:\n    - {label: docs, path: ../../.documentation}\n");
    dirs.push(p.project);
    const s = await connect(p.vault);
    try {
      await s.until("docs");
      const docsOnly = await s.hybrid(DOCS_ONLY_Q);
      expect(docsOnly[0].path).toBe("runbooks/rotate-zephyr-key.md");
      expect(docsOnly[0].source).toBe("docs");
      const vaultOnly = await s.hybrid(VAULT_ONLY_Q);
      expect(vaultOnly[0].path).toBe("marmalade-cache.md");
      expect(vaultOnly[0].source).toBe("primary");
      const both = await s.hybrid(BOTH_Q);
      expect(new Set(both.map((r) => r.source))).toEqual(new Set(["primary", "docs"]));
    } finally {
      await s.client.close();
    }
  }, 240_000);

  it("docs tree as a --read-only primary, vault as a source: its index lands under sources/, self-ignored", async () => {
    const p = await makeProject("", "federation:\n  sources:\n    - {label: vault, path: ../.claude/.vault}\n");
    dirs.push(p.project);
    const s = await connect(p.docs, true);
    try {
      await s.until("vault");
      const vaultOnly = await s.hybrid(VAULT_ONLY_Q);
      expect(vaultOnly[0].path).toBe("marmalade-cache.md");
      expect(vaultOnly[0].source).toBe("vault");
      const docsOnly = await s.hybrid(DOCS_ONLY_Q);
      expect(docsOnly[0].path).toBe("runbooks/rotate-zephyr-key.md");
      expect(existsSync(join(p.docs, ".semantic-sidekick-index", "sources"))).toBe(true);
      expect(existsSync(join(p.docs, ".semantic-sidekick-index", ".gitignore"))).toBe(true);
      expect(existsSync(join(p.vault, ".semantic-sidekick-index", "sources"))).toBe(false); // the source folder itself is never written
    } finally {
      await s.client.close();
    }
  }, 240_000);
});

describe("federation.project_docs: the project's docs tree joins as source `docs`", () => {
  const dirs: string[] = [];
  afterAll(async () => { await Promise.all(dirs.map(cleanupTempDir)); });
  const labels = async (schema: string) => {
    const p = await makeProject(schema);
    dirs.push(p.project);
    return { p, labels: loadFederation(p.vault).sources.map((x) => x.label) };
  };

  it("true with no sources entry adds docs", async () => {
    const { p, labels: l } = await labels("federation:\n  project_docs: true\n");
    expect(l).toEqual(["docs"]);
    const s = await connect(p.vault);
    try {
      await s.until("docs");
      expect((await s.hybrid(DOCS_ONLY_Q))[0]).toMatchObject({ path: "runbooks/rotate-zephyr-key.md", source: "docs" });
    } finally {
      await s.client.close();
    }
  }, 240_000);
  it("is also found when the vault's docs_root points elsewhere (hewtd config)", async () => {
    const p = await makeProject("federation:\n  project_docs: true\n");
    dirs.push(p.project);
    await mkdir(join(p.project, "handbook"));
    await writeFile(join(p.project, ".claude", "hit-em-with-the-docs.json"), JSON.stringify({ docs_root: "handbook" }));
    expect(loadFederation(p.vault).sources.map((x) => x.path)).toEqual([join(p.project, "handbook")]);
  });
  it("false or absent: not added", async () => {
    expect((await labels("federation:\n  project_docs: false\n")).labels).toEqual([]);
    expect((await labels("")).labels).toEqual([]);
  });
  it("also listed in sources (any label): one source, not two", async () => {
    const { labels: l } = await labels("federation:\n  project_docs: true\n  sources:\n    - {label: handbook, path: ../../.documentation}\n");
    expect(l).toEqual(["handbook"]);
  });
});

describe("prompt hook: one calibrated list when the vault federates the docs tree", () => {
  let project: string;
  let vault: string;
  const cliSearch = (...args: string[]) => {
    const r = spawnSync("node", [CLI, "search", "--notes", vault, ...args], { encoding: "utf8", timeout: 240_000 });
    if (r.status !== 0) throw new Error(`search failed: ${r.stderr}`);
    return JSON.parse(r.stdout) as { path: string; source?: string }[];
  };
  const runHook = (prompt: string) => {
    const r = spawnSync("node", [HOOK], {
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: project, prompt }),
      encoding: "utf8",
      cwd: project,
      env: { ...process.env, SEMANTIC_MEMORY_INJECT_MIN_SCORE: "0.01" }, // a low gate keeps the test about the merge, not score tuning
      timeout: 120_000,
    });
    if (r.status !== 0) throw new Error(`hook exited ${r.status}: ${r.stderr}`);
    return (JSON.parse(r.stdout)?.hookSpecificOutput?.additionalContext ?? "") as string;
  };
  const hookHits = (ctx: string) => [...ctx.matchAll(/`([^`]+\.md)` \(([^,)]+)/g)].map((m) => ({ path: m[1], label: m[2] }));

  beforeAll(async () => {
    const p = await makeProject("federation:\n  sources:\n    - {label: docs, path: ../../.documentation}\n");
    ({ project, vault } = p);
    dirs.push(project);
    const mcp = { "semantic-vault": ["--notes", "./.claude/.vault"], "semantic-sidekick": ["--notes", "./.documentation", "--read-only"] };
    await writeFile(join(project, ".mcp.json"), JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(mcp).map(([n, a]) => [n, { command: "node", args: [CLI, ...a] }])) }));
    cliSearch("--source", "primary", "--source", "docs", "warm"); // build both indexes now: the hook's per-call cap is 30 s
    spawnSync("node", [CLI, "--notes", p.docs, "--reindex"], { timeout: 240_000 });
  }, 600_000);
  const dirs: string[] = [];
  afterAll(async () => { await Promise.all(dirs.map(cleanupTempDir)); });

  it("lists the federated answer in search_hybrid's order, labelled with the federation's labels, not raw-score merged per server", () => {
    const expected = cliSearch("--source", "primary", "--source", "docs", "--limit", "8", BOTH_Q).slice(0, 3);
    expect(new Set(expected.map((h) => h.source))).toEqual(new Set(["primary", "docs"])); // both trees hold a near-answer
    const got = hookHits(runHook(BOTH_Q));
    expect(got.map((h) => h.path)).toEqual(expected.map((h) => h.path));
    // docs hits carry the federation's label (`docs`), not the server name (`semantic-sidekick`); a vault hit's label is the hook's to choose
    expect(got.filter((_, i) => expected[i].source === "docs").map((h) => h.label)).toEqual(expected.filter((h) => h.source === "docs").map(() => "docs"));
  }, 300_000);
});

describe("prompt hook: no federation keeps the per-server search", () => {
  it("a vault that does not list the docs tree labels hits by server name", async () => {
    const { project, vault, docs } = await makeProject("");
    try {
      for (const notes of [vault, docs]) spawnSync("node", [CLI, "--notes", notes, "--reindex"], { timeout: 240_000 }); // plain search needs a built index
      const mcp = { "semantic-vault": ["--notes", "./.claude/.vault"], "semantic-sidekick": ["--notes", "./.documentation", "--read-only"] };
      await writeFile(join(project, ".mcp.json"), JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(mcp).map(([n, a]) => [n, { command: "node", args: [CLI, ...a] }])) }));
      const r = spawnSync("node", [HOOK], {
        input: JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: project, prompt: BOTH_Q }),
        encoding: "utf8", cwd: project, env: { ...process.env, SEMANTIC_MEMORY_INJECT_MIN_SCORE: "0.01" }, timeout: 240_000,
      });
      const ctx: string = JSON.parse(r.stdout)?.hookSpecificOutput?.additionalContext ?? "";
      expect(ctx).toMatch(/\(semantic-sidekick/);
      expect(ctx).not.toMatch(/\(docs/);
    } finally {
      await cleanupTempDir(project);
    }
  }, 300_000);
});
