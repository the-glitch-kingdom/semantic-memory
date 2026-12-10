import { describe, it, expect, afterAll } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Embedder } from "../../src/core/embedder.js";
import { createServer } from "../../src/mcp/server.js";
import { createTempVault, cleanupTempDir } from "../setup.js";
import { readEmbeddings } from "../helpers/embeddings.js";

async function connect(dir: string, options: Parameters<typeof createServer>[1]) {
  const server = await createServer(dir, { waitForReady: true, ...options });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  const search = async (query: string) =>
    JSON.parse(((await client.callTool({ name: "search_semantic", arguments: { query, limit: 5 } })).content as any)[0].text) as { path: string; score: number }[];
  return { client, search };
}

describe("lazy model load and int8 opt-in", () => {
  let dir: string;
  afterAll(() => dir && cleanupTempDir(dir));

  it("a warm start loads no model until the first query, and answers as an eager start does", async () => {
    dir = await createTempVault();
    const eager = await connect(dir, {}); // builds the index
    const want = await eager.search("microservices architecture");
    await eager.client.close();

    const lazy = new Embedder();
    let inits = 0;
    const init = lazy.init.bind(lazy);
    lazy.init = () => (inits++, init());
    const warm = await connect(dir, { embedder: lazy });
    expect(inits).toBe(0);
    expect(lazy.getDimensions()).toBe(0);
    const stats = JSON.parse(((await warm.client.callTool({ name: "get_stats", arguments: {} })).content as any)[0].text);
    expect(stats.embeddingDimensions).toBeGreaterThan(0);
    const got = await warm.search("microservices architecture");
    expect(inits).toBe(1);
    expect(got.map((r) => r.path)).toEqual(want.map((r) => r.path));
    got.forEach((r, i) => expect(Math.abs(r.score - want[i].score)).toBeLessThan(1e-5));
    await warm.client.close();
  }, 180_000);

  it("int8 off keeps fp32 keys and meta; int8 on has its own keys and meta, embeds and searches", async () => {
    const meta = async () => JSON.parse(await readFile(join(dir, ".semantic-sidekick-index", "meta.json"), "utf-8"));
    expect((await meta()).int8).toBeUndefined();
    const fp32Keys = new Set((await readEmbeddings(dir)).map((e) => e.key));

    const on = await connect(dir, { int8: true });
    expect((await meta()).int8).toBe(true);
    const hits = await on.search("microservices architecture");
    expect(hits.length).toBeGreaterThan(0);
    await on.client.close();
    const live = (await readEmbeddings(dir)).map((e) => e.key);
    expect(live.length).toBeGreaterThan(0);
    expect(live.some((k) => fp32Keys.has(k))).toBe(false); // never mixed with the fp32 vectors

    await connect(dir, {}); // back to fp32: re-embeds under the old keys
    expect((await meta()).int8).toBeUndefined();
    expect((await readEmbeddings(dir)).every((e) => fp32Keys.has(e.key))).toBe(true);
  }, 300_000);
});
