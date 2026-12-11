#!/usr/bin/env node
// What N sessions cost together: starts N MCP servers one after the other (as sessions open), each answering a first search, and reports the
// total memory of every semantic-memory process of the scenario, the start-up peak, the first answer of each session and the load average.
// A dedicated server is one process a session (1.35.0); a shared daemon plus a stub a session shows up here with no change, because the total is
// taken over the whole process tree of every session PLUS any process whose command line matches --match (a daemon is not its stub's child).
//
//   node scripts/multi-session.mjs --cli <cli.js> --session <root>@<notes> [--session <root>@<notes>]... [--args "<extra server args>"] [--match <regex>]
//        [--settle-ms 8000] [--label <text>] [--out <file.json>]
//
// <root> is the session's project (the server's working directory), <notes> the notes folder inside it. Servers run --read-only on a prebuilt index
// (the numbers are the cost of holding and searching it, not of building it) with telemetry off and a run directory of their own. Linux only (/proc).
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i < 0 ? undefined : args[i + 1]; };
const all = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []));
const cli = opt("--cli"), sessions = all("--session").map((s) => { const i = s.lastIndexOf("@"); return { root: s.slice(0, i), notes: s.slice(i + 1) }; });
if (!cli || !sessions.length) { console.error("usage: multi-session.mjs --cli <cli.js> --session <root>@<notes>... [--args ..] [--match re] [--settle-ms n] [--label t] [--out f]"); process.exit(2); }
const extra = (opt("--args") ?? "").split(" ").filter(Boolean), match = opt("--match") && new RegExp(opt("--match")), settleMs = Number(opt("--settle-ms") ?? 8000);
const QUERY = "how do I configure this", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const runDir = mkdtempSync(join(tmpdir(), "sm-multi-run-"));

const kids = (pid) => { try { return readdirSync(`/proc/${pid}/task`).flatMap((t) => readFileSync(`/proc/${pid}/task/${t}/children`, "utf-8").split(" ").filter(Boolean).map(Number)); } catch { return []; } };
const tree = (pid) => { const out = []; for (const q = [pid]; q.length; ) { const p = q.shift(); out.push(p); q.push(...kids(p)); } return out; };
const matching = () => { if (!match) return []; return readdirSync("/proc").filter((d) => /^\d+$/.test(d) && +d !== process.pid).filter((d) => { try { return match.test(readFileSync(`/proc/${d}/cmdline`, "utf-8").replaceAll("\0", " ")); } catch { return false; } }).map(Number); };
const mb = (st, k) => Number(new RegExp(`^${k}:\\s+(\\d+) kB`, "m").exec(st)?.[1] ?? 0) / 1024; // a process that is starting or exiting has no VmRSS yet
const usage = (pid) => { try { const st = readFileSync(`/proc/${pid}/status`, "utf-8"); return { pid, rss: mb(st, "VmRSS"), hwm: mb(st, "VmHWM"), cmd: readFileSync(`/proc/${pid}/cmdline`, "utf-8").replaceAll("\0", " ").slice(0, 90) }; } catch { return null; } };
const transports = [];
/** Every process of the scenario now. */
const procs = () => [...new Set([...transports.flatMap((t) => (t.pid ? tree(t.pid) : [])), ...matching()])].map(usage).filter(Boolean);
const totalRss = () => procs().reduce((n, p) => n + p.rss, 0);

let peak = 0, phase = { peak: 0 };
const sampler = setInterval(() => { const t = totalRss(); peak = Math.max(peak, t); phase.peak = Math.max(phase.peak, t); }, 100);

const loadStart = +loadavg()[0].toFixed(2), clients = [], per = [];
for (const [i, s] of sessions.entries()) {
  phase = { peak: totalRss() };
  const before = phase.peak, t0 = Date.now();
  const client = new Client({ name: "multi-session", version: "1.0.0" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, "--notes", s.notes, "--read-only", ...extra], cwd: s.root, stderr: "ignore", env: { ...process.env, SEMANTIC_MEMORY_NO_TELEMETRY: "1", SEMANTIC_MEMORY_RUN_DIR: runDir } });
  transports.push(transport); await client.connect(transport); clients.push(client);
  for (const end = Date.now() + 1_800_000; ; await sleep(250)) { // "Indexing in progress" until the vectors are loaded; a stale answer until the code graph landed
    const res = await client.callTool({ name: "search_hybrid", arguments: { query: QUERY, limit: 8 } });
    let parsed; try { parsed = JSON.parse(res.content[0].text); } catch { /* indexing */ }
    if (Array.isArray(parsed) && !res._meta?.stale) break;
    if (Date.now() > end) throw new Error(`session ${i + 1}: no settled answer`);
  }
  per.push({ session: i + 1, root: s.root, notes: s.notes, firstAnswerMs: Date.now() - t0, startupPeakTotalMb: +phase.peak.toFixed(0), totalBeforeMb: +before.toFixed(0), totalAfterMb: +totalRss().toFixed(0) });
}
await sleep(settleMs);
for (const c of clients) await c.callTool({ name: "search_hybrid", arguments: { query: QUERY, limit: 8 } }); // every session still answers
await sleep(1000);
const ps = procs(), settled = ps.reduce((n, p) => n + p.rss, 0), loadEnd = +loadavg()[0].toFixed(2);
clearInterval(sampler);
const rep = { label: opt("--label") ?? "", cli, args: extra, sessions: per, processes: ps.map((p) => ({ pid: p.pid, rssMb: +p.rss.toFixed(0), peakMb: +p.hwm.toFixed(0), cmd: p.cmd })), settledTotalMb: +settled.toFixed(0), peakTotalMb: +peak.toFixed(0), loadStart, loadEnd };
console.log(`${rep.label} ${sessions.length} session(s): settled total ${rep.settledTotalMb} MB over ${ps.length} process(es), sampled peak total ${rep.peakTotalMb} MB, load average ${loadStart} -> ${loadEnd}`);
for (const p of per) console.log(`  session ${p.session}: first answer ${p.firstAnswerMs} ms, total ${p.totalBeforeMb} -> ${p.totalAfterMb} MB, start-up peak of the total ${p.startupPeakTotalMb} MB`);
for (const p of rep.processes) console.log(`  pid ${p.pid}: ${p.rssMb} MB (peak ${p.peakMb}) ${p.cmd}`);
if (opt("--out")) writeFileSync(opt("--out"), JSON.stringify(rep, null, 2));
for (const c of clients) await c.close();
rmSync(runDir, { recursive: true, force: true });
process.exit(0);
