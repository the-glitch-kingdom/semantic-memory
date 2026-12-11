import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain JS
import { pruneOrt } from "../../bin/prune-ort.js";
import { sweepTmp, pruneModels } from "../../src/core/model-cache.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "prune-")); });
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("pruneOrt", () => {
  const mk = async (...p: string[]) => { await mkdir(join(dir, "onnxruntime-node/bin/napi-v6", ...p), { recursive: true }); };
  it("keeps this platform and removes the others", async () => {
    await mk("linux", "x64"); await mk("linux", "arm64"); await mk("darwin", "arm64"); await mk("win32", "x64");
    const removed = pruneOrt(dir, "linux", "x64");
    expect(removed).toHaveLength(3);
    expect(existsSync(join(dir, "onnxruntime-node/bin/napi-v6/linux/x64"))).toBe(true);
    expect(existsSync(join(dir, "onnxruntime-node/bin/napi-v6/linux/arm64"))).toBe(false);
  });
  it("with dropGpu removes the CUDA and TensorRT providers of the kept platform only", async () => {
    await mk("linux", "x64");
    const d = join(dir, "onnxruntime-node/bin/napi-v6/linux/x64");
    for (const f of ["libonnxruntime_providers_cuda.so", "libonnxruntime_providers_tensorrt.so", "libonnxruntime_providers_shared.so", "onnxruntime_binding.node"]) await writeFile(join(d, f), "x");
    expect(pruneOrt(dir, "linux", "x64")).toEqual([]);
    expect(pruneOrt(dir, "linux", "x64", true)).toHaveLength(2);
    expect(existsSync(join(d, "libonnxruntime_providers_shared.so"))).toBe(true);
    expect(existsSync(join(d, "libonnxruntime_providers_cuda.so"))).toBe(false);
  });
  it("removes nothing when the platform dir is missing, or onnxruntime-node is absent", async () => {
    await mk("darwin", "arm64");
    expect(pruneOrt(dir, "linux", "x64")).toEqual([]);
    expect(existsSync(join(dir, "onnxruntime-node/bin/napi-v6/darwin/arm64"))).toBe(true);
    expect(pruneOrt(join(dir, "nope"), "linux", "x64")).toEqual([]);
  });
});

describe("model cache", () => {
  it("sweeps tmp files of dead pids, never a live one", async () => {
    await writeFile(join(dir, "model.onnx"), "x");
    await writeFile(join(dir, `model.onnx.${process.pid}.1.tmp`), "x");
    await writeFile(join(dir, "model.onnx.2147483646.1.tmp"), "x");
    const removed = await sweepTmp(dir);
    expect(removed).toEqual([join(dir, "model.onnx.2147483646.1.tmp")]);
    expect(existsSync(join(dir, `model.onnx.${process.pid}.1.tmp`))).toBe(true);
    expect(existsSync(join(dir, "model.onnx"))).toBe(true);
  });
  it("lists other models, deletes only on apply, never the configured one", async () => {
    for (const m of ["a--keep", "b--other"]) { await mkdir(join(dir, m)); await writeFile(join(dir, m, "model.onnx"), "xxxx"); }
    await mkdir(join(dir, "b/other"), { recursive: true }); await writeFile(join(dir, "b/other/tok.json"), "yy");
    expect(await pruneModels(dir, "a/keep", false)).toEqual([{ name: "b/other", bytes: 6 }]);
    expect(existsSync(join(dir, "b--other"))).toBe(true);
    await pruneModels(dir, "a/keep", true);
    expect(existsSync(join(dir, "b--other"))).toBe(false);
    expect(existsSync(join(dir, "b/other"))).toBe(false);
    expect(existsSync(join(dir, "a--keep/model.onnx"))).toBe(true);
  });
});
