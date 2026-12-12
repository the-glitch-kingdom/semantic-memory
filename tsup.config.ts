import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    "core/index": "src/core/index.ts",
    "core/embed-worker": "src/core/embed-worker.ts",
    // standalone so hooks (plain JS) can import them without loading the embedder
    "core/redact": "src/core/redact.ts",
    "core/failure-query": "src/core/failure-query.ts",
    "core/features": "src/core/features.ts",
    "core/cold": "src/core/cold.ts",
    // the eval's token estimator, for scripts/compare-release.mjs: one ratio for every harness
    "core/eval-spend": "src/core/eval-spend.ts",
    "core/federation": "src/core/federation.ts",
    "core/jev": "src/core/jev.ts",
    "core/skill-evidence": "src/core/skill-evidence.ts",
    "core/skill-queue": "src/core/skill-queue.ts",
    "core/skill-worker": "src/core/skill-worker.ts",
    "core/skill-review": "src/core/skill-review.ts",
    "core/skill-curator": "src/core/skill-curator.ts",
    "core/skill-ledger": "src/core/skill-ledger.ts",
    "core/usage-log": "src/core/usage-log.ts",
    "core/telemetry": "src/core/telemetry.ts",
    "mcp/server": "src/mcp/server.ts",
    // dependency-free, so the plugin stub can answer initialize with the real instructions before the daemon is up
    "mcp/instructions": "src/mcp/instructions.ts",
    "cli/index": "src/cli/index.ts",
  },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "node18",
  splitting: true,
  outDir: "dist",
  external: [
    "onnxruntime-node",
    "onnxruntime-web",
  ],
});
