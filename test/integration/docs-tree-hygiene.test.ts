// docs-tree-hygiene Phase 2 (#110, #106): acceptance written before the code. `it.fails` cases become plain `it` in
// Phases 3-4 (the #110 fix, the #106 reporting); the plain `it` cases guard what must not change.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "../../src/mcp/server.js";
import { lintVault } from "../../src/core/lint.js";

const ROOT = join(import.meta.dirname, "..", "..");
const CLI = join(ROOT, "dist", "cli", "index.js");
const DOCS = join(ROOT, "test", "fixtures", "docs-vault");
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf-8", env: GIT_ENV });
const text = async (c: Client, name: string, args: Record<string, unknown> = {}) =>
  ((await c.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0].text;
const tmp: string[] = [];
afterAll(async () => Promise.all(tmp.map((d) => rm(d, { recursive: true, force: true }))));

/** A git repo with NO ignore rules whose `.documentation` holds the docs-vault fixture (+ extra files), committed. */
async function docsRepo(extra: Record<string, string> = {}) {
  const repo = await mkdtemp(join(tmpdir(), "dth-repo-"));
  tmp.push(repo);
  const notes = join(repo, ".documentation");
  await cp(DOCS, notes, { recursive: true });
  for (const [p, c] of Object.entries(extra)) await writeFile(join(notes, p), c);
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  return { repo, notes };
}

async function stdioClient(notes: string) {
  const client = new Client({ name: "t", version: "1" });
  await client.connect(new StdioClientTransport({ command: "node", args: [CLI, "--notes", notes, "--read-only", "--wait-for-ready"], env: { ...process.env } as Record<string, string> }));
  return client;
}

describe("#110: a read-only server leaves a git-tracked docs tree clean (real entry point, no root .gitignore)", () => {
  it.fails("stdio: searches, read_note and get_stats leave git status empty and create no .claude/", async () => {
    const { repo, notes } = await docsRepo();
    const client = await stdioClient(notes);
    try {
      const hits = JSON.parse(await text(client, "search_semantic", { query: "log rotation" }));
      await text(client, "search_hybrid", { query: "log rotation" });
      await text(client, "search_text", { pattern: "rotation" });
      await text(client, "get_stats");
      await text(client, "read_note", { path: hits[0].path });
    } finally {
      await client.close();
    }
    expect(git(repo, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(existsSync(join(notes, ".claude"))).toBe(false);
  }, 240_000);

  it.fails("federated: a source's index under the primary's sources/ dir is self-ignoring too", async () => {
    const src = await mkdtemp(join(tmpdir(), "dth-src-"));
    tmp.push(src);
    await cp(DOCS, src, { recursive: true });
    const { repo, notes } = await docsRepo({ "vault.schema.yml": `federation:\n  related_repos: false\n  sources:\n    - {label: other, path: ${src}}\n` });
    const client = await stdioClient(notes);
    try {
      await text(client, "search_hybrid", { query: "log rotation" }); // opens the source and starts its first build
      const sources = join(notes, ".semantic-sidekick-index", "sources");
      const deadline = Date.now() + 150_000;
      while (!(existsSync(sources) && readdirSync(sources).length > 0) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
      expect(existsSync(sources)).toBe(true); // the source index really was built here
      await new Promise((r) => setTimeout(r, 4000)); // let its save land
      await text(client, "search_hybrid", { query: "log rotation" });
    } finally {
      await client.close();
    }
    expect(git(repo, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(existsSync(join(notes, ".claude"))).toBe(false);
  }, 300_000);
});

describe("#106: documents search can never return are reported with their reason", () => {
  let vault: string;
  const LINE = "not searchable: 3 (generated 1, path_class.exclude 1, results.exclude 1)";
  beforeAll(async () => {
    vault = await mkdtemp(join(tmpdir(), "dth-unsearchable-"));
    tmp.push(vault);
    await mkdir(join(vault, "excluded"));
    await mkdir(join(vault, "results-only"));
    await writeFile(join(vault, "vault.schema.yml"), `path_class:\n  exclude: ["excluded/**"]\nresults:\n  exclude: ["results-only/**"]\n`);
    await writeFile(join(vault, "keep.md"), "---\ntitle: Keep\n---\n# Keep\n\nOrdinary searchable note about heron migration.\n");
    await writeFile(join(vault, "gen.md"), "---\ntitle: Gen\ngenerated: true\n---\n# Gen\n\nGenerated hub.\n");
    await writeFile(join(vault, "excluded", "x.md"), "# X\n\nExcluded by path_class.\n");
    await writeFile(join(vault, "results-only", "r.md"), "# R\n\nExcluded from results only.\n");
  });
  const cli = (...a: string[]) => spawnSync("node", [CLI, "--notes", vault, ...a], { encoding: "utf-8" });

  it.fails("--reindex prints one line per reason with counts", () => {
    const r = cli("--reindex");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(LINE);
  }, 180_000);

  it.fails("--stats prints the same line; --stats --verbose lists each path with its reason", () => {
    const plain = cli("--stats");
    expect(plain.status, plain.stderr).toBe(0);
    expect(plain.stdout).toContain(LINE);
    const verbose = cli("--stats", "--verbose");
    expect(verbose.status, verbose.stderr).toBe(0);
    const lines = verbose.stdout.split("\n");
    for (const [path, reason] of [["gen.md", "generated"], ["excluded/x.md", "path_class.exclude"], ["results-only/r.md", "results.exclude"]]) {
      expect(lines.some((l) => l.includes(path) && l.includes(reason)), `${path} -> ${reason}`).toBe(true);
    }
    expect(lines.some((l) => l.includes("keep.md"))).toBe(false);
  }, 60_000);

  it("guard: plain --stats keeps its four existing lines", () => {
    const r = cli("--stats");
    expect(r.stdout).toMatch(/^Notes: 4\nChunks: \d+\nWikilinks: \d+\nTags: \d+ unique/);
  }, 60_000);

  async function getStats() {
    const server = await createServer(vault, { watch: false, waitForReady: true, readOnly: true, telemetry: false });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(ct);
    try {
      return { stats: JSON.parse(await text(client, "get_stats")), hits: JSON.parse(await text(client, "search_hybrid", { query: "heron migration" })) };
    } finally {
      await client.close();
    }
  }

  it.fails("get_stats gains unsearchable: {generated, exclude, resultsExclude} counts", async () => {
    const { stats } = await getStats();
    expect(stats.unsearchable).toMatchObject({ generated: 1, exclude: 1, resultsExclude: 1 });
  }, 120_000);

  it("guard: get_stats keeps its fields and content[0] of search_hybrid stays a plain JSON array", async () => {
    const { stats, hits } = await getStats();
    expect(stats).toMatchObject({ totalNotes: expect.any(Number), totalChunks: expect.any(Number), indexState: "ready" });
    expect(Array.isArray(hits)).toBe(true);
    expect(hits.map((h: { path: string }) => h.path)).toContain("keep.md");
    for (const gone of ["gen.md", "excluded/x.md", "results-only/r.md"]) expect(hits.map((h: { path: string }) => h.path)).not.toContain(gone);
  }, 120_000);

  describe("lint: generated_but_findable", () => {
    const findable = async (fm: string) => {
      const d = await mkdtemp(join(tmpdir(), "dth-lint-"));
      tmp.push(d);
      await writeFile(join(d, "hub.md"), `---\ntitle: Hub\ntype: note\nstatus: active\nsources: [x]\ngenerated: true\n${fm}---\nbody\n`);
      return (await lintVault(d)).findings.filter((f) => (f.rule as string) === "generated_but_findable");
    };
    for (const field of ["purpose: how the hub is used", "symptoms: [{user_phrase: \"it is down\"}]", "keywords: [hub]"]) {
      it.fails(`a generated doc with ${field.split(":")[0]} gets one warn finding naming the field`, async () => {
        const f = await findable(`${field}\n`);
        expect(f).toHaveLength(1);
        expect(f[0].severity).toBe("warn");
        expect(f[0].message).toContain(field.split(":")[0]);
      });
    }
    it("guard: a generated doc without those fields gets none", async () => {
      expect(await findable("")).toEqual([]);
    });
  });
});
