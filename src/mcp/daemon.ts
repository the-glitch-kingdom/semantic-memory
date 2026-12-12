import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { connect, createServer as listen, type Server, type Socket } from "node:net";
import { dirname, isAbsolute } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { ServerOptions } from "./context.js";
import { ContextRegistry } from "./registry.js";
import { bindServer } from "./server.js";

/**
 * The first line a session's stub sends. The project is decided here, once, from the stub's own start folder: no tool
 * request can name one, so a `cd` or a path in a request never switches the index.
 */
export interface Hello {
  notes: string;
  project?: string;
  readOnly?: boolean;
  telemetry?: boolean;
  model?: string;
  workers?: number;
  batchSize?: number;
  quantized?: boolean;
  int8?: boolean;
  pooling?: "mean" | "cls";
  queryPrompt?: string;
}

const MAX_HELLO = 64 * 1024;

/** The hello's fields as ServerOptions, or null for anything malformed (wrong types, a relative path). */
export function parseHello(line: string): { notes: string; options: ServerOptions } | null {
  let h: any;
  try { h = JSON.parse(line); } catch { return null; }
  if (!h || typeof h !== "object" || typeof h.notes !== "string" || !isAbsolute(h.notes)) return null;
  if (h.project !== undefined && (typeof h.project !== "string" || !isAbsolute(h.project))) return null;
  const opt = <T>(k: string, type: string, ok: (v: any) => boolean = () => true): T | undefined => (typeof h[k] === type && ok(h[k]) ? h[k] : undefined);
  const options: ServerOptions = {
    projectRoot: h.project,
    readOnly: opt<boolean>("readOnly", "boolean"),
    telemetry: opt<boolean>("telemetry", "boolean"),
    model: opt<string>("model", "string"),
    workers: opt<number>("workers", "number", Number.isFinite),
    batchSize: opt<number>("batchSize", "number", Number.isFinite),
    quantized: opt<boolean>("quantized", "boolean"),
    int8: opt<boolean>("int8", "boolean"),
    pooling: opt<"mean" | "cls">("pooling", "string", (v) => v === "mean" || v === "cls"),
    queryPrompt: opt<string>("queryPrompt", "string"),
  };
  return { notes: h.notes, options: Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
}

export interface Daemon {
  /** Live connections now. */
  readonly connections: number;
  registry: ContextRegistry;
  close(): Promise<void>;
}

const probe = (path: string) =>
  new Promise<boolean>((res) => {
    const c = connect(path);
    c.once("connect", () => { c.destroy(); res(true); });
    c.once("error", () => res(false));
  });

async function bind(server: Server, path: string): Promise<void> {
  const tryListen = () =>
    new Promise<void>((res, rej) => {
      server.once("error", rej);
      server.listen(path, () => { server.off("error", rej); res(); });
    });
  try {
    await tryListen();
  } catch (e: any) {
    if (e?.code !== "EADDRINUSE" || (await probe(path))) throw e; // a live daemon owns it: the loser of a start race leaves
    rmSync(path, { force: true }); // a dead one's leftover
    await tryListen();
  }
}

/**
 * One process serving every session of this install: a Unix socket in a user-only directory (0700 dir, 0600 socket), one
 * `McpServer` per connection bound to its project's context from the registry. It stops itself after `idleMs` with no
 * connection and no loaded context (`onIdle`), so an old version's daemon goes away once its sessions have.
 */
export async function startDaemon(socketPath: string, opts: { idleMs?: number; registry?: ContextRegistry; onIdle?: () => void } = {}): Promise<Daemon> {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  chmodSync(dirname(socketPath), 0o700);
  const registry = opts.registry ?? new ContextRegistry();
  const idleMs = opts.idleMs ?? (Number(process.env.SEMANTIC_MEMORY_DAEMON_IDLE_MS) || 10 * 60_000);
  let connections = 0;
  let lastActive = Date.now();
  const sockets = new Set<Socket>();

  const serve = async (sock: Socket, line: string) => {
    const hello = parseHello(line);
    if (!hello) { process.stderr.write("[daemon] refused a malformed hello\n"); return sock.destroy(); }
    let closed = false;
    sock.once("close", () => { closed = true; });
    let lease;
    try {
      lease = await registry.acquire(hello.notes, hello.options);
    } catch (e: any) {
      process.stderr.write(`[daemon] could not open ${hello.notes}: ${e?.message ?? e}\n`);
      return sock.destroy();
    }
    const server = bindServer(lease.ctx, hello.options);
    const done = () => { lease.release(); void server.close().catch(() => {}); };
    if (closed) return done();
    sock.once("close", done);
    await server.connect(new StdioServerTransport(sock, sock));
    sock.resume(); // paused while reading the hello; a data listener alone does not resume a paused stream
  };

  const net = listen((sock) => {
    connections++;
    sockets.add(sock);
    lastActive = Date.now();
    sock.on("error", () => {});
    sock.once("close", () => { connections--; sockets.delete(sock); lastActive = Date.now(); });
    // the hello is the first line; whatever follows it belongs to the MCP transport
    let buf = Buffer.alloc(0);
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const i = buf.indexOf(10);
      if (i < 0) return buf.length > MAX_HELLO ? sock.destroy() : undefined;
      sock.off("data", onData);
      sock.pause();
      if (i + 1 < buf.length) sock.unshift(buf.subarray(i + 1));
      void serve(sock, buf.subarray(0, i).toString("utf8")).catch((e) => { process.stderr.write(`[daemon] ${e?.stack ?? e}\n`); sock.destroy(); });
    };
    sock.on("data", onData);
  });
  await bind(net, socketPath);
  chmodSync(socketPath, 0o600);

  const timer = setInterval(() => {
    if (connections === 0 && registry.loaded === 0 && Date.now() - lastActive >= idleMs) opts.onIdle?.();
  }, Math.max(20, Math.min(idleMs / 4, 30_000)));
  timer.unref();

  return {
    get connections() { return connections; },
    registry,
    async close() {
      clearInterval(timer);
      await new Promise<void>((r) => { net.close(() => r()); for (const s of sockets) s.destroy(); });
      await registry.closeAll();
      rmSync(socketPath, { force: true });
    },
  };
}
