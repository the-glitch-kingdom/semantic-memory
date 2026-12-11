import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkGraph, distances, loadEntityProbes, parseLinks, runGraphEval, seededPairs, truthGraph, type GraphReport } from "../../src/core/retrieval-eval/graph.js";
import { checkResources, type Resources } from "../../src/core/retrieval-eval/resources.js";
import { checkBaseline, type Baseline, type EvalReport } from "../../src/core/retrieval-eval/suite.js";
import { DEFAULT_PATH_CLASS_CONFIG } from "../../src/core/path-class.js";
import { DEFAULT_EXCLUDE_HUBS } from "../../src/core/graph.js";

const docs = (o: Record<string, string>) => new Map(Object.entries(o));
const truth = (o: Record<string, string>, hubs: string[] = [], pathClass = { ...DEFAULT_PATH_CLASS_CONFIG, resultsExclude: [] }) => truthGraph(docs(o), pathClass, hubs);

describe("parseLinks", () => {
  it("reads body links and wikilinks, not frontmatter, code, or images", () => {
    const text = ["---", "title: x", "related: [[in-frontmatter]] [fm](fm.md)", "---", "[a](a.md) [b](../b.md#sec) ![img](pic.md) [web](https://x.org/w.md)", "[[w1]] [[w2|alias]] [[w3#heading]]", "`[c](code.md)` and `[[codespan]]`", "```", "[d](fenced.md) [[fenced]]", "```", "", "[ref]: ref.md"].join("\n");
    const { md, wiki } = parseLinks(text);
    expect(md).toEqual(["a.md", "../b.md#sec", "https://x.org/w.md", "ref.md"]);
    expect(wiki).toEqual(["w1", "w2", "w3"]);
  });
});

describe("truthGraph", () => {
  const live = { "a/one.md": "[two](two.md) [[three]] [self](one.md) [gone](nowhere.md)", "a/two.md": "[[One]]", "b/three.md": "[x](../a/one.md#top)" };

  it("resolves relative links, wikilinks by name (case-insensitively) and ignores self and dead links", () => {
    expect(truth(live).forward).toEqual({ "a/one.md": ["a/two.md", "b/three.md"], "a/two.md": ["a/one.md"], "b/three.md": ["a/one.md"] });
  });

  it("skips archived, generated and results-excluded notes, and counts why", () => {
    const t = truth({ ...live, "archive/old.md": "[one](../a/one.md)", "a/gen.md": "---\ngenerated: true\n---\n[one](one.md)" });
    expect(Object.keys(t.forward).sort()).toEqual(["a/one.md", "a/two.md", "b/three.md"]);
    expect(t.skipped).toMatchObject({ generated: 1, excluded: 1 });
    expect(t.nodes).toBe(4); // the archived note is a graph node, the generated one is not
  });

  it("a link to an archived note is no edge (backlinks hide archived notes)", () => {
    expect(truth({ "a.md": "[o](archive/old.md)", "archive/old.md": "x" }).forward["a.md"]).toEqual([]);
  });

  it("exclude_hubs: hub notes are not nodes; their links are counted, not scored", () => {
    const t = truth({ "INDEX.md": "[a](a.md) [b](b.md)", "a.md": "[i](INDEX.md) [b](b.md)", "b.md": "x" }, DEFAULT_EXCLUDE_HUBS);
    expect(t.forward).toEqual({ "a.md": ["b.md"], "b.md": [] });
    expect(t.skipped).toMatchObject({ hubs: 1, hubEdges: 3 });
    expect(truth({ "INDEX.md": "[a](a.md)", "a.md": "x" }).forward["INDEX.md"]).toEqual(["a.md"]);
  });

  it("hub notes that results.exclude hides (the default) are counted as hubs, not scored", () => {
    const t = truth({ "INDEX.md": "[a](a.md)", "a.md": "[i](INDEX.md)" }, DEFAULT_EXCLUDE_HUBS, DEFAULT_PATH_CLASS_CONFIG);
    expect(t.forward).toEqual({ "a.md": [] });
    expect(t.skipped).toMatchObject({ hubs: 1, hubEdges: 2 });
  });

  it("an ambiguous wikilink goes to the closest note, a tie to no edge (same rule as the graph, #119)", () => {
    const t = truth({ "a/README.md": "x", "b/README.md": "x", "c/README.md": "x", "a/n.md": "[[README]]", "top.md": "[[README]]" });
    expect(t.forward["a/n.md"]).toEqual(["a/README.md"]);
    expect(t.forward["top.md"]).toEqual([]);
  });
});

describe("seededPairs and distances", () => {
  const forward = { a: ["b"], b: ["c"], c: [], d: ["e"], e: [], lone: [] };
  it("gives connected pairs, the same ones every time", () => {
    const pairs = seededPairs(forward, 5);
    expect(pairs).toEqual(seededPairs(forward, 5));
    expect(pairs.length).toBe(5);
    for (const [x, y] of pairs) expect(distances(forward, x).has(y)).toBe(true);
    expect(new Set(pairs.map((p) => p.join())).size).toBe(5);
  });
  it("hops count links in either direction", () => {
    expect(distances(forward, "c").get("a")).toBe(2);
  });
});

/** A fake server over `forward`: forwardlinks / backlinks / graph_path / graph_statistics / search_hybrid. */
const fake = (forward: Record<string, string[]>, drop?: [string, string]) => async (name: string, args: Record<string, any>) => {
  const edges = Object.entries(forward).flatMap(([a, ts]) => ts.map((t) => [a, t] as const)).filter(([a, t]) => !(drop && a === drop[0] && t === drop[1]));
  const parsed = name === "forwardlinks" ? edges.filter(([a]) => a === args.path).map(([, t]) => ({ path: t }))
    : name === "backlinks" ? edges.filter(([, t]) => t === args.path).map(([a]) => ({ path: a }))
    : name === "graph_path" ? (() => {
      const fw = Object.fromEntries(Object.keys(forward).map((k) => [k, edges.filter(([a]) => a === k).map(([, t]) => t)]));
      const prev = new Map<string, string | null>([[args.from, null]]);
      for (const q = [args.from as string]; q.length; ) { const n = q.shift()!; for (const m of [...fw[n], ...edges.filter(([, t]) => t === n).map(([a]) => a)]) if (!prev.has(m)) { prev.set(m, n); q.push(m); } }
      const out: string[] = [];
      for (let p: string | null | undefined = args.to; p; p = prev.get(p)) out.unshift(p);
      return prev.has(args.to) ? out : [];
    })()
    : name === "graph_statistics" ? { totalNodes: Object.keys(forward).length, totalEdges: edges.length, orphanCount: 0 }
    : [{ entity: { path: "src/x.ts" } }];
  return { parsed, bytes: 0 };
};

describe("runGraphEval and checkGraph", () => {
  const files = { "a.md": "[b](b.md)", "b.md": "[c](c.md)", "c.md": "[a](a.md)", "d.md": "x" };
  const t = truth(files);

  it("scores precision, recall and paths against the truth; a dropped link lowers recall and fails the check", async () => {
    const base = await runGraphEval(fake(t.forward), t, { pairs: [["a", "c"], ["a", "b"]].map(([x, y]) => [`${x}.md`, `${y}.md`] as [string, string]) });
    expect(base.forward).toEqual({ precision: 1, recall: 1 });
    expect(base.paths.map((p) => [p.found, p.real, p.shortest])).toEqual([[true, true, true], [true, true, true]]);
    expect(checkGraph(base, base).ok).toBe(true);

    const broken = await runGraphEval(fake(t.forward, ["a.md", "b.md"]), t, { pairs: base.paths.map((p) => [p.from, p.to]) });
    expect(broken.forward.recall).toBeLessThan(1);
    const r = checkGraph(base, broken);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toMatch(/graph forwardlinks: FAIL, 1 notes changed/);
    expect(r.lines.join("\n")).toMatch(/a\.md: -\[b\.md\]/);
  });

  it("entity probes: a missing card, or one at another path, is false; no probes, no entry", async () => {
    const r = await runGraphEval(fake(t.forward), t, { pairs: [], entities: [{ name: "ok", path: "src/x.ts" }, { name: "wrong", path: "src/y.ts" }, { name: "any" }] });
    expect(r.entities).toEqual({ ok: true, wrong: false, any: true });
    expect((await runGraphEval(fake(t.forward), t, { pairs: [] })).entities).toBeUndefined();
    const base = { ...r, entities: { ok: true } } as GraphReport;
    expect(checkGraph(base, { ...r, entities: { ok: false } }).ok).toBe(false);
    expect(checkGraph(base, r).ok).toBe(true);
  });

  it("a frozen pair that is no longer connected in the files is stale, not a failure of the server", async () => {
    const base = await runGraphEval(fake(t.forward), t, { pairs: [["a.md", "c.md"]] });
    const t2 = truth({ ...files, "a.md": "x", "b.md": "x", "c.md": "x" });
    const now = await runGraphEval(fake(t2.forward), t2, { pairs: [["a.md", "c.md"]] });
    expect(now.paths[0].stale).toBe(true);
    expect(checkGraph(base, now).lines.join("\n")).toMatch(/graph_path: 1 frozen pairs unchanged/);
  });

  it("no baseline graph section: says so and passes", () => {
    expect(checkGraph(undefined, {} as GraphReport)).toEqual({ ok: true, lines: [expect.stringMatching(/not in the baseline/)] });
  });
});

describe("loadEntityProbes", () => {
  it("reads entities.json, and returns undefined without one", () => {
    const d = mkdtempSync(join(tmpdir(), "ent-"));
    expect(loadEntityProbes(d)).toBeUndefined();
    writeFileSync(join(d, "entities.json"), JSON.stringify([{ name: "a", path: "a.ts" }]));
    expect(loadEntityProbes(d)).toEqual([{ name: "a", path: "a.ts" }]);
    writeFileSync(join(d, "entities.json"), JSON.stringify({ nope: 1 }));
    expect(() => loadEntityProbes(d)).toThrow(/expected a list/);
  });
});

describe("checkResources", () => {
  const r = (o: Partial<Resources> = {}): Resources => ({ firstAnswerMs: 8000, startupPeakMb: 900, peakMb: 1000, settledMb: 600, cpuSec: 30, loadStart: 1, loadEnd: 1, ...o });
  it("passes within the tolerance and an improvement, fails growth beyond it, naming the load for a time", () => {
    expect(checkResources(r(), r({ peakMb: 1150, settledMb: 500 })).ok).toBe(true);
    const bad = checkResources(r(), r({ peakMb: 1300, firstAnswerMs: 12000, loadStart: 9, loadEnd: 10 }));
    expect(bad.ok).toBe(false);
    expect(bad.lines.join("\n")).toMatch(/firstAnswerMs: 8000 -> 12000 FAIL[\s\S]*load average 1\/1 in the baseline, 9\/10 now[\s\S]*peakMb: 1000 -> 1300 FAIL/);
    expect(checkResources(r(), r({ peakMb: 1300 }), 0.5).ok).toBe(true);
  });
  it("ignores a change below the noise floor, and null (no /proc) values", () => {
    expect(checkResources(r({ firstAnswerMs: 100 }), r({ firstAnswerMs: 300 })).ok).toBe(true);
    expect(checkResources(r(), r({ peakMb: null, settledMb: null })).ok).toBe(true);
  });
  it("says when resources were not measured or not recorded", () => {
    expect(checkResources(r(), undefined).lines[0]).toMatch(/not measured/);
    expect(checkResources(undefined, r()).lines[0]).toMatch(/not in the baseline/);
  });
});

describe("checkBaseline with an older baseline.json", () => {
  const arm = { all: { tiers: { all: { n: 4, at: { 1: 4, 3: 4, 8: 4 } } }, negativesFlagged: 0, negativeTop: [] }, outcomes: {} };
  const old: Baseline = { version: "1.34.0", setHash: "s", corpus: { docs: 1, hash: "c" }, arms: { x: { a1: 4, a3: 4, a8: 4, negFlagged: 0, n: 4, negN: 0, outcomes: {} } } };
  const report = { setHash: "s", corpus: { docs: 1, hash: "c" }, arms: { x: arm }, graph: { forward: { precision: 1, recall: 1 } }, resources: r0(), tokens: {} } as unknown as EvalReport;
  function r0() { return { firstAnswerMs: 1, startupPeakMb: 1, peakMb: 1, settledMb: 1, cpuSec: 1, loadStart: 0, loadEnd: 0 }; }

  it("still checks the search counts and says the graph and resource sections are missing", () => {
    const r = checkBaseline(old, report);
    expect(r.ok).toBe(true);
    expect(r.lines.join("\n")).toMatch(/graph: not in the baseline[\s\S]*resources: not in the baseline[\s\S]*tokens: not in the baseline/);
    const bad = checkBaseline({ ...old, arms: { x: { ...old.arms.x, a1: 9 } } }, report);
    expect(bad.ok).toBe(false);
  });
});
