import { Client } from "/home/tmarlette/workspace/the-glitch-kingdom/semantic-memory/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "/home/tmarlette/workspace/the-glitch-kingdom/semantic-memory/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import { mkdtempSync, cpSync, rmSync } from "node:fs";
import { join } from "node:path"; import { tmpdir } from "node:os";
const REPO = "/home/tmarlette/workspace/the-glitch-kingdom/semantic-memory";
const docs = mkdtempSync(join(tmpdir(), "r107-"));
cpSync(join(REPO, ".documentation"), docs, { recursive: true });
rmSync(join(docs, ".semantic-sidekick-index", "selection.jsonl"), { force: true });
const Q = ["what does the freshness check do on a warm start","what happens when the index lock is stale","how do I publish a release to npm","how are semantic and keyword scores combined","which hooks run when a session starts","how does the offline tarball install on an air-gapped host","fuseScores","how do I undo a bad release","where are embeddings stored on disk","what is the candidate pool","how do I set up federated search across repos","what does path_class do","why does a generated doc not show up in search","how does usage boost change ranking","what is the retrieval eval gate"];
const t = new StdioClientTransport({ command: process.execPath, args: [join(REPO, "dist/cli/index.js"), "--notes", docs, "--read-only", "--wait-for-ready"], stderr: "ignore" });
const c = new Client({ name: "r", version: "1" });
await c.connect(t, { timeout: 900000 });
const hy = async (query, limit) => JSON.parse((await c.callTool({ name: "search_hybrid", arguments: { query, limit } }, undefined, { timeout: 600000 })).content[0].text);
const L = [4, 8, 10, 30];
const base = {};
let breaks = { "4v8": 0, "8v10": 0, "10v30": 0, "4v30": 0 };
for (const q of Q) {
  const r = {}; for (const l of L) r[l] = await hy(q, l);
  base[q] = r[8];
  const pre = (a, b, n) => a.slice(0, n).map(h => h.path).join() === b.slice(0, n).map(h => h.path).join();
  if (!pre(r[4], r[8], 4)) breaks["4v8"]++;
  if (!pre(r[8], r[10], 8)) breaks["8v10"]++;
  if (!pre(r[10], r[30], 10)) { breaks["10v30"]++; }
  if (!pre(r[4], r[30], 4)) { breaks["4v30"]++; console.log("4v30 differs:", q, "\n  @4 ", r[4].map(h=>h.path.split('/').pop()).join(", "), "\n  @30", r[30].slice(0,4).map(h=>h.path.split('/').pop()).join(", ")); }
}
console.log("prefix breaks over", Q.length, "queries:", breaks);
// drift: read the #3 hit of every query 3 times (simulating an eval agent opening results), then re-run at limit 8
for (let i = 0; i < 3; i++) for (const q of Q) { const h = base[q][2]; if (h) await c.callTool({ name: "read_note", arguments: { path: h.path } }); }
let drift = 0;
for (const q of Q) { const a = base[q], b = await hy(q, 8); if (a.map(h=>h.path).join() !== b.map(h=>h.path).join()) { drift++; console.log("drift:", q, "\n  before", a.slice(0,4).map(h=>h.path.split('/').pop()).join(", "), "\n  after ", b.slice(0,4).map(h=>h.path.split('/').pop()).join(", ")); } }
console.log("order changed after reads (same limit 8):", drift, "of", Q.length);
await c.close();
rmSync(docs, { recursive: true, force: true });
