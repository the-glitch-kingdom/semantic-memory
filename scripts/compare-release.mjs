#!/usr/bin/env node
// Diffs two servers (a published release and this build) on the same questions, through MCP, so a memory change can be proven to
// move nothing (#118). Per question, for search_hybrid / search_semantic / search_text / search_graph: the whole reply (top-k paths
// and order, scores within 1e-6, snippets, matchedChunk, entity cards, related); per note: forwardlinks and backlinks; plus
// graph_statistics and graph_path on seeded pairs. Telemetry is off, so the usage boost cannot re-rank either side.
//
//   node scripts/compare-release.mjs --a <cli>@<root> --b <cli>@<root> --notes <rel> --set <file.jsonl>... [--wait-source <label>] [--out <file.json>]
// The reply text of every call is counted (estimated tokens, one fixed ratio: dist/core/eval-spend.js); the report carries a per-tool table,
// and a tool whose p50 or p95 rose past --token-tolerance (default 0.1) on side b is `tokensRise` (exit 1).
// --b-args "<args>" adds arguments to side b's server (`--shared`); --second <cli>@<root> --second-notes <rel> loads a SECOND project in
// the same run directory before side b is queried and keeps querying it throughout (the shared arm: one daemon, two projects).
//
//   node scripts/compare-release.mjs --warm <cli>@<root> --notes <rel> [--wait-source <label>]     (start, wait until ready, exit)
//
// <root> is the server's working directory (the repo), <rel> the notes folder inside it. Exit 1 on any difference. Run
// scripts/compare-release.sh for the arms (same index / fresh build) and the corpus copies.
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { CHARS_PER_TOKEN, SpendLog, checkSpend } from "../dist/core/eval-spend.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const TOL = 1e-6, LIMIT = 8, LINKS = ["link", "wikilink"];
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i < 0 ? undefined : args[i + 1]; };
const many = (k) => { const i = args.indexOf(k); if (i < 0) return []; const out = []; for (let j = i + 1; j < args.length && !args[j].startsWith("--"); j++) out.push(args[j]); return out; };
const notes = opt("--notes"), waitSource = opt("--wait-source"), tokenTol = Number(opt("--token-tolerance") ?? 0.1);
// every server of this run gets this socket directory: nothing here reaches a live daemon of the machine, and two sides never share one
const bArgs = (opt("--b-args") ?? "").split(" ").filter(Boolean);
const runDirs = [];
const newRunDir = () => { const d = mkdtempSync(join(tmpdir(), "sm-compare-run-")); runDirs.push(d); return d; };
process.on("exit", () => { for (const d of runDirs) rmSync(d, { recursive: true, force: true }); });
const split = (s) => { const i = s.lastIndexOf("@"); return { cli: s.slice(0, i), root: s.slice(i + 1) }; };

async function open({ cli, root }, readOnly = true, { args: extra = [], runDir = newRunDir(), notes: n = notes } = {}) {
  const client = new Client({ name: "compare-release", version: "1.0.0" });
  const spend = new SpendLog();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "--notes", n, ...(readOnly ? ["--read-only"] : []), ...extra], cwd: root, stderr: "ignore", env: { ...process.env, SEMANTIC_MEMORY_NO_TELEMETRY: "1", SEMANTIC_MEMORY_RUN_DIR: runDir } }));
  // a stdio server answers "Indexing in progress" until its index exists, and marks answers stale until the code graph has landed
  const call = async (name, a) => {
    for (const end = Date.now() + 1_800_000; ; await new Promise((r) => setTimeout(r, 250))) {
      const res = await client.callTool({ name, arguments: a });
      const text = res.content[0].text;
      let parsed; try { parsed = JSON.parse(text); } catch { parsed = undefined; }
      if (parsed !== undefined && !res._meta?.stale) { spend.add(name, res.content.map((c) => c.text ?? "").join(""), Array.isArray(parsed) ? parsed.length > 0 : true); return parsed; }
      if (Date.now() > end) throw new Error(`${name}: no settled answer: ${text.slice(0, 100)}`);
    }
  };
  // the source builds in the background: wait until a hit comes from it
  if (waitSource) for (const end = Date.now() + 1_800_000; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
    if ((await call("search_hybrid", { query: "what is the single entry point for client requests", limit: LIMIT })).some((h) => h.source === waitSource)) break;
  }
  return { call, spend, close: () => client.close() };
}

// the warm run builds the index, so it may write
if (opt("--warm")) { const s = await open(split(opt("--warm")), false); await s.call("search_hybrid", { query: "warm", limit: 1 }); await s.close(); process.exit(0); }

const questions = [...new Set(many("--set").flatMap((f) => readFileSync(f, "utf-8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l).q)))];
const pattern = (q) => (q.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter((w) => w.length > 2).join("|");

/** The second project of the shared arm: opened first (same run directory as side b), queried every 200 ms until `stop`. */
async function loadSecond(runDir) {
  if (!opt("--second")) return { stop: async () => {} };
  const s = await open(split(opt("--second")), true, { args: bArgs, runDir, notes: opt("--second-notes") ?? "." });
  let running = true, n = 0;
  const loop = (async () => { while (running) { await s.call("search_hybrid", { query: `second project query ${n++ % 5}`, limit: 3 }); await new Promise((r) => setTimeout(r, 200)); } })();
  return { stop: async () => { running = false; await loop; console.log(`second project: ${n} queries answered while side b ran`); await s.close(); } };
}

/** Everything one server says about the questions and the graph, as plain data. */
async function collect(side, { args = [], runDir = newRunDir(), second = false } = {}) {
  const sec = second ? await loadSecond(runDir) : { stop: async () => {} };
  const s = await open(side, true, { args, runDir }), out = { q: {}, forward: {}, back: {}, paths: {} };
  const files = (await s.call("list_notes", {})).map((n) => n.path ?? n).sort();
  for (const q of questions) {
    out.q[q] = {
      search_hybrid: await s.call("search_hybrid", { query: q, limit: LIMIT }),
      search_semantic: await s.call("search_semantic", { query: q, limit: LIMIT }),
      search_text: await s.call("search_text", { pattern: pattern(q), regex: true, limit: LIMIT }),
      search_graph: await s.call("search_graph", { concept: q, limit: LIMIT }),
    };
  }
  const list = async (tool, path) => (await s.call(tool, { path, limit: 100_000, types: LINKS })).map((n) => n.path);
  for (const f of files) { out.forward[f] = await list("forwardlinks", f); out.back[f] = await list("backlinks", f); }
  // 30 seeded pairs: every k-th note that has links, to a note two hops on (or one, when it ends there)
  const linked = files.filter((f) => out.forward[f].length);
  for (let i = 0, k = Math.max(1, Math.floor(linked.length / 30)); i < linked.length && Object.keys(out.paths).length < 30; i += k) {
    const from = linked[i], mid = out.forward[from][0], to = out.forward[mid]?.[0] ?? mid;
    out.paths[`${from} -> ${to}`] = await s.call("graph_path", { from, to, types: LINKS });
  }
  out.stats = await s.call("graph_statistics", {});
  out.spend = s.spend.report();
  await s.close();
  await sec.stop();
  return out;
}

/** Paths of every difference between two JSON values; numbers closer than TOL are equal. */
function diff(a, b, at = "", out = []) {
  if (typeof a === "number" && typeof b === "number") { if (Math.abs(a - b) > TOL) out.push(`${at}: ${a} vs ${b}`); }
  else if (Array.isArray(a) && Array.isArray(b)) { if (a.length !== b.length) out.push(`${at}: length ${a.length} vs ${b.length}`); for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${at}[${i}]`, out); }
  else if (a && b && typeof a === "object" && typeof b === "object") { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${at}.${k}`, out); }
  else if (a !== b) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} vs ${JSON.stringify(b)?.slice(0, 80)}`);
  return out;
}

const A = await collect(split(opt("--a"))), B = await collect(split(opt("--b")), { args: bArgs, second: !!opt("--second") });
const tok = checkSpend(A.spend, B.spend, tokenTol);
const rep = { tokens: { a: A.spend, b: B.spend, rise: !tok.ok, tolerance: tokenTol }, questions: questions.length, notes: Object.keys(A.forward).length, top3Changed: 0, tools: {}, graph: {}, diffs: [] };
const paths = (r, n) => (Array.isArray(r) ? r.slice(0, n).map((x) => `${x.source ?? ""}${x.path}`) : r);
for (const tool of ["search_hybrid", "search_semantic", "search_text", "search_graph"]) {
  const bad = questions.filter((q) => diff(A.q[q][tool], B.q[q][tool]).length), top3 = questions.filter((q) => JSON.stringify(paths(A.q[q][tool], 3)) !== JSON.stringify(paths(B.q[q][tool], 3)));
  rep.tools[tool] = { answered: questions.filter((q) => A.q[q][tool].length).length, differ: bad.length, top3Changed: top3.length, order: questions.filter((q) => JSON.stringify(paths(A.q[q][tool], LIMIT)) !== JSON.stringify(paths(B.q[q][tool], LIMIT))).length };
  if (tool === "search_hybrid" || tool === "search_semantic") rep.top3Changed += top3.length; // text and graph have no relevance order the gate pins
  for (const q of bad.slice(0, 5)) rep.diffs.push(`${tool} "${q.slice(0, 60)}": ${diff(A.q[q][tool], B.q[q][tool]).slice(0, 3).join("; ")}`);
}
for (const k of ["forward", "back", "paths", "stats"]) {
  const d = diff(A[k], B[k]); rep.graph[k] = d.length; rep.diffs.push(...d.slice(0, 5).map((x) => `${k}${x}`));
}
const total = Object.values(rep.tools).reduce((n, t) => n + t.differ, 0) + Object.values(rep.graph).reduce((n, x) => n + x, 0);
const version = (p) => { try { return createRequire(p)("../../package.json").version; } catch { return "?"; } };
rep.a = version(split(opt("--a")).cli); rep.b = version(split(opt("--b")).cli);
if (opt("--out")) writeFileSync(opt("--out"), JSON.stringify(rep, null, 2));
console.log(`compare ${rep.a} vs ${rep.b}: ${rep.questions} questions, ${rep.notes} notes`);
for (const [t, v] of Object.entries(rep.tools)) console.log(`  ${t}: ${v.differ} of ${v.answered} answered replies differ, ${v.order} in top-${LIMIT} order, ${v.top3Changed} in top 3`);
console.log(`  graph: ${Object.values(A.forward).reduce((n, l) => n + l.length, 0)} forward links, ${Object.keys(A.paths).length} graph_path pairs; forward ${rep.graph.forward}, back ${rep.graph.back}, graph_path ${rep.graph.paths}, graph_statistics ${rep.graph.stats} differences`);
console.log(`top3-changed: ${rep.top3Changed}`);
console.log(`tokens per tool (estimate, ${CHARS_PER_TOKEN} characters a token; a -> b: p50/p95/total)`);
for (const t of Object.keys(B.spend)) { const a = A.spend[t]?.tokens, b = B.spend[t].tokens; console.log(`  ${t}: ${a ? `${a.p50}/${a.p95}/${a.total}` : "-"} -> ${b.p50}/${b.p95}/${b.total}`); }
for (const l of tok.lines.filter((x) => / FAIL|^tokens:/.test(x))) console.log(`  ${l}`);
for (const d of rep.diffs.slice(0, 20)) console.log(`  ${d}`);
console.log(total ? "compare: DIFFERENT" : "compare: IDENTICAL");
process.exit(total || rep.tokens.rise ? 1 : 0);
