import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Embedder } from "../../src/core/embedder.js";

const e = new Embedder();
let dir = "";
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const fresh = async () => (dir = await mkdtemp(join(tmpdir(), "sm-embfile-")));
const vec = (seed: number, n = 5) => Float32Array.from({ length: n }, (_, i) => Math.fround(Math.sin(seed * 31 + i) / 3));

describe("embeddings.bin", () => {
  it("round-trips bit-identically, for any key length (header padding)", async () => {
    await fresh();
    const map = new Map<string, Float32Array>();
    for (let i = 0; i < 7; i++) map.set("k".repeat(i + 1), vec(i));
    await e.saveEmbeddings(map, dir);
    const back = await e.loadEmbeddings(dir);
    expect([...back.keys()]).toEqual([...map.keys()]);
    for (const [k, v] of map) expect(Buffer.from(back.get(k)!.buffer, back.get(k)!.byteOffset, 20).equals(Buffer.from(v.buffer, v.byteOffset, 20))).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["embeddings.bin"]);
  });

  it("an empty map round-trips, and a missing folder state is an empty map", async () => {
    await fresh();
    expect((await e.loadEmbeddings(dir)).size).toBe(0);
    await e.saveEmbeddings(new Map(), dir);
    expect((await e.loadEmbeddings(dir)).size).toBe(0);
  });

  it("reads a 1.34.0 embeddings.json when there is no binary, and prefers the binary once it exists", async () => {
    await fresh();
    await writeFile(join(dir, "embeddings.json"), JSON.stringify([{ key: "a", data: [...vec(1)] }]));
    const old = await e.loadEmbeddings(dir);
    expect([...old.get("a")!]).toEqual([...vec(1)]);
    await e.saveEmbeddings(new Map([["b", vec(2)]]), dir);
    expect([...(await e.loadEmbeddings(dir)).keys()]).toEqual(["b"]);
  });

  it("a crash between temp and rename leaves the previous file intact", async () => {
    await fresh();
    await e.saveEmbeddings(new Map([["a", vec(1)]]), dir);
    await writeFile(join(dir, "embeddings.bin.123.abc.tmp"), "half a fi");
    expect([...(await e.loadEmbeddings(dir)).keys()]).toEqual(["a"]);
  });

  it("a truncated file is an error, not wrong vectors", async () => {
    await fresh();
    await e.saveEmbeddings(new Map([["a", vec(1)], ["b", vec(2)]]), dir);
    const { readFile } = await import("node:fs/promises");
    await writeFile(join(dir, "embeddings.bin"), (await readFile(join(dir, "embeddings.bin"))).subarray(0, -4));
    await expect(e.loadEmbeddings(dir)).rejects.toThrow(/truncated/);
  });
});
