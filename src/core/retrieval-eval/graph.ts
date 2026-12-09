import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { minimatch } from "minimatch";
import { unsearchableReason, type PathClassConfig } from "../path-class.js";
import { invertLinks, percentile, scoreLinks, type LinkMetrics } from "./metrics.js";

/** What the graph arm needs from a server: `call` as `armsOf` builds it. */
type Call = (name: string, args: Record<string, unknown>, anyJson?: boolean) => Promise<{ parsed: any; bytes: number }>;
const LINK_TYPES = ["link", "wikilink"];

/** Body links of a note, by this small parser and not the indexer's: frontmatter, fenced code and code spans are not read; images are not links. */
export function parseLinks(text: string): { md: string[]; wiki: string[] } {
  const body = text
    .replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "")
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*(?=\n|$)|$)/gm, "")
    .replace(/`[^`\n]*`/g, "");
  const md = [...body.matchAll(/(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g), ...body.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)/gm)].map((m) => m[1]);
  const wiki = [...body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)].map((m) => m[1].trim());
  return { md, wiki };
}

const shared = (a: string, b: string) => {
  const [x, y] = [a.split("/").slice(0, -1), b.split("/").slice(0, -1)];
  let n = 0;
  while (n < x.length && x[n] === y[n]) n++;
  return n;
};

/** note -> the notes it links to (sorted), resolving only to notes in `notes`. A bare wikilink name goes to the closest note of that name; a tie or a self-link is no edge. */
function edgesOf(notes: Map<string, string>): Record<string, string[]> {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const p of notes.keys()) {
    const noExt = p.replace(/\.md$/, "").toLowerCase();
    byPath.set(noExt, p);
    byName.set(noExt.split("/").pop()!, [...(byName.get(noExt.split("/").pop()!) ?? []), p]);
  }
  const forward: Record<string, string[]> = {};
  for (const [p, text] of notes) {
    const to = new Set<string>();
    const { md, wiki } = parseLinks(text);
    for (const url of md) {
      const u = url.split(/[#?]/)[0];
      if (!u || /^([a-z][a-z0-9+.-]*:|\/)/i.test(u)) continue;
      let decoded = u;
      try { decoded = decodeURIComponent(u); } catch { /* keep the raw text */ }
      const t = posix.normalize(posix.join(posix.dirname(p), decoded));
      if (t.endsWith(".md") && notes.has(t)) to.add(t);
    }
    for (const w of wiki) {
      const key = w.toLowerCase();
      const cands = key.includes("/") ? [byPath.get(key)].filter((x): x is string => !!x) : byName.get(key) ?? [];
      const best = Math.max(...cands.map((c) => shared(p, c)));
      const closest = cands.filter((c) => shared(p, c) === best);
      if (closest.length === 1) to.add(closest[0]);
    }
    to.delete(p);
    forward[p] = [...to].sort();
  }
  return forward;
}

export interface TruthGraph {
  forward: Record<string, string[]>;
  /** Notes the server never lists links for, and the truth edges the hub rule removed (touching a hub note). */
  skipped: { generated: number; excluded: number; resultsExcluded: number; hubs: number; hubEdges: number };
  /** `nodes` as the server counts them (live and archived, hubs and generated out); `edges` are link and wikilink edges between live notes. */
  nodes: number;
  edges: number;
}

/** The link graph the files say, over the notes the server lists links for. Hubs (`graph.exclude_hubs`) are not nodes; their edges are only counted. */
export function truthGraph(docs: Map<string, string>, pathClass: PathClassConfig, excludeHubs: string[]): TruthGraph {
  const skipped = { generated: 0, excluded: 0, resultsExcluded: 0, hubs: 0, hubEdges: 0 };
  const live = new Map<string, string>();
  const hubs = new Map<string, string>();
  let nodes = 0;
  for (const [p, text] of docs) {
    const generated = /^generated:\s*true\s*$/m.test(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "");
    const why = unsearchableReason({ path: p, generated }, pathClass);
    if (why === "generated") skipped.generated++;
    else if (excludeHubs.some((g) => minimatch(p, g, { dot: true }))) { if (why !== "path_class.exclude") { hubs.set(p, text); skipped.hubs++; } }
    else {
      nodes++;
      if (why === "path_class.exclude") skipped.excluded++;
      else if (why === "results.exclude") skipped.resultsExcluded++;
      else live.set(p, text);
    }
  }
  const forward = edgesOf(live);
  const withHubs = edgesOf(new Map([...live, ...hubs]));
  skipped.hubEdges = Object.entries(withHubs).reduce((n, [from, tos]) => n + tos.filter((t) => hubs.has(from) || hubs.has(t)).length, 0);
  return { forward, skipped, nodes, edges: Object.values(forward).reduce((n, t) => n + t.length, 0) };
}

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Hops from `from` to every note it reaches, links followed either way (graph_path's default direction). */
export function distances(forward: Record<string, string[]>, from: string): Map<string, number> {
  const adj = new Map<string, string[]>();
  for (const [a, tos] of Object.entries(forward)) for (const b of tos) { (adj.get(a) ?? adj.set(a, []).get(a)!).push(b); (adj.get(b) ?? adj.set(b, []).get(b)!).push(a); }
  const dist = new Map([[from, 0]]);
  for (const q = [from]; q.length; ) {
    const n = q.shift()!;
    for (const m of adj.get(n) ?? []) if (!dist.has(m)) { dist.set(m, dist.get(n)! + 1); q.push(m); }
  }
  return dist;
}

/** `n` distinct connected pairs of notes, the same for the same graph and seed. */
export function seededPairs(forward: Record<string, string[]>, n: number, seed = 119): [string, string][] {
  const notes = Object.keys(forward).sort();
  const rng = mulberry32(seed);
  const pairs: [string, string][] = [];
  const seen = new Set<string>();
  for (let tries = 0; pairs.length < n && tries < n * 100 && notes.length > 1; tries++) {
    const a = notes[Math.floor(rng() * notes.length)], b = notes[Math.floor(rng() * notes.length)];
    if (a === b || seen.has(`${a}\0${b}`) || !distances(forward, a).has(b)) continue;
    seen.add(`${a}\0${b}`);
    pairs.push([a, b]);
  }
  return pairs;
}

export interface PairResult { from: string; to: string; path: string[]; found: boolean; real: boolean; shortest: boolean; stale?: boolean }
export interface GraphReport {
  truth: Omit<TruthGraph, "forward">;
  forward: LinkMetrics;
  back: LinkMetrics;
  /** What forwardlinks / backlinks returned per note (sorted): the baseline holds them and --check wants them unchanged. */
  lists: { forward: Record<string, string[]>; back: Record<string, string[]> };
  paths: PairResult[];
  /** graph_statistics next to the truth counts; a difference is noted, not failed (the server counts every edge type). */
  stats: { nodes: number; edges: number; orphans: number };
  /** Entity-card probes from `entities.json` in the eval dir; absent when the project has none. */
  entities?: Record<string, boolean>;
  latencyMs: Record<string, { p50: number; p95: number }>;
}

export interface EntityProbe { name: string; path?: string }
/** `entities.json` in the eval dir: `[{ "name": "resolveDossierForPrompt", "path": "src/core/dossier.ts" }]`; `path` is optional (then only the card's presence is checked). */
export function loadEntityProbes(evalDir: string): EntityProbe[] | undefined {
  const file = join(evalDir, "entities.json");
  if (!existsSync(file)) return undefined;
  const list = JSON.parse(readFileSync(file, "utf-8"));
  if (!Array.isArray(list) || list.some((e) => typeof e?.name !== "string")) throw new Error(`${file}: expected a list of { name, path? }`);
  return list;
}

export async function runGraphEval(call: Call, truth: TruthGraph, opts: { pairs?: [string, string][]; entities?: EntityProbe[]; pairCount?: number }): Promise<GraphReport> {
  const times: Record<string, number[]> = {};
  const timed = async (name: string, args: Record<string, unknown>, anyJson = false) => {
    const t0 = performance.now();
    const r = await call(name, args, anyJson);
    (times[name] ??= []).push(performance.now() - t0);
    return r;
  };
  const lists = { forward: {} as Record<string, string[]>, back: {} as Record<string, string[]> };
  const links = (tool: "forwardlinks" | "backlinks", into: Record<string, string[]>) => async (path: string) => {
    const { parsed } = await timed(tool, { path, limit: 100_000, types: LINK_TYPES });
    return (into[path] = [...new Set<string>((parsed as { path: string }[]).map((n) => n.path))].sort());
  };
  const forward = await scoreLinks(truth.forward, links("forwardlinks", lists.forward));
  const back = await scoreLinks(invertLinks(truth.forward), links("backlinks", lists.back));

  const real = (a: string, b: string) => truth.forward[a]?.includes(b) || truth.forward[b]?.includes(a);
  const paths: PairResult[] = [];
  for (const [from, to] of opts.pairs ?? seededPairs(truth.forward, opts.pairCount ?? 30)) {
    const want = truth.forward[from] && truth.forward[to] ? distances(truth.forward, from).get(to) : undefined;
    const { parsed } = await timed("graph_path", { from, to, types: LINK_TYPES });
    const path: string[] = parsed.length ? parsed : [];
    paths.push({ from, to, path, found: path.length > 0, real: path.length > 0 && path.slice(1).every((n, i) => real(path[i], n)), shortest: want !== undefined && path.length - 1 === want, ...(want === undefined && { stale: true }) });
  }

  const s = (await timed("graph_statistics", {}, true)).parsed;
  let entities: GraphReport["entities"];
  for (const e of opts.entities ?? []) {
    const card = (await call("search_hybrid", { query: e.name, limit: 8 })).parsed[0]?.entity;
    (entities ??= {})[e.name] = !!card && (e.path === undefined || card.path === e.path);
  }
  const latencyMs = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, { p50: percentile(v, 0.5), p95: percentile(v, 0.95) }]));
  const { forward: _, ...rest } = truth;
  return { truth: rest, forward, back, lists, paths, stats: { nodes: s.totalNodes, edges: s.totalEdges, orphans: s.orphanCount }, ...(entities && { entities }), latencyMs };
}

export function formatGraph(g: GraphReport): string[] {
  const t = g.truth;
  const ok = g.paths.filter((p) => !p.stale && p.found && p.real && p.shortest).length;
  const f = (m: LinkMetrics) => `precision ${m.precision.toFixed(3)} recall ${m.recall.toFixed(3)}`;
  const sk = t.skipped;
  const lines = ["", "graph (forwardlinks / backlinks / graph_path / graph_statistics)",
    `  truth: ${t.edges} links between live notes; not listed: generated ${sk.generated}, path_class.exclude ${sk.excluded}, results.exclude ${sk.resultsExcluded}; graph.exclude_hubs dropped ${sk.hubs} notes and ${sk.hubEdges} links`,
    `  forwardlinks ${f(g.forward)}`, `  backlinks    ${f(g.back)}`,
    `  graph_path ${ok}/${g.paths.filter((p) => !p.stale).length} found, every hop a real link, shortest${g.paths.some((p) => p.stale) ? ` (${g.paths.filter((p) => p.stale).length} frozen pairs no longer connected)` : ""}`,
    `  graph_statistics: ${g.stats.nodes} nodes, ${g.stats.edges} edges (all types), ${g.stats.orphans} orphans; truth ${t.nodes} nodes, ${t.edges} link edges`];
  if (g.entities) lines.push(`  entity cards ${Object.values(g.entities).filter(Boolean).length}/${Object.keys(g.entities).length}${Object.entries(g.entities).filter(([, v]) => !v).map(([k]) => ` missing: ${k}`).join("")}`);
  lines.push(`  latency ${Object.entries(g.latencyMs).map(([k, v]) => `${k} p50=${v.p50.toFixed(0)}ms p95=${v.p95.toFixed(0)}ms`).join("  ")}`);
  return lines;
}

/** Fails when any note's link list, a frozen pair's path or a passing entity card changed, or a pair is no longer found, real and shortest. */
export function checkGraph(base: GraphReport | undefined, now: GraphReport): { ok: boolean; lines: string[] } {
  if (!base) return { ok: true, lines: ["graph: not in the baseline (run eval --baseline to record it)"] };
  const lines: string[] = [];
  let ok = true;
  for (const dir of ["forward", "back"] as const) {
    const changed = [...new Set([...Object.keys(base.lists[dir]), ...Object.keys(now.lists[dir])])].filter((p) => (base.lists[dir][p] ?? []).join("\0") !== (now.lists[dir][p] ?? []).join("\0"));
    lines.push(`graph ${dir}links: ${changed.length ? `FAIL, ${changed.length} notes changed` : "unchanged"} (precision ${base[dir].precision.toFixed(3)} -> ${now[dir].precision.toFixed(3)}, recall ${base[dir].recall.toFixed(3)} -> ${now[dir].recall.toFixed(3)})`);
    for (const p of changed.slice(0, 10)) {
      const [b, n] = [base.lists[dir][p] ?? [], now.lists[dir][p] ?? []];
      lines.push(`  ${p}: -[${b.filter((x) => !n.includes(x)).join(", ")}] +[${n.filter((x) => !b.includes(x)).join(", ")}]`);
    }
    if (changed.length) ok = false;
  }
  const byKey = new Map(now.paths.map((p) => [`${p.from}\0${p.to}`, p]));
  const bad = base.paths.filter((b) => {
    const n = byKey.get(`${b.from}\0${b.to}`);
    return !n || (!n.stale && (!(n.found && n.real && n.shortest) || n.path.join("\0") !== b.path.join("\0")));
  });
  lines.push(`graph_path: ${bad.length ? `FAIL, ${bad.length} of ${base.paths.length} frozen pairs changed` : `${base.paths.length} frozen pairs unchanged`}`);
  for (const b of bad.slice(0, 10)) lines.push(`  ${b.from} -> ${b.to}: [${b.path.join(" > ")}] -> [${byKey.get(`${b.from}\0${b.to}`)?.path.join(" > ") ?? "pair missing"}]`);
  if (bad.length) ok = false;
  const lost = Object.entries(base.entities ?? {}).filter(([k, v]) => v && !now.entities?.[k]).map(([k]) => k);
  if (base.entities) lines.push(`entity cards: ${lost.length ? `FAIL, lost ${lost.join(", ")}` : "none lost"}`);
  if (lost.length) ok = false;
  const [b, n] = [base.stats, now.stats];
  if (b.nodes !== n.nodes || b.edges !== n.edges || b.orphans !== n.orphans) lines.push(`graph_statistics changed (noted, not failed): ${b.nodes}/${b.edges}/${b.orphans} -> ${n.nodes}/${n.edges}/${n.orphans} nodes/edges/orphans`);
  return { ok, lines };
}
