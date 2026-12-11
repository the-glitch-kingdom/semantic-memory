import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VectorIndex, docChunks } from "../../src/core/vector.js";

const vec = (seed: number) => Float32Array.from({ length: 8 }, (_, i) => Math.sin(seed * (i + 1)));
const docs = [
  { path: "a.md", chunks: ["alpha body one", "alpha body two"], meta: [{ field: "purpose", text: "alpha purpose" }, { field: "doc", text: "alpha summary" }] },
  { path: "b.md", chunks: ["beta body"] },
];
const lookup = new Map(docs.map((d) => [d.path, d]));
const chunks = docs.flatMap(docChunks);
const vecs = chunks.map((_, i) => vec(i + 1));

// a loaded index scores from hnswlib's stored points, a built one from the raw vectors: equal to ~1e-8
const rounded = (rs: { score: number; cosine: number }[]) => rs.map((r) => ({ ...r, score: +r.score.toFixed(6), cosine: +r.cosine.toFixed(6) }));

describe("chunk text read from the documents", () => {
  it("answers exactly as an index that keeps the text, and the file holds no text (a 1.35.0 server reads text from its documents)", async () => {
    const kept = new VectorIndex(8);
    kept.build(vecs, chunks);
    const lean = new VectorIndex(8);
    lean.useDocs((p) => lookup.get(p));
    lean.build(vecs, chunks);
    expect(lean.getChunkMeta().every((m) => m.text === undefined)).toBe(true);
    for (const seed of [1, 2, 3, 4, 5]) expect(lean.search(vec(seed), 5)).toEqual(kept.search(vec(seed), 5));
    expect(lean.search(vec(3), 5).some((r) => r.matched?.text === "alpha purpose")).toBe(true);
    expect(lean.bestChunk("a.md", vec(2))).toBe(kept.bestChunk("a.md", vec(2)));

    const dir = await mkdtemp(join(tmpdir(), "vct-"));
    await lean.save(dir);
    const onDisk = JSON.parse(await readFile(join(dir, "hnsw-meta.json"), "utf-8"));
    expect(onDisk.every((m: { text?: string }) => m.text === undefined)).toBe(true);

    // a 1.35.0 file (with text) and a new one both load lean
    await writeFile(join(dir, "hnsw-meta.json"), JSON.stringify(chunks));
    const back = new VectorIndex(8);
    back.useDocs((p) => lookup.get(p));
    expect(await back.load(dir)).toBe(true);
    expect(back.getChunkMeta().every((m) => m.text === undefined)).toBe(true);
    expect(rounded(back.search(vec(3), 5))).toEqual(rounded(kept.search(vec(3), 5)));
    await writeFile(join(dir, "hnsw-meta.json"), JSON.stringify(onDisk));
    const noText = new VectorIndex(8);
    noText.useDocs((p) => lookup.get(p));
    await noText.load(dir);
    expect(rounded(noText.search(vec(3), 5))).toEqual(rounded(kept.search(vec(3), 5)));
  });
});
