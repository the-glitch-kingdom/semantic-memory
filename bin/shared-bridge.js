// The per-session stub of the shared server (v1.36). Dependency-free: it runs before the plugin's dependencies exist.
// It speaks MCP on stdio to Claude Code and forwards every line to the one daemon of this install over a Unix socket.
// It answers `initialize` itself, at once, so a cold daemon never costs the session its connection; when the daemon is up it
// replays that `initialize` (its reply dropped) and then forwards both ways. A dead daemon is restarted and the session replayed.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const binDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(binDir, "..");

// Same rule as src/core/run-dir.ts (test/unit/shared-bridge.test.ts keeps them equal).
export function runDir(env = process.env) {
  if (env.SEMANTIC_MEMORY_RUN_DIR) return env.SEMANTIC_MEMORY_RUN_DIR;
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "semantic-memory");
  return join(homedir(), ".semantic-sidekick", "run");
}

/** The daemon's socket: one per (install root, version), so a new version starts its own and the old one idles out. */
export function socketPath(version, env = process.env, installRoot = root) {
  return join(runDir(env), `d-${createHash("sha256").update(`${installRoot}\0${version}`).digest("hex").slice(0, 16)}.sock`);
}

const LOCK_STALE_MS = 15_000;

// Start the daemon unless another stub is already doing so (a lock directory next to the socket; the daemon itself also
// refuses a second listener on a live socket). Returns the lock to remove once connected, or null.
function startDaemon(sock, cli) {
  const dir = dirname(sock);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const lock = `${sock}.lock`;
  try {
    mkdirSync(lock);
  } catch {
    let age = 0;
    try { age = Date.now() - statSync(lock).mtimeMs; } catch { /* just released */ }
    if (age < LOCK_STALE_MS) return null; // another stub is starting it
    rmSync(lock, { recursive: true, force: true });
    try { mkdirSync(lock); } catch { return null; }
  }
  const log = openSync(`${sock}.log`, "a", 0o600);
  const child = spawn(process.execPath, [cli, "daemon", "--socket", sock], { detached: true, stdio: ["ignore", log, log], cwd: dir });
  child.on("error", () => {});
  child.unref();
  closeSync(log);
  return lock;
}

/**
 * Serve this session through the shared daemon. `opts` is the hello (notes, readOnly, model, ...); the project is the stub's
 * own CLAUDE_PROJECT_DIR or start folder, taken once here.
 */
export async function bridge(opts) {
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const sock = socketPath(version);
  const cli = join(binDir, "semantic-memory");
  const project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const hello = JSON.stringify({ ...opts, notes: resolve(opts.notes), project: resolve(project), telemetry: process.env.SEMANTIC_MEMORY_NO_TELEMETRY ? false : undefined }) + "\n";
  const waitMs = Number(process.env.SEMANTIC_MEMORY_DAEMON_WAIT_MS ?? 30_000);
  let instructions;
  try {
    instructions = (await import("../dist/mcp/instructions.js")).serverInstructions(resolve(opts.notes), !!opts.readOnly, resolve(project));
  } catch { /* the daemon's own server still carries them; only this early answer lacks them */ }

  const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
  let conn = null; // the live daemon socket, once the hello is written
  let connecting = false;
  let initMsg = null;
  let initialized = null;
  const queue = []; // lines for the daemon while there is none
  const pending = new Set(); // ids sent to the daemon, not yet answered
  const swallow = new Set(); // ids of replayed initializes: the daemon's reply is dropped
  let fastFails = 0;

  const write = (m) => conn.write(JSON.stringify(m) + "\n");
  const forward = (m) => {
    if (m.id !== undefined && m.method) pending.add(m.id); // not a client's answer to a server request
    write(m);
  };
  const failAll = (message) => {
    for (const id of [...pending, ...queue.filter((m) => m.id !== undefined && m.method).map((m) => m.id)]) out({ id, error: { code: -32603, message } });
    pending.clear();
    queue.length = 0;
  };

  async function establish() {
    if (connecting || conn) return;
    connecting = true;
    let lock = null;
    const deadline = Date.now() + waitMs;
    try {
      for (;;) {
        const s = await new Promise((res) => {
          const c = connect(sock);
          c.once("connect", () => res(c));
          c.once("error", () => res(null));
        });
        if (s) { conn = s; break; }
        if (Date.now() > deadline) {
          failAll(`semantic-memory: the shared server did not start (log: ${sock}.log)`);
          return;
        }
        lock ??= startDaemon(sock, cli);
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      connecting = false;
      if (lock) rmSync(lock, { recursive: true, force: true });
    }
    const up = Date.now();
    let buf = "";
    conn.setEncoding("utf8");
    conn.on("data", (d) => {
      fastFails = 0;
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line) continue;
        let id;
        try { id = JSON.parse(line).id; } catch { /* pass it on as is */ }
        if (id !== undefined && swallow.delete(id)) continue;
        pending.delete(id);
        process.stdout.write(line + "\n");
      }
    });
    const dead = conn;
    dead.on("error", () => {});
    dead.once("close", () => {
      if (conn !== dead) return;
      conn = null;
      swallow.clear();
      failAll("semantic-memory: the shared server restarted; retry the call");
      // closed at once with nothing said (a refused hello): do not spin
      if (Date.now() - up < 1000 && ++fastFails >= 3) { failAll("semantic-memory: the shared server refused this session"); return; }
      if (!stdinEnded) void establish();
    });
    dead.write(hello);
    if (initMsg) { swallow.add(initMsg.id); write(initMsg); }
    if (initialized) write(initialized);
    for (const m of queue.splice(0)) forward(m);
  }

  const send = (m) => {
    if (conn) return forward(m);
    queue.push(m);
    void establish();
  };

  let stdinEnded = false;
  let inbuf = "";
  process.stdin.on("data", (d) => {
    inbuf += d;
    let i;
    while ((i = inbuf.indexOf("\n")) >= 0) {
      const line = inbuf.slice(0, i).trim();
      inbuf = inbuf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.method === "initialize" && m.id !== undefined) {
        initMsg = m;
        out({ id: m.id, result: {
          protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: "semantic-memory", version },
          ...(instructions ? { instructions } : {}),
        } });
        if (conn) { swallow.add(m.id); write(m); }
      } else if (m.method === "notifications/initialized") {
        initialized = m;
        if (conn) write(m);
      } else if (m.method === "ping" && m.id !== undefined) out({ id: m.id, result: {} });
      // Claude Code probes this before initialize and times out on silence; the daemon would not have been asked yet
      else if (m.method === "server/discover" && m.id !== undefined) out({ id: m.id, error: { code: -32601, message: "Method not found: server/discover" } });
      else send(m);
    }
  });
  const quit = () => { stdinEnded = true; conn?.destroy(); process.exit(0); };
  process.stdin.once("end", quit);
  process.stdin.once("close", quit);
  process.once("SIGTERM", quit);
  process.once("SIGHUP", quit);
  void establish(); // connect (and start the daemon) before the first request, so tools/list is not the one that waits
}
