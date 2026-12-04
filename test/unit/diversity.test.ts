import { describe, it, expect } from "vitest";
import { collapseNearDuplicates } from "../../src/core/diversity.js";

const near = (pairs: string[][]) => (a: string, b: string) => (pairs.some((p) => p.includes(a) && p.includes(b)) ? 0.9 : 0.1);
const r = (path: string, extra = {}) => ({ path, score: 1, ...extra });

describe("collapseNearDuplicates", () => {
  it("folds a later near-duplicate into the earlier result, which keeps its position and score", () => {
    const out = collapseNearDuplicates([r("a"), r("b"), r("canon")], near([["a", "b"]]), 0.8);
    expect(out.map((x) => x.path)).toEqual(["a", "canon"]);
    expect(out[0].also_in).toEqual(["b"]);
  });

  it("is exact at the threshold", () => {
    expect(collapseNearDuplicates([r("a"), r("b")], () => 0.8, 0.8)).toHaveLength(1);
    expect(collapseNearDuplicates([r("a"), r("b")], () => 0.79, 0.8)).toHaveLength(2);
  });

  it("a chain A~B~C keeps C when C is not close to A (only kept results absorb), and carries a folded result's own also_in", () => {
    const out = collapseNearDuplicates([r("a"), r("b", { also_in: ["x#s"] }), r("c")], near([["a", "b"], ["b", "c"]]), 0.8);
    expect(out.map((x) => x.path)).toEqual(["a", "c"]);
    expect(out[0].also_in).toEqual(["b", "x#s"]);
  });

  it("does not mutate its input, and the kept prefix does not depend on the list length", () => {
    const input = [r("a"), r("b"), r("c")];
    const cos = near([["a", "b"]]);
    const full = collapseNearDuplicates(input, cos, 0.8);
    expect(input[0]).not.toHaveProperty("also_in");
    expect(collapseNearDuplicates(input.slice(0, 2), cos, 0.8)[0].path).toBe(full[0].path);
  });
});

describe("collapseNearDuplicates edge cases", () => {
  it("every candidate in one near-duplicate group leaves one result owning the rest", () => {
    const out = collapseNearDuplicates([r("a"), r("b"), r("c"), r("d")], () => 0.95, 0.8);
    expect(out.map((x) => x.path)).toEqual(["a"]);
    expect(out[0].also_in).toEqual(["b", "c", "d"]);
  });
});
