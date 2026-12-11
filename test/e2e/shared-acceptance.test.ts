// Phase 5 acceptance for the shared server (plan .planning/shared-server): one named test per constraint C1-C6 and ranking parity.
// On the HEAVY list: real models, real indexes, real daemons. Needs `npm run build` (dist/).
import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startDaemon } from "../../src/mcp/daemon.js";
import { ContextRegistry } from "../../src/mcp/registry.js";

const ROOT = resolve(__dirname, "../..");
const CLI = join(ROOT, "dist/cli/index.js");
const cleanups: Array<() => Promise<unknown> | unknown> = [];
const dirs: string[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (fn: () => boolean, ms = 15_000) => { for (const t = Date.now() + ms; Date.now() < t; await sleep(100)) if (fn()) return; throw new Error("timed out"); };

const NOTES: Record<string, string> = {
  "gardening.md": "# Gardening\nTomatoes need sun and regular watering. See [[compost]].\n",
  "compost.md": "# Compost\nKitchen scraps and leaves turn into compost over months. Back to [[gardening]].\n",
  "bikes.md": "# Bikes\nChain lubrication and tyre pressure keep a bicycle quiet. See [[gardening]].\n",
  "sailing.md": "# Sailing\nA jib and a mainsail; tack against the wind.\n",
};
const vault = (name: string, notes: Record<string, string> = NOTES, extra = "") => {
  const d = join(tmp("sa-"), name);
  mkdirSync(d);
  for (const [f, t] of Object.entries(notes)) writeFileSync(join(d, f), t);
  if (extra) writeFileSync(join(d, "vault.schema.yml"), extra);
  return d;
};
const runDirOf = () => join(tmp("sa-run-"), "r");

// ---- raw JSON-RPC over the daemon socket (in-process daemon) ----
async function raw(sock: string, notes: string, extra: object = {}) {
  const s = connect(sock).on("error", () => {});
  const lines: any[] = [];
  let buf = "", next = 1;
  s.setEncoding("utf8").on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) lines.push(JSON.parse(buf.slice(0, i)));
  });
  await new Promise((r) => s.once("connect", r));
  const send = (m: object) => s.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  s.write(JSON.stringify({ notes, project: notes, readOnly: true, telemetry: false, ...extra }) + "\n");
  send({ id: next++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  const call = async (name: string, args: object = {}, ready = true): Promise<any> => {
    for (let n = 0; n < 200; n++) {
      const id = next++;
      send({ id, method: "tools/call", params: { name, arguments: args } });
      let r: any;
      for (let i = 0; i < 400 && !(r = lines.find((m) => m.id === id)); i++) await sleep(25);
      const text: string = r?.result?.content?.[0]?.text ?? "";
      if (r && !(ready && /Indexing in progress/.test(text))) return text;
      await sleep(100);
    }
    throw new Error("no answer");
  };
  return { call, end: () => s.destroy() };
}
const hits = async (c: Awaited<ReturnType<typeof raw>>, query: string, extra: object = {}) => JSON.parse(await c.call("search_hybrid", { query, ...extra })) as any[];
const paths = (rs: any[]) => rs.map((r) => r.path);

async function daemon(idleMs = 60_000, registry = new ContextRegistry(idleMs)) {
  const sock = join(runDirOf(), "d.sock");
  const d = await startDaemon(sock, { registry });
  cleanups.push(() => d.close());
  return { d, sock };
}

describe("shared server acceptance (in-process daemon)", () => {
  it("C1 one index per project, never merged: each search returns only its own project's paths and its named sources'", async () => {
    const src = vault("src", { "shared-extra.md": "# Extra\nGardening tips from a related repository: tomatoes.\n" });
    const a = vault("a", { ...NOTES, "only-a.md": "# Only A\nGardening secret of project a.\n" }, `federation:\n  related_repos: false\n  sources:\n    - {label: extra, path: ${src}}\n`);
    const b = vault("b", { "only-b.md": "# Only B\nGardening secret of project b.\n", "sailing.md": NOTES["sailing.md"] });
    const { sock } = await daemon();
    const ca = await raw(sock, a), cb = await raw(sock, b);
    const ra = paths(await hits(ca, "gardening tomatoes"));
    const rb = paths(await hits(cb, "gardening tomatoes"));
    expect(ra).toContain("only-a.md");
    expect(ra.every((p) => !p.includes("only-b"))).toBe(true);
    expect(rb).toEqual(expect.arrayContaining(["only-b.md"]));
    expect(rb.every((p) => !p.includes("only-a") && !p.includes("shared-extra") && p !== "gardening.md")).toBe(true);
    // a's own default source answers for a (and only a)
    await sleep(500);
    const again = await hits(ca, "tomatoes related repository");
    expect(again.some((r) => r.source === "extra" || r.path === "shared-extra.md")).toBe(true);
    expect(paths(await hits(cb, "tomatoes related repository")).includes("shared-extra.md")).toBe(false);
    ca.end(); cb.end();
  }, 90_000);

  it("C2 shared model: one model for two projects with the same config, two for different configs", async () => {
    const { d, sock } = await daemon();
    const a = vault("a"), b = vault("b"), c = vault("c");
    const [ca, cb] = [await raw(sock, a), await raw(sock, b)];
    await Promise.all([ca.call("list_notes"), cb.call("list_notes")]);
    expect(d.registry.loaded).toBe(2);
    expect(d.registry.embedders.size).toBe(1);
    const cc = await raw(sock, c, { quantized: true });
    await cc.call("list_notes");
    expect(d.registry.embedders.size).toBe(2);
    ca.end(); cb.end(); cc.end();
  }, 90_000);

  it("C3 the index is fixed per session: a cd elsewhere and a request naming another repo's path change nothing", async () => {
    const a = vault("a", { ...NOTES, "only-a.md": "# Only A\nGardening secret of a.\n" });
    const b = vault("b", { "only-b.md": "# Only B\nGardening secret of b.\n" });
    const { sock } = await daemon();
    const ca = await raw(sock, a);
    const before = paths(await hits(ca, "gardening secret"));
    const cwd = process.cwd();
    process.chdir(b); // the daemon runs in this process here, so this is its own cwd moving
    try {
      const after = paths(await hits(ca, "gardening secret", { notes: b, path: b, project: b }));
      expect(after).toEqual(before);
      expect(after).toContain("only-a.md");
      expect(after).not.toContain("only-b.md");
    } finally { process.chdir(cwd); }
    ca.end();
  }, 60_000);

  it("C4 load on use, unload when idle, reload with identical results; no reload while two projects alternate", async () => {
    const a = vault("a"), b = vault("b");
    const registry = new ContextRegistry(400);
    const { d, sock } = await daemon(60_000, registry);
    const ca = await raw(sock, a);
    expect(d.registry.loaded).toBe(0); // nothing is loaded before a session asks
    const first = await hits(ca, "compost leaves");
    expect(d.registry.loaded).toBe(1);
    ca.end();
    await waitFor(() => d.registry.loaded === 0, 10_000); // unloaded once idle
    const cb = await raw(sock, a);
    const second = await hits(cb, "compost leaves");
    expect(paths(second)).toEqual(paths(first));
    second.forEach((r, i) => expect(Math.abs(r.score - first[i].score)).toBeLessThan(1e-6));
    cb.end();

    // alternating requests from two projects keep both loaded: the same context object comes back every time
    const seen: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      for (const p of [a, b]) {
        const l = await registry.acquire(p, { readOnly: true, telemetry: false });
        seen.push(l.ctx);
        l.release();
      }
    }
    expect(new Set(seen).size).toBe(2);
  }, 90_000);

  it("C5 an opt-in source shows \"not opened\" until a call names it, then costs only its own vectors", async () => {
    const opt = vault("opt", { "opt-note.md": "# Opt\nGardening notes from the opt-in archive.\n" });
    const a = vault("a", NOTES, `federation:\n  related_repos: false\n  sources:\n    - {label: archive, path: ${opt}, default: false}\n`);
    const { d, sock } = await daemon();
    const ca = await raw(sock, a);
    await hits(ca, "gardening");
    const state = async () => (JSON.parse(await ca.call("get_stats", {}, false)).sources as any[]).find((s) => s.label === "archive").state;
    expect(await state()).toBe("not opened");
    expect((await hits(ca, "gardening")).some((r) => r.source === "archive")).toBe(false);
    expect(d.registry.loaded).toBe(1); // the source is never a context of the registry
    let named: any[] = [];
    for (let i = 0; i < 100 && !named.some((r) => r.source === "archive"); i++) { named = await hits(ca, "gardening archive", { sources: ["archive", "primary"] }); await sleep(100); }
    expect(named.some((r) => r.source === "archive" && r.path === "opt-note.md")).toBe(true);
    expect(await state()).toBe("ready");
    expect(d.registry.embedders.size).toBe(1); // its vectors only: it reuses the primary's model
    ca.end();
  }, 90_000);
});

// ---- real stubs and daemons (child processes) ----
async function session(notes: string, run: string, readOnly = true, env: Record<string, string> = {}) {
  const t = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "serve", "--notes", notes, ...(readOnly ? ["--read-only"] : []), "--shared"],
    env: { ...process.env, SEMANTIC_MEMORY_RUN_DIR: run, SEMANTIC_MEMORY_NO_TELEMETRY: "1", ...env } as Record<string, string>,
    cwd: tmp("sa-cwd-"),
  });
  const c = new Client({ name: "t", version: "1" });
  await c.connect(t);
  cleanups.push(() => c.close());
  return c;
}
const logs = (run: string) => { try { return readdirSync(run).filter((f) => f.endsWith(".log")).map((f) => readFileSync(join(run, f), "utf8")).join(""); } catch { return ""; } };
const daemonPids = (run: string) => [...logs(run).matchAll(/\[daemon\] (\d+) listening/g)].map((m) => Number(m[1]));
const reapDaemons = (run: string) => cleanups.push(() => { for (const p of daemonPids(run)) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } });
const text = async (c: Client, name: string, args: object = {}) => {
  for (let i = 0; i < 200; i++) {
    const t = ((await c.callTool({ name, arguments: args })).content as any[])[0].text as string;
    if (!/Indexing in progress/.test(t)) return t;
    await sleep(100);
  }
  throw new Error("index never ready");
};

describe("shared server acceptance (real stubs)", () => {
  it("C6 concurrent writes from two sessions to one vault are serialised, no note is lost", async () => {
    const v = vault("w");
    const run = runDirOf();
    reapDaemons(run);
    const [c1, c2] = await Promise.all([session(v, run, false), session(v, run, false)]);
    await text(c1, "list_notes");
    const N = 8;
    await Promise.all([c1, c2].flatMap((c, k) => Array.from({ length: N }, (_, i) => c.callTool({ name: "create_note", arguments: { path: `s${k}-n${i}.md`, content: `# S${k} N${i}\nwritten by session ${k}\n` } }))));
    for (let k = 0; k < 2; k++) for (let i = 0; i < N; i++) expect(readFileSync(join(v, `s${k}-n${i}.md`), "utf8")).toContain(`session ${k}`);
    const listed = await text(c2, "list_notes");
    for (let k = 0; k < 2; k++) for (let i = 0; i < N; i++) expect(listed).toContain(`s${k}-n${i}.md`);
    expect(daemonPids(run)).toHaveLength(1);
  }, 90_000);

  // The kill-mid-session heal is `test/e2e/shared-daemon.test.ts` ("killing it mid-session heals on the next call"); this one adds the
  // restart's effect on what it serves: same project, same answer.
  it("C6 killing the daemon mid-session: the next search succeeds after an automatic restart, with the same answer", async () => {
    const v = vault("k");
    const run = runDirOf();
    reapDaemons(run);
    const c = await session(v, run);
    const before = await text(c, "search_hybrid", { query: "compost leaves" });
    const [pid] = daemonPids(run);
    process.kill(pid, "SIGKILL");
    await waitFor(() => !alive(pid));
    let after = "";
    for (let i = 0; i < 5 && !after; i++) { try { after = await text(c, "search_hybrid", { query: "compost leaves" }); } catch { /* the call in flight may fail once */ } }
    expect(daemonPids(run)).toHaveLength(2);
    expect(JSON.parse(after).map((r: any) => r.path)).toEqual(JSON.parse(before).map((r: any) => r.path));
  }, 90_000);

  it("C6 a version-bumped stub starts its own daemon and the old one exits when idle", async () => {
    const run = runDirOf();
    reapDaemons(run);
    const v = vault("v");
    // a second "install": the real stub and bin wrapper, a different package.json version, the same dist
    const install = (version: string) => {
      const root = tmp("sa-install-");
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module", version }));
      copyFileSync(join(ROOT, "bin/shared-bridge.js"), join(root, "bin/shared-bridge.js"));
      writeFileSync(join(root, "bin/semantic-memory"), `import ${JSON.stringify(CLI)};\n`);
      writeFileSync(join(root, "bin/stub.mjs"), `import { bridge } from "./shared-bridge.js";\nawait bridge({ notes: ${JSON.stringify(v)}, readOnly: true });\n`);
      return join(root, "bin/stub.mjs");
    };
    const env = { SEMANTIC_MEMORY_RUN_DIR: run, SEMANTIC_MEMORY_CONTEXT_IDLE_MS: "100", SEMANTIC_MEMORY_DAEMON_IDLE_MS: "400", SEMANTIC_MEMORY_NO_TELEMETRY: "1" };
    const open = async (script: string) => {
      const t = new StdioClientTransport({ command: process.execPath, args: [script], env: { ...process.env, ...env } as Record<string, string>, cwd: tmp("sa-cwd-") });
      const c = new Client({ name: "t", version: "1" });
      await c.connect(t);
      return c;
    };
    const old = await open(install("1.0.0-old"));
    await text(old, "list_notes");
    const [oldPid] = daemonPids(run);
    const neu = await open(install("1.0.1-new"));
    await text(neu, "list_notes");
    const pids = daemonPids(run);
    expect(pids).toHaveLength(2);
    const newPid = pids.find((p) => p !== oldPid)!; // log files read in socket-name order, so not "the last one"
    expect(newPid).toBeDefined();
    await old.close();
    await waitFor(() => !alive(oldPid), 20_000); // the old version's daemon leaves once its session has
    expect(alive(newPid)).toBe(true);
    await neu.close();
  }, 90_000);

  it("ranking parity: dedicated vs shared, same project, a second project loaded alongside: identical top-k, scores (1e-6), snippets, graph", async () => {
    const run = runDirOf();
    reapDaemons(run);
    const dedicated = vault("p"), shared = vault("p"), other = vault("o", { "only-b.md": "# Only B\nGardening secret of b, bikes and compost.\n" });
    for (const [f, t] of Object.entries(NOTES)) { writeFileSync(join(dedicated, f), t); writeFileSync(join(shared, f), t); }
    const ded = new Client({ name: "t", version: "1" });
    await ded.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "serve", "--notes", dedicated, "--read-only"], env: { ...process.env, SEMANTIC_MEMORY_NO_TELEMETRY: "1", SEMANTIC_MEMORY_SHARED: "0" } as Record<string, string>, cwd: tmp("sa-cwd-") }));
    cleanups.push(() => ded.close());
    const sh = await session(shared, run);
    const oth = await session(other, run);
    await text(oth, "search_hybrid", { query: "gardening" }); // the second project is loaded and answering
    const same = (x: any, y: any, at: string) => {
      if (typeof x === "number" && typeof y === "number") return expect(Math.abs(x - y), at).toBeLessThan(1e-6);
      if (x && typeof x === "object") { expect(Object.keys(y ?? {}).sort(), at).toEqual(Object.keys(x).sort()); for (const k of Object.keys(x)) same(x[k], y[k], `${at}.${k}`); return; }
      expect(y, at).toEqual(x);
    };
    const probes: Array<[string, object]> = [
      ["search_hybrid", { query: "compost leaves" }], ["search_hybrid", { query: "tyre pressure" }], ["search_semantic", { query: "growing vegetables" }],
      ["search_text", { query: "mainsail" }], ["backlinks", { path: "gardening.md" }], ["forwardlinks", { path: "gardening.md" }],
      ["graph_path", { from: "bikes.md", to: "compost.md" }], ["graph_statistics", {}],
    ];
    for (const [tool, args] of probes) {
      const [x, y] = [await text(ded, tool, args), await text(sh, tool, args)];
      try { same(JSON.parse(x), JSON.parse(y), `${tool} ${JSON.stringify(args)}`); } catch (e: any) { if (e instanceof SyntaxError) expect(y).toBe(x); else throw e; }
    }
  }, 120_000);
});
