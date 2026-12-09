import { describe, it, expect, afterAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../../src/mcp/server.js";

const FIXTURE = join(import.meta.dirname, "..", "fixtures", "code-graph-vault");
const CLI = join(import.meta.dirname, "..", "..", "dist", "cli", "index.js");

/** #119 acceptance on the plugin's own fixture: the graph arm and entity probes gate `eval --check`. */
describe("eval --check on the graph arm", () => {
  let dir = "";
  afterAll(async () => dir && (await rm(dir, { recursive: true, force: true })));

  it("passes an unchanged rerun; a planted link change and a removed entity card each fail it", async () => {
    dir = await mkdtemp(join(tmpdir(), "sp-eval-graph-"));
    await cp(FIXTURE, dir, { recursive: true });
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    git("init", "-q"); git("config", "user.email", "e@example.invalid"); git("config", "user.name", "e"); git("add", "-A"); git("commit", "-q", "-m", "fixture");
    const notes = join(dir, ".documentation");
    const evalDir = join(dir, "evaldir");
    writeFileSync(join(dir, "set.jsonl"), [
      { id: "q1", tier: "exact", q: "What does scripts/ci/guards.sh enforce?", facets: ["guards"] },
      { id: "q2", tier: "exact", q: "How are expired tokens purged?", facets: ["purge_expired_tokens"] },
    ].map((r) => JSON.stringify(r)).join("\n") + "\n");
    mkdirSync(evalDir);
    writeFileSync(join(evalDir, "entities.json"), JSON.stringify([{ name: "scripts/ci/guards.sh", path: "scripts/ci/guards.sh" }]));
    await createServer(notes, { watch: false, waitForReady: true });

    const run = (...a: string[]) => spawnSync("node", [CLI, "eval", "--notes", notes, "--set", join(dir, "set.jsonl"), "--dir", evalDir, "--no-oracle", ...a], { encoding: "utf-8" });
    expect(run("--baseline").status).toBe(0);
    const base = JSON.parse(readFileSync(join(evalDir, "baseline.json"), "utf-8"));
    expect(base.graph.entities).toEqual({ "scripts/ci/guards.sh": true });
    expect(base.graph.paths).toHaveLength(0); // the fixture's docs link to nothing: no connected pair to freeze

    expect(run("--check").status).toBe(0);

    // a planted link change
    const doc = join(notes, "operational", "ci-guards.md");
    const original = readFileSync(doc, "utf-8");
    appendFileSync(doc, "\nSee also [cert renewal](cert-renewal-a.md).\n");
    const link = run("--check");
    expect(link.status).toBe(1);
    expect(link.stderr).toMatch(/graph forwardlinks: FAIL/);
    writeFileSync(doc, original);

    // a removed entity card: the script it points at is gone
    git("rm", "-q", "scripts/ci/guards.sh");
    const card = run("--check");
    expect(card.status).toBe(1);
    expect(card.stderr).toMatch(/entity cards: FAIL, lost scripts\/ci\/guards.sh/);
  }, 240_000);

  it("freezes graph_path pairs in the baseline, re-checks those, and warns when the project has no .git", async () => {
    const vault = await mkdtemp(join(tmpdir(), "sp-eval-nogit-"));
    try {
      await cp(join(import.meta.dirname, "..", "fixtures", "docs-vault"), vault, { recursive: true, filter: (s) => !s.includes(".semantic-sidekick-index") });
      writeFileSync(join(vault, "set.jsonl"), JSON.stringify({ id: "q1", tier: "exact", q: "How is the ingest pipeline structured?", facets: ["ingest"] }) + "\n");
      await createServer(vault, { watch: false, waitForReady: true });
      const run = (...a: string[]) => spawnSync("node", [CLI, "eval", "--notes", vault, "--set", join(vault, "set.jsonl"), "--dir", join(vault, "ev"), "--no-oracle", ...a], { encoding: "utf-8" });
      const base = run("--baseline", "--json");
      expect(base.status).toBe(0);
      expect(JSON.parse(base.stdout).warnings).toEqual([expect.stringMatching(/no \.git at the project root.*entity cards and code grounding are off/)]);
      expect(base.stderr).toMatch(/warning: no \.git/);
      const frozen = JSON.parse(readFileSync(join(vault, "ev", "baseline.json"), "utf-8")).graph.paths;
      expect(frozen.length).toBeGreaterThan(0);
      expect(frozen.every((p: any) => p.found && p.real && p.shortest)).toBe(true);
      expect(run("--check").status).toBe(0);
    } finally {
      await rm(vault, { recursive: true, force: true });
    }
  }, 240_000);
});
