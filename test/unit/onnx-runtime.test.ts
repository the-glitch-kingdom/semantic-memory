import { describe, expect, it } from "vitest";
import { resolveOnnxRuntime } from "../../src/core/embedder.js";

// The daemon once got an ESM namespace of onnxruntime-node without InferenceSession (fixed with a CJS fallback); whatever path it takes, the runtime must be whole.
describe("resolveOnnxRuntime", () => {
  it("returns a runtime that can create sessions", async () => {
    const { ort, label } = await resolveOnnxRuntime();
    expect(label).toBe("native");
    expect(typeof ort.InferenceSession.create).toBe("function");
  });
});
