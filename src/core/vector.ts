import hnswlib from "hnswlib-node";
const { HierarchicalNSW } = hnswlib;
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { SearchResult } from "./types.js";

const EF_SEARCH = 100;
/** At or below this many live chunks search is exact (brute-force cosine): HNSW is approximate, so two builds of the same files could rank differently (#85). */
export const EXACT_MAX_VECTORS = 100_000;

export interface ChunkMeta {
  docPath: string;
  chunkIndex: number;
  /** absent once the index reads chunk text from the documents (`useDocs`); always written to hnsw-meta.json so a 1.34.0 server sharing the folder still finds it */
  text?: string;
  /** metadata chunk (purpose, symptom phrase, or the doc summary `field: "doc"`, which never shows as `matched`); absent on body chunks and on indexes from before it existed */
  kind?: "meta";
  field?: string;
}

export type ChunkSource = { chunks: string[]; meta?: { text: string }[] };

/** Every chunk a doc contributes to the vector index: body chunks, then its metadata chunks. */
export const docChunks = (d: { path: string; chunks: string[]; meta?: { field: string; text: string }[] }): (ChunkMeta & { text: string })[] => [
  ...d.chunks.map((text, chunkIndex) => ({ docPath: d.path, chunkIndex, text })),
  ...(d.meta ?? []).map((m, i) => ({ docPath: d.path, chunkIndex: d.chunks.length + i, text: m.text, kind: "meta" as const, field: m.field })),
];

const cosineOf = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

// code-unit order, not localeCompare: ICU can call distinct paths equal and differs by machine
const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const unitOf = (v: ArrayLike<number>): Float32Array => {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  const s = n ? 1 / Math.sqrt(n) : 0;
  return Float32Array.from(v, (x) => x * s);
};

export class VectorIndex {
  private index: InstanceType<typeof HierarchicalNSW> | null = null;
  private dimensions: number;
  // by HNSW label; null = deleted. Labels only grow, so compaction is a rebuild (see deletedRatio)
  private chunkMeta: (ChunkMeta | null)[] = [];
  private labelsByDoc = new Map<string, number[]>();
  private live = 0;
  // unit-length copy by label (null = deleted), what exact search scores; same indexing as chunkMeta. hnswlib's own ef=N search is NOT exact on
  // real corpora (templated pages leave nodes unreachable: 2 of the top 24 docs missed on the 25k-chunk k8s corpus), so the copy stays (#118)
  private unit: (Float32Array | null)[] = [];
  // false after a load past exactMax: no copies are kept, and removeDoc/addChunks must not half-fill `unit`
  private keepUnit = true;
  private docs: ((path: string) => ChunkSource | undefined) | null = null;

  getDimensions(): number {
    return this.dimensions;
  }

  constructor(dimensions: number, private metaWeight = 1, private exactMax = EXACT_MAX_VECTORS) {
    this.dimensions = dimensions;
  }

  /** Take chunk text from the documents (the same strings `docChunks` yields) instead of keeping a second copy in memory. */
  useDocs(lookup: (path: string) => ChunkSource | undefined): void {
    this.docs = lookup;
    this.chunkMeta = this.chunkMeta.map((m) => (m ? this.stripped(m) : m));
  }

  private stripped(m: ChunkMeta): ChunkMeta {
    if (!this.docs || m.text === undefined) return m;
    const { text: _text, ...rest } = m;
    return rest;
  }

  private textOf(m: ChunkMeta): string {
    if (m.text !== undefined) return m.text;
    const d = this.docs?.(m.docPath);
    return (d && (m.chunkIndex < d.chunks.length ? d.chunks[m.chunkIndex] : d.meta?.[m.chunkIndex - d.chunks.length]?.text)) ?? "";
  }

  build(
    embeddings: Float32Array[],
    meta: ChunkMeta[]
  ): void {
    this.index = null;
    this.chunkMeta = [];
    this.unit = [];
    this.keepUnit = true;
    this.labelsByDoc.clear();
    this.live = 0;
    this.addChunks(embeddings, meta);
  }

  /** Add chunks without touching the rest of the index (grows the HNSW capacity as needed). */
  addChunks(embeddings: Float32Array[], meta: ChunkMeta[]): void {
    if (embeddings.length === 0) return;
    if (!this.index) {
      this.index = new HierarchicalNSW("cosine", this.dimensions);
      this.index.initIndex(Math.max(embeddings.length, 16));
    }
    const needed = this.chunkMeta.length + embeddings.length;
    if (needed > this.index.getMaxElements()) this.index.resizeIndex(Math.ceil(needed * 1.5));

    for (let i = 0; i < embeddings.length; i++) {
      const label = this.chunkMeta.length;
      this.index.addPoint(Array.from(embeddings[i]), label);
      this.chunkMeta.push(this.stripped(meta[i]));
      if (this.keepUnit) this.unit.push(unitOf(embeddings[i]));
      const labels = this.labelsByDoc.get(meta[i].docPath);
      if (labels) labels.push(label);
      else this.labelsByDoc.set(meta[i].docPath, [label]);
      this.live++;
    }
  }

  /** Mark every chunk of a document deleted (HNSW markDelete: the node stays, searches skip it). */
  removeDoc(docPath: string): void {
    const labels = this.labelsByDoc.get(docPath);
    if (!labels || !this.index) return;
    for (const label of labels) {
      this.index.markDelete(label);
      this.chunkMeta[label] = null;
      if (this.keepUnit) this.unit[label] = null;
      this.live--;
    }
    this.labelsByDoc.delete(docPath);
  }

  /** Share of HNSW nodes that are deleted; the caller rebuilds when it grows large. */
  deletedRatio(): number {
    return this.chunkMeta.length === 0 ? 0 : 1 - this.live / this.chunkMeta.length;
  }

  search(queryEmbedding: Float32Array, k: number = 10): SearchResult[] {
    if (!this.index || this.live === 0) return [];

    const numResults = Math.min(k, this.live);
    // nearest first
    const near: { label: number; cos: number }[] = [];
    if (this.live <= this.exactMax && this.keepUnit) {
      const q = unitOf(queryEmbedding);
      this.unit.forEach((u, label) => {
        if (!u) return;
        let dot = 0;
        for (let i = 0; i < u.length; i++) dot += u[i] * q[i];
        near.push({ label, cos: dot });
      });
      // ties by path, then label, so the order is total
      near.sort((a, b) => b.cos - a.cos || byPath(this.chunkMeta[a.label]!.docPath, this.chunkMeta[b.label]!.docPath) || a.label - b.label);
      // k nearest chunks, as HNSW's knn returns: keeping every chunk would hand fusion up to k docs instead, a wider pool (#85)
      near.length = Math.min(near.length, numResults);
    } else {
      // hnswlib searches at ef=10 unless told otherwise (recall 0.93 on real vectors); set per search so a loaded, grown or rebuilt index all get it
      this.index.setEf(Math.max(EF_SEARCH, numResults));
      const result = this.index.searchKnn(Array.from(queryEmbedding), numResults);
      result.neighbors.forEach((label, i) => near.push({ label, cos: 1 - result.distances[i] }));
    }

    // per doc: the best body chunk and the best metadata chunk
    const docs = new Map<string, { body?: { cos: number; m: ChunkMeta }; meta?: { cos: number; m: ChunkMeta } }>();
    for (const { label, cos } of near) {
      const m = this.chunkMeta[label];
      if (!m) continue;
      const slot = docs.get(m.docPath) ?? {};
      const kind = m.kind === "meta" ? "meta" : "body";
      slot[kind] ??= { cos, m };
      docs.set(m.docPath, slot);
    }

    const results: SearchResult[] = [];
    for (const [path, { body: found, meta }] of docs) {
      const weighted = meta ? this.metaWeight * meta.cos : -Infinity;
      let body = found;
      // the excerpt always comes from the body: when a metadata chunk wins and no body chunk was a near neighbour, find the doc's best one
      if (meta && weighted > (body?.cos ?? -Infinity) && !body) {
        for (const label of this.labelsByDoc.get(path) ?? []) {
          const m = this.chunkMeta[label];
          if (!m || m.kind === "meta") continue;
          const cos = cosineOf(this.index.getPoint(label), queryEmbedding);
          if (!body || cos > body.cos) body = { cos, m };
        }
      }
      const win = weighted > (found?.cos ?? -Infinity);
      const score = win ? weighted : found!.cos;
      const text = this.textOf((body ?? meta!).m);
      results.push({
        path,
        title: path,
        score,
        cosine: score,
        snippet: text.slice(0, 200),
        matchedChunk: text,
        ...(win && meta!.m.field !== "doc" && { matched: { field: meta!.m.field ?? "meta", text: this.textOf(meta!.m) } }),
      });
    }
    results.sort((a, b) => b.score - a.score || byPath(a.path, b.path));

    return results.slice(0, numResults);
  }

  private bestBody(docPath: string, queryEmbedding: Float32Array): { label: number; text: string } | undefined {
    let best: { cos: number; label: number; text: string } | undefined;
    for (const label of this.labelsByDoc.get(docPath) ?? []) {
      const m = this.chunkMeta[label];
      if (!m || m.kind === "meta" || !this.index) continue;
      const cos = cosineOf(this.index.getPoint(label), queryEmbedding);
      if (!best || cos > best.cos) best = { cos, label, text: this.textOf(m) };
    }
    return best;
  }

  /** The doc's body chunk nearest the query vector, read from the stored embeddings (no re-embedding, no search). */
  bestChunk(docPath: string, queryEmbedding: Float32Array): string | undefined {
    return this.bestBody(docPath, queryEmbedding)?.text;
  }

  /** Cosine between the two docs' body chunks nearest the query (what each shows as its excerpt); 0 when either has none. */
  bestChunkCosine(a: string, b: string, queryEmbedding: Float32Array): number {
    const x = this.bestBody(a, queryEmbedding), y = this.bestBody(b, queryEmbedding);
    return x && y && this.index ? cosineOf(this.index.getPoint(x.label), this.index.getPoint(y.label)) : 0;
  }

  /**
   * How well the doc answers several query vectors with DIFFERENT body chunks: the best, over pairs of vectors and over distinct
   * chunks a != b, of min(cos(a, vi), cos(b, vj)). Read from the stored embeddings; 0 when the doc has no two body chunks.
   */
  clauseCover(docPath: string, queryEmbeddings: Float32Array[]): number {
    if (!this.index) return 0;
    const top = queryEmbeddings.map(() => [] as { label: number; cos: number }[]);
    for (const label of this.labelsByDoc.get(docPath) ?? []) {
      if (this.chunkMeta[label]?.kind === "meta") continue;
      const point = this.index.getPoint(label);
      queryEmbeddings.forEach((q, i) => {
        const t = top[i];
        t.push({ label, cos: cosineOf(point, q) });
        t.sort((a, b) => b.cos - a.cos);
        if (t.length > 2) t.pop();
      });
    }
    let cover = 0;
    for (let i = 0; i < top.length; i++) {
      for (let j = i + 1; j < top.length; j++) {
        for (const a of top[i]) for (const b of top[j]) if (a.label !== b.label) cover = Math.max(cover, Math.min(a.cos, b.cos));
      }
    }
    return cover;
  }

  async save(indexPath: string): Promise<void> {
    if (!this.index) return;

    this.index.writeIndexSync(join(indexPath, "hnsw.bin"));
    await writeFile(
      join(indexPath, "hnsw-meta.json"),
      JSON.stringify(this.chunkMeta.map((m) => (m && m.text === undefined ? { ...m, text: this.textOf(m) } : m)))
    );
  }

  async load(indexPath: string): Promise<boolean> {
    const hnswPath = join(indexPath, "hnsw.bin");
    const metaPath = join(indexPath, "hnsw-meta.json");

    if (!existsSync(hnswPath) || !existsSync(metaPath)) return false;

    const raw = await readFile(metaPath, "utf-8");
    // text is read from the documents when useDocs was called first
    this.chunkMeta = (JSON.parse(raw) as (ChunkMeta | null)[]).map((m) => (m ? this.stripped(m) : m));

    this.index = new HierarchicalNSW("cosine", this.dimensions);
    this.index.initIndex(Math.max(this.chunkMeta.length, 1));
    this.index.readIndexSync(hnswPath);

    this.labelsByDoc.clear();
    this.live = 0;
    // exact search needs the vectors; past the threshold HNSW answers and they are not kept
    this.unit = [];
    this.keepUnit = this.chunkMeta.length <= this.exactMax;
    this.chunkMeta.forEach((m, label) => {
      if (this.keepUnit) this.unit.push(m ? unitOf(this.index!.getPoint(label)) : null);
      if (!m) return;
      this.live++;
      const labels = this.labelsByDoc.get(m.docPath);
      if (labels) labels.push(label);
      else this.labelsByDoc.set(m.docPath, [label]);
    });

    return true;
  }

  /** Live chunks only. */
  getChunkMeta(): ChunkMeta[] {
    return this.chunkMeta.filter((m): m is ChunkMeta => m !== null);
  }
}
