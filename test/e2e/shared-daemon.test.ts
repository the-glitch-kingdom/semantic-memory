import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startDaemon } from "../../src/mcp/daemon.js";
import { ContextRegistry } from "../../src/mcp/registry.js";

const CLI = resolve(__dirname, "../../dist/cli/index.js");
const dirs: string[] = [];
const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const vault = (name: string, notes: Record<string, string>) => {
  const d = join(tmp("sd-"), name);
  mkdirSync(d);
  for (const [f, t] of Object.entries(notes)) writeFileSync(join(d, f), t);
  return d;
};

// One session as the plugin stub runs it: `serve --shared`, with a run directory of its own.
async function session(notes: string, runDirPath: string, extra: Record<string, string> = {}) {
  const t = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "serve", "--notes", notes, "--read-only", "--shared"],
    env: { ...process.env, SEMANTIC_MEMORY_RUN_DIR: runDirPath, SEMANTIC_MEMORY_NO_TELEMETRY: "1", ...extra } as Record<string, string>,
    cwd: tmp("sd-cwd-"),
  });
  const c = new Client({ name: "t", version: "1" });
  await c.connect(t);
  cleanups.push(() => c.close());
  return c;
}
const daemonPids = (run: string) => {
  const log = readdirLogs(run);
  return [...log.matchAll(/\[daemon\] (\d+) listening/g)].map((m) => Number(m[1]));
};
const readdirLogs = (run: string) => {
  try {
    return require("node:fs").readdirSync(run).filter((f: string) => f.endsWith(".log")).map((f: string) => readFileSync(join(run, f), "utf8")).join("");
  } catch { return ""; }
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const killDaemons = (run: string) => cleanups.push(() => { for (const p of daemonPids(run)) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } });

describe("daemon (in process)", () => {
  async function raw(sock: string, hello: object | string, requests: object[]) {
    const s = connect(sock);
    const lines: any[] = [];
    let buf = "";
    s.setEncoding("utf8").on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
    });
    const closed = new Promise<void>((r) => s.on("close", () => r()));
    await new Promise((r) => s.once("connect", r));
    s.write((typeof hello === "string" ? hello : JSON.stringify(hello)) + "\n");
    for (const r of requests) s.write(JSON.stringify({ jsonrpc: "2.0", ...r }) + "\n");
    return { lines, closed, send: (r: object) => s.write(JSON.stringify({ jsonrpc: "2.0", ...r }) + "\n"), end: () => s.destroy(), waitFor: async (n: number) => { for (let i = 0; i < 200 && lines.length < n; i++) await new Promise((r) => setTimeout(r, 50)); return lines; } };
  }
  const init = { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
  const call = (id: number, name: string, args: object = {}) => ({ id, method: "tools/call", params: { name, arguments: args } });

  // the index builds in the background: ask again while it says so
  const settled = async (c: Awaited<ReturnType<typeof raw>>, id: number, args: object = {}) => {
    for (let n = 0; n < 100; n++) {
      const rid = id * 1000 + n;
      c.send(call(rid, "list_notes", args));
      let r: any;
      for (let i = 0; i < 100 && !(r = c.lines.find((m) => m.id === rid)); i++) await new Promise((r2) => setTimeout(r2, 50));
      if (r && !JSON.stringify(r).includes("Indexing in progress")) return r;
      await new Promise((r2) => setTimeout(r2, 100));
    }
    throw new Error("index never ready");
  };

  it("binds each connection to the project in its hello; a request cannot name another; socket is user-only", async () => {
    const a = vault("a", { "alpha.md": "# Alpha\nonly in a" });
    const b = vault("b", { "beta.md": "# Beta\nonly in b" });
    const run = join(tmp("sd-run-"), "r");
    const sock = join(run, "d.sock");
    const d = await startDaemon(sock, { registry: new ContextRegistry(60_000) });
    cleanups.push(() => d.close());
    expect(statSync(run).mode & 0o777).toBe(0o700);
    expect(statSync(sock).mode & 0o777).toBe(0o600);

    const ca = await raw(sock, { notes: a, project: a, readOnly: true, telemetry: false }, [init]);
    const cb = await raw(sock, { notes: b, project: b, readOnly: true, telemetry: false }, [init]);
    const paths = (m: any) => JSON.stringify(m.result.content[0].text);
    const ra = paths(await settled(ca, 2));
    const rb = paths(await settled(cb, 2));
    const named = paths(await settled(ca, 3, { notes: b, path: b })); // an extra argument naming b changes nothing
    expect(ra).toContain("alpha.md");
    expect(ra).not.toContain("beta.md");
    expect(named).toContain("alpha.md");
    expect(named).not.toContain("beta.md");
    expect(rb).toContain("beta.md");
    expect(rb).not.toContain("alpha.md");
    expect(d.registry.loaded).toBe(2);
    ca.end(); cb.end();
  });

  it("drops a connection whose first line is not a valid hello, and a later hello-looking line is only a bad request", async () => {
    const a = vault("a", { "alpha.md": "x" });
    const run = join(tmp("sd-run-"), "r");
    const sock = join(run, "d.sock");
    const d = await startDaemon(sock, { registry: new ContextRegistry(60_000) });
    cleanups.push(() => d.close());
    const bad = await raw(sock, "garbage", []);
    await bad.closed;
    expect(d.registry.loaded).toBe(0);
    const ok = await raw(sock, { notes: a, project: a, readOnly: true, telemetry: false }, [init, { id: 2, method: "tools/call", params: { name: "list_notes", arguments: {} } }]);
    await ok.waitFor(2);
    ok.send({ id: 9, method: "notes/hello", params: { notes: "/etc" } }); // hello-shaped, but it is only a (rejected) request now
    await ok.waitFor(3);
    expect(d.registry.loaded).toBe(1); // still a's context, however many hello-shaped lines follow
    ok.end();
  });

  it("calls onIdle once no connection and no loaded context remain", async () => {
    const run = join(tmp("sd-run-"), "r");
    let idle = 0;
    const d = await startDaemon(join(run, "d.sock"), { idleMs: 100, onIdle: () => idle++, registry: new ContextRegistry(10) });
    cleanups.push(() => d.close());
    await new Promise((r) => setTimeout(r, 400));
    expect(idle).toBeGreaterThan(0);
  });
});

describe("serve --shared stub", () => {
  it("answers initialize in under a second with no daemon yet, then serves tools through one daemon", async () => {
    const a = vault("a", { "alpha.md": "# Alpha\nhello" });
    const run = join(tmp("sd-run-"), "r");
    killDaemons(run);
    const p = spawn(process.execPath, [CLI, "serve", "--notes", a, "--read-only", "--shared"], { env: { ...process.env, SEMANTIC_MEMORY_RUN_DIR: run }, stdio: ["pipe", "pipe", "inherit"] });
    cleanups.push(() => p.kill());
    // a ping is answered by the stub itself: once it is back the stub is loaded, so only its own reply time to initialize is timed (not node's start-up under load)
    const lineOf = () => new Promise<any>((res) => p.stdout.once("data", (d) => res(JSON.parse(String(d).split("\n")[0]))));
    const pong = lineOf();
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping" }) + "\n");
    await pong;
    const t0 = Date.now();
    const firstLine = lineOf();
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) + "\n");
    const first = await firstLine;
    const took = Date.now() - t0;
    expect(first.id).toBe(1);
    expect(took).toBeLessThan(1000);
    expect(first.result.capabilities.tools.listChanged).toBe(true);
    expect(first.result.instructions).toContain("indexes");
  });

  it("two stubs starting together start one daemon; killing it mid-session heals on the next call; it exits when idle", async () => {
    const a = vault("a", { "alpha.md": "# Alpha\nhello" });
    const b = vault("b", { "beta.md": "# Beta\nhello" });
    const run = join(tmp("sd-run-"), "r");
    killDaemons(run);
    const env = { SEMANTIC_MEMORY_CONTEXT_IDLE_MS: "100", SEMANTIC_MEMORY_DAEMON_IDLE_MS: "400" };
    const [ca, cb] = await Promise.all([session(a, run, env), session(b, run, env)]);
    const names = (await ca.listTools()).tools.map((x) => x.name); // held until the daemon is up
    expect(names).toContain("search_hybrid");
    const pids = daemonPids(run);
    expect(pids).toHaveLength(1);
    const list = async (c: Client) => {
      for (let i = 0; i < 100; i++) {
        const r = JSON.stringify((await c.callTool({ name: "list_notes", arguments: {} })).content);
        if (!r.includes("Indexing in progress")) return r;
        await new Promise((r2) => setTimeout(r2, 100));
      }
      return "";
    };
    expect(await list(ca)).toContain("alpha.md");
    expect(await list(cb)).toContain("beta.md");

    process.kill(pids[0], "SIGKILL");
    await vi_waitFor(() => !alive(pids[0]));
    let ok = false;
    for (let i = 0; i < 5 && !ok; i++) { // the call in flight when it died may fail once; the next one must work
      try { ok = (await list(ca)).includes("alpha.md"); } catch { /* retry */ }
    }
    expect(ok).toBe(true);
    const after = daemonPids(run);
    expect(after).toHaveLength(2);

    await ca.close(); await cb.close();
    await vi_waitFor(() => !alive(after[1]), 15_000);
  }, 90_000);
});

async function vi_waitFor(fn: () => boolean, ms = 10_000) {
  for (const until = Date.now() + ms; Date.now() < until; ) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timed out");
}
