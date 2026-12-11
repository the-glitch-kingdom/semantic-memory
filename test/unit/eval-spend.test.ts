import { describe, expect, it } from "vitest";
import { armsOf } from "../../src/core/retrieval-eval/runner.js";
import { processCosts } from "../../src/core/retrieval-eval/resources.js";
import { CHARS_PER_TOKEN, SpendLog, checkSpend, estimateTokens } from "../../src/core/eval-spend.js";
import { runDir } from "../../src/core/run-dir.js";

const log = (sizes: Record<string, number[]>) => {
  const l = new SpendLog();
  for (const [tool, xs] of Object.entries(sizes)) for (const n of xs) l.add(tool, "x".repeat(n), n > 0);
  return l.report();
};

describe("token spend", () => {
  it("estimates with one fixed ratio, rounding up", () => {
    expect(CHARS_PER_TOKEN).toBe(4);
    expect([0, 1, 4, 5, 400].map(estimateTokens)).toEqual([0, 1, 1, 2, 100]);
  });

  it("reports p50, p95, max and total per tool, and tokens per answered call", () => {
    const s = log({ search_hybrid: [400, 800, 1200, 0], graph_statistics: [40] });
    expect(s.search_hybrid).toMatchObject({ calls: 4, answered: 3, chars: { max: 1200, total: 2400 }, tokens: { max: 300, total: 600, p50: 200 }, tokensPerAnswered: 200 });
    expect(s.graph_statistics.tokens.total).toBe(10);
  });

  it("counts every content item of a reply, and only the settled answer of a retried call", async () => {
    const replies = [
      { content: [{ type: "text", text: "Indexing in progress" }] },
      { content: [{ type: "text", text: JSON.stringify([{ path: "a.md", score: 1 }]) }, { type: "text", text: "hint" }] },
    ];
    const client: any = { callTool: async () => replies.shift() };
    const { call, spend } = armsOf(client, { onAnswer: () => {} });
    await call("search_hybrid", { query: "q" });
    const r = spend.report().search_hybrid;
    expect(r.calls).toBe(1);
    expect(r.chars.total).toBe(JSON.stringify([{ path: "a.md", score: 1 }]).length + 4);
    expect(r.answered).toBe(1);
  });

  it("fails a tool whose p50 or p95 rose past the tolerance, prints the table either way, and tolerates an old baseline", () => {
    const base = log({ search_hybrid: [2000, 2000, 2000], search_text: [40] });
    expect(checkSpend(base, log({ search_hybrid: [2100, 2100, 2100], search_text: [44] })).ok).toBe(true);
    const bad = checkSpend(base, log({ search_hybrid: [2400, 2400, 2400], search_text: [40] }));
    expect(bad.ok).toBe(false);
    expect(bad.lines.join("\n")).toMatch(/search_hybrid p50: 500 -> 600 FAIL/);
    expect(checkSpend(base, log({ search_hybrid: [2400, 2400, 2400] }), 0.25).ok).toBe(true);
    // a rise inside the absolute noise floor is not a regression
    expect(checkSpend(log({ search_text: [12] }), log({ search_text: [24] })).ok).toBe(true);
    const old = checkSpend(undefined, base);
    expect(old.ok).toBe(true);
    expect(old.lines[0]).toMatch(/token spend per tool/);
    expect(old.lines.join("\n")).toMatch(/not in the baseline/);
  });
});

describe("processCosts", () => {
  it.runIf(process.platform === "linux")("names the server, or the daemon with the stub apart, and sums them", () => {
    const alone = processCosts(process.pid);
    expect(alone.main).toMatchObject({ role: "server", pid: process.pid });
    expect(alone.others).toEqual([]);
    const shared = processCosts(process.pid, process.ppid);
    expect(shared.main?.role).toBe("daemon");
    expect(shared.others.map((o) => o.role)).toEqual(["stub"]);
    expect(shared.totalSettledMb).toBeCloseTo(shared.main!.settledMb! + shared.others[0].settledMb!, 5);
  });
  it("is empty when there is no process", () => {
    expect(processCosts(null)).toEqual({ main: null, others: [], totalSettledMb: null });
  });
});

describe("runDir", () => {
  it("is the override first, then XDG_RUNTIME_DIR, then the home fallback; and a test run has its own", () => {
    expect(runDir({ SEMANTIC_MEMORY_RUN_DIR: "/x", XDG_RUNTIME_DIR: "/y" })).toBe("/x");
    expect(runDir({ XDG_RUNTIME_DIR: "/y" })).toBe("/y/semantic-memory");
    expect(runDir({})).toMatch(/\.semantic-sidekick\/run$/);
    expect(runDir()).toMatch(/sm-test-run-/); // test/clean-env.ts
  });
});
