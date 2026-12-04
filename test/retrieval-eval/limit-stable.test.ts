import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { startEval } from "./harness.js";
import { openSearch, type Searcher } from "../../src/cli/search.js";
import { CACHE_DIR } from "../../src/core/embedder.js";
import { DEFAULT_RERANK_MODEL } from "../../src/core/reranker.js";
import { cleanupTempDir } from "../setup.js";

/**
 * Prefix property (#85): search(q, k) is the first k results of search(q, 8), same order, same scores, for every k <= 8 (above 8 the candidate pool grows).
 * Over this repo's own .documentation, where the vector and BM25 top lists disagree enough for a candidate pool sized by `limit` to matter.
 * Broke on main (17 of 21 cases) before the fixed candidate pool.
 */
const DOCS = join(import.meta.dirname, "..", "..", ".documentation");
const LIMITS = [1, 3, 5];
// #107: the guarantee reaches 30 (fails until the pool is limit-independent; Phase 3)
const WIDE_LIMITS = [1, 3, 5, 8, 10, 20, 30];
const QUERIES = [
  "what does the freshness check do on a warm start",
  "what happens when the index lock is stale",
  "how do I publish a release to npm",
  "how are semantic and keyword scores combined",
  "which hooks run when a session starts",
  "how does the offline tarball install on an air-gapped host",
  "fuseScores",
  "how do I undo a bad release",
  "where are embeddings stored on disk",
  "what is the candidate pool",
];
// five more, as in the #107 sweep
const EXTRA = ["index lock is stale", "how does decay down-weight old notes", "how do I turn on the reranker", "what does read-only mode do", "how do path class rules work"];
const SWEEP = [...QUERIES, ...EXTRA];

type Hit = { path: string; score: number; source?: string };
const same = (got: Hit[], want: Hit[]) => {
  expect(got.map((h) => `${h.source ?? ""}:${h.path}`)).toEqual(want.map((h) => `${h.source ?? ""}:${h.path}`));
  got.forEach((h, i) => expect(h.score).toBeCloseTo(want[i].score, 6)); // ONNX batches are not bit-exact across CPUs
};

describe("limit does not change the ranking (prefix property)", () => {
  let env: Awaited<ReturnType<typeof startEval>>;
  let cli: Searcher;
  const arms: Record<string, (q: string, k: number) => Promise<Hit[]>> = {};

  beforeAll(async () => {
    env = await startEval(DOCS, "sp-limit-stable-");
    cli = await openSearch(env.dir);
    const mcp = (name: string) => async (q: string, k: number) => (await env.call(name, { query: q, limit: k })).parsed as Hit[];
    arms.search_hybrid = mcp("search_hybrid");
    arms.search_semantic = mcp("search_semantic");
    arms.cli = (q, k) => cli.search(q, k);
  }, 600_000);

  afterAll(async () => {
    await env?.client.close();
    if (env) await cleanupTempDir(env.dir);
  });

  for (const tool of ["search_hybrid", "search_semantic", "cli"]) {
    it(`${tool}: search(q, k) is the first k of search(q, 30) for k up to 30`, async () => {
      for (const q of SWEEP) {
        const full = await arms[tool](q, 30);
        for (const k of WIDE_LIMITS) same(await arms[tool](q, k), full.slice(0, k));
      }
    }, 600_000);
    for (const q of QUERIES) {
      it(`${tool}: ${q}`, async () => {
        const full = await arms[tool](q, 8);
        expect(full.length).toBeGreaterThan(0);
        for (const k of LIMITS) same(await arms[tool](q, k), full.slice(0, k));
      }, 120_000);
    }
  }

  it("search_hybrid with no limit is the first 10 of limit 30", async () => {
    for (const q of SWEEP) same(((await env.call("search_hybrid", { query: q })).parsed as Hit[]), (await arms.search_hybrid(q, 30)).slice(0, 10));
  }, 300_000);
});

// Federated primary (this repo's docs) plus a vault source: the merged list must be prefix-stable too.
describe("limit does not change the federated ranking", () => {
  let fed: Awaited<ReturnType<typeof startEval>>, src: Awaited<ReturnType<typeof startEval>>;
  const hybrid = async (q: string, k: number) => (await fed.call("search_hybrid", { query: q, limit: k })).parsed as Hit[];

  beforeAll(async () => {
    src = await startEval(join(import.meta.dirname, "..", "fixtures", "vault"), "sp-limit-fed-src-");
    fed = await startEval(DOCS, "sp-limit-fed-", (dir) => writeFile(join(dir, "vault.schema.yml"), `federation:\n  related_repos: false\n  sources:\n    - {label: vault, path: ${src.dir}}\n`));
    // the source builds in the background: wait until it answers a vault-only question
    for (const end = Date.now() + 120_000; Date.now() < end; await new Promise((ok) => setTimeout(ok, 300))) {
      if ((await hybrid("what is the single entry point for client requests", 30)).some((h) => h.source === "vault")) break;
    }
  }, 600_000);

  afterAll(async () => {
    await Promise.all([fed?.client.close(), src?.client.close()]);
    await Promise.all([fed?.dir, src?.dir].filter(Boolean).map((d) => cleanupTempDir(d)));
  });

  it("search_hybrid with sources: first k of limit 30, source-qualified", async () => {
    for (const q of SWEEP) {
      const full = await hybrid(q, 30);
      for (const k of WIDE_LIMITS) same(await hybrid(q, k), full.slice(0, k));
    }
  }, 600_000);
});

// Reranker on (needs the cached cross-encoder; without it the fused order is kept and the arm would test nothing).
const rerankModel = existsSync(join(CACHE_DIR, DEFAULT_RERANK_MODEL.replace(/\//g, "--"), "model.onnx"));
describe.skipIf(!rerankModel)("limit does not change the reranked ranking", () => {
  let env: Awaited<ReturnType<typeof startEval>>;
  beforeAll(async () => {
    env = await startEval(DOCS, "sp-limit-rerank-", (dir) => writeFile(join(dir, "vault.schema.yml"), "rerank:\n  enabled: true\n"));
  }, 600_000);
  afterAll(async () => {
    await env?.client.close();
    if (env) await cleanupTempDir(env.dir);
  });

  it("search_hybrid with rerank: first k of limit 30", async () => {
    const run = async (q: string, k: number) => (await env.call("search_hybrid", { query: q, limit: k })).parsed as Hit[];
    for (const q of SWEEP) {
      const full = await run(q, 30);
      for (const k of WIDE_LIMITS) same(await run(q, k), full.slice(0, k));
    }
  }, 900_000);
});

describe("limit edge cases (#107)", () => {
  let env: Awaited<ReturnType<typeof startEval>>;
  beforeAll(async () => {
    env = await startEval(join(import.meta.dirname, "..", "fixtures", "crowding"), "sp-limit-edge-", undefined, "docs");
  }, 600_000);
  afterAll(async () => {
    await env?.client.close();
    if (env) await cleanupTempDir(env.dir);
  });
  const hits = async (q: string, limit: number) => (await env.call("search_hybrid", { query: q, limit })).parsed as Hit[];

  it("a vault with fewer docs than the head: every doc once, same order at any limit", async () => {
    const small = await hits("release checklist", 5);
    for (const k of [10, 30]) {
      const got = await hits("release checklist", k);
      expect(new Set(got.map((h) => h.path)).size).toBe(got.length);
      expect(got.slice(0, small.length).map((h) => h.path)).toEqual(small.map((h) => h.path));
    }
  }, 120_000);

  it("a limit above the ceiling does not crash, repeats no doc and keeps the first 30 as the limit-30 list", async () => {
    const at30 = await hits("release checklist", 30);
    const at50 = await hits("release checklist", 50);
    expect(new Set(at50.map((h) => h.path)).size).toBe(at50.length);
    expect(at50.slice(0, at30.length).map((h) => h.path)).toEqual(at30.map((h) => h.path));
  }, 120_000);
});
