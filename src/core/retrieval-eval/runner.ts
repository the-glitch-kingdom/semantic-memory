import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "../../mcp/server.js";
import { readMeta } from "../index-store.js";
import type { ArmFn } from "./metrics.js";
import { procUsage, serverPid } from "./resources.js";
import { SpendLog } from "../eval-spend.js";

/** Runs a search tool through an MCP client and shapes the reply into what the facet eval scores. */
export function armsOf(client: Client, patient?: { onAnswer: () => void; settle?: boolean }) {
  const spend = new SpendLog();
  // every content item the agent receives, not only the first (the JSON array the scorer reads)
  const received = (res: any) => (res.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("");
  /** `anyJson`: the reply is an object (graph_statistics), not a result array. */
  const call = async (name: string, args: Record<string, unknown>, anyJson = false) => {
    // a stdio server answers "Indexing in progress" until its vector index exists: wait for the first real answer, never score the message
    for (const deadline = Date.now() + 300_000; ; await new Promise((r) => setTimeout(r, 250))) {
      const res = await client.callTool({ name, arguments: args });
      const text = (res.content as any)[0].text as string;
      let parsed: any = null;
      try { parsed = JSON.parse(text); } catch { /* indexing message */ }
      // in-process, and stdio with `settle`, the eval scores the settled state (code graph landed); stdio otherwise scores what an agent gets
      const settling = (!patient || patient.settle) && (res as any)._meta?.stale && Date.now() < deadline - 240_000;
      if ((Array.isArray(parsed) || (anyJson && parsed && typeof parsed === "object")) && !settling) { patient?.onAnswer(); spend.add(name, received(res), Array.isArray(parsed) ? parsed.length > 0 : true); return { parsed, bytes: Buffer.byteLength(text) }; }
      if (!settling && (!patient || !text.startsWith("Indexing") || Date.now() > deadline)) { spend.add(name, received(res), false); return { parsed: [], bytes: Buffer.byteLength(text) }; }
    }
  };
  const tool = (name: string, extra: Record<string, unknown> = {}, key = "query"): ArmFn => async (q, limit) => {
    const { parsed, bytes } = await call(name, { [key]: q, limit, ...extra });
    return { top: parsed[0], results: parsed.map((r: any) => ({ path: r.path, score: r.score })), bytes, weak: parsed.some((r: any) => r.no_strong_match), related: (parsed[0]?.related ?? []).map((r: any) => r.path), readingPath: (parsed[0]?.reading_path ?? []).map((r: any) => r.path), decay: Object.fromEntries(parsed.filter((r: any) => r.decay).map((r: any) => [r.path, { multiplier: r.decay.multiplier, source: r.decay.source }])), grounding: Object.fromEntries(parsed.filter((r: any) => r.grounding).map((r: any) => [r.path, { verdict: r.grounding.verdict, dead: r.grounding.dead_refs?.length ?? 0 }])) };
  };
  return { call, tool, spend };
}

export interface EvalVia {
  /** Spawn the stdio server as the plugin launches it (`--notes <notes> --read-only`, cwd = the repo) instead of the in-process one. */
  cli: string;
  cwd: string;
  /** Block the server's startup until it is ready (the plugin does not): off by default, so the first query lands in the load window. */
  waitForReady?: boolean;
  /** Retry an answer marked `_meta.stale` (code graph still loading), so the run scores the settled state and compares with the in-process arm. */
  settle?: boolean;
  /** A shared daemon (started by the caller) that holds the index: reported apart from the stub this run spawns, and summed with it. */
  daemonPid?: number;
}

/**
 * The live search path over the user's existing index, with no side effects: it refuses when there is no index,
 * opens it with the model, pooling and prompt its meta.json recorded (any other setting would re-embed it), and
 * logs no searches. With `via`, the same client talks to the stdio server instead, so the eval sees what an agent sees.
 */
export async function openEval(notes: string, via?: EvalVia) {
  const meta = await readMeta(join(notes, ".semantic-sidekick-index"));
  if (!meta) throw new Error(`No index under ${notes}: run semantic-memory --reindex first.`);
  const t0 = Date.now();
  const timing: { firstAnswerMs?: number; startupPeakMb?: number | null } = {};
  let transport: StdioClientTransport | undefined;
  // a harness run never reaches a live shared daemon of the machine: its own socket directory (see run-dir.ts)
  const runDir = via ? mkdtempSync(join(tmpdir(), "sm-eval-run-")) : undefined;
  const client = new Client({ name: "retrieval-eval", version: "1.0.0" });
  if (via) {
    await client.connect(transport = new StdioClientTransport({ command: process.execPath, args: [via.cli, "--notes", notes, "--read-only", ...(via.waitForReady ? ["--wait-for-ready"] : [])], cwd: via.cwd, stderr: "ignore", env: { ...(process.env as Record<string, string>), SEMANTIC_MEMORY_NO_TELEMETRY: "1", SEMANTIC_MEMORY_RUN_DIR: process.env.SEMANTIC_MEMORY_RUN_DIR ?? runDir! } }));
  } else {
    const server = await createServer(notes, {
      watch: false, waitForReady: true, readOnly: true, telemetry: false,
      model: meta.model, pooling: meta.pooling === "cls" ? "cls" : "mean", queryPrompt: meta.queryPrompt ?? "",
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
  }
  /** The server process (the launcher may be a shim around it): null in-process or off Linux. */
  const pid = () => (transport?.pid ? serverPid(transport.pid) : null);
  /** The process that holds the index: the named daemon, else the server. */
  const indexPid = () => via?.daemonPid ?? pid();
  const onAnswer = () => {
    if (timing.firstAnswerMs !== undefined) return;
    timing.firstAnswerMs = Date.now() - t0;
    timing.startupPeakMb = procUsage(indexPid())?.peakMb ?? null;
  };
  return { client, timing, pid, ...armsOf(client, via && { onAnswer, settle: via.settle }), close: async () => { await client.close(); if (runDir) rmSync(runDir, { recursive: true, force: true }); } };
}
