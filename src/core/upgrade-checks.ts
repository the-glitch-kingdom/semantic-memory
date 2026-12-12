import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { connect } from "node:net";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runDir } from "./run-dir.js";
import type { DriftFinding } from "./healthcheck.js";

/**
 * The 1.36 upgrade checks (shared server, leftovers of 1.35). Read-only: none of them stops a process or deletes data;
 * a leftover is reported with the command that cleans it, and `healthcheck --fix` prints that command instead of running it.
 * Run from the slow tier, so the SessionStart banner never pays for them or nags about them.
 */

/** Findings whose `detail` is the command to run; the CLI prints it under the banner (the banner itself shows summaries only). */
export const UPGRADE_CHECKS = new Set(["shared_daemon", "session_servers", "dedicated_servers", "plugin_deps_pruned", "stale_embeddings_json", "extra_models"]);

const warn = (check: string, summary: string, detail: string): DriftFinding => ({ check, severity: "warn", summary, detail, fixable_via: "none" });
const ok = (check: string, summary: string): DriftFinding => ({ check, severity: "ok", summary });

function packageRoot(): string {
  let d = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(d, "package.json")) && dirname(d) !== d) d = dirname(d);
  return d;
}

/** Same name rule as bin/shared-bridge.js `socketPath` (test/unit/upgrade-checks.test.ts keeps them equal). */
export function daemonSocket(root: string, version: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(runDir(env), `d-${createHash("sha256").update(`${root}\0${version}`).digest("hex").slice(0, 16)}.sock`);
}

const reachable = (sock: string) =>
  new Promise<boolean>((res) => {
    const c = connect(sock);
    const done = (v: boolean) => { c.destroy(); res(v); };
    c.setTimeout(500, () => done(false));
    c.once("connect", () => done(true));
    c.once("error", () => done(false));
  });

/** The pid the daemon logged when it started, for the kill command. */
function daemonPid(sock: string): string {
  try {
    const m = [...readFileSync(`${sock}.log`, "utf8").matchAll(/\[daemon\] (\d+) listening/g)].pop();
    return m ? m[1] : "<pid>";
  } catch {
    return "<pid>";
  }
}

export async function checkSharedDaemon(env: NodeJS.ProcessEnv = process.env): Promise<DriftFinding> {
  const dir = runDir(env);
  const socks = existsSync(dir) ? readdirSync(dir).filter((f) => /^d-[0-9a-f]+\.sock$/.test(f)).map((f) => join(dir, f)) : [];
  const live = (await Promise.all(socks.map(async (s) => ((await reachable(s)) ? s : null)))).filter((s): s is string => !!s);
  const root = packageRoot();
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string;
  const mine = daemonSocket(root, version, env);
  const old = live.filter((s) => s !== mine);
  if (old.length) {
    return warn(
      "shared_daemon",
      `${old.length} shared daemon(s) from another version or install still running (this install is ${version})`,
      `They exit on their own once idle (about 25 min after their last session). To stop one now: ${old.map((s) => `kill ${daemonPid(s)}`).join("; ")}`,
    );
  }
  if (live.includes(mine)) return ok("shared_daemon", `shared daemon ${version} reachable`);
  return ok("shared_daemon", `no shared daemon running; the first session starts ${version}'s`);
}

export function checkSessionServers(projectRoot: string, env: NodeJS.ProcessEnv = process.env): DriftFinding {
  if (env.SEMANTIC_MEMORY_SHARED === "0") return ok("session_servers", "dedicated servers: SEMANTIC_MEMORY_SHARED=0 is set (unset it to share one process)");
  try {
    const servers = JSON.parse(readFileSync(join(projectRoot, ".mcp.json"), "utf8"))?.mcpServers ?? {};
    const dedicated = Object.entries<any>(servers).filter(([k, e]) => /^semantic-/.test(k) && !(e?.args ?? []).includes("--shared")).map(([k]) => k);
    if (dedicated.length) {
      return warn("session_servers", `.mcp.json entry ${dedicated.join(", ")} starts a dedicated server (no --shared)`,
        "Add \"--shared\" to its args to use the shared daemon, or run `semantic-memory normalize-config --to-plugin` to hand the project to the plugin's servers (shared by default).");
    }
  } catch { /* no or unreadable .mcp.json: the plugin's servers serve this project */ }
  return ok("session_servers", "servers are shared (plugin servers or --shared)");
}

export function checkDedicatedServers(): DriftFinding | null {
  const ps = spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
  if (ps.status !== 0) return null;
  const rows = ps.stdout.split("\n").map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).filter((m): m is RegExpMatchArray => !!m)
    .filter(([, pid, args]) => Number(pid) !== process.pid && /semantic-(memory|sidekick)/.test(args) && /\bserve\b/.test(args) && !/--shared|\bdaemon\b|\bhealthcheck\b/.test(args));
  if (!rows.length) return ok("dedicated_servers", "no dedicated semantic-memory servers running");
  return warn("dedicated_servers", `${rows.length} dedicated semantic-memory server(s) running, each with its own model and index`,
    `They belong to sessions opened before the update (or with SEMANTIC_MEMORY_SHARED=0) and go when those sessions restart. To stop one now: ${rows.map(([, pid]) => `kill ${pid}`).join("; ")}`);
}

function size(p: string): number {
  const s = statSync(p);
  return s.isDirectory() ? readdirSync(p).reduce((n, f) => n + size(join(p, f)), 0) : s.size;
}

/** Plugin data folders whose onnxruntime still has the CUDA/TensorRT providers (installed before the 1.35 prune). */
export function checkPluginDepsPruned(env: NodeJS.ProcessEnv = process.env): DriftFinding | null {
  const base = join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "plugins", "data");
  const dirs = env.CLAUDE_PLUGIN_DATA ? [env.CLAUDE_PLUGIN_DATA] : existsSync(base) ? readdirSync(base).filter((d) => d.startsWith("semantic-memory-")).map((d) => join(base, d)) : [];
  const hits: { nm: string; bytes: number }[] = [];
  for (const d of dirs) {
    const bin = join(d, "node_modules", "onnxruntime-node", "bin");
    if (!existsSync(bin)) continue;
    let bytes = 0;
    for (const napi of readdirSync(bin)) {
      const dir = join(bin, napi, process.platform, process.arch);
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) if (/^libonnxruntime_providers_(cuda|tensorrt)\./.test(f)) bytes += size(join(dir, f));
    }
    if (bytes) hits.push({ nm: join(d, "node_modules"), bytes });
  }
  if (!dirs.length) return null;
  if (!hits.length) return ok("plugin_deps_pruned", "plugin dependencies carry no GPU provider libraries");
  const mb = Math.round(hits.reduce((n, h) => n + h.bytes, 0) / 1e6);
  return warn("plugin_deps_pruned", `plugin dependencies still hold the CUDA/TensorRT libraries (${mb} MB)`,
    hits.map((h) => `node ${join(packageRoot(), "bin", "prune-ort.js")} ${h.nm} ${process.platform} ${process.arch} gpu`).join("\n"));
}

/** A superseded `embeddings.json` beside `embeddings.bin`, or an empty `.tmp` left by a killed write. */
export function checkStaleEmbeddingsJson(projectRoot: string, vaultPath?: string): DriftFinding {
  const left: string[] = [];
  for (const notes of new Set([vaultPath, join(projectRoot, ".documentation"), join(projectRoot, ".claude", ".vault")].filter((p): p is string => !!p))) {
    const idx = join(notes, ".semantic-sidekick-index");
    if (!existsSync(idx)) continue;
    const files = readdirSync(idx);
    if (files.includes("embeddings.bin") && files.includes("embeddings.json")) left.push(join(idx, "embeddings.json"));
    for (const f of files) if (/^embeddings\.json\..*\.tmp$/.test(f) && statSync(join(idx, f)).size === 0) left.push(join(idx, f));
  }
  if (!left.length) return ok("stale_embeddings_json", "no stale embeddings.json");
  return warn("stale_embeddings_json", `${left.length} leftover embeddings file(s) in the index folder`,
    `A writable 1.36 server removes embeddings.json on its next save; to reclaim it now: rm ${left.map((f) => JSON.stringify(f)).join(" ")}`);
}

export async function checkExtraModels(): Promise<DriftFinding> {
  const { CACHE_DIR, DEFAULT_MODEL } = await import("./embedder.js");
  const { pruneModels } = await import("./model-cache.js");
  const rows = await pruneModels(CACHE_DIR, DEFAULT_MODEL, false);
  if (!rows.length) return ok("extra_models", "no cached models besides the default");
  const mb = Math.round(rows.reduce((n, r) => n + r.bytes, 0) / 1e6);
  return warn("extra_models", `${rows.length} cached model(s) besides ${DEFAULT_MODEL} (${mb} MB)`,
    `${rows.map((r) => r.name).join(", ")}. If you serve one of them, keep it: \`semantic-memory models --model <name>\` lists the rest, and \`--delete\` removes them.`);
}

export async function runUpgradeChecks(projectRoot: string, vaultPath?: string): Promise<DriftFinding[]> {
  const run = async (f: () => DriftFinding | null | Promise<DriftFinding | null>): Promise<DriftFinding | null> => {
    try { return await f(); } catch (e: any) { return { check: "upgrade_checks", severity: "warn", summary: `an upgrade check failed: ${e?.message ?? e}` }; }
  };
  const out = await Promise.all([
    run(() => checkSharedDaemon()),
    run(() => checkSessionServers(projectRoot)),
    run(() => checkDedicatedServers()),
    run(() => checkPluginDepsPruned()),
    run(() => checkStaleEmbeddingsJson(projectRoot, vaultPath)),
    run(() => checkExtraModels()),
  ]);
  return out.filter((f): f is DriftFinding => f !== null);
}
