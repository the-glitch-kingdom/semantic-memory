#!/usr/bin/env node
// pre-edit.js — PreToolUse (Edit|Write|MultiEdit): before an edit, show up to 3 facts/docs that cite the file (v1.37, #126).
// Reads only the `code-refs.json` sidecar the index writes (no model, no CLI spawn, no network); adds context, never denies.
// Once per file per session. Opt-in: SEMANTIC_MEMORY_EDIT_HOOK=1 (Phase 6: notes are on target ~48% and a replay shows no token
// saving, so the net-saving rule keeps it off by default). Silent in outage-silence. Any error: exit 0, no output.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isSemanticServer, pluginSources } from "./reconcile.js";

const ON = /^(1|on|true|yes)$/i;
const MAX_LINES = 3;
const GENERATED = /(^|\/)(INDEX\.md|REGISTRY\.md|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum)$|(^|\/)(dist|node_modules)\//;
const CHANGELOG = /(^|\/)changelog\//;

const readJson = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };

/** Nearest folder at or above `dir` holding `.git` (no spawn), or null. */
export function gitRootOf(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return null;
  }
}

/** Gotcha facts with `## Instead` first, then other facts, then docs; path order within a group; at most `max`. */
export function pick(entries, max = MAX_LINES) {
  const rank = (e) => (e.fact && e.instead ? 0 : e.fact ? 1 : 2);
  return entries.filter((e) => !CHANGELOG.test(e.path)).sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, max);
}

/**
 * The docs (from each source's sidecar) that cite `abs`, as { path (repo-relative), fact, instead, excerpt }. Empty for a file inside a
 * notes folder, a generated file, or one nothing cites.
 */
export function lookup(abs, sources) {
  const out = [];
  for (const s of sources) {
    if (relative(s.path, abs).split(sep)[0] !== ".." && !isAbsolute(relative(s.path, abs))) return []; // a note itself
    const root = gitRootOf(s.path);
    if (!root) continue;
    const rel = relative(root, abs).split(sep).join("/");
    if (rel.startsWith("../") || GENERATED.test(rel)) continue;
    const side = readJson(join(s.path, ".semantic-sidekick-index", "code-refs.json"));
    const cited = side?.files?.[rel];
    if (!Array.isArray(cited)) continue;
    for (const doc of cited) {
      const r = side.docs?.[doc];
      if (r) out.push({ path: relative(root, join(s.path, doc)).split(sep).join("/"), fact: !!r.fact, instead: !!r.instead, excerpt: String(r.excerpt ?? "") });
    }
  }
  return out;
}

/**
 * The notes folders this project's semantic servers read: the same rule as vault-context.js `findNotesSources` (an `.mcp.json` entry
 * with --notes, else the plugin's own servers), kept here because importing vault-context.js costs ~40 ms of a 100 ms budget.
 */
export function notesSources(root, env = process.env) {
  if (env.SIDEKICK_VAULT_PATH) return existsSync(env.SIDEKICK_VAULT_PATH) ? [{ path: resolve(env.SIDEKICK_VAULT_PATH) }] : [];
  const out = [];
  for (const [name, e] of Object.entries(readJson(join(root, ".mcp.json"))?.mcpServers ?? {})) {
    if (!isSemanticServer(name, e)) continue;
    const p = resolve(root, e.args[e.args.indexOf("--notes") + 1] ?? "");
    if (existsSync(p) && !out.some((s) => s.path === p)) out.push({ path: p });
  }
  if (!out.length && pluginSources(root, env).some((s) => s.key === "vault")) out.push(...pluginSources(root, env).filter((s) => existsSync(s.path)));
  return out;
}

const readMode = (root) => {
  for (const f of [[".semantic-memory", "mode"], [".sidekick-mode"]]) {
    try { return readFileSync(join(root, ".claude", ...f), "utf8").trim(); } catch { /* next */ }
  }
  return "vault-first";
};

const stateFile = (root) => join(root, ".claude", ".semantic-memory", "edit-shown.json");
const shownFiles = (root, sid) => { const s = readJson(stateFile(root)); return new Set(Array.isArray(s?.[sid]) ? s[sid] : []); };
function markShown(root, sid, files) {
  try {
    mkdirSync(dirname(stateFile(root)), { recursive: true });
    writeFileSync(stateFile(root), JSON.stringify({ [sid]: [...files] })); // only the current session, like failure-shown
  } catch { /* read-only folder: the hook may repeat, never fail */ }
}

/** The hook body; returns the context text to add, or "". */
export async function run(input, env = process.env) {
  if (!ON.test(String(env.SEMANTIC_MEMORY_EDIT_HOOK ?? "").trim())) return "";
  if (!/^(Edit|Write|MultiEdit)$/.test(String(input.tool_name))) return "";
  const file = input.tool_input?.file_path;
  if (typeof file !== "string" || !file) return "";
  const cwd = input.cwd || env.CLAUDE_PROJECT_DIR || process.cwd();
  const abs = resolve(cwd, file);
  const root = env.CLAUDE_PROJECT_DIR || cwd;
  if (readMode(root) === "outage-silence") return "";
  const sid = String(input.session_id || "_");
  const seen = shownFiles(root, sid);
  if (seen.has(abs)) return "";
  const picked = pick(lookup(abs, notesSources(root, env)));
  if (!picked.length) return "";
  const { redact } = await import(new URL("../dist/core/redact.js", import.meta.url).href);
  const lines = picked.map((e) => `- ${e.path}${e.excerpt ? `: ${redact(e.excerpt, "broad").text}` : ""}`);
  seen.add(abs);
  markShown(root, sid, seen);
  const gr = gitRootOf(root);
  return [`<vault-context source="pre-edit">`, `Notes that cite ${gr ? relative(gr, abs).split(sep).join("/") : file}; check they still hold before editing:`, ...lines, `</vault-context>`].join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const raw = readFileSync(0, "utf8");
    const text = await run(raw.trim() ? JSON.parse(raw) : {});
    if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: text } }) + "\n");
  } catch { /* never block an edit */ }
  process.exit(0);
}
