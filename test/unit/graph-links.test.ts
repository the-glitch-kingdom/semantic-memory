import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { minimatch } from "minimatch";
import { Indexer } from "../../src/core/indexer.js";
import { GraphBuilder, loadExcludeHubs, DEFAULT_EXCLUDE_HUBS } from "../../src/core/graph.js";
import { DEFAULT_PATH_CLASS_CONFIG, filterPathClass, isExcludedPath, loadPathClassConfig } from "../../src/core/path-class.js";
import type { IndexedDocument } from "../../src/core/types.js";

const doc = (path: string, extra: Partial<IndexedDocument> = {}): IndexedDocument => ({
  path, title: path, content: "", frontmatter: {}, wikilinks: [], tags: [], headers: [], chunks: [], mtime: "", ...extra,
});

describe("markdown link extraction", () => {
  let dir: string;
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  it("resolves relative links, drops anchors, queries, externals, images, code blocks", async () => {
    dir = await mkdtemp(join(tmpdir(), "mdl-"));
    await mkdir(join(dir, "a/b"), { recursive: true });
    await writeFile(
      join(dir, "a/b/src.md"),
      [
        "[sibling](sib.md) [up](../up.md#sec) [q](q.md?x=1) [sp](my%20doc.md) [abs](/root.md)",
        "[web](https://x.org/a.md) [mail](mailto:a@b.c) [anchor](#top) [txt](notes.txt) [out](../../../x.md)",
        "![img](pic.md) [ref]: ref-target.md",
        "",
        "[def]: ../def.md",
        "",
        "```",
        "[code](in-code.md)",
        "```",
      ].join("\n")
    );
    const d = await new Indexer(dir).indexFile(join(dir, "a/b/src.md"), "a/b/src.md");
    expect(d.mdLinks!.sort()).toEqual(["a/b/sib.md", "a/def.md", "a/b/my doc.md", "a/b/q.md", "a/up.md"].sort());
  });
});

describe("typed edges", () => {
  const docs = [
    doc("a.md", { mdLinks: ["b.md"], tags: ["shared"] }),
    doc("b.md", { tags: ["shared"] }),
    doc("c.md", { wikilinks: ["a"], tags: ["shared"] }),
    doc("INDEX.md", { mdLinks: ["a.md", "b.md", "c.md"] }),
    doc("sub/REGISTRY.md", { mdLinks: ["a.md"] }),
  ];
  const g = new GraphBuilder();
  g.buildFromDocuments(docs);

  it("link edges are directed: backlinks differ from forwardlinks", () => {
    expect(g.forwardlinks("a.md").map((n) => n.path)).toEqual(["b.md"]);
    expect(g.backlinks("a.md").map((n) => n.path)).toEqual(["c.md"]);
    expect(g.forwardlinks("b.md")).toEqual([]);
  });

  it("tag neighbours only appear when asked for; hubs are not nodes", () => {
    expect(g.forwardlinks("b.md", ["tag"]).map((n) => n.path).sort()).toEqual(["a.md", "c.md"]);
    expect(g.backlinks("a.md").map((n) => n.path)).not.toContain("INDEX.md");
    expect(g.statistics().totalNodes).toBe(3);
  });

  it("findPath follows link edges, not tag edges, unless asked", () => {
    expect(g.findPath("c.md", "b.md")).toEqual(["c.md", "a.md", "b.md"]);
    expect(g.findPath("b.md", "c.md", undefined, "out")).toBeNull();
    expect(g.findPath("b.md", "c.md", ["tag"])).toEqual(["b.md", "c.md"]);
  });

  it("findPath direction: any walks against a link, in only walks against, out only forwards", () => {
    expect(g.findPath("b.md", "c.md")).toEqual(["b.md", "a.md", "c.md"]);
    expect(g.findPath("b.md", "c.md", undefined, "in")).toEqual(["b.md", "a.md", "c.md"]);
    expect(g.findPath("c.md", "b.md", undefined, "in")).toBeNull();
  });

  it("a live doc wins a wikilink over an archived copy of the same name", () => {
    const gg = new GraphBuilder({ isArchived: (p) => p.startsWith("archive/") });
    gg.buildFromDocuments([doc("x.md", { wikilinks: ["t"] }), doc("archive/t.md"), doc("live/t.md")]);
    expect(gg.forwardlinks("x.md").map((n) => n.path)).toEqual(["live/t.md"]);
  });
});

describe("archive globs", () => {
  it("**/archive/** matches top-level, nested and dot-dir archives with dot:true", () => {
    for (const p of ["archive/a.md", "security/archive/a.md", ".documentation/archive/a.md", ".documentation/x/archive/deep/a.md"]) {
      expect(minimatch(p, "**/archive/**", { dot: true }), p).toBe(true);
      expect(isExcludedPath(p, DEFAULT_PATH_CLASS_CONFIG), p).toBe(true);
    }
    expect(minimatch(".documentation/archive/a.md", "**/archive/**")).toBe(false); // why dot:true is needed
    expect(isExcludedPath("architecture/archived.md", DEFAULT_PATH_CLASS_CONFIG)).toBe(false);
  });

  it("exclude drops matches; opting out keeps them but drops an archived copy of a live chunk", () => {
    const rs = [
      { path: "live.md", matchedChunk: "same" },
      { path: "archive/old.md", matchedChunk: "same" },
      { path: "archive/only.md", matchedChunk: "unique" },
    ];
    expect(filterPathClass(rs, DEFAULT_PATH_CLASS_CONFIG).map((r) => r.path)).toEqual(["live.md"]);
    expect(filterPathClass(rs, { ...DEFAULT_PATH_CLASS_CONFIG, exclude: [] }).map((r) => r.path)).toEqual(["live.md", "archive/only.md"]);
    expect(filterPathClass(rs, { ...DEFAULT_PATH_CLASS_CONFIG, enabled: false })).toHaveLength(3);
  });

  it("loads exclude from vault.schema.yml, [] opts out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pcx-"));
    try {
      await writeFile(join(dir, "vault.schema.yml"), "path_class:\n  exclude: []\n");
      expect(loadPathClassConfig(dir).exclude).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe("loadExcludeHubs", () => {
  it("falls back to the default on a missing file, malformed yaml or a wrong type", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hubs-"));
    try {
      expect(loadExcludeHubs(dir)).toEqual(DEFAULT_EXCLUDE_HUBS);
      await writeFile(join(dir, "vault.schema.yml"), "graph: [oops\n  : :");
      expect(loadExcludeHubs(dir)).toEqual(DEFAULT_EXCLUDE_HUBS);
      await writeFile(join(dir, "vault.schema.yml"), "graph:\n  exclude_hubs: 3\n");
      expect(loadExcludeHubs(dir)).toEqual(DEFAULT_EXCLUDE_HUBS);
      await writeFile(join(dir, "vault.schema.yml"), "graph:\n  exclude_hubs: ['**/HOME.md']\n");
      expect(loadExcludeHubs(dir)).toEqual(["**/HOME.md"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("same-name wikilinks (#119)", () => {
  const build = (docs: IndexedDocument[]) => {
    const g = new GraphBuilder({ excludeHubs: [] });
    g.buildFromDocuments(docs);
    return (p: string) => g.forwardlinks(p).map((n) => n.path);
  };
  const tree = [doc("a/INDEX.md"), doc("b/INDEX.md"), doc("c/INDEX.md"), doc("a/note.md", { wikilinks: ["INDEX"] }), doc("b/note.md", { wikilinks: ["INDEX"] })];

  it("resolves [[INDEX]] to the INDEX.md closest to the source, not the last indexed", () => {
    const fwd = build(tree);
    expect(fwd("a/note.md")).toEqual(["a/INDEX.md"]);
    expect(fwd("b/note.md")).toEqual(["b/INDEX.md"]);
  });

  it("makes no edge when two candidates are equally close, or the closest is the note itself", () => {
    const fwd = build([doc("x/INDEX.md", { wikilinks: ["INDEX"] }), doc("y/INDEX.md"), doc("z/INDEX.md"), doc("top.md", { wikilinks: ["INDEX"] })]);
    expect(fwd("x/INDEX.md")).toEqual([]);
    expect(fwd("top.md")).toEqual([]);
  });

  it("a path-qualified wikilink still reaches the named folder, and a unique name resolves from anywhere", () => {
    const fwd = build([doc("a/INDEX.md", { wikilinks: ["b/INDEX", "only"] }), doc("b/INDEX.md"), doc("deep/dir/only.md")]);
    expect(fwd("a/INDEX.md").sort()).toEqual(["b/INDEX.md", "deep/dir/only.md"]);
  });
});
