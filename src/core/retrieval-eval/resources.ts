import { spawn } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";

/** One process of the server side: a stub that forwards, or the daemon that holds the index. */
export interface ProcessCost { role: "stub" | "server" | "daemon"; pid: number; peakMb: number | null; settledMb: number | null; cpuSec: number | null }

/** What the server process cost: `--via mcp` only (the driver owns the pid). Memory and CPU are null where there is no /proc (not Linux). */
export interface Resources {
  /** The process every number below except `totalSettledMb` is about: the daemon when one is named (`--daemon-pid`), else the server the driver spawned. */
  pid?: number | null;
  role?: ProcessCost["role"];
  /** With a daemon: the stub the driver spawned, reported apart. */
  others?: ProcessCost[];
  /** Settled memory of `pid` plus `others`. */
  totalSettledMb?: number | null;
  firstAnswerMs: number | null;
  /** VmHWM when the first answer arrived. */
  startupPeakMb: number | null;
  /** VmHWM at the end of the run. */
  peakMb: number | null;
  /** VmRSS at the end of the run. */
  settledMb: number | null;
  cpuSec: number | null;
  loadStart: number;
  loadEnd: number;
  /** `--cold`: a full reindex of a copy of the notes folder (not the repo, so the code graph is not in the number). */
  cold?: { wallMs: number; peakMb: number | null; cpuSec: number | null };
}

const CLK_TCK = 100; // shortcut: Linux's usual tick rate; getconf is a process spawn for a number that has been 100 for decades

/** Memory and CPU of one process from /proc, or null (not Linux, or the process is gone). */
export function procUsage(pid: number | null): { rssMb: number; peakMb: number; cpuSec: number } | null {
  if (pid === null) return null;
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf-8");
    const mb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+) kB`, "m").exec(status)?.[1]) / 1024;
    // fields after the ")" that ends the command name: state is the 1st, utime and stime the 12th and 13th
    const f = readFileSync(`/proc/${pid}/stat`, "utf-8").replace(/^.*\) /, "").split(" ");
    return { rssMb: mb("VmRSS"), peakMb: mb("VmHWM"), cpuSec: (Number(f[11]) + Number(f[12])) / CLK_TCK };
  } catch {
    return null;
  }
}

const childrenOf = (pid: number): number[] => {
  try {
    return readdirSync(`/proc/${pid}/task`).flatMap((t) => readFileSync(`/proc/${pid}/task/${t}/children`, "utf-8").split(" ").filter(Boolean).map(Number));
  } catch {
    return [];
  }
};

/** The process that is the server: `pid` itself, or the largest of its descendants when it is a launcher shim around the real one. */
export function serverPid(pid: number): number | null {
  const tree: number[] = [];
  for (const q = [pid]; q.length; ) { const p = q.shift()!; tree.push(p); q.push(...childrenOf(p)); }
  return tree.reduce<number | null>((best, p) => ((procUsage(p)?.peakMb ?? -1) > (procUsage(best)?.peakMb ?? -1) ? p : best), null);
}

const costOf = (role: ProcessCost["role"], pid: number): ProcessCost => { const u = procUsage(pid); return { role, pid, peakMb: u?.peakMb ?? null, settledMb: u?.rssMb ?? null, cpuSec: u?.cpuSec ?? null }; };

/** The server side of a `--via mcp` run: the process that holds the index (a named daemon, else the spawned server) and, apart, the stub in front of a daemon. */
export function processCosts(spawned: number | null, daemon?: number | null): { main: ProcessCost | null; others: ProcessCost[]; totalSettledMb: number | null } {
  const stub = spawned === null ? null : serverPid(spawned);
  const main = daemon ? costOf("daemon", daemon) : stub === null ? null : costOf("server", stub);
  const others = daemon && stub !== null ? [costOf("stub", stub)] : [];
  const all = [main, ...others].filter((c): c is ProcessCost => !!c && c.settledMb !== null);
  return { main, others, totalSettledMb: all.length ? all.reduce((n, c) => n + c.settledMb!, 0) : null };
}

export const loadNow = () => +loadavg()[0].toFixed(2);

/** A full cold reindex of a copy of `notes` by `cli`, sampled every 100 ms (the peak and CPU of the last sample before exit: a few % low at worst). */
export async function coldReindex(cli: string, notes: string, cwd: string): Promise<NonNullable<Resources["cold"]>> {
  const dir = await mkdtemp(join(tmpdir(), "sm-eval-cold-"));
  try {
    await cp(notes, dir, { recursive: true, filter: (s) => !s.includes(".semantic-sidekick-index") });
    const t0 = Date.now();
    const child = spawn(process.execPath, [cli, "--notes", dir, "--reindex"], { cwd, stdio: "ignore", env: { ...process.env, SEMANTIC_MEMORY_NO_TELEMETRY: "1" } });
    let code: number | null | undefined;
    child.on("exit", (c) => (code = c));
    let peakMb: number | null = null;
    let cpuSec: number | null = null;
    while (code === undefined) {
      await new Promise((r) => setTimeout(r, 100));
      const u = procUsage(child.pid ? serverPid(child.pid) : null);
      if (u) { peakMb = u.peakMb; cpuSec = u.cpuSec; }
    }
    if (code !== 0) throw new Error("cold reindex failed");
    return { wallMs: Date.now() - t0, peakMb, cpuSec };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Fails a metric that grew by more than `tol` (and by more than a noise floor: a 40 ms start-up is not a regression at 55 ms). */
export function checkResources(base: Resources | undefined, now: Resources | undefined, tol = 0.2): { ok: boolean; lines: string[] } {
  if (!now) return { ok: true, lines: base ? ["resources: not measured (needs --via mcp), skipped"] : [] };
  if (!base) return { ok: true, lines: ["resources: not in the baseline (run eval --baseline --via mcp to record them)"] };
  const gates: [string, number | null | undefined, number | null | undefined, number][] = [
    ["firstAnswerMs", base.firstAnswerMs, now.firstAnswerMs, 500], ["peakMb", base.peakMb, now.peakMb, 20], ["settledMb", base.settledMb, now.settledMb, 20],
    ["totalSettledMb", base.totalSettledMb, now.totalSettledMb, 20], ["cold.wallMs", base.cold?.wallMs, now.cold?.wallMs, 2000], ["cold.peakMb", base.cold?.peakMb, now.cold?.peakMb, 20],
  ];
  const lines: string[] = [];
  let ok = true;
  for (const [name, b, n, floor] of gates) {
    if (b == null || n == null) continue;
    const bad = n > b * (1 + tol) && n - b > floor;
    lines.push(`resources ${name}: ${b.toFixed(0)} -> ${n.toFixed(0)}${bad ? ` FAIL (> +${Math.round(tol * 100)}%)` : ""}`);
    if (bad) { ok = false; if (name.endsWith("Ms")) lines.push(`  load average ${base.loadStart}/${base.loadEnd} in the baseline, ${now.loadStart}/${now.loadEnd} now: a busy machine slows time, not memory`); }
  }
  return { ok, lines };
}
