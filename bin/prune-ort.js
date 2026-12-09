#!/usr/bin/env node
// Drop the onnxruntime-node native binaries of every platform but this one (~245 MB of 4 of 5). onnxruntime-web, the
// WASM fallback, is untouched. Usage: node prune-ort.js <node_modules> [platform arch]
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function pruneOrt(nodeModules, platform = process.platform, arch = process.arch) {
  const bin = join(nodeModules, "onnxruntime-node", "bin");
  const removed = [];
  if (!existsSync(bin)) return removed;
  for (const napi of readdirSync(bin)) {
    if (!existsSync(join(bin, napi, platform, arch))) continue; // not shipped for this platform: keep it all, the WASM fallback serves
    for (const p of readdirSync(join(bin, napi))) {
      for (const a of readdirSync(join(bin, napi, p))) {
        if (p === platform && a === arch) continue;
        const dir = join(bin, napi, p, a);
        rmSync(dir, { recursive: true, force: true });
        removed.push(dir);
      }
    }
  }
  return removed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [nm, platform, arch] = process.argv.slice(2);
  console.log(`pruned ${pruneOrt(nm, platform, arch).length} onnxruntime-node platform dirs`);
}
