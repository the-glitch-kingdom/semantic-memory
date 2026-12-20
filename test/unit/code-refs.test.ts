import { describe, it, expect } from "vitest";
import { buildCodeRefs, excerptOf } from "../../src/core/code-refs.js";
import type { CodeData, CodeRef } from "../../src/core/code-graph.js";
import type { IndexedDocument } from "../../src/core/types.js";

const doc = (path: string, content = "# T\n\nSome prose line.", over: Partial<IndexedDocument> = {}) =>
  ({ path, title: path, content, frontmatter: {}, headers: [], ...over }) as IndexedDocument;
const code = (refs: Record<string, CodeRef[]>): CodeData => ({
  docs: new Map(Object.entries(refs).map(([p, r]) => [p, { source: "export" as const, refs: r }])), symbols: new Map(),
});
const file = (target: string, over: Partial<CodeRef> = {}): CodeRef => ({ kind: "file", target, resolved: true, ...over });

describe("buildCodeRefs", () => {
  it("maps each cited file to its citing docs; an uncited file is absent", () => {
    const r = buildCodeRefs([doc("guides/a.md"), doc("guides/b.md")], code({ "guides/a.md": [file("src/x.ts")], "guides/b.md": [file("src/x.ts"), file("src/y.ts")] }));
    expect(r.files["src/x.ts"]).toEqual(["guides/a.md", "guides/b.md"]);
    expect(r.files["src/y.ts"]).toEqual(["guides/b.md"]);
    expect(r.files["src/z.ts"]).toBeUndefined();
  });

  it("keeps export-style refs: `file` empty and `resolved: null` still count (a stricter rule lost 99% of them)", () => {
    const r = buildCodeRefs([doc("a.md")], code({ "a.md": [file("src/x.ts", { resolved: null }), file("src/old.ts", { file: "src/new.ts", resolved: null })] }));
    expect(Object.keys(r.files).sort()).toEqual(["src/new.ts", "src/x.ts"]);
  });

  it("drops dead refs, other-repo refs, folder refs, symbol refs and a doc citing itself", () => {
    const r = buildCodeRefs([doc("a.md")], code({ "a.md": [
      file("src/dead.ts", { resolved: false }), file("src/other.ts", { repo: "other" }), file("src/dir/"),
      { kind: "symbol", target: "doThing", resolved: true }, file("a.md"), file("src/ok.ts"),
    ] }));
    expect(Object.keys(r.files)).toEqual(["src/ok.ts"]);
  });

  it("flags facts (facts/ folder) and `## Instead`, and stores each doc once", () => {
    const fact = doc("kb/facts/trap.md", "# Trap\n\n## Claim\nThe build breaks. More text.\n\n## Instead\nDo this.");
    const r = buildCodeRefs([fact], code({ "kb/facts/trap.md": [file("a.ts"), file("b.ts")] }));
    expect(r.docs["kb/facts/trap.md"]).toMatchObject({ fact: true, instead: true, excerpt: "The build breaks." });
    expect(Object.keys(r.docs)).toHaveLength(1);
  });

  it("is empty without code data, and skips generated docs", () => {
    expect(buildCodeRefs([doc("a.md")], null)).toEqual({ version: 1, docs: {}, files: {} });
    expect(buildCodeRefs([doc("INDEX.md", "x", { generated: true })], code({ "INDEX.md": [file("a.ts")] })).files).toEqual({});
  });
});

describe("excerptOf", () => {
  it("prefers purpose, else the first claim sentence, else the first prose line; short and one line", () => {
    expect(excerptOf(doc("a.md", "x", { purpose: "Why it exists." }))).toBe("Why it exists.");
    expect(excerptOf(doc("a.md", "---\ntitle: t\n---\n# H\n\n- bullet\nFirst prose. Second."))).toBe("First prose.");
    expect(excerptOf(doc("a.md", "# H\n\n" + "word ".repeat(100))).length).toBeLessThanOrEqual(160);
  });
  it("skips the title and heading lines of the indexed plain text", () => {
    const d = doc("a.md", "My title\n\nClaim\nThe build breaks. More.\n\nInstead\nDo this.", { title: "My title", headers: ["My title", "Claim", "Instead"] });
    expect(excerptOf(d)).toBe("The build breaks.");
    expect(buildCodeRefs([d], code({ "a.md": [file("x.ts")] })).docs["a.md"].instead).toBe(true);
  });
  it("keeps identifiers with underscores intact", () => {
    expect(excerptOf(doc("a.md", "x", { purpose: "Use get_tier_limits() here." }))).toBe("Use get_tier_limits() here.");
  });
});
