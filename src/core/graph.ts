import Graph from "graphology";
import type { CodeData } from "./code-graph.js";
import type { IndexedDocument, GraphNode, GraphStats, EdgeType } from "./types.js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { minimatch } from "minimatch";

/** Edges that mean "this note points at that note"; tag edges only mean "same topic" and are opt-in. */
export const LINK_EDGE_TYPES: EdgeType[] = ["link", "wikilink", "related", "cites", "same-incident"];
/** Only backlinks/forwardlinks show these by default; walks, graph_path and related never follow them. */
export const CODE_EDGE_TYPES: EdgeType[] = ["cites_code", "defined_in"];
export const DEFAULT_EXCLUDE_HUBS = ["**/INDEX.md", "**/REGISTRY.md"];

export interface GraphOptions {
  /** generated hub files that link to everything: not graph nodes */
  excludeHubs?: string[];
  /** archived copies lose a same-named wikilink to the live doc */
  isArchived?: (path: string) => boolean;
}

/** `graph.exclude_hubs` from vault.schema.yml; missing file, block or parse error gives the default. */
export function loadExcludeHubs(vaultPath: string): string[] {
  try {
    const parsed = parseYaml(readFileSync(join(vaultPath, "vault.schema.yml"), "utf-8")) as { graph?: { exclude_hubs?: unknown } } | null;
    const g = parsed?.graph?.exclude_hubs;
    return Array.isArray(g) ? g.filter((x): x is string => typeof x === "string") : DEFAULT_EXCLUDE_HUBS;
  } catch {
    return DEFAULT_EXCLUDE_HUBS;
  }
}

/**
 * Tags shared by more than this many docs are too generic to be meaningful
 * graph edges (e.g. "api", "testing"). Only specific/rare tags create edges.
 * Docs without frontmatter are unaffected — their inline #tags still participate
 * but only if those tags are specific enough to pass this threshold.
 */
const TAG_EDGE_MAX_DOCS = 15;

export class GraphBuilder {
  private graph: Graph;

  constructor(private opts: GraphOptions = {}) {
    this.graph = new Graph({ type: "directed", multi: false });
  }

  buildFromDocuments(allDocuments: IndexedDocument[], code?: CodeData | null): void {
    this.graph.clear();
    const hubs = this.opts.excludeHubs ?? DEFAULT_EXCLUDE_HUBS;
    // generated files (`generated: true`) are hubs too: not nodes, so they carry no walk and add no degree
    const documents = allDocuments.filter((d) => !d.generated && !hubs.some((g) => minimatch(d.path, g, { dot: true })));

    // Add nodes — store optional metadata fields when present
    for (const doc of documents) {
      this.graph.addNode(doc.path, {
        title: doc.title,
        tags: doc.tags,
        ...(doc.status !== undefined && { status: doc.status }),
        ...(doc.loadPriority !== undefined && { loadPriority: doc.loadPriority }),
      });
    }

    // A name shared by several notes resolves to the one closest to the source (most leading folders in common); a tie is no edge, never an arbitrary one (#119)
    const byPath = new Map<string, string>();
    const byName = new Map<string, { live: string[]; archived: string[] }>();
    const archived = this.opts.isArchived ?? (() => false);
    for (const doc of documents) {
      const nameNoExt = doc.path.replace(/\.md$/, "");
      byPath.set(nameNoExt.toLowerCase(), doc.path);
      const name = nameNoExt.split("/").pop()!.toLowerCase();
      if (!byName.has(name)) byName.set(name, { live: [], archived: [] });
      byName.get(name)![archived(doc.path) ? "archived" : "live"].push(doc.path);
    }
    const shared = (a: string, b: string) => {
      const [x, y] = [a.split("/").slice(0, -1), b.split("/").slice(0, -1)];
      let n = 0;
      while (n < x.length && x[n] === y[n]) n++;
      return n;
    };
    const lookup = (name: string, from: string): string | undefined => {
      const key = name.toLowerCase();
      if (key.includes("/")) return byPath.get(key);
      const e = byName.get(key);
      // live notes beat an archived copy of the same name
      const found = e && (e.live.length ? e.live : e.archived);
      if (!found?.length) return undefined;
      const best = Math.max(...found.map((p) => shared(from, p)));
      const closest = found.filter((p) => shared(from, p) === best);
      return closest.length === 1 ? closest[0] : undefined;
    };

    // Add markdown-link edges (weight 1.0); targets are already vault-relative paths
    for (const doc of documents) {
      for (const target of doc.mdLinks ?? []) {
        if (target !== doc.path && this.graph.hasNode(target) && !this.graph.hasEdge(doc.path, target)) {
          this.graph.addEdge(doc.path, target, { type: "link", weight: 1.0 });
        }
      }
    }

    // Add wikilink edges (weight 1.0)
    for (const doc of documents) {
      for (const link of doc.wikilinks) {
        const target = lookup(link, doc.path);
        if (target && target !== doc.path && !this.graph.hasEdge(doc.path, target)) {
          this.graph.addEdge(doc.path, target, { type: "wikilink", weight: 1.0 });
        }
      }
    }

    // Add related_docs edges (weight 1.0) — only present when frontmatter has related_docs
    // Falls back gracefully: docs without this field are simply skipped
    for (const doc of documents) {
      if (!doc.relatedDocs?.length) continue;
      for (const ref of doc.relatedDocs) {
        // Try full normalized path first, then basename — same strategy as wikilinks
        const normalized = ref.replace(/\.md$/, "").toLowerCase();
        const base = normalized.split("/").pop()!;
        const target = lookup(normalized, doc.path) ?? lookup(base, doc.path);
        if (target && target !== doc.path && !this.graph.hasEdge(doc.path, target)) {
          this.graph.addEdge(doc.path, target, { type: "related", weight: 1.0 });
        }
      }
    }

    // cites: playbook -> the fact ids its symptoms cite (a fact id is the file's basename)
    for (const doc of documents) {
      for (const id of doc.cites ?? []) {
        const target = lookup(id.replace(/\.md$/, "").split("/").pop()!, doc.path);
        if (target && target !== doc.path && !this.graph.hasEdge(doc.path, target)) {
          this.graph.addEdge(doc.path, target, { type: "cites", weight: 1.0 });
        }
      }
    }

    // supersedes: the live doc at `archived_from` -> the archived copy that says where it came from
    for (const doc of documents) {
      if (doc.archivedFrom && doc.archivedFrom !== doc.path && this.graph.hasNode(doc.archivedFrom) && !this.graph.hasEdge(doc.archivedFrom, doc.path)) {
        this.graph.addEdge(doc.archivedFrom, doc.path, { type: "supersedes", weight: 1.0 });
      }
    }

    // same-incident: files under one `incidents/<id>/` folder (both directions)
    const incidents = new Map<string, string[]>();
    for (const doc of documents) {
      const dir = /(^|\/)incidents\/[^/]+\/[^/]+\.md$/.test(doc.path) ? doc.path.slice(0, doc.path.lastIndexOf("/")) : null;
      if (dir) incidents.set(dir, [...(incidents.get(dir) ?? []), doc.path]);
    }
    for (const files of incidents.values()) {
      for (const a of files) {
        for (const b of files) if (a !== b && !this.graph.hasEdge(a, b)) this.graph.addEdge(a, b, { type: "same-incident", weight: 1.0 });
      }
    }

    if (code) this.addCode(documents, code);

    // Add tag-based edges (weight 0.5) — capped at TAG_EDGE_MAX_DOCS per tag.
    // Generic tags shared by many docs (e.g. "api", "testing") create noise;
    // only specific tags (e.g. "qdrant", "celery") create meaningful connections.
    const tagToNotes = new Map<string, string[]>();
    for (const doc of documents) {
      for (const tag of doc.tags) {
        const notes = tagToNotes.get(tag) ?? [];
        notes.push(doc.path);
        tagToNotes.set(tag, notes);
      }
    }

    for (const [, notes] of tagToNotes) {
      if (notes.length >= TAG_EDGE_MAX_DOCS) continue; // too generic — skip
      for (let i = 0; i < notes.length; i++) {
        for (let j = i + 1; j < notes.length; j++) {
          if (!this.graph.hasEdge(notes[i], notes[j])) {
            this.graph.addEdge(notes[i], notes[j], { type: "tag", weight: 0.5 });
          }
          if (!this.graph.hasEdge(notes[j], notes[i])) {
            this.graph.addEdge(notes[j], notes[i], { type: "tag", weight: 0.5 });
          }
        }
      }
    }
  }

  /** `code:<path>` (`code:<repo>:<path>` for a sibling repo) and `symbol:<name>` nodes; dead refs (`resolved: false`) get none. */
  private addCode(documents: IndexedDocument[], code: CodeData): void {
    const node = (id: string, kind: "code" | "symbol", name: string) => {
      if (!this.graph.hasNode(id)) this.graph.addNode(id, { kind, title: name, tags: [] });
      return id;
    };
    const edge = (from: string, to: string, type: EdgeType) => {
      if (!this.graph.hasEdge(from, to)) this.graph.addEdge(from, to, { type, weight: 1.0 });
    };
    const codeId = (file: string, repo?: string) => node(`code:${repo ? `${repo}:` : ""}${file}`, "code", file);
    for (const doc of documents) {
      for (const r of code.docs.get(doc.path)?.refs ?? []) {
        if (r.resolved === false) continue;
        if (r.kind === "file") edge(doc.path, codeId(r.file ?? r.target, r.repo), "cites_code");
        else {
          const sym = node(`symbol:${r.target}`, "symbol", r.target);
          edge(doc.path, sym, "cites_code");
          const file = r.file ?? code.symbols.get(r.target)?.file;
          if (file) edge(sym, codeId(file, r.repo), "defined_in");
        }
      }
    }
  }

  /** A vault path, or else a file path / symbol name given to backlinks and forwardlinks. */
  private resolve(id: string): string | null {
    return [id, `code:${id}`, `symbol:${id}`].find((n) => this.graph.hasNode(n)) ?? null;
  }

  /** Edges as the notes see them: code edges do not count toward a note's degree (graph stats and counts stay doc-only). */
  private degree(n: string, dir: "in" | "out"): number {
    const f = (_e: string, a: Record<string, any>) => !CODE_EDGE_TYPES.includes(a.type);
    return (dir === "in" ? this.graph.filterInEdges(n, f) : this.graph.filterOutEdges(n, f)).length;
  }

  backlinks(notePath: string, types: EdgeType[] = LINK_EDGE_TYPES): GraphNode[] {
    const id = this.resolve(notePath);
    if (!id) return [];
    return this.graph
      .filterInEdges(id, (_e, a) => types.includes(a.type))
      .map((e) => this.nodeToGraphNode(this.graph.source(e)));
  }

  forwardlinks(notePath: string, types: EdgeType[] = LINK_EDGE_TYPES): GraphNode[] {
    const id = this.resolve(notePath);
    if (!id) return [];
    return this.graph
      .filterOutEdges(id, (_e, a) => types.includes(a.type))
      .map((e) => this.nodeToGraphNode(this.graph.target(e)));
  }

  /** Shortest path over the given edge types (breadth-first). `skip` bars intermediate notes (excluded paths). `direction`: follow links "out", against them ("in"), or either ("any"). */
  findPath(from: string, to: string, types: EdgeType[] = LINK_EDGE_TYPES, direction: "out" | "in" | "any" = "any", skip?: (path: string) => boolean): string[] | null {
    if (!this.graph.hasNode(from) || !this.graph.hasNode(to)) return null;
    const prev = new Map<string, string | null>([[from, null]]);
    for (let queue = [from]; queue.length; ) {
      const next: string[] = [];
      for (const n of queue) {
        if (n === to) {
          const path: string[] = [];
          for (let p: string | null = to; p !== null; p = prev.get(p)!) path.unshift(p);
          return path;
        }
        const ok = (_e: string, a: Record<string, any>) => types.includes(a.type);
        const edges = [...(direction === "in" ? [] : this.graph.filterOutEdges(n, ok)), ...(direction === "out" ? [] : this.graph.filterInEdges(n, ok))];
        for (const e of edges) {
          const t = this.graph.opposite(n, e);
          if (!prev.has(t) && (t === to || !skip?.(t))) {
            prev.set(t, n);
            next.push(t);
          }
        }
      }
      queue = next;
    }
    return null;
  }

  /**
   * Notes connected to the `seeds` (the paths of the concept's best semantic hits), nearest first: the seeds in
   * their given order, then each ring of link-type neighbours (either direction) out to `maxDepth`. Hubs are not
   * nodes, so they never carry a walk; deprecated/archived nodes go last. There is no degree tiebreak: a
   * well-connected note is not a better answer.
   */
  searchGraph(seeds: string[], maxDepth = 2, limit = 20, types: EdgeType[] = LINK_EDGE_TYPES): GraphNode[] {
    const depthOf = new Map<string, number>();
    let ring = seeds.filter((s) => this.graph.hasNode(s));
    ring.forEach((s) => depthOf.set(s, 0));
    const order = [...ring];
    for (let depth = 1; depth <= maxDepth && ring.length; depth++) {
      const next: string[] = [];
      for (const n of ring) {
        for (const e of [...this.graph.filterOutEdges(n, (_e, a) => types.includes(a.type)), ...this.graph.filterInEdges(n, (_e, a) => types.includes(a.type))]) {
          const m = this.graph.opposite(n, e);
          if (!depthOf.has(m)) {
            depthOf.set(m, depth);
            next.push(m);
            order.push(m);
          }
        }
      }
      ring = next;
    }
    const retired = (n: string) => ["deprecated", "archived"].includes(this.graph.getNodeAttribute(n, "status") as string) ? 1 : 0;
    const prio = (n: string) => (this.graph.getNodeAttribute(n, "loadPriority") as number | undefined) ?? 5;
    // Array.sort is stable: equal keys keep seed / walk order
    const ranked = [...order].sort((a, b) => retired(a) - retired(b) || depthOf.get(a)! - depthOf.get(b)! || (depthOf.get(a) ? prio(b) - prio(a) : 0));
    return ranked.slice(0, limit).map((n) => this.nodeToGraphNode(n));
  }

  /**
   * Personalized PageRank over the local subgraph around `seeds` (path -> weight), links followed either way. The
   * subgraph is grown breadth-first to `maxNodes`; non-seed nodes with more than `maxDegree` edges are skipped
   * (hub-like, as with TAG_EDGE_MAX_DOCS) as are `skip`ped paths. Code and symbol nodes carry the walk but are never
   * returned. Deterministic: neighbours are visited in sorted order. Returns doc nodes by score, highest first.
   */
  walk(
    seeds: Map<string, number>,
    { alpha = 0.15, maxNodes = 300, maxSteps = 20, maxDegree = 50, skip }: { alpha?: number; maxNodes?: number; maxSteps?: number; maxDegree?: number; skip?: (path: string) => boolean } = {},
  ): { path: string; score: number }[] {
    const g = this.graph;
    const start = [...seeds].filter(([p, w]) => g.hasNode(p) && w > 0);
    const total = start.reduce((a, [, w]) => a + w, 0);
    if (!total) return [];
    const idx = new Map<string, number>();
    const names: string[] = [];
    const add = (n: string) => (idx.set(n, names.length), names.push(n));
    for (const [p] of start) add(p);
    for (let i = 0; i < names.length && names.length < maxNodes; i++) {
      for (const m of g.neighbors(names[i]).sort()) {
        if (names.length >= maxNodes) break;
        if (!idx.has(m) && !skip?.(m) && g.degree(m) <= maxDegree) add(m);
      }
    }
    const adj = names.map((n) => [...new Set(g.neighbors(n))].filter((m) => idx.has(m)).map((m) => idx.get(m)!));
    const s = new Float64Array(names.length);
    for (const [p, w] of start) s[idx.get(p)!] = w / total;
    let p = Float64Array.from(s);
    for (let step = 0; step < maxSteps; step++) {
      const q = new Float64Array(names.length);
      let dangling = 0;
      adj.forEach((nb, u) => {
        if (!nb.length) dangling += p[u];
        else for (const v of nb) q[v] += ((1 - alpha) * p[u]) / nb.length;
      });
      let change = 0;
      for (let i = 0; i < q.length; i++) {
        q[i] += alpha * s[i] + (1 - alpha) * dangling * s[i]; // an isolated node's mass restarts at the seeds
        change += Math.abs(q[i] - p[i]);
      }
      p = q;
      if (change < 1e-6) break;
    }
    return names
      .map((path, i) => ({ path, score: p[i] }))
      .filter((r) => !this.isCode(r.path))
      .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  }

  statistics(): GraphStats {
    const notes = this.graph.nodes().filter((n) => !this.isCode(n));
    const nodes = notes.length;
    const edges = this.graph.filterEdges((_e, a) => !CODE_EDGE_TYPES.includes(a.type)).length;
    const connections = notes.map((n) => ({ path: n, connections: this.degree(n, "in") + this.degree(n, "out") }));
    const orphans = connections.filter((c) => c.connections === 0);
    connections.sort((a, b) => b.connections - a.connections);

    const maxPossibleEdges = nodes * (nodes - 1);
    const density = maxPossibleEdges > 0 ? edges / maxPossibleEdges : 0;

    return {
      totalNodes: nodes,
      totalEdges: edges,
      orphanCount: orphans.length,
      mostConnected: connections.slice(0, 10),
      density,
      codeNodes: this.graph.order - nodes,
    };
  }

  private isCode(n: string): boolean {
    return this.graph.getNodeAttribute(n, "kind") !== undefined;
  }

  private nodeToGraphNode(nodePath: string): GraphNode {
    const attrs = this.graph.getNodeAttributes(nodePath);
    return {
      path: nodePath,
      title: typeof attrs.title === "string" ? attrs.title : nodePath,
      tags: (attrs.tags as string[]) || [],
      linkCount: this.degree(nodePath, "out"),
      backlinkCount: this.degree(nodePath, "in"),
      ...(attrs.loadPriority !== undefined && { loadPriority: attrs.loadPriority as number }),
      ...(attrs.status !== undefined && { status: attrs.status as string }),
    };
  }

  async save(indexPath: string): Promise<void> {
    const data = this.graph.export();
    await writeFile(join(indexPath, "graph.json"), JSON.stringify(data));
  }

  async load(indexPath: string): Promise<boolean> {
    const filePath = join(indexPath, "graph.json");
    if (!existsSync(filePath)) return false;

    const raw = await readFile(filePath, "utf-8");
    const data = JSON.parse(raw);
    this.graph.import(data);
    return true;
  }

  getGraph(): Graph {
    return this.graph;
  }
}
