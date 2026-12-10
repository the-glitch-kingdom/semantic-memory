import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const TMP = /\.(\d+)\.\d+\.tmp$/;

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

/** Remove `<file>.<pid>.<ts>.tmp` left by a download that was killed; a live pid's file is another server mid-download. */
export async function sweepTmp(dir: string): Promise<string[]> {
  const removed: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    const m = e.isFile() && TMP.exec(e.name);
    if (!m || alive(Number(m[1]))) continue;
    const p = join(e.parentPath, e.name);
    await rm(p, { force: true });
    removed.push(p);
  }
  return removed;
}

async function size(p: string): Promise<number> {
  const s = await stat(p);
  if (!s.isDirectory()) return s.size;
  let n = 0;
  for (const f of await readdir(p)) n += await size(join(p, f));
  return n;
}

/** Cached model folders other than `keep` (the configured model); deleted only when `apply`. */
export async function pruneModels(cacheDir: string, keep: string, apply: boolean): Promise<{ name: string; bytes: number }[]> {
  if (!existsSync(cacheDir)) return [];
  const keepDir = keep.replace(/\//g, "--");
  const out: { name: string; bytes: number }[] = [];
  for (const e of await readdir(cacheDir, { withFileTypes: true })) {
    // `<owner>--<name>` holds the ONNX file; the `<owner>/<name>` folder beside it holds its tokenizer and goes with it
    if (!e.isDirectory() || !e.name.includes("--") || e.name === keepDir) continue;
    const name = e.name.replace("--", "/");
    const dirs = [join(cacheDir, e.name), join(cacheDir, name)].filter(existsSync);
    out.push({ name, bytes: (await Promise.all(dirs.map(size))).reduce((a, b) => a + b, 0) });
    if (apply) for (const d of dirs) await rm(d, { recursive: true, force: true });
  }
  return out;
}
