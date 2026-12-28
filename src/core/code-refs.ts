import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CodeData } from "./code-graph.js";
import type { IndexedDocument } from "./types.js";

/** One doc that cites a file; `fact`: under a `facts/` folder, `instead`: has a `## Instead` section. */
export interface FileDoc { title: string; fact: boolean; instead: boolean; excerpt: string }
/** `files`: repo path -> citing doc paths; `docs`: each citing doc's details once (a doc citing 200 files is stored once, not 200 times). */
export interface CodeRefs { version: 1; docs: Record<string, FileDoc>; files: Record<string, string[]> }
export const CODE_REFS_FILE = "code-refs.json";

const MAX_EXCERPT = 160;
const oneLine = (s: string) => s.replace(/\s+/g, " ").replace(/[`*]|^[>#]+\s*/g, "").trim();
const cut = (s: string) => (s.length > MAX_EXCERPT ? s.slice(0, MAX_EXCERPT - 1).trimEnd() + "…" : s);

/**
 * The doc's `purpose`, else the first sentence of its first prose line. `content` is the indexed plain text (headings are plain lines,
 * so title and header lines are skipped by text); raw markdown works too.
 */
export function excerptOf(d: Pick<IndexedDocument, "purpose" | "content" | "frontmatter"> & { title?: string; headers?: string[] }): string {
  const purpose = typeof d.purpose === "string" ? d.purpose : typeof d.frontmatter?.purpose === "string" ? d.frontmatter.purpose : "";
  if (oneLine(purpose)) return cut(oneLine(purpose));
  const skip = new Set([d.title, ...(d.headers ?? [])].map((h) => oneLine(String(h ?? ""))));
  const body = d.content.replace(/^---\n[\s\S]*?\n---\n?/, "");
  const prose = body.split("\n").map((l) => l.trim()).find((l) => l && !/^(#|[-*|>`]|```)/.test(l) && !skip.has(oneLine(l))) ?? "";
  const line = oneLine(prose);
  return cut(line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line);
}

/**
 * Repo path -> docs citing it, from the code graph. A ref counts when it is a resolvable file ref of this repo (`resolved !== false`,
 * the path is `file ?? target`, no `repo`, not a folder); export-style refs carry `file` empty and `resolved: null`, so anything
 * stricter drops nearly all of them.
 * shortcut: a folder is dropped only when written with a trailing slash; a bare folder name (`backend`) stays (264 of 2,237 keys on
 * a 1.3k-doc corpus). Harmless, no Edit targets a folder; drop them with a stat at build time if the sidecar size ever matters.
 */
export function buildCodeRefs(docs: IndexedDocument[], code: CodeData | null): CodeRefs {
  const out: CodeRefs = { version: 1, docs: {}, files: {} };
  if (!code) return out;
  for (const d of docs) {
    const c = code.docs.get(d.path);
    if (!c || d.generated) continue;
    const info: FileDoc = { title: d.title, fact: /(^|\/)facts\//.test(d.path), instead: d.headers.some((h) => /^instead$/i.test(h.trim())) || /^##\s+Instead\b/m.test(d.content), excerpt: excerptOf(d) };
    for (const r of c.refs) {
      const f = r.file ?? r.target;
      if (r.kind !== "file" || r.resolved === false || r.repo || !f || f.endsWith("/") || f === d.path) continue;
      const list = (out.files[f] ??= []);
      if (!list.includes(d.path)) list.push(d.path);
      out.docs[d.path] = info;
    }
  }
  return out;
}

/** Writes `code-refs.json` (atomic rename) beside the index files; the pre-edit hook reads only this. Not part of COMMIT_FILES, so older indexes stay valid. */
export async function writeCodeRefs(indexPath: string, docs: IndexedDocument[], code: CodeData | null, last?: { json?: string }): Promise<void> {
  const json = JSON.stringify(buildCodeRefs(docs, code));
  if (last && last.json === json) return;
  await mkdir(indexPath, { recursive: true });
  const tmp = join(indexPath, `.${CODE_REFS_FILE}.${process.pid}.tmp`);
  await writeFile(tmp, json, "utf-8");
  await rename(tmp, join(indexPath, CODE_REFS_FILE));
  if (last) last.json = json;
}
