import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startEval } from "./harness.js";
import { cleanupTempDir } from "../setup.js";

/**
 * #108 setting half (our own fixture): a generated-table folder shifts BM25 corpus statistics (df, chunk count, mean length), so unrelated keyword
 * scores move even when the folder is down-weighted by `path_class`. `corpus_stats: false` on the rule must keep the folder searchable but out of the statistics.
 * Base tree: test/fixtures/multi-hub (20 ops docs). The tables reuse the base tree's own words, so every df and the mean chunk length shift. No `last_verified` anywhere (decay-free).
 */
const BASE = join(import.meta.dirname, "..", "fixtures", "multi-hub");
const UNRELATED = [
  "canary error rate threshold",
  "how do we rotate keys",
  "restore drill checklist",
  "feature flag cleanup",
  "who is on call this week",
  "schema registry compatibility mode",
  "proration at mid month",
  "single sign on setup",
  "replay a parked event",
  "ledger reconciliation steps",
  "burst credits for a tenant",
  "which environments exist",
];
const TABLE_QUERY = "lookup code for region quartzfall-417";

/** ~4000 deterministic rows over 4 files; each row mixes five words from the base tree's vocabulary with a unique code. */
async function writeTables(dir: string): Promise<void> {
  const vocab = new Set<string>();
  for (const f of await readdir(BASE)) for (const w of (await readFile(join(BASE, f), "utf-8")).toLowerCase().match(/[a-z]{5,}/g) ?? []) vocab.add(w);
  const words = [...vocab].sort();
  let x = 12345;
  const next = (n: number) => (x = (x * 1103515245 + 12345) % 2147483648) % n;
  await mkdir(join(dir, "tables"), { recursive: true });
  for (let t = 0; t < 4; t++) {
    const rows = ["# Lookup Table " + (t + 1), "", "Generated. Do not edit.", ""];
    for (let i = 0; i < 1000; i++) rows.push(`- code ${t}${i} region quartzfall-${t}${i}: ${Array.from({ length: 5 }, () => words[next(words.length)]).join(" ")}`);
    await writeFile(join(dir, "tables", `lookup-${t + 1}.md`), rows.join("\n") + "\n");
  }
}

const RULE = (flag: string) => `path_class:\n  rules:\n    - {glob: "tables/**", multiplier: 0.7${flag}}\n`;

describe("corpus statistics (#108)", () => {
  const envs: Record<string, Awaited<ReturnType<typeof startEval>>> = {};
  const top3 = async (arm: string, q: string) => ((await envs[arm].call("search_hybrid", { query: q, limit: 3 })).parsed as { path: string }[]).map((h) => h.path);
  /**
   * The top 3 non-table docs. The tables reuse the tree's words, so some of them legitimately rank in a query's top 3: that is a table matching, not a statistics
   * shift (a rule with `results.exclude` instead, which keeps the statistics, moves nothing there). Counting only the other docs isolates the statistics.
   * Mechanism check (Phase 5): 1 of the 3 moved queries is a statistics move ("single sign on setup", equal with the folder in the statistics but never returned); 2 are table matches.
   */
  const plain3 = async (arm: string, q: string) =>
    ((await envs[arm].call("search_hybrid", { query: q, limit: 8 })).parsed as { path: string }[]).map((h) => h.path).filter((p) => !p.startsWith("tables/")).slice(0, 3);

  beforeAll(async () => {
    const tree = (schema: string | null, tables: boolean) => async (dir: string) => {
      if (tables) await writeTables(dir);
      if (schema) await writeFile(join(dir, "vault.schema.yml"), schema);
    };
    envs.base = await startEval(BASE, "sp-cstats-base-", tree(RULE(""), false));
    envs.tables = await startEval(BASE, "sp-cstats-tab-", tree(RULE(""), true));
    envs.flagged = await startEval(BASE, "sp-cstats-flag-", tree(RULE(", corpus_stats: false"), true));
  }, 900_000);

  afterAll(async () => {
    await Promise.all(Object.values(envs).map((e) => e.client.close()));
    await Promise.all(Object.values(envs).map((e) => cleanupTempDir(e.dir)));
  });

  it("today a down-weighted table folder still changes at least one unrelated query's top 3 (non-table docs)", async () => {
    const moved: string[] = [];
    for (const q of UNRELATED) if (JSON.stringify(await plain3("tables", q)) !== JSON.stringify(await plain3("base", q))) moved.push(q);
    process.stderr.write(`corpus-stats moved: ${moved.length}/${UNRELATED.length} ${JSON.stringify(moved)}\n`);
    expect(moved.length).toBeGreaterThanOrEqual(1);
  });

  it("corpus_stats: false: every unrelated query's top 3 non-table docs equal the tree without the folder", async () => {
    for (const q of UNRELATED) expect(await plain3("flagged", q), q).toEqual(await plain3("base", q));
  });

  it("the folder stays searchable: a table-specific query returns a table", async () => {
    expect((await top3("flagged", TABLE_QUERY)).some((p) => p.startsWith("tables/"))).toBe(true);
  });
});
