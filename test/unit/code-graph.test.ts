import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entityCard, knownToCode, splitUndocumented, groundDocs, loadExport, loadCodeData, fallbackCode, gitLastChanged } from "../../src/core/code-graph.js";

const FIXTURE = join(import.meta.dirname, "..", "fixtures", "code-graph-vault");
const mdIn = (dir: string) => new Set((readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".md")).map((f) => f.split("\\").join("/")));

let tmp: string;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "code-graph-"));
  warn = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { warn.mockRestore(); rmSync(tmp, { recursive: true, force: true }); });

const put = (rel: string, body: string) => { mkdirSync(join(tmp, rel, ".."), { recursive: true }); writeFileSync(join(tmp, rel), body); };
const exportOf = (g: unknown) => put(".hewtd/graph.json", typeof g === "string" ? g : JSON.stringify(g));
const doc = (over: object = {}) => ({ body_changed: "2026-01-10", verdict: "unreviewed", last_verified: null, refs: [], owner_of: [], points_to: [], duplicates: [], ...over });
const load = (docs: string[] = ["a.md"]) => loadExport(tmp, join(tmp, ".documentation"), new Set(docs));
let n = 0; // each case warns with its own text, so the once-per-message set never hides one
const uniq = () => `${tmp}-${n++}`;

describe("loadExport", () => {
  it("reads the fixture export and maps docs-relative keys to vault paths", () => {
    const vault = join(FIXTURE, ".documentation");
    const d = loadExport(FIXTURE, vault, mdIn(vault))!;
    expect(d.docs.size).toBe(Object.keys(JSON.parse(readFileSync(join(FIXTURE, ".hewtd", "graph.json"), "utf-8")).docs).length);
    const a = d.docs.get("operational/backup-pruning-b.md")!;
    expect(a).toMatchObject({ source: "export", refs: [{ kind: "file", target: "backend/jobs/prune_backups.py", resolved: true }, { kind: "symbol", file: "backend/jobs/prune_backups.py" }] });
    expect(a.refs[0].changed).toBeGreaterThan(a.bodyChanged!);
    expect(d.symbols.get("check_rls_coverage")).toMatchObject({ file: "backend/scripts/check_rls_coverage.py", citedBy: ["operational/row-security-audit.md"] });
    expect(warn).not.toHaveBeenCalled();
  });

  it("a missing file is no export and says nothing", () => {
    expect(load()).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("bad JSON, an unknown version or a non-object warn once and are ignored", () => {
    exportOf("{not json");
    expect(load()).toBeNull();
    expect(load()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    exportOf({ version: 2, docs: {}, symbols: {} });
    expect(load()).toBeNull();
    exportOf("[]");
    expect(load()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("skips unknown fields and malformed entries, keeps null resolved as null, drops non-code ref kinds", () => {
    put(".documentation/a.md", "x");
    exportOf({
      version: 1, future: true, symbols: { s: "bad", ok: { file: "./x.py", cited_by: ["a.md", 7, "gone.md"], extra: 1, file_kind: "definition" }, __proto__x: null },
      docs: {
        "a.md": doc({
          verdict: "bogus", body_changed: "yesterday", last_verified: "2026-02-03", surprise: 1,
          refs: [
            null, "str", { kind: "file" }, { kind: "env", target: "FOO", resolved: false }, { kind: "column", target: "t.c", resolved: false },
            { kind: "file", target: "./src/a.py", resolved: "yes", code_changed: "2026-03-01" },
            { kind: "file", target: "src/gone.py", resolved: false, code_changed: "nope" },
            { kind: "file", target: "src/unk.py", resolved: null },
            { kind: "symbol", target: "go", file: "src/a.py", repo: "sibling", resolved: true },
          ],
        }),
        "junk.md": 5,
        "__proto__": doc(),
      },
    });
    const d = load(["a.md", "junk.md"])!;
    const a = d.docs.get("a.md")!;
    expect(a.verdict).toBeUndefined();
    expect(a.bodyChanged).toBeUndefined();
    expect(a.lastVerified).toBe(Date.parse("2026-02-03"));
    expect(a.refs.map((r) => [r.kind, r.target, r.resolved])).toEqual([["file", "src/a.py", null], ["file", "src/gone.py", false], ["file", "src/unk.py", null], ["symbol", "go", true]]);
    expect(a.refs[0].changed).toBe(Date.parse("2026-03-01"));
    expect(a.refs[1].changed).toBeUndefined();
    expect(a.refs[3]).toMatchObject({ file: "src/a.py", repo: "sibling" });
    expect(d.docs.has("junk.md")).toBe(false);
    expect(d.symbols.has("s")).toBe(false);
    expect(d.symbols.get("ok")).toEqual({ file: "x.py", fileKind: "definition", citedBy: ["a.md"] });
  });

  it("maps keys through the export's docs_root, then the config's docs_root or docs_path, then .documentation", () => {
    exportOf({ version: 1, docs_root: "wiki", docs: { "a.md": doc() }, symbols: {} });
    expect(loadExport(tmp, join(tmp, "wiki"), new Set(["a.md"]))!.docs.has("a.md")).toBe(true);

    exportOf({ version: 1, docs: { "a.md": doc() }, symbols: {} });
    expect(loadExport(tmp, join(tmp, "docs"), new Set(["a.md"]))).toMatchObject({ docs: new Map() }); // default root .documentation is outside docs/: nothing matches
    for (const key of ["docs_path", "docs_root"]) {
      put(".claude/hit-em-with-the-docs.json", JSON.stringify({ [key]: "docs" }));
      expect(loadExport(tmp, join(tmp, "docs"), new Set(["a.md"]))!.docs.has("a.md"), key).toBe(true);
    }
    // a vault below the docs root: keys are re-based on it
    exportOf({ version: 1, docs: { "ops/a.md": doc(), "other/b.md": doc() }, symbols: {} });
    put(".claude/hit-em-with-the-docs.json", "{}");
    expect([...loadExport(tmp, join(tmp, ".documentation", "ops"), new Set(["a.md"]))!.docs.keys()]).toEqual(["a.md"]);
  });

  it("ignores the docs table, with one warning, when fewer than half the keys match", () => {
    const keys = ["a.md", "b.md", "c.md", "d.md"];
    exportOf({ version: 1, docs: Object.fromEntries(keys.map((k) => [k, doc()])), symbols: { s: { file: "f.py", cited_by: ["a.md"] } } });
    const d = load(["a.md"])!; // 1 of 4
    expect(d.docs.size).toBe(0);
    expect(d.symbols.get("s")!.citedBy).toEqual(["a.md"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(load(["a.md", "b.md"])!.docs.size).toBe(2); // exactly half is kept
  });
});

function repo() {
  const root = uniq();
  mkdirSync(root, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { stdio: "pipe" });
  const commit = (date: string, rels: Record<string, string>) => {
    for (const [r, b] of Object.entries(rels)) { mkdirSync(join(root, r, ".."), { recursive: true }); writeFileSync(join(root, r), b); }
    git("add", "-A");
    execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "c"], { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  };
  git("init", "-q");
  return { root, commit };
}

describe("fallbackCode (no export)", () => {
  it("matches files, unique basenames and symbols; drops prose; flags only conservative dead refs", async () => {
    const { root, commit } = repo();
    commit("2026-01-01T00:00:00Z", { "backend/jobs/prune.py": "1", "scripts/ci/guards.sh": "1", "scripts/a/run.sh": "1", "scripts/b/run.sh": "1", ".documentation/ops/x.md": "x" });
    commit("2026-02-01T00:00:00Z", { "backend/jobs/prune.py": "2" });
    const refs = [
      "backend/jobs/prune.py", "guards.sh", "run.sh", "backend/jobs/gone.py", "read/write", "ops/gone.sh", "prune_job", "retryCount",
      "DATABASE_URL", "true", "crud.update", "../backend/jobs/prune.py", "../scripts/missing.sh", "../../outside/x.py", "backend/jobs", "./scripts/ci/guards.sh",
    ];
    const d = await fallbackCode(root, join(root, ".documentation"), [{ path: "ops/x.md", codeRefs: refs }, { path: "ops/none.md" }]);
    const got = d.docs.get("ops/x.md")!;
    expect(got.source).toBe("code-spans");
    expect(got.refs.map((r) => [r.kind, r.target, r.file, r.resolved])).toEqual([
      ["file", "backend/jobs/prune.py", "backend/jobs/prune.py", true],
      ["file", "guards.sh", "scripts/ci/guards.sh", true], // unique basename; "run.sh" has two and drops
      ["file", "backend/jobs/gone.py", undefined, false], // top folder backend/ exists
      ["symbol", "prune_job", undefined, null],
      ["symbol", "retryCount", undefined, null],
      ["file", "backend/jobs/prune.py", "backend/jobs/prune.py", true], // ../ from the vault
      ["file", "scripts/missing.sh", undefined, false],
      ["file", "backend/jobs", "backend/jobs", true],
      ["file", "scripts/ci/guards.sh", "scripts/ci/guards.sh", true],
    ]);
    expect(got.refs[0].changed).toBe(Date.parse("2026-02-01T00:00:00Z"));
    expect(got.refs[1].changed).toBe(Date.parse("2026-01-01T00:00:00Z"));
    expect(got.refs[2].changed).toBeUndefined();
    expect(d.docs.has("ops/none.md")).toBe(false);
    expect(d.symbols.get("prune_job")).toEqual({ citedBy: ["ops/x.md"] });
  });

  it("is not fooled by line suffixes, folders with a slash, globs, placeholders or gitignored runtime paths", async () => {
    const { root, commit } = repo();
    commit("2026-01-01T00:00:00Z", { "src/core/vector.ts": "1", ".claude/settings.json": "{}", ".gitignore": ".claude/.semantic-memory/\n.planning/\n", ".documentation/a.md": "x" });
    const refs = ["src/core/vector.ts:73", "src/core/vector.ts:10-20", "src/core/vector.ts#L5", "src/core/vector.ts:CACHE_TTL_MS", "src/", "src/core/", "src/mcp/tools/*.ts",
      ".claude/skills/<name>/SKILL.md", ".claude/.semantic-memory/mode", ".claude/.semantic-memory", ".planning/", ".claude/gone.json"];
    const d = await fallbackCode(root, join(root, ".documentation"), [{ path: "a.md", codeRefs: refs }]);
    expect(d.docs.get("a.md")!.refs.map((r) => [r.target, r.resolved])).toEqual([
      ["src/core/vector.ts", true], ["src/core/vector.ts", true], ["src/core/vector.ts", true], ["src/core/vector.ts", true], ["src", true], ["src/core", true],
      [".claude/gone.json", false], // only a missing path git does not ignore is dead
    ]);
  });

  it("gitLastChanged dates recent files in one log and leaves files older than the window undated", async () => {
    const { root, commit } = repo();
    const day = 86_400_000;
    const iso = (ago: number) => new Date(Date.now() - ago * day).toISOString();
    commit(iso(900), { "ancient.txt": "x" });
    commit(iso(800), { "old.txt": "x" });
    commit(iso(30), { "new.txt": "x", "old.txt": "y" }); // old.txt changed again inside the window
    const m = await gitLastChanged(root, ["old.txt", "new.txt", "ancient.txt", "missing.txt"]);
    expect([...m.keys()].sort()).toEqual(["new.txt", "old.txt"]);
    expect(Math.abs(m.get("new.txt")! - (Date.now() - 30 * day))).toBeLessThan(2 * day);
  });

  it("gitLastChanged reads a log larger than one pipe chunk and stops once every file is dated", async () => {
    const { root, commit } = repo();
    const bulk: Record<string, string> = {};
    for (let i = 0; i < 3000; i++) bulk[`dir/a-very-long-file-name-to-fill-the-pipe-${i}.txt`] = "x"; // ~170 KB of log, several chunks
    commit(new Date(Date.now() - 20 * 86_400_000).toISOString(), bulk);
    commit(new Date(Date.now() - 10 * 86_400_000).toISOString(), { "last.txt": "x" });
    const want = ["last.txt", "dir/a-very-long-file-name-to-fill-the-pipe-0.txt", "dir/a-very-long-file-name-to-fill-the-pipe-2999.txt"];
    const m = await gitLastChanged(root, want);
    expect([...m.keys()].sort()).toEqual([...want].sort());
  });

  it("outside a repo there is nothing", async () => {
    mkdirSync(join(tmp, "v"), { recursive: true });
    const d = await fallbackCode(tmp, join(tmp, "v"), [{ path: "a.md", codeRefs: ["x/y.py", "do_thing"] }]);
    expect([...d.docs.get("a.md")!.refs.map((r) => r.target)]).toEqual(["do_thing"]);
  });
});

describe("loadCodeData", () => {
  it("is null outside a git repo (the graph stays doc-only)", async () => {
    expect(await loadCodeData(join(tmp), [{ path: "a.md", codeRefs: ["x_y"] }])).toBeNull();
  });

  it("uses the export for the docs it covers and the fallback for the rest", async () => {
    const { root, commit } = repo();
    commit("2026-01-01T00:00:00Z", { "src/a.py": "1", ".documentation/a.md": "x", ".documentation/b.md": "x" });
    mkdirSync(join(root, ".hewtd"), { recursive: true });
    writeFileSync(join(root, ".hewtd", "graph.json"), JSON.stringify({ version: 1, source_commit: null, docs: { "a.md": doc({ refs: [{ kind: "file", target: "src/a.py", resolved: true }] }) }, symbols: {} }));
    const d = (await loadCodeData(join(root, ".documentation"), [{ path: "a.md", codeRefs: ["nope_sym"] }, { path: "b.md", codeRefs: ["src/a.py", "nope_sym"] }]))!;
    expect(d.docs.get("a.md")!.source).toBe("export+live"); // source_commit null: every ref is checked live;
    expect(d.docs.get("b.md")!.source).toBe("code-spans");
    expect(d.symbols.get("nope_sym")!.citedBy).toEqual(["b.md"]); // a.md is covered by the export, whose refs win
  });
});

describe("groundDocs", () => {
  const D = (s: string) => Date.parse(s);
  const code = (over: object = {}) => ({
    docs: new Map([["a.md", { source: "export" as const, bodyChanged: D("2026-01-10"), refs: [
      { kind: "file" as const, target: "x.py", file: "x.py", resolved: true, changed: D("2026-02-01") },
      { kind: "file" as const, target: "old.py", resolved: false },
      { kind: "symbol" as const, target: "foo_bar", resolved: false },
    ], ...over }]]),
    symbols: new Map(),
  });
  it("reports files changed after the body date and dead file refs (not symbols), and clears when nothing is left", () => {
    const d: any = { path: "a.md" };
    expect(groundDocs([d], code())).toBe(true);
    expect(d.grounding).toEqual({ source: "export", code_drift: ["x.py"], dead_refs: ["old.py"] });
    expect(groundDocs([d], code())).toBe(false);
    expect(groundDocs([d], null)).toBe(true);
    expect(d.grounding).toBeUndefined();
  });
  it("a verification after the code change clears drift (export or frontmatter); no date means no drift claim", () => {
    const a: any = { path: "a.md" };
    groundDocs([a], code({ lastVerified: D("2026-03-01") }));
    expect(a.grounding.code_drift).toEqual([]);
    const b: any = { path: "a.md", frontmatter: { last_verified: "2026-03-01" } };
    groundDocs([b], code());
    expect(b.grounding.code_drift).toEqual([]);
    const c: any = { path: "a.md" };
    groundDocs([c], code({ bodyChanged: undefined }));
    expect(c.grounding.code_drift).toEqual([]);
    const e: any = { path: "a.md", gitDate: "2026-01-20T00:00:00Z" }; // fallback body date
    groundDocs([e], code({ bodyChanged: undefined }));
    expect(e.grounding.code_drift).toEqual(["x.py"]);
  });
  it("filters noisy inputs: a doc never counts itself, a bare name next to its full path counts once (#71)", () => {
    const refs = [
      { kind: "file", target: ".documentation/ops/a.md", resolved: false },
      { kind: "file", target: "x.py", resolved: false },
      { kind: "file", target: "src/x.py", resolved: false },
      { kind: "file", target: "src/y.py", file: "src/y.py", resolved: true, changed: Date.parse("2026-02-01") },
      { kind: "file", target: "y.py", file: "src/y.py", resolved: true, changed: Date.parse("2026-02-01") },
    ];
    const d: any = { path: "ops/a.md" };
    groundDocs([d], { docs: new Map([["ops/a.md", { source: "export", bodyChanged: Date.parse("2026-01-01"), refs }]]), symbols: new Map() } as any);
    expect(d.grounding.dead_refs).toEqual(["src/x.py"]);
    expect(d.grounding.code_drift).toEqual(["src/y.py"]);
  });
  it("drops export file refs that are not path-shaped (import.meta.env, calls, assignments, spaces)", () => {
    exportOf({ version: 1, docs: { "a.md": doc({ refs: ["import.meta.env", "foo(bar)", "A=b", "two words", "Makefile", "src/ok.ts", "x.json"].map((target) => ({ kind: "file", target, resolved: false })) }) }, symbols: {} });
    expect(load()!.docs.get("a.md")!.refs.map((r) => r.target)).toEqual(["src/ok.ts", "x.json"]);
  });
  it("keeps hewtd's verdict (unreviewed is nothing)", () => {
    const d: any = { path: "a.md" };
    groundDocs([d], code({ verdict: "unreviewed", refs: [] }));
    expect(d.grounding).toBeUndefined();
    groundDocs([d], code({ verdict: "stale", refs: [] }));
    expect(d.grounding).toMatchObject({ verdict: "stale" });
  });
});

describe("entityCard and splitUndocumented", () => {
  const ref = (file: string) => ({ kind: "file" as const, target: file, file, resolved: true });
  const code: any = {
    files: ["jobs/a.py", "scripts/b.sh", "jobs/dup.py", "scripts/dup.py"],
    symbols: new Map([
      ["do_a", { file: "jobs/a.py", fileKind: "definition", citedBy: ["d1.md", "d2.md", "gone.md"] }],
      ["do_b", { file: "scripts/b.sh", fileKind: "reference", citedBy: [] }],
    ]),
    docs: new Map([["d1.md", { source: "export", refs: [ref("scripts/b.sh")] }]]),
  };
  const docs = new Map<string, any>([
    ["d1.md", { title: "One", grounding: { source: "export", code_drift: [], dead_refs: ["jobs/gone.py"] } }],
    ["d3.md", { title: "Three", grounding: { source: "export", code_drift: ["jobs/a.py"], dead_refs: [] } }],
    ["d2.md", { title: "Two" }],
  ]);
  it("says 'defined in' only for a definition, lists fresh citers first, and drops docs outside the vault", () => {
    expect(entityCard("where is do_a", code, docs, () => 0)).toEqual({
      entity: "do_a", kind: "symbol", path: "jobs/a.py", location: "defined in",
      cited_by: [{ path: "d2.md", title: "Two", stale: false }, { path: "d1.md", title: "One", stale: true }],
    });
    expect(entityCard("do_b", code, docs, () => 0)?.location).toBe("found in");
  });
  it("drift alone does not make a citing doc stale; dead refs and a stale verdict do (#71)", () => {
    const withDrift = new Map(docs).set("d2.md", docs.get("d3.md"));
    expect(entityCard("do_a", code, withDrift, () => 0)?.cited_by.find((c) => c.path === "d2.md")?.stale).toBe(false);
    const verdict = new Map(docs).set("d2.md", { title: "Two", grounding: { source: "export", code_drift: [], dead_refs: [], verdict: "stale" } });
    expect(entityCard("do_a", code, verdict, () => 0)?.cited_by.find((c) => c.path === "d2.md")?.stale).toBe(true);
  });
  it("a PascalCase name the code has (a file, with or without extension) gets a card; prose and unknown names do not (#71)", () => {
    const c: any = { ...code, files: [...code.files, "src/TaskResponse.ts"] };
    expect(entityCard("what is TaskResponse", c, docs, () => 0)).toMatchObject({ entity: "TaskResponse", kind: "file", path: "src/TaskResponse.ts" });
    expect(entityCard("when does SessionEnd fire", c, docs, () => 0)).toBeUndefined();
    expect(knownToCode(null)("TaskResponse")).toBe(false);
  });
  it("finds a unique file by name and its citers, never an ambiguous one", () => {
    expect(entityCard("scripts/b.sh", code, docs, () => 0)).toMatchObject({ kind: "file", path: "scripts/b.sh", cited_by: [{ path: "d1.md" }] });
    expect(entityCard("dup.py", code, docs, () => 0)).toBeUndefined();
    expect(entityCard("do_a", null, docs, () => 0)).toBeUndefined();
  });
  it("orders citers of equal freshness by search score", () => {
    const two = new Map(docs).set("d1.md", { title: "One" });
    expect(entityCard("do_a", code, two, (p) => (p === "d1.md" ? 2 : 1))?.cited_by.map((c) => c.path)).toEqual(["d1.md", "d2.md"]);
  });
  it("splits missing terms into those that exist in code (undocumented, with the file) and the rest", () => {
    expect(splitUndocumented(["b", "nowhere_fn"], code)).toEqual({ missing: ["nowhere_fn"], undocumented: [{ entity: "b", path: "scripts/b.sh" }] });
    const spelled: any = { files: ["src/auto-fill.ts", "lock/AutoFill.lock"], symbols: new Map(), docs: new Map() };
    expect(splitUndocumented(["autofill", "auto_fill"], spelled).undocumented.map((u) => u.entity)).toEqual(["autofill", "auto_fill"]);
    expect(splitUndocumented(["x_y"], null)).toEqual({ missing: ["x_y"], undocumented: [] });
  });
});

describe("loadCodeData: a stale export is patched per ref (#95)", () => {
  const git = (...a: string[]) => execFileSync("git", ["-C", tmp, "-c", "user.email=t@e.invalid", "-c", "user.name=t", ...a], { stdio: "pipe" }).toString().trim();
  const commit = (m: string) => { git("add", "-A", "--", ".", ":!.hewtd"); git("commit", "-q", "--allow-empty", "-m", m); };
  const setup = (sourceCommit: (head: string) => string | null) => {
    git("init", "-q");
    put("a.py", "1\n"); put("b.py", "1\n"); put("c.py", "1\n"); put(".documentation/d.md", "# d\n");
    commit("one");
    const refs = ["a.py", "b.py", "c.py", "../outside.py"].map((t) => ({ kind: "file", target: t, resolved: true, code_changed: "2026-01-01" }));
    exportOf({ version: 1, source_commit: sourceCommit(git("rev-parse", "HEAD")), docs: { "d.md": doc({ refs }) }, symbols: {} });
  };
  const load2 = async () => (await loadCodeData(join(tmp, ".documentation"), [{ path: "d.md" }]))!;
  const byT = (c: Awaited<ReturnType<typeof load2>>) => Object.fromEntries(c.docs.get("d.md")!.refs.map((r) => [r.target, r]));

  it("an export at HEAD is untouched", async () => {
    setup((h) => h);
    const c = await load2();
    expect(c.docs.get("d.md")!.source).toBe("export");
    expect(c.export).toEqual({ commit: expect.any(String), behind: 0, changed: 0 });
  });

  it("re-checks only changed files; a rename is a delete plus an add; a .. ref is never checked", async () => {
    setup((h) => h);
    rmSync(join(tmp, "a.py"));
    put("a2.py", "1\n"); // a renamed a.py
    put("b.py", "2\n");
    commit("two");
    const c = await load2();
    const r = byT(c);
    expect(c.docs.get("d.md")).toMatchObject({ source: "export+live", patched: ["a.py", "b.py"] });
    expect(r["a.py"].resolved).toBe(false);
    expect(r["b.py"]).toMatchObject({ resolved: true });
    expect(r["b.py"].changed).toBeGreaterThan(Date.parse("2026-01-01"));
    expect(r["c.py"]).toMatchObject({ resolved: true, changed: Date.parse("2026-01-01") }); // unchanged: the export's data
    expect(r["../outside.py"].resolved).toBe(true); // not in the diff, and never looked up outside the repo
    expect(c.export).toMatchObject({ behind: 1, changed: 3 });
  });

  it("an unknown commit checks every file ref live, skips ones that escape the repo, and reports behind as unknown", async () => {
    setup(() => "0".repeat(40));
    rmSync(join(tmp, "c.py"));
    const c = await load2();
    const r = byT(c);
    expect(r["c.py"].resolved).toBe(false);
    expect(r["a.py"].resolved).toBe(true);
    expect(r["../outside.py"].resolved).toBe(true);
    expect(c.export).toMatchObject({ behind: null, changed: null });
  });
});

describe("loadCodeData: stale-export edge cases (#95)", () => {
  const git = (...a: string[]) => execFileSync("git", ["-C", tmp, "-c", "user.email=t@e.invalid", "-c", "user.name=t", ...a], { stdio: "pipe" }).toString().trim();
  const commit = (m: string) => { git("add", "-A", "--", ".", ":!.hewtd"); git("commit", "-q", "--allow-empty", "-m", m); };
  const base = (refs: object[], sourceCommit?: (h: string) => string) => {
    git("init", "-q", "-b", "main");
    put("a.py", "1\n"); put("src/x.py", "1\n"); put("other.py", "1\n"); put(".documentation/d.md", "# d\n");
    commit("one");
    exportOf({ version: 1, source_commit: (sourceCommit ?? ((h) => h))(git("rev-parse", "HEAD")), docs: { "d.md": doc({ refs }) }, symbols: {} });
  };
  const f = (target: string, file = target) => ({ kind: "file", target, file, resolved: true, code_changed: "2026-01-01" });
  const load2 = async () => (await loadCodeData(join(tmp, ".documentation"), [{ path: "d.md" }]))!;
  const refs = (c: Awaited<ReturnType<typeof load2>>) => Object.fromEntries(c.docs.get("d.md")!.refs.map((r) => [r.target, r]));

  it("a :line or #L suffix still reaches the changed file; a directory ref and a gitignored ref are not misreported", async () => {
    base([f("src/x.py:10", "src/x.py"), f("src/x.py#L5", "src/x.py"), f("src/"), f("build/out.py")]);
    rmSync(join(tmp, "src/x.py"));
    put(".gitignore", "build/\n");
    commit("two");
    const r = refs(await load2());
    expect(r["src/x.py:10"].resolved).toBe(false);
    expect(r["src/x.py#L5"].resolved).toBe(false);
    expect(r["src/"].resolved).toBe(true); // x.py changed under it, but the ref is the unchanged directory path
    expect(r["build/out.py"].resolved).toBe(true); // not in the diff
  });

  it("a changed file no doc cites leaves the doc on the export; a symlinked ref to a changed target is re-checked", async () => {
    base([f("link.py")]);
    symlinkSync("other.py", join(tmp, "link.py"));
    commit("two"); // link.py is new, other.py untouched
    rmSync(join(tmp, "other.py"));
    commit("three");
    const c = await load2();
    expect(c.docs.get("d.md")!.source).toBe("export+live"); // link.py is in the diff
    expect(refs(c)["link.py"].resolved).toBe(false); // a dangling symlink does not exist
  });

  it("an uncited change keeps source export", async () => {
    base([f("a.py")]);
    put("other.py", "2\n");
    commit("two");
    expect((await load2()).docs.get("d.md")!.source).toBe("export");
  });

  it("behind_head counts both sides of a merge; a detached HEAD works; a commit ahead of HEAD (after a reset) is 0 behind", async () => {
    base([f("a.py")]);
    const start = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", "side"); put("s.py", "1\n"); commit("side");
    git("checkout", "-q", "main"); put("m.py", "1\n"); commit("main");
    git("merge", "-q", "--no-ff", "-m", "merge", "side");
    expect((await load2()).export).toMatchObject({ behind: 3, changed: 2 });
    git("checkout", "-q", "--detach");
    expect((await load2()).export).toMatchObject({ behind: 3 });
    const head = git("rev-parse", "HEAD");
    exportOf({ version: 1, source_commit: head, docs: { "d.md": doc({ refs: [f("a.py")] }) }, symbols: {} });
    git("reset", "-q", "--hard", start);
    expect((await load2()).export).toMatchObject({ behind: 0, changed: 2 });
  });

  it("an export from another repo (its commit is unknown here) falls back to live checks without throwing", async () => {
    base([f("a.py"), f("gone.py")], () => "f".repeat(40));
    const c = await load2();
    expect(c.export).toMatchObject({ behind: null, changed: null });
    expect(refs(c)["gone.py"].resolved).toBe(false);
  });
});
