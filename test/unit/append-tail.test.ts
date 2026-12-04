import { describe, it, expect } from "vitest";
import { appendTail } from "../../src/core/bm25.js";

const r = (path: string, score: number) => ({ path, score });

describe("appendTail", () => {
  it("keeps the head, drops head docs from the tail and keeps the tail's order", () => {
    const out = appendTail([r("a", 0.9), r("b", 0.5)], [r("b", 0.4), r("c", 0.3), r("d", 0.2)]);
    expect(out.map((x) => x.path)).toEqual(["a", "b", "c", "d"]);
  });
  it("scales a tail that outscores the head's last doc so scores stay sorted", () => {
    const out = appendTail([r("a", 0.9), r("b", 0.2)], [r("c", 0.8), r("d", 0.4)]);
    expect(out.map((x) => x.score)).toEqual([0.9, 0.2, 0.2, 0.1]);
  });
  it("leaves a tail already below the head alone; an empty head takes the whole tail", () => {
    expect(appendTail([r("a", 0.9)], [r("c", 0.3)])[1].score).toBe(0.3);
    expect(appendTail([], [r("c", 0.3)])).toEqual([r("c", 0.3)]);
  });
  it("shifts rather than scales when the head's last score is not positive", () => {
    const out = appendTail([r("a", 0.2), r("b", -0.1)], [r("c", 0.5), r("d", 0.3)]);
    expect(out.map((x) => x.score).map((x) => +x.toFixed(6))).toEqual([0.2, -0.1, -0.1, -0.3]);
  });
});
