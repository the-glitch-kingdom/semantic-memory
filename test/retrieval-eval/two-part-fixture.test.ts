import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startEval } from "./harness.js";
import { openSearch, type Searcher } from "../../src/cli/search.js";
import { cleanupTempDir } from "../setup.js";

/**
 * #91 part 2, the reporter's repro (test/fixtures/two-part, 18 anonymised docs). R91-A: seo-surface-implementation.md holds all three facets in
 * one chunk; hybrid puts a merge-gate fact that matches only part 2's wording above it (fuseScores hands the BM25 #1 the full lexical share).
 * Semantic alone ranks it #1. The hybrid case passes with `ranking.lexical_agreement: 0.4` (opt-in: that default lost the held-out gate against 1.31.0); the shipped default 0 is pinned in rank.test.ts.
 * R91-B is measured, not a target: the doc that answers in prose legitimately outranks the two runbooks that hold the commands.
 */
const questions = readFileSync(join(import.meta.dirname, "..", "fixtures", "two-part", "questions.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l) as { id: string; q: string });
const q = (id: string) => questions.find((c) => c.id === id)!.q;
const WHOLE = "marketing/seo-surface-implementation.md";
// the two docs that hold 3 of R91-B's 4 facets, and their hybrid rank on 1.31.0 (1-based, measured on this fixture)
const B_DOCS = { "troubleshooting/email-deliverability.md": 7, "devops/droplet-deployment.md": 12 } as const;

// Decay scales cosine but not the top-normalized BM25 share, so the fixture's fixed last_verified dates tipped R91-A as the
// calendar moved (passed 2026-11-15, failed 2026-12-03 on main). Shift them so every doc's age stays what it was on 2026-11-15.
const SHIFT_MS = Date.now() - Date.parse("2026-11-15");
async function pinAges(docs: string): Promise<void> {
  for (const f of readdirSync(docs, { recursive: true, encoding: "utf-8" }).filter((f) => f.endsWith(".md"))) {
    const text = await readFile(join(docs, f), "utf-8");
    const pinned = text.replace(/^(last_verified:\s*['"]?)(\d{4}-\d{2}-\d{2})/m, (_, pre: string, d: string) => pre + new Date(Date.parse(d) + SHIFT_MS).toISOString().slice(0, 10));
    if (pinned !== text) await writeFile(join(docs, f), pinned);
  }
}

describe("two-part question ranking (#91 part 2)", () => {
  let env: Awaited<ReturnType<typeof startEval>>;
  let cli: Searcher;
  const arms: Record<string, (q: string, k: number) => Promise<{ path: string }[]>> = {};

  beforeAll(async () => {
    env = await startEval(join(import.meta.dirname, "..", "fixtures", "two-part"), "sp-two-part-", async (dir) => { await pinAges(join(dir, "docs")); await writeFile(join(dir, "docs", "vault.schema.yml"), "ranking:\n  lexical_agreement: 0.4\n"); }, "docs");
    cli = await openSearch(join(env.dir, "docs"));
    arms.search_hybrid = async (query, k) => (await env.call("search_hybrid", { query, limit: k })).parsed;
    arms.search_semantic = async (query, k) => (await env.call("search_semantic", { query, limit: k })).parsed;
    arms.cli = (query, k) => cli.search(query, k);
  }, 600_000);

  afterAll(async () => {
    await env?.client.close();
    if (env) await cleanupTempDir(env.dir);
  });

  const rank = async (arm: string, query: string, doc: string) => (await arms[arm](query, 30)).findIndex((h) => h.path === doc) + 1 || 31;

  for (const arm of ["search_hybrid", "cli"]) {
    it(`R91-A ${arm}: the doc holding all three facets is #1 with lexical_agreement 0.4`, async () => {
      expect(await rank(arm, q("R91-A"), WHOLE)).toBe(1);
    });
  }
  it("R91-A search_semantic: the whole-answer doc is #1 today (guard)", async () => {
    expect(await rank("search_semantic", q("R91-A"), WHOLE)).toBe(1);
  });
  it.each(Object.entries(B_DOCS))("R91-B hybrid: %s is not ranked worse than %i (recorded, no target)", async (doc, today) => {
    expect(await rank("search_hybrid", q("R91-B"), doc)).toBeLessThanOrEqual(today);
  });
});
