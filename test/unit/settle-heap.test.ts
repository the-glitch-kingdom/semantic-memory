import { describe, it, expect } from "vitest";
import { settleHeap } from "../../src/mcp/context.js";

describe("settleHeap", () => {
  it("runs without a --expose_gc launch flag, never throws, and repeats", () => {
    expect(() => { settleHeap(); settleHeap(); }).not.toThrow();
  });
});
