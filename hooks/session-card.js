// Where-things-stand card for SessionStart (startup, resume, compact; #127) and the last-session marker.
// Every source is optional: a missing tool or folder leaves its line out. Never throws.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";

export const CARD_SOURCES = new Set(["startup", "resume", "compact"]);

function run(cmd, args, cwd, timeout, env = process.env) {
  return new Promise((res) => {
    try {
      execFile(cmd, args, { cwd, timeout, env, maxBuffer: 1 << 20 }, (err, out) => res(err ? "" : String(out).trim()));
    } catch { res(""); }
  });
}
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// The newest plan that still has an unchecked phase (else the newest plan): its phase line and Status line.
export function readActivePlan(projectRoot) {
  try {
    const dir = join(projectRoot, ".planning");
    const plans = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => join(dir, d.name, "task_plan.md"))
      .filter((p) => existsSync(p))
      .map((p) => ({ p, text: readFileSync(p, "utf8"), m: statSync(p).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    const withOpen = plans.filter((x) => /^- \[ \] Phase/m.test(x.text));
    const pick = withOpen[0] || plans[0];
    if (!pick) return null;
    const phase = pick.text.match(/^- \[ \] (Phase[^\n]*)/m)?.[1];
    const status = pick.text.match(/^## Status\s*\n+([^\n]+)/m)?.[1];
    return {
      name: basename(dirname(pick.p)),
      phase: phase ? clip(phase.replace(/\*\*/g, ""), 90) : "all phases done",
      status: status ? clip(status.replace(/\*\*/g, ""), 140) : "",
    };
  } catch { return null; }
}

export function readMarker(markerPath) {
  try {
    const t = Date.parse(JSON.parse(readFileSync(markerPath, "utf8")).ended_at);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  } catch { return null; }
}

// Atomic: temp file in the same folder, then rename. Last writer wins.
export function writeMarker(markerPath, sessionId, now = new Date()) {
  try {
    mkdirSync(dirname(markerPath), { recursive: true });
    const tmp = `${markerPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ended_at: now.toISOString(), session_id: sessionId || null }));
    renameSync(tmp, markerPath);
    return true;
  } catch { return false; }
}

const names = (list, n = 3) => (list.length ? ` (${list.slice(0, n).join(", ")}${list.length > n ? ", …" : ""})` : "");
const uniq = (s) => [...new Set(s.split("\n").map((l) => l.trim()).filter(Boolean))];

/** opts: { projectRoot, notesPaths: string[], since: iso|null, now: Date, env } -> card text ("" when nothing to say) */
export async function buildCard({ projectRoot, notesPaths = [], since = null, now = new Date(), env = process.env, ghTimeoutMs = 2000 }) {
  const git = (args) => run("git", args, projectRoot, 800, env);
  const inRepo = (await git(["rev-parse", "--is-inside-work-tree"])) === "true";
  const lines = [`Today ${new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)}.`]; // local date, not UTC
  let ghP = Promise.resolve("");
  if (inRepo) {
    const branch = (await git(["branch", "--show-current"])) || "(detached)";
    const factsDirs = notesPaths.map((p) => join(p, "knowledge-base", "facts")).filter((p) => existsSync(p));
    const notes = notesPaths.filter((p) => existsSync(p));
    if (env.SEMANTIC_MEMORY_CARD_NO_GH !== "1") ghP = run("gh", ["pr", "list", "--head", branch, "--json", "number,title", "--jq", '.[] | "#\\(.number) \\(.title)"'], projectRoot, ghTimeoutMs, env);
    const sinceArg = since ? [`--since=${since}`] : null;
    const [last, docs, facts, merged] = await Promise.all([
      git(["log", "-1", "--format=%h %s"]),
      sinceArg && notes.length ? git(["log", ...sinceArg, "--name-only", "--pretty=format:", "--", ...notes]) : "",
      sinceArg && factsDirs.length ? git(["log", ...sinceArg, "--diff-filter=A", "--name-only", "--pretty=format:", "--", ...factsDirs]) : "",
      sinceArg ? git(["log", "--merges", "--first-parent", ...sinceArg, "--format=%s"]) : "",
    ]);
    lines.push(`Branch ${branch}${last ? `, last commit ${clip(last, 90)}` : ""}.`);
    const pr = uniq(await ghP);
    if (pr.length) lines.push(`Open PRs on this branch: ${pr.slice(0, 3).map((s) => clip(s, 70)).join("; ")}.`);
    const plan = readActivePlan(projectRoot);
    if (plan) lines.push(`Plan ${plan.name}: ${plan.phase}.${plan.status ? ` Status: ${plan.status}` : ""}`);
    if (sinceArg) {
      const parts = [];
      const d = uniq(docs).filter((f) => f.endsWith(".md"));
      if (d.length) parts.push(`${d.length} doc${d.length > 1 ? "s" : ""} changed`);
      const f = uniq(facts).filter((x) => x.endsWith(".md"));
      if (f.length) parts.push(`${f.length} fact${f.length > 1 ? "s" : ""} added${names(f.map((x) => basename(x, ".md").slice(0, 40)))}`);
      const m = uniq(merged);
      if (m.length) parts.push(`${m.length} PR${m.length > 1 ? "s" : ""} merged${names(m.map((s) => s.match(/#\d+/)?.[0] || clip(s, 40)))}`);
      if (parts.length) lines.push(`Since the last session (${since.slice(0, 16).replace("T", " ")}Z): ${parts.join(", ")}.`);
    }
  } else {
    const plan = readActivePlan(projectRoot);
    if (plan) lines.push(`Plan ${plan.name}: ${plan.phase}.${plan.status ? ` Status: ${plan.status}` : ""}`);
  }
  if (lines.length === 1) return ""; // the date alone is not worth tokens
  // every part is clipped above, so the card stays under ~800 chars (200 tokens at chars/4)
  return `<vault-card>\n${lines.join("\n")}\n</vault-card>`;
}
