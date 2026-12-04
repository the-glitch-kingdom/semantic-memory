import { describe, it, expect } from "vitest";
import { Bm25Index, bm25Fields, bm25SelfTop, fuseScores } from "../../src/core/bm25.js";

const r = (path: string, score = 1) => ({ path, title: path, score, snippet: "", matchedChunk: path });

describe("Bm25Index", () => {
  const build = () => {
    const i = new Bm25Index();
    i.addDoc("a.md", ["the harbor dlq receives poison messages", "unrelated text about tides"]);
    i.addDoc("b.md", ["messages are routed by topic"]);
    i.addDoc("c.md", ["nothing relevant here"]);
    return i;
  };

  it("ranks the doc with the rare matching term first, one result per doc, best chunk", () => {
    const res = build().search("poison dlq messages");
    expect(res.map((x) => x.path)).toEqual(["a.md"]); // b.md matches one of three terms: dropped as noise
    expect(res[0].matchedChunk).toContain("poison");
    expect(build().search("messages").map((x) => x.path)).toEqual(["b.md", "a.md"]); // one-term query keeps one-term hits
  });

  it("returns nothing for an empty query or unknown terms", () => {
    const i = build();
    expect(i.search("")).toEqual([]);
    expect(i.search("zzzqq")).toEqual([]);
  });

  it("updates per doc: replace and remove", () => {
    const i = build();
    i.addDoc("c.md", ["poison poison poison"]);
    expect(i.search("poison")[0].path).toBe("c.md");
    i.removeDoc("c.md");
    i.removeDoc("a.md");
    expect(i.search("poison")).toEqual([]);
    expect(i.search("messages").map((x) => x.path)).toEqual(["b.md"]);
  });
});

describe("fuseScores lexical agreement (#91)", () => {
  const r = (path: string, score: number) => ({ path, title: path, score, snippet: "" });
  it("a negative cosine counts as no agreement, not NaN", () => {
    const out = fuseScores([r("a", 0.5), r("b", -0.1)], [r("b", 3)], 0.4);
    expect(out.every((x) => Number.isFinite(x.score))).toBe(true);
  });
  it("a lexical-only winner with weak cosine loses its lexical share; 0 keeps the old order", () => {
    const vec = [r("whole", 0.6), r("part", 0.45)];
    const lex = [r("part", 10), r("whole", 6)];
    expect(fuseScores(vec, lex)[0].path).toBe("part");
    expect(fuseScores(vec, lex, 0.4)[0].path).toBe("whole");
    expect(fuseScores(vec, [], 0.4)).toBe(vec);
  });
});

describe("fuseScores", () => {
  it("is pure vector order when BM25 returns nothing", () => {
    const v = [r("x", 0.8), r("y", 0.6)];
    expect(fuseScores(v, [])).toEqual(v);
  });

  it("needs real lexical evidence to displace a strong vector #1, and keeps one entry per doc", () => {
    const v = [r("x", 0.8), r("y", 0.7)];
    expect(fuseScores(v, [r("x", 10), r("y", 1)]).map((a) => a.path)).toEqual(["x", "y"]);
    expect(fuseScores(v, [r("y", 5)]).map((a) => a.path)).toEqual(["y", "x"]); // a lone lexical hit is the strongest lexical evidence there is
  });

  it("scores 0.7 cosine + 0.3 scaled bm25 and flags lexical hits", () => {
    const [a, b, c] = fuseScores([r("x", 0.5), r("y", 0.6)], [r("x", 8), r("z", 4)]);
    expect([a.path, a.score]).toEqual(["x", expect.closeTo(0.65, 5)]);
    expect(a.lexical).toBe(true);
    expect([b.path, b.score]).toEqual(["y", expect.closeTo(0.42, 5)]);
    expect(b.lexical).toBeUndefined();
    expect([c.path, c.score]).toEqual(["z", expect.closeTo(0.15, 5)]);
    expect(fuseScores([r("x", 0.5)], [r("x", 3)]).length).toBe(1);
  });

  it("takes the chunk from the vector arm, the lexical one only for a doc the vector arm missed", () => {
    const v = { ...r("y", 0.5), matchedChunk: "vec" };
    const l = { ...r("y", 1), matchedChunk: "lex" };
    const out = fuseScores([v], [l, { ...r("z", 1), matchedChunk: "lexz" }]);
    expect(out.find((x) => x.path === "y")!.matchedChunk).toBe("vec");
    expect(out.find((x) => x.path === "z")!.matchedChunk).toBe("lexz");
  });
});

describe("field-aware BM25", () => {
  it("finds a doc by its title, purpose or path words without changing the returned chunk", () => {
    const i = new Bm25Index();
    i.addDoc("ops/dead-letter-queue.md", ["messages that fail go aside"], bm25Fields({ path: "ops/dead-letter-queue.md", title: "Poison handling", purpose: "quarantine" }));
    i.addDoc("other.md", ["unrelated words"]);
    for (const q of ["poison handling", "quarantine", "dead letter queue"]) expect(i.search(q).map((x) => x.path), q).toEqual(["ops/dead-letter-queue.md"]);
    expect(i.search("poison handling")[0].matchedChunk).toBe("messages that fail go aside");
  });
});

describe("bm25SelfTop with non-string titles (#51)", () => {
  it("skips a number or Date title loaded from an old index instead of throwing", () => {
    const i = new Bm25Index();
    i.addDoc("a.md", ["harbor dlq poison messages"]);
    i.addDoc("b.md", ["tides"]);
    const docs = [{ title: 2024 }, { title: new Date("2024-05-01") }, { title: "harbor dlq" }] as unknown as { title?: string }[];
    expect(bm25SelfTop(i, docs)).toBeGreaterThan(0);
  });
});

describe("presence skips unsearchable docs", () => {
  it("has/docFreq ignore them, scoring still sees them, and re-adding or removing keeps the counts honest", () => {
    const i = new Bm25Index();
    i.addDoc("api/INDEX.md", ["graphql hub listing"], "", false);
    i.addDoc("a.md", ["rest endpoints"]);
    expect(i.has("graphql")).toBe(false);
    expect(i.docFreq("graphql")).toBe(0);
    expect(i.has("rest")).toBe(true);
    expect(i.search("graphql").map((r) => r.path)).toEqual(["api/INDEX.md"]);
    i.addDoc("api/INDEX.md", ["graphql again"]);
    expect(i.has("graphql")).toBe(true);
    i.removeDoc("api/INDEX.md");
    expect(i.has("graphql")).toBe(false);
  });
});

describe("spelling variants are present, never scored (#78)", () => {
  it("joins hyphen, underscore and space compounds for presence only, and drops them with the doc", () => {
    const i = new Bm25Index();
    i.addDoc("a.md", ["the auto-fill helper, the mongo db server, a retry_budget and Smart Retry; end. Start over"]);
    for (const t of ["autofill", "retrybudget", "smartretry"]) expect(i.hasJoined(t)).toBe(true);
    expect(i.hasJoined("endstart")).toBe(false);
    expect(["mongodb", "dbserver", "serverand"].some((t) => i.hasJoined(t))).toBe(false); // plain lowercase prose is not a compound
    expect(i.has("autofill")).toBe(false);
    expect(i.search("autofill")).toEqual([]);
    i.addDoc("hub/INDEX.md", ["red-wood"], "", false);
    expect(i.hasJoined("redwood")).toBe(false);
    i.removeDoc("a.md");
    expect(i.hasJoined("autofill")).toBe(false);
  });
});

describe("Bm25Index stats: false (#108)", () => {
  const base = () => {
    const i = new Bm25Index();
    i.addDoc("a.md", ["the harbor dlq receives poison messages"]);
    i.addDoc("b.md", ["messages are routed by topic"]);
    return i;
  };
  const table = ["messages messages harbor lookup zork-9 zork-9 zork-9"];

  it("leaves every other doc's score and the self-top unchanged, while the doc is still found", () => {
    const plain = base();
    const withTable = base();
    withTable.addDoc("t.md", table, "", true, false);
    expect(withTable.search("harbor dlq messages").filter((x) => x.path !== "t.md")).toEqual(plain.search("harbor dlq messages"));
    const counted = base();
    counted.addDoc("t.md", table);
    expect(counted.search("harbor dlq messages").find((x) => x.path === "a.md")!.score).not.toBe(plain.search("harbor dlq messages")[0].score);
    expect(withTable.search("zork").map((x) => x.path)).toEqual(["t.md"]);
    expect(bm25SelfTop(withTable, [{ path: "a.md", title: "harbor dlq" }, { path: "t.md", title: "zork" }])).toBe(bm25SelfTop(plain, [{ path: "a.md", title: "harbor dlq" }]));
  });

  it("removeDoc is symmetric and a re-add with the flag flipped counts the doc", () => {
    const plain = base();
    const i = base();
    i.addDoc("t.md", table, "", true, false);
    i.removeDoc("t.md");
    expect(i.search("harbor messages")).toEqual(plain.search("harbor messages"));
    i.addDoc("t.md", table, "", true, false);
    i.addDoc("t.md", table, "", true, true);
    expect(i.inStats("t.md")).toBe(true);
    i.removeDoc("t.md");
    expect(i.search("harbor messages")).toEqual(plain.search("harbor messages"));
    expect(i.search("zork")).toEqual([]);
  });

  it("an index holding only stats-less docs still searches", () => {
    const i = new Bm25Index();
    i.addDoc("t.md", table, "", true, false);
    expect(i.search("zork").map((x) => x.path)).toEqual(["t.md"]);
  });
});
