#!/usr/bin/env node
// doc-search-redirect.js — PostToolUse + PostToolUseFailure (Grep|Bash): steer a prose grep of an indexed docs folder to
// the docs that mean the same thing (v1.36; before that a PreToolUse deny-once, v1.7.2). Never denies, never blocks.
//
// After a Grep, or a Bash grep/rg/ag/ack/git grep, of a folder inside a corpus that a semantic server indexes (an
// .mcp.json semantic-* entry, or the plugin's own vault/docs server), a PROSE pattern (two or more plain words) gets the
// top 3 search_hybrid hits as additionalContext. An exact pattern (identifier, path, quoted error, any regex syntax)
// gets nothing: grep is the right tool for it. Steered when grep found nothing (the docs may use other words), or, in a
// corpus of STEER_BIG_CORPUS docs or more, when it returned more than STEER_MAX_LINES lines. Skipped when grep already
// hit a file the search ranks top, or when every hit is no_strong_match.
// Events: PostToolUse is the main path (a bare no-match grep exits 1 but Claude Code reports it as a success); PostToolUseFailure
// only for a compound grep (`grep x && y`) whose error is exactly "Exit code 1".
// Off: SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT=0, or `doc_search_redirect: off` in .claude/.semantic-memory/config; outage-silence.
//
// Fires on every Grep and Bash call, so it leaves early and loads no model itself (the search is the CLI, run only when steering). Fails open.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { findNotesSources, readMode, findCliBin, runSearchCli, redactText } from "./vault-context.js";

const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
const STEER_BIG_CORPUS = (env) => num(env.SEMANTIC_MEMORY_STEER_BIG_CORPUS, 1000);
const STEER_MAX_LINES = (env) => num(env.SEMANTIC_MEMORY_STEER_MAX_LINES, 50);
const OFF = /^(0|off|false|no)$/i;
const SEARCH_CMD = /^(grep|egrep|fgrep|rg|ag|ack)$/;

function readStdinJson() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

function redirectOff(projectRoot, env) {
  if (OFF.test(String(env.SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT ?? "").trim())) return true;
  try {
    const cfg = readFileSync(join(projectRoot, ".claude", ".semantic-memory", "config"), "utf8");
    const m = cfg.match(/^doc_search_redirect:\s*["']?(\w+)/m);
    return !!m && OFF.test(m[1]);
  } catch {
    return false;
  }
}

const unquote = (t) => t.replace(/^(['"])(.*)\1$/, "$2");

/** The path arguments of each grep/rg/ag/ack/git grep in a shell command (flags and the pattern included; harmless). */
export function bashSearchArgs(command) {
  const args = [];
  for (const segment of String(command).split(/\|\||&&|[|;&\n]/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean).map(unquote);
    while (words.length && /^\w+=/.test(words[0])) words.shift(); // FOO=bar grep …
    if (words[0] === "git" && words[1] === "grep") words.splice(0, 2);
    else if (SEARCH_CMD.test(words[0] ?? "")) words.shift();
    else continue;
    args.push(...words.filter((w) => !w.startsWith("-")));
  }
  return args;
}

// A folder (not one named file) at or under root. Globs count from their fixed prefix: .documentation/**/*.md
function inCorpusFolder(arg, cwd, root) {
  const fixed = arg.split(/[*?[{]/)[0];
  if (!fixed) return false;
  const p = resolve(cwd, fixed);
  const rel = relative(root, p);
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  if (fixed !== arg) return true;
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The corpus a tool call searches, or null. */
export function searchedCorpus(input, sources) {
  const cwd = input.cwd || process.cwd();
  const ti = input.tool_input || {};
  let args;
  if (input.tool_name === "Grep") args = [ti.path ?? ti.glob].filter((a) => typeof a === "string");
  else if (input.tool_name === "Bash") args = /\b(grep|rg|ag|ack)\b/.test(ti.command || "") ? bashSearchArgs(ti.command) : [];
  else return null;
  for (const a of args) {
    const hit = sources.find((s) => inCorpusFolder(a, cwd, s.path));
    if (hit) return hit;
  }
  return null;
}

/** The pattern of the first grep segment of a shell command (quotes kept together), or null. */
export function bashPattern(command) {
  for (const segment of String(command).split(/\|\||&&|[|;&\n]/)) {
    const words = (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(unquote);
    while (words.length && /^\w+=/.test(words[0])) words.shift();
    if (words[0] === "git" && words[1] === "grep") words.splice(0, 2);
    else if (SEARCH_CMD.test(words[0] ?? "")) words.shift();
    else continue;
    const e = words.indexOf("-e");
    if (e >= 0 && words[e + 1]) return words[e + 1];
    // shortcut: a flag that takes a value (-A 3, -g glob) is read as the pattern; such a pattern is "exact", so it passes through
    return words.find((w) => !w.startsWith("-")) ?? null;
  }
  return null;
}

/** "prose": two or more plain words. Anything else (one word, identifier, path, quoted error, regex syntax) is "exact". */
export function classifyPattern(pattern) {
  const words = String(pattern ?? "").trim().split(/\s+/).filter(Boolean);
  const plain = (w) => /^[A-Za-z][A-Za-z0-9'-]*$/.test(w) && !/[a-z][A-Z]/.test(w);
  return words.length >= 2 && words.every(plain) ? "prose" : "exact";
}

/** What the grep returned: { zero, text, lines }, or null when this event says nothing about a search result. */
export function grepOutcome(input) {
  const tr = input.tool_response;
  if (input.tool_name === "Grep") {
    if (!tr || typeof tr !== "object") return null;
    const files = Array.isArray(tr.filenames) ? tr.filenames : [];
    const content = typeof tr.content === "string" ? tr.content : "";
    const text = `${files.join("\n")}\n${content}`;
    return { zero: tr.numFiles === 0 || (files.length === 0 && !content.trim()), text, lines: content ? content.split("\n").length : files.length };
  }
  if (input.hook_event_name === "PostToolUseFailure") {
    return String(input.error ?? "").trim() === "Exit code 1" ? { zero: true, text: "", lines: 0 } : null;
  }
  const stdout = typeof tr === "string" ? tr : typeof tr?.stdout === "string" ? tr.stdout : "";
  return { zero: tr?.returnCodeInterpretation === "No matches found" || !stdout.trim(), text: stdout, lines: stdout ? stdout.split("\n").length : 0 };
}

// .md files under dir, counting stops at cap
function countDocs(dir, cap) {
  let n = 0;
  const stack = [dir];
  while (stack.length && n < cap) {
    const d = stack.pop();
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      if (e.isDirectory()) stack.push(join(d, e.name));
      else if (e.name.endsWith(".md")) n++;
    }
  }
  return n;
}

async function defaultSearch(projectRoot, source, query) {
  const cli = findCliBin(projectRoot);
  if (!cli) return [];
  const hits = await runSearchCli(cli, ["--notes", source.path, "--limit", "3", query], 8_000);
  return Array.isArray(hits) ? hits : [];
}

async function block(source, hits, zero, projectRoot) {
  const lines = [
    zero
      ? "grep found nothing for this wording; these docs may use other words:"
      : "grep returned a lot for this wording; the docs nearest in meaning:",
  ];
  for (const h of hits) {
    const score = typeof h.score === "number" ? ` (score ${h.score.toFixed(2)})` : "";
    const snip = (await redactText(String(h.snippet ?? ""))).replace(/\s+/g, " ").trim().slice(0, 160);
    lines.push(`- \`${h.path}\`${score}${snip ? `: ${snip}` : ""}`);
  }
  const where = relative(projectRoot, source.path) || source.path;
  lines.push(`Read them, or search ${where} with mcp__${source.name}__search_hybrid (by meaning) or mcp__${source.name}__search_text (exact text).`);
  return lines.join("\n");
}

/** additionalContext for a finished grep, or null (the common case). `search` is injectable for tests. */
export async function decide(input, env = process.env, search = defaultSearch) {
  if (env.SEMANTIC_MEMORY_REVIEWER === "1") return null;
  if (input.hook_event_name !== "PostToolUse" && input.hook_event_name !== "PostToolUseFailure") return null;
  if (input.tool_name !== "Grep" && input.tool_name !== "Bash") return null;
  if (input.tool_name === "Bash" && !/\b(grep|rg|ag|ack)\b/.test(input.tool_input?.command || "")) return null;
  const pattern = input.tool_name === "Grep" ? input.tool_input?.pattern : bashPattern(input.tool_input?.command);
  if (classifyPattern(pattern) !== "prose") return null;
  const projectRoot = input.cwd || env.CLAUDE_PROJECT_DIR || process.cwd();
  if (redirectOff(projectRoot, env) || readMode(projectRoot) === "outage-silence") return null;
  const source = searchedCorpus({ ...input, cwd: input.cwd || projectRoot }, findNotesSources(projectRoot, { configuredOnly: true }));
  const out = source && grepOutcome(input);
  if (!out) return null;
  if (!out.zero && !(out.lines > STEER_MAX_LINES(env) && countDocs(source.path, STEER_BIG_CORPUS(env)) >= STEER_BIG_CORPUS(env))) return null;
  const hits = (await search(projectRoot, source, pattern)).filter((h) => !/(^|\/)archive\//.test(String(h.path || "")));
  if (hits.length === 0 || hits.every((h) => h.no_strong_match)) return null;
  const top = hits.slice(0, 3);
  if (!out.zero && top.some((h) => out.text.includes(h.path))) return null; // grep already found what the search ranks first
  return block(source, top, out.zero, projectRoot);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let ctx = null;
  let event = "PostToolUse";
  try {
    const input = readStdinJson();
    event = input.hook_event_name || event;
    ctx = await decide(input);
  } catch {}
  if (ctx) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: ctx } }) + "\n");
}
