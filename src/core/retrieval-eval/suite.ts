import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { listMarkdown } from "../indexer.js";
import { loadDecayConfig } from "../decay.js";
import { deriveSessionDir } from "../session.js";
import { repoRoot } from "../skill-evidence.js";
import { loadExcludeHubs } from "../graph.js";
import { loadPathClassConfig } from "../path-class.js";
import { openEval, type EvalVia } from "./runner.js";
import { facetIssue, formatArm, grepPattern, parseGolden, runFacetEval, type ArmFn, type ArmMetrics, type FacetCase } from "./metrics.js";
import { checkGraph, formatGraph, loadEntityProbes, runGraphEval, truthGraph, type GraphReport } from "./graph.js";
import { checkResources, coldReindex, loadNow, processCosts, type Resources } from "./resources.js";
import { checkSpend, formatSpend, type Spend } from "../eval-spend.js";
import { diagnose, formatSections, judgeTargets, top3Shares, type Diagnosis, type Ground, type TargetsReport } from "./report.js";
import type { Targets } from "./targets.js";

/** `--dir`; else the eval dir the notes folder already has (the pre-1.31 default, kept so baselines stay put); else `<repo root>/.claude/.semantic-memory/eval`. */
export const evalDir = (notes: string, dir?: string) => {
  if (dir) return resolve(dir);
  const legacy = join(deriveSessionDir(notes), "eval");
  return existsSync(legacy) ? legacy : join(repoRoot(resolve(notes)), ".claude", ".semantic-memory", "eval");
};

/** `--set` files, or every `*.jsonl` in the eval dir. */
export function loadSets(notes: string, sets: string[] | undefined, dir?: string): FacetCase[] {
  const files = sets?.length ? sets.map((s) => resolve(s)) : existsSync(evalDir(notes, dir)) ? readdirSync(evalDir(notes, dir)).filter((f) => f.endsWith(".jsonl")).sort().map((f) => join(evalDir(notes, dir), f)) : [];
  if (!files.length) throw new Error(`No question sets: pass --set <file.jsonl> or put *.jsonl in ${evalDir(notes, dir)}.`);
  return files.flatMap((f) => (parseGolden(readFileSync(f, "utf-8")) as unknown as (FacetCase & { negative?: boolean })[]).map(normalizeCase));
}

/** `negative: true` means tier "negative" (only the tier is scored); a row with neither a tier nor facets cannot be scored, so it is refused. */
export function normalizeCase({ negative, ...c }: FacetCase & { negative?: boolean }): FacetCase {
  if (negative) c.tier = "negative";
  if (!c.tier && !c.facets?.length) throw new Error(`Eval row ${c.id}: needs a tier or facets (or negative: true)`);
  return c;
}

/** Cases that cannot be answered by the live docs: a facet no doc matches, a bad regex, or a missing expected doc. A blind case whose facet no doc matches is kept: it is a coverage miss (#96), not a stale question. */
export function findStale(cases: FacetCase[], docs: Map<string, string>): { stale: { id: string; why: string }[]; live: FacetCase[] } {
  const stale: { id: string; why: string }[] = [];
  const live = cases.filter((c) => {
    for (const p of c.expected ?? []) if (!docs.has(p)) return stale.push({ id: c.id, why: `expected doc gone: ${p}` }), false;
    const issue = facetIssue(c, docs);
    if (issue && !(c.blind && issue.unmatched)) return stale.push({ id: c.id, why: issue.why }), false;
    return true;
  });
  return { stale, live };
}

export interface ArmReport {
  all: ArmMetrics;
  /** Questions not marked `tune`. */
  clean: ArmMetrics;
  /** Negatives flagged `no_strong_match`, by negative_kind. */
  negatives: Record<string, { n: number; flagged: number }>;
  /** Per question: the first k in 1/3/8 that answers it (0 = none) or, for a negative, 1 when flagged. */
  outcomes: Record<string, number>;
}
/** What an agent sees from the stdio server (`eval --via mcp`): when the first real answer came, and what the #1 results carry. */
export interface McpReport {
  waitForReady: boolean;
  firstAnswerMs: number | null;
  questions: number;
  relatedPerTop: number;
  top1With: Record<string, number>;
}
/** A title that is just the path is what a result carries before its doc metadata is installed (load_priority and status come with `full` only). */
const TOP1_FIELDS: Record<string, (t: any) => boolean> = {
  titled: (t) => !!t.title && t.title !== t.path,
  section: (t) => !!t.section, anchor: (t) => !!t.anchor, code: (t) => !!t.code, decay: (t) => !!t.decay, grounding: (t) => !!t.grounding,
};

/** What search_hybrid returned for one question, compared between the in-process and stdio arms by the release gate. */
export interface Probe { top3: string[]; related: string[]; entity: boolean }

export interface EvalReport {
  /** Hybrid answer per question text: the release gate fails when the two arms differ. */
  probes: Record<string, Probe>;
  /** Present with `--via mcp`. */
  mcp?: McpReport;
  /** Present with `--via mcp`: what the server process cost. */
  resources?: Resources;
  /** Context cost of every tool response of the run (both arms), per tool. */
  tokens: Spend;
  /** The link graph against the truth read from the files, graph_path, graph_statistics and entity cards. */
  graph: GraphReport;
  /** Things that make part of the run mean less (e.g. no `.git`: entity cards and code grounding are off). */
  warnings: string[];
  cases: number;
  /** sha256 of the live question set, and of the doc paths + mtimes: what a baseline was measured on. */
  setHash: string;
  corpus: { docs: number; hash: string };
  stale: { id: string; why: string }[];
  /** What the run searched with: the ranking settings that move results (the tools ran at their default granularity). */
  settings: { granularity: "section"; decay: boolean; decayCode: boolean };
  arms: Record<string, ArmReport>;
  /** Metric / value / target / met (runSuite with targets). */
  targets?: TargetsReport;
  /** Per-miss labels and the grep oracle's line. */
  diagnosis?: Diagnosis;
}

/** Each question hits an arm once; the "clean" and per-kind passes replay the cached response (latency comes from the first pass). */
const memo = (arm: ArmFn): ArmFn => {
  const seen = new Map<string, ReturnType<ArmFn>>();
  return (q, limit) => seen.get(`${limit}\0${q}`) ?? (seen.set(`${limit}\0${q}`, arm(q, limit)), seen.get(`${limit}\0${q}`)!);
};

/** `pairs`: the graph_path pairs frozen in a baseline (a check re-runs those, not new ones); `cold`: also time a full reindex of a copy of the notes; `evalDir`: where `entities.json` is. */
export interface SuiteOptions { pairs?: [string, string][]; cold?: boolean; evalDir?: string }

export async function runSuite(notes: string, cases: FacetCase[], via?: EvalVia, targets?: Targets, opts: SuiteOptions = {}): Promise<EvalReport> {
  const root = resolve(notes);
  const docs = new Map<string, string>();
  const stamp = createHash("sha256");
  for (const p of await listMarkdown(root)) {
    docs.set(p, readFileSync(join(root, p), "utf-8"));
    stamp.update(`${p}\0${statSync(join(root, p)).mtimeMs}\n`);
  }
  const { stale, live } = findStale(cases, docs);
  const textOf = (p: string) => docs.get(p) ?? "";

  const ev = await openEval(via ? notes : root, via);
  const loadStart = loadNow();
  try {
    const grep: ArmFn = async (q, limit) => {
      const { parsed, bytes } = await ev.call("search_text", { pattern: grepPattern(q), regex: true, limit });
      return { results: parsed.map((r: any) => ({ path: r.path, score: r.score })), bytes };
    };
    const negatives = new Set(live.filter((c) => c.tier === "negative").map((c) => c.q));
    const seen = { n: 0, related: 0, fields: Object.fromEntries(Object.keys(TOP1_FIELDS).map((k) => [k, 0])) };
    const hybrid = ev.tool("search_hybrid");
    const probes: Record<string, Probe> = {};
    const ground: Record<string, Ground> = {};
    const top8: Record<string, string[]> = {};
    const counted: ArmFn = async (q, limit) => {
      const r = await hybrid(q, limit);
      ground[q] ??= r.grounding ?? {};
      top8[q] ??= r.results.slice(0, 8).map((x) => x.path);
      probes[q] ??= { top3: r.results.slice(0, 3).map((x) => x.path), related: r.related ?? [], entity: !!r.top?.entity };
      if (!negatives.has(q) && r.top) {
        seen.n++; seen.related += r.related?.length ?? 0;
        for (const [k, has] of Object.entries(TOP1_FIELDS)) if (has(r.top)) seen.fields[k]++;
      }
      return r;
    };
    const armFns: Record<string, ArmFn> = { search_hybrid: counted, search_semantic: ev.tool("search_semantic"), search_text: ev.tool("search_text"), search_graph: ev.tool("search_graph", {}, "concept"), grep };
    const arms: Record<string, ArmReport> = {};
    const blindCases = live.filter((c) => c.blind);
    let blindM: ArmMetrics | undefined;
    for (const [name, raw] of Object.entries(armFns)) {
      const arm = memo(raw);
      // search_graph has no relevance score to flag a negative with
      const scored = name === "search_graph" ? live.filter((c) => c.tier !== "negative") : live;
      const all = await runFacetEval(scored, arm, textOf);
      const clean = await runFacetEval(scored.filter((c) => c.split !== "tune"), arm, textOf);
      if (name === "search_hybrid" && blindCases.length) blindM = await runFacetEval(blindCases, arm, textOf);
      const negatives: ArmReport["negatives"] = {};
      for (const kind of new Set(scored.filter((c) => c.tier === "negative").map((c) => c.negative_kind ?? "unspecified"))) {
        const m = await runFacetEval(scored.filter((c) => c.tier === "negative" && (c.negative_kind ?? "unspecified") === kind), arm, textOf);
        negatives[kind] = { n: m.negativeTop.length, flagged: m.negativesFlagged };
      }
      const outcomes: ArmReport["outcomes"] = {};
      for (const c of scored) {
        const m = await runFacetEval([c], arm, textOf);
        outcomes[c.id] = c.tier === "negative" ? m.negativesFlagged : [1, 3, 8].find((k) => m.tiers.all.at[k]) ?? 0;
      }
      arms[name] = { all, clean, negatives, outcomes };
    }
    const setHash = createHash("sha256").update(JSON.stringify(live)).digest("hex");
    const decay = loadDecayConfig(root);
    const gitRoot = repoRoot(root);
    const warnings: string[] = [];
    if (!existsSync(join(gitRoot, ".git"))) warnings.push(`no .git at the project root (${gitRoot}): entity cards and code grounding are off`);
    const entities = (opts.evalDir ? loadEntityProbes(opts.evalDir) : undefined)?.filter((e) => {
      const gone = e.path && !existsSync(join(gitRoot, e.path));
      if (gone) warnings.push(`entity probe ${e.name}: ${e.path} does not exist, skipped`);
      return !gone;
    });
    const graph = await runGraphEval(ev.call, truthGraph(docs, loadPathClassConfig(root), loadExcludeHubs(root)), { pairs: opts.pairs, entities });
    let mcp: McpReport | undefined;
    let resources: Resources | undefined;
    if (via) {
      mcp = { waitForReady: !!via.waitForReady, firstAnswerMs: ev.timing.firstAnswerMs ?? null, questions: seen.n, relatedPerTop: seen.n ? +(seen.related / seen.n).toFixed(2) : 0, top1With: seen.fields };
      const { main, others, totalSettledMb } = processCosts(ev.pid(), via.daemonPid);
      resources = { pid: main?.pid ?? null, role: main?.role, ...(others.length && { others }), totalSettledMb, firstAnswerMs: ev.timing.firstAnswerMs ?? null, startupPeakMb: ev.timing.startupPeakMb ?? null, peakMb: main?.peakMb ?? null, settledMb: main?.settledMb ?? null, cpuSec: main?.cpuSec ?? null, loadStart, loadEnd: loadNow() };
      if (opts.cold) resources.cold = await coldReindex(via.cli, root, via.cwd);
    }
    const top3 = Object.fromEntries(Object.entries(probes).map(([q, p]) => [q, p.top3]));
    const judged = targets && judgeTargets(targets, arms.search_hybrid.all, top3Shares(live, top3, ground, textOf), blindM && { m: blindM, shares: top3Shares(blindCases, top3, ground, textOf), n: blindCases.length });
    return { ...(mcp && { mcp }), ...(resources && { resources }), tokens: ev.spend.report(), graph, warnings, probes, cases: live.length, setHash, corpus: { docs: docs.size, hash: stamp.digest("hex") }, stale, settings: { granularity: "section", decay: decay.enabled, decayCode: decay.code.enabled }, arms, ...(judged && { targets: judged }), diagnosis: diagnose(live, docs, arms.search_hybrid, arms.grep, top3, ground, top8) };
  } finally {
    await ev.close();
  }
}

export function formatSuite(r: EvalReport): string {
  const lines = [`${r.cases} questions${r.stale.length ? `, ${r.stale.length} stale (skipped)` : ""}`];
  lines.push(`settings: granularity=${r.settings.granularity} decay=${r.settings.decay ? "on" : "off"} decay.code=${r.settings.decayCode ? "on" : "off"}`);
  lines.push("usage boost: off (eval servers run without telemetry, so earlier reads cannot re-rank a measurement)");
  for (const s of r.stale) lines.push(`  stale ${s.id}: ${s.why}`);
  for (const [name, a] of Object.entries(r.arms)) {
    lines.push("", `${name}`, formatArm("all  ", a.all));
    if (a.clean.tiers.all?.n !== a.all.tiers.all?.n) lines.push(formatArm("clean", a.clean));
    if (a.all.expectedN) lines.push(`  found@1/3/8 = ${[1, 3, 8].map((k) => `${a.all.foundAt[k]}/${a.all.expectedN}`).join(" ")}  MRR=${a.all.mrr.toFixed(3)}`);
    lines.push(`  latency p50=${a.all.latencyMs.p50.toFixed(0)}ms p95=${a.all.latencyMs.p95.toFixed(0)}ms`);
    for (const [kind, n] of Object.entries(a.negatives)) lines.push(`  negatives ${kind}: flagged ${n.flagged}/${n.n}`);
  }
  for (const w of r.warnings) lines.push("", `warning: ${w}`);
  lines.push(...formatGraph(r.graph));
  if (r.resources) {
    const x = r.resources, n = (v: number | null, u: string) => (v === null ? "n/a" : `${v.toFixed(0)}${u}`);
    const who = x.role ? ` of the ${x.role} (pid ${x.pid})` : "";
    lines.push("", "resources (the server process)", `  first answer ${n(x.firstAnswerMs, "ms")}, start-up peak ${n(x.startupPeakMb, " MB")}, peak ${n(x.peakMb, " MB")}, settled ${n(x.settledMb, " MB")}, cpu ${n(x.cpuSec, "s")}, load average ${x.loadStart} -> ${x.loadEnd}`);
    if (x.others?.length) lines.push(`  apart: ${x.others.map((o) => `${o.role} pid ${o.pid} settled ${n(o.settledMb, " MB")} peak ${n(o.peakMb, " MB")}`).join("; ")}; total settled ${n(x.totalSettledMb ?? null, " MB")}${who}`);
    if (x.cold) lines.push(`  cold reindex (copy of the notes) ${n(x.cold.wallMs / 1000, "s")}, peak ${n(x.cold.peakMb, " MB")}, cpu ${n(x.cold.cpuSec, "s")}`);
  }
  lines.push("", ...formatSpend(r.tokens));
  return [...lines, ...formatSections(r)].join("\n");
}

/** The counts a floor holds: answered @1/@3/@8 over the answerable questions, and negatives flagged. */
const counts = (a: ArmReport) => ({ a1: a.all.tiers.all?.at[1] ?? 0, a3: a.all.tiers.all?.at[3] ?? 0, a8: a.all.tiers.all?.at[8] ?? 0, negFlagged: a.all.negativesFlagged });

export interface Baseline {
  version: string;
  setHash: string;
  corpus: { docs: number; hash: string };
  arms: Record<string, ReturnType<typeof counts> & { n: number; negN: number; outcomes: Record<string, number> }>;
  /** Absent in a baseline from before 1.35.0: --check then still checks the search counts and says so. */
  graph?: GraphReport;
  resources?: Resources;
  /** Absent in a baseline from before 1.36.0: --check then prints the table and says so. */
  tokens?: Spend;
}

export const baselinePath = (notes: string, dir?: string) => join(evalDir(notes, dir), "baseline.json");

export function writeBaseline(path: string, r: EvalReport, version: string): void {
  const arms: Baseline["arms"] = {};
  for (const [name, a] of Object.entries(r.arms)) arms[name] = { ...counts(a), n: a.all.tiers.all?.n ?? 0, negN: a.all.negativeTop.length, outcomes: a.outcomes };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ version, setHash: r.setHash, corpus: r.corpus, arms, graph: r.graph, tokens: r.tokens, ...(r.resources && { resources: r.resources }) } satisfies Baseline, null, 2) + "\n");
}

/** Fails when a count drops by more than `band` questions; a changed corpus or set only warns. */
export function checkBaseline(base: Baseline, r: EvalReport, band = 1, tolerance = 0.2, tokenTolerance = 0.1): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  if (base.corpus.hash !== r.corpus.hash) lines.push(`warning: corpus changed since the baseline (${base.corpus.docs} -> ${r.corpus.docs} docs, or paths/mtimes differ); counts may move for that reason`);
  if (base.setHash !== r.setHash) lines.push("warning: the question set changed since the baseline");
  let ok = true;
  for (const [name, a] of Object.entries(r.arms)) {
    const b = base.arms[name];
    if (!b) { lines.push(`${name}: not in the baseline`); continue; }
    const cur = counts(a);
    const bad: string[] = [];
    for (const m of ["a1", "a3", "a8", "negFlagged"] as const) {
      const total = m === "negFlagged" ? b.negN : b.n;
      const p = total ? b[m] / total : 0;
      lines.push(`${name} ${m}: ${b[m]} -> ${cur[m]} (binomial SD ${Math.sqrt(total * p * (1 - p)).toFixed(1)})`);
      if (b[m] - cur[m] > band) bad.push(m);
    }
    if (bad.length) {
      ok = false;
      lines.push(`${name}: FAIL, ${bad.join(", ")} dropped by more than ${band}`);
      // flipped = answered (or flagged) in the baseline, ranked worse or not at all now
      for (const [id, o] of Object.entries(b.outcomes)) {
        const now = a.outcomes[id];
        if (o !== 0 && now !== undefined && (now === 0 || now > o)) lines.push(`  flipped ${id}: ${o} -> ${now}`);
      }
    }
  }
  for (const c of [checkGraph(base.graph, r.graph), checkResources(base.resources, r.resources, tolerance), checkSpend(base.tokens, r.tokens, tokenTolerance)]) { ok &&= c.ok; lines.push(...c.lines); }
  return { ok, lines };
}
