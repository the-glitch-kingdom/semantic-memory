import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pick, lookup, run, gitRootOf } from "../../hooks/pre-edit.js";

let root: string;
const put = (rel: string, body: string) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body); };
const SIDE = ".documentation/.semantic-sidekick-index/code-refs.json";
const info = (over: object = {}) => ({ title: "t", fact: false, instead: false, excerpt: "an excerpt", ...over });
const sidecar = (files: Record<string, string[]>, docs: Record<string, object>) => put(SIDE, JSON.stringify({ version: 1, docs, files }));
const input = (file: string, over: object = {}) => ({ cwd: root, session_id: "s1", tool_name: "Edit", tool_input: { file_path: join(root, file) }, ...over });
const env = (over: object = {}) => ({ CLAUDE_PROJECT_DIR: root, SEMANTIC_MEMORY_EDIT_HOOK: "1", ...over }) as NodeJS.ProcessEnv;
const srcs = () => [{ path: join(root, ".documentation") }];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pre-edit-"));
  mkdirSync(join(root, ".git"));
  put(".mcp.json", JSON.stringify({ mcpServers: { "semantic-memory-docs": { command: "x", args: ["x", "--notes", "./.documentation", "--read-only"] } } }));
});
afterEach(() => { chmodSync(root, 0o755); rmSync(root, { recursive: true, force: true }); });

describe("pick", () => {
  const e = (path: string, fact = false, instead = false) => ({ path, fact, instead, excerpt: "" });
  it("orders gotcha facts, then facts, then docs, by path within a group, and caps at 3", () => {
    const got = pick([e("d/z.md"), e("d/a.md"), e("f/b.md", true), e("f/a.md", true), e("f/g.md", true, true), e("f/h.md", true, true)]);
    expect(got.map((x) => x.path)).toEqual(["f/g.md", "f/h.md", "f/a.md"]);
  });
  it("skips changelog docs", () => {
    expect(pick([e("changelog/1.0.md"), e("guides/a.md")]).map((x) => x.path)).toEqual(["guides/a.md"]);
  });
});

describe("lookup", () => {
  it("finds the docs citing a file, as repo-relative paths", () => {
    sidecar({ "src/a.ts": ["guides/g.md"] }, { "guides/g.md": info() });
    expect(lookup(join(root, "src/a.ts"), srcs())).toEqual([{ path: ".documentation/guides/g.md", fact: false, instead: false, excerpt: "an excerpt" }]);
  });
  it("returns nothing for an uncited file, a renamed or moved file, a generated file and a note itself", () => {
    sidecar({ "src/a.ts": ["g.md"], "package-lock.json": ["g.md"], "dist/x.js": ["g.md"], "x/INDEX.md": ["g.md"] }, { "g.md": info() });
    for (const f of ["src/uncited.ts", "src/moved/a.ts", "package-lock.json", "dist/x.js", "x/INDEX.md", ".documentation/g.md"]) expect(lookup(join(root, f), srcs())).toEqual([]);
  });
  it("ignores a file outside the repo", () => {
    sidecar({ "src/a.ts": ["g.md"] }, { "g.md": info() });
    expect(lookup(join(tmpdir(), "elsewhere/src/a.ts"), srcs())).toEqual([]);
  });
  it("finds the repo root without spawning git", () => {
    expect(gitRootOf(join(root, "a/b"))).toBe(root);
  });
});

describe("run", () => {
  const facts = { "src/a.ts": ["d.md", "kb/facts/f.md", "kb/facts/g.md", "kb/facts/h.md"] };
  const docs = { "d.md": info({ excerpt: "doc line" }), "kb/facts/f.md": info({ fact: true, excerpt: "fact line" }), "kb/facts/g.md": info({ fact: true, instead: true, excerpt: "gotcha line" }), "kb/facts/h.md": info({ fact: true }) };

  it("shows at most 3 lines inside a pre-edit vault-context tag, gotcha first", async () => {
    sidecar(facts, docs);
    const out = await run(input("src/a.ts"), env());
    const lines = out.split("\n");
    expect(lines[0]).toBe('<vault-context source="pre-edit">');
    expect(lines.at(-1)).toBe("</vault-context>");
    const items = lines.filter((l) => l.startsWith("- "));
    expect(items).toHaveLength(3);
    expect(items[0]).toContain("kb/facts/g.md: gotcha line");
    expect(items.join("\n")).not.toContain("d.md");
  });

  it("works for Edit, Write and MultiEdit; other tools and missing paths add nothing", async () => {
    sidecar(facts, docs);
    for (const [i, tool] of ["Edit", "Write", "MultiEdit"].entries()) expect(await run(input("src/a.ts", { tool_name: tool, session_id: `t${i}` }), env())).not.toBe("");
    expect(await run(input("src/a.ts", { tool_name: "Read", session_id: "r" }), env())).toBe("");
    expect(await run({ ...input("src/a.ts"), tool_input: {} }, env())).toBe("");
  });

  it("shows once per file per session, and keeps only the current session in the state file", async () => {
    sidecar(facts, docs);
    expect(await run(input("src/a.ts"), env())).not.toBe("");
    expect(await run(input("src/a.ts"), env())).toBe("");
    expect(await run(input("src/a.ts", { session_id: "s2" }), env())).not.toBe("");
    const state = JSON.parse(readFileSync(join(root, ".claude/.semantic-memory/edit-shown.json"), "utf8"));
    expect(Object.keys(state)).toEqual(["s2"]);
  });

  it("is silent when switched off and in outage-silence", async () => {
    sidecar(facts, docs);
    expect(await run(input("src/a.ts"), env({ SEMANTIC_MEMORY_EDIT_HOOK: "0" }))).toBe("");
    expect(await run(input("src/a.ts", { session_id: "default-off" }), { CLAUDE_PROJECT_DIR: root } as NodeJS.ProcessEnv)).toBe(""); // opt-in
    put(".claude/.semantic-memory/mode", "outage-silence");
    expect(await run(input("src/a.ts"), env())).toBe("");
    put(".claude/.semantic-memory/mode", "research");
    expect(await run(input("src/a.ts"), env())).not.toBe("");
  });

  it("redacts a secret in an excerpt before it is shown", async () => {
    sidecar({ "src/a.ts": ["d.md"] }, { "d.md": info({ excerpt: "set API_KEY=sk-live-abcdef1234567890abcdef in .env" }) });
    const out = await run(input("src/a.ts"), env());
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("abcdef1234567890");
  });

  it("fails quietly: no index, a corrupt sidecar, no git repo, a read-only folder", async () => {
    expect(await run(input("src/a.ts"), env())).toBe(""); // no .documentation at all
    put(SIDE, "{not json");
    expect(await run(input("src/a.ts"), env())).toBe("");
    sidecar(facts, docs);
    rmSync(join(root, ".git"), { recursive: true });
    expect(await run(input("src/a.ts"), env())).toBe("");
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, ".claude"), { recursive: true });
    chmodSync(join(root, ".claude"), 0o555);
    if (process.getuid?.() !== 0) expect(await run(input("src/a.ts", { session_id: "ro" }), env())).not.toBe(""); // shown; the state write fails silently
    chmodSync(join(root, ".claude"), 0o755);
    expect(existsSync(root)).toBe(true);
  });
});
