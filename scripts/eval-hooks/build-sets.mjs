#!/usr/bin/env node
// Builds the edit, restart and session-start sets for the right-moment hooks (#125-#127) from local Claude Code transcripts.
// Output stays local (it holds commands and paths from private repos): never commit it, never send it to Jev.
//
// usage: node scripts/eval-hooks/build-sets.mjs --out ~/.semantic-memory/eval/hooks-2026-12 [--since 2026-10-01]
//   edits.jsonl        one Edit/Write/MultiEdit call: {id, session, origin, ts, cwd, tool, file, repo, rel}
//   restarts.jsonl     one compaction or resume: {session, ts, source, cwd, branch, repo, next: [{tool, arg, id, result_chars}] (first 20 tool calls)}
//   sessionstarts.jsonl one SessionStart event: {session, ts, source, repo, hooks: {script: chars}, sm_text_chars, paths, used}
import { readdirSync, writeFileSync, mkdirSync, existsSync, statSync, createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { join, dirname, basename, relative } from "node:path";
import { homedir } from "node:os";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const out = (arg("--out") || "").replace(/^~/, homedir());
const since = arg("--since", "2026-10-01");
if (!out) { console.error("--out required"); process.exit(2); }
mkdirSync(out, { recursive: true });

const PROJECTS = join(homedir(), ".claude", "projects");
const SKIP_DIR = /glitch-plugin-benchmark-snapshots|-tmp-|^-tmp/; // benchmark runs and judge temp dirs
const SM_HOOKS = ["vault-context.js", "session-start.js", "skill-loop.js", "cold-notice.js"];

// repo root of a path on today's disk (walk up to .git); cached per directory
const rootCache = new Map();
export function repoRoot(p) {
  let d = dirname(p);
  const seen = [];
  while (d && d !== "/" && d !== homedir()) {
    if (rootCache.has(d)) { const r = rootCache.get(d); seen.forEach((s) => rootCache.set(s, r)); return r; }
    seen.push(d);
    if (existsSync(join(d, ".git"))) { seen.forEach((s) => rootCache.set(s, d)); return d; }
    d = dirname(d);
  }
  seen.forEach((s) => rootCache.set(s, null));
  return null;
}

// a tool call's short argument: enough to classify it, never a file body
export function shortArg(name, input = {}) {
  if (name === "Bash") return String(input.command || "").slice(0, 300);
  if (input.file_path) return String(input.file_path);
  if (input.path) return String(input.path);
  if (input.pattern) return String(input.pattern).slice(0, 120);
  if (input.query) return String(input.query).slice(0, 120);
  return "";
}

const files = [];
for (const d of readdirSync(PROJECTS)) {
  if (SKIP_DIR.test(d)) continue;
  const dir = join(PROJECTS, d);
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
  for (const e of ents) {
    if (e.isFile() && e.name.endsWith(".jsonl")) files.push([join(dir, e.name), "main"]);
    if (e.isDirectory()) {
      const sub = join(dir, e.name, "subagents");
      if (existsSync(sub)) for (const f of readdirSync(sub)) if (f.endsWith(".jsonl")) files.push([join(sub, f), "subagent"]);
    }
  }
}
const sinceMs = Date.parse(since);
const edits = [], restarts = [], starts = [];
let scanned = 0;
for (const [f, origin] of files) {
  try { if (statSync(f).mtimeMs < sinceMs) continue; } catch { continue; }
  scanned++;
  const session = basename(f, ".jsonl");
  const open = []; // restarts still collecting their next tool calls
  const ssByEvent = new Map(); // SessionStart toolUseID -> start record
  const mine = []; // this transcript's session starts
  const pending = new Map(); // tool_use id -> next[] entry waiting for its result size
  // streamed: one transcript can pass 512 MB, more than a single string can hold
  for await (const l of createInterface({ input: createReadStream(f), crlfDelay: Infinity })) {
    if (!l || l.length > 5_000_000) continue; // a giant line is an API blob, never an edit or a hook record
    let r;
    try { r = JSON.parse(l); } catch { continue; }
    const ts = r.timestamp;
    if (ts && ts < since) continue;
    const a = r.attachment || {};
    if (r.type === "attachment" && a.type === "hook_success" && a.hookEvent === "SessionStart") {
      const source = String(a.hookName || "").split(":")[1] || "unknown";
      const key = a.toolUseID || `${ts}:${source}`;
      let s = ssByEvent.get(key);
      if (!s) {
        s = { session, origin, ts, source, cwd: r.cwd, repo: r.cwd ? repoRoot(join(r.cwd, "x")) : null, hooks: {}, sm_text_chars: 0, paths: [], used: [] };
        ssByEvent.set(key, s); starts.push(s); mine.push(s);
        if (source === "compact" || source === "resume")
          open.push({ session, ts, source, cwd: r.cwd, branch: r.gitBranch, repo: s.repo, next: [], _turns: 0 });
      }
      const script = (String(a.command || "").match(/hooks\/([\w.-]+\.js)/) || [])[1] || "other";
      let text = "";
      try { text = JSON.parse(a.stdout || "{}")?.hookSpecificOutput?.additionalContext || ""; } catch {}
      s.hooks[script] = (s.hooks[script] || 0) + text.length;
      if (SM_HOOKS.includes(script)) {
        s.sm_text_chars += text.length;
        for (const m of text.matchAll(/`([^`\s]+\.md)`/g)) if (!s.paths.includes(m[1])) s.paths.push(m[1]);
      }
      continue;
    }
    if (r.type === "user" && pending.size) {
      for (const b of Array.isArray(r.message?.content) ? r.message.content : []) {
        const e = b?.type === "tool_result" && pending.get(b.tool_use_id);
        if (!e) continue;
        const c = b.content;
        e.result_chars = typeof c === "string" ? c.length : Array.isArray(c) ? c.reduce((n, x) => n + String(x?.text ?? "").length, 0) : 0;
        pending.delete(b.tool_use_id);
      }
      continue;
    }
    if (r.type !== "assistant") continue;
    for (const b of r.message?.content || []) {
      if (b?.type !== "tool_use") continue;
      const input = b.input || {};
      for (const o of open) if (o.next.length < 20) {
        const e = { tool: b.name, arg: shortArg(b.name, input), id: b.id };
        o.next.push(e);
        pending.set(b.id, e);
      }
      // a session-start path is used when a later tool call reads or names it
      const sa = shortArg(b.name, input);
      for (const s of mine) for (const p of s.paths) if (sa.includes(p) && !s.used.includes(p)) s.used.push(p);
      if (["Edit", "Write", "MultiEdit"].includes(b.name) && input.file_path) {
        const file = String(input.file_path);
        const repo = repoRoot(file);
        edits.push({ id: b.id, session, origin, ts, cwd: r.cwd, tool: b.name, file, repo, rel: repo ? relative(repo, file) : null });
      }
    }
  }
  for (const o of open) { delete o._turns; restarts.push(o); }
}
const w = (name, rows) => writeFileSync(join(out, name), rows.map((x) => JSON.stringify(x)).join("\n") + (rows.length ? "\n" : ""));
w("edits.jsonl", edits); w("restarts.jsonl", restarts); w("sessionstarts.jsonl", starts);
console.log(JSON.stringify({ transcripts: scanned, edits: edits.length, restarts: restarts.length, sessionstarts: starts.length }));
