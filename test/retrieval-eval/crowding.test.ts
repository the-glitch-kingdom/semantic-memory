import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startEval } from "./harness.js";
import { openSearch } from "../../src/cli/search.js";
import { cleanupTempDir } from "../setup.js";

/**
 * #111 crowding (our own fixture, no repro attached): one canonical runbook plus four short, correct, same-topic notes that echo the
 * questions' wording. On 1.32.0 the notes take the top slots and the canonical sits at #4 or below. Opt-in `ranking.diversity` must put it
 * in the top 3 for every question, with each collapsed note in the `also_in` of the note it duplicates (or still listed). Default off is unchanged.
 * The fixture has no `last_verified`, so decay cannot tilt hybrid toward BM25 as the calendar moves.
 */
const FIX = join(import.meta.dirname, "..", "fixtures", "crowding");
const CANON = "runbooks/webhook-secret-rotation.md";
const NOTES = ["notes/standup-march-hooks.md", "notes/ops-journal-hooks.md", "notes/partner-faq-hooks.md", "notes/oncall-tip-hooks.md"];
const questions = readFileSync(join(FIX, "questions.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l) as { id: string; q: string });

type Hit = { path: string; also_in?: string[] };

describe("same-topic crowding (#111)", () => {
  const envs: Record<string, Awaited<ReturnType<typeof startEval>>> = {};
  const ranked = async (arm: string, q: string, k = 8) => (await envs[arm].call("search_hybrid", { query: q, limit: k })).parsed as Hit[];
  const rankOf = (hits: Hit[]) => hits.findIndex((h) => h.path === CANON) + 1 || Infinity;

  beforeAll(async () => {
    const withSchema = (yml?: string) => (dir: string) => (yml ? writeFile(join(dir, "docs", "vault.schema.yml"), yml) : Promise.resolve());
    envs.default = await startEval(FIX, "sp-crowd-", withSchema(), "docs");
    envs.off = await startEval(FIX, "sp-crowd-off-", withSchema("ranking:\n  diversity:\n    enabled: false\n"), "docs");
    envs.on = await startEval(FIX, "sp-crowd-on-", withSchema("ranking:\n  diversity:\n    enabled: true\n"), "docs");
  }, 600_000);

  afterAll(async () => {
    await Promise.all(Object.values(envs).map((e) => e.client.close()));
    await Promise.all(Object.values(envs).map((e) => cleanupTempDir(e.dir)));
  });

  it("today the canonical is #4 or lower for at least 3 of the 6 questions", async () => {
    const ranks = await Promise.all(questions.map(async (c) => rankOf(await ranked("default", c.q))));
    process.stderr.write(`crowding default ranks: ${ranks.join(" ")}\n`);
    expect(ranks.filter((r) => r >= 4).length).toBeGreaterThanOrEqual(3);
  });

  it("diversity on: the canonical is in the top 3 for all 6 questions", async () => {
    for (const c of questions) expect(rankOf(await ranked("on", c.q)), c.id).toBeLessThanOrEqual(3);
  });

  it("diversity on: no note is lost: each is listed or in some result's also_in", async () => {
    for (const c of questions) {
      const hits = await ranked("on", c.q);
      for (const n of NOTES) {
        // a collapsed note joins the also_in of the result it duplicates (another note), not the canonical's: it is a different text
        expect(hits.some((h) => h.path === n || h.also_in?.some((a) => a.startsWith(n))), `${c.id} ${n}`).toBe(true);
      }
    }
  });

  it("diversity on stays limit-stable (#107): search(q, k) is the first k of search(q, 30)", async () => {
    for (const c of questions) {
      const all = (await ranked("on", c.q, 30)).map((h) => h.path);
      for (const k of [1, 2, 3, 5, 8]) expect((await ranked("on", c.q, k)).map((h) => h.path), `${c.id} k=${k}`).toEqual(all.slice(0, k));
    }
  });

  it("the CLI collapses the same way as the MCP tool", async () => {
    const cli = await openSearch(join(envs.on.dir, "docs"));
    for (const c of questions) {
      const mcp = await ranked("on", c.q, 5), viaCli = (await cli.search(c.q, 5)) as Hit[];
      expect(viaCli.map((h) => h.path), c.id).toEqual(mcp.map((h) => h.path));
      expect(viaCli.map((h) => h.also_in), c.id).toEqual(mcp.map((h) => h.also_in));
    }
  });

  it("diversity off or absent: byte-identical results", async () => {
    for (const c of questions) expect(await ranked("off", c.q)).toEqual(await ranked("default", c.q));
  });
});
