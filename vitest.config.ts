import { configDefaults, defineConfig } from "vitest/config";

// Out-of-band tier (user, 2026-12-09): each builds real corpus indexes or runs multi-server e2e (>= 20 s in CI).
// `npm test` and CI skip them; `npm run test:heavy` / `test:full` run them in a plan's final validation and before publish.
export const HEAVY = [
  "test/e2e/abstention-parity.test.ts",
  "test/e2e/abstention-variants.test.ts",
  "test/e2e/shared-acceptance.test.ts",
  "test/integration/stale-code-graph.test.ts",
  "test/integration/search-sections.test.ts",
  "test/integration/freshness-scale.test.ts",
  "test/integration/long-term-hook.test.ts",
  "test/integration/freshness.test.ts",
  "test/integration/hook-failure.test.ts",
  "test/integration/eval-no-self-feeding.test.ts",
  "test/integration/long-term-edge.test.ts",
  "test/integration/long-term-cli.test.ts",
  "test/integration/hook-multi-source.test.ts",
  "test/integration/long-term-default.test.ts",
  "test/integration/long-term-optin.test.ts",
  "test/integration/docs-tree-hygiene.test.ts",
  "test/integration/help-topics-e2e.test.ts",
];
export const EVAL = "test/retrieval-eval/**/*.test.ts";
// integration tests on index builds and server startup: their own CI job, so neither integration job nears 2 min
const INDEX_STARTUP = "test/integration/{cold-*,stale-*,index-*,code-load-order,decay-*,pooling-*,embedder,vector,watcher}.test.ts";

const shared = {
  globals: true,
  testTimeout: 30_000,
  // Pre-download the ONNX model once so parallel test files don't race
  // on the same destination path. See test/global-setup.ts.
  globalSetup: ["./test/global-setup.ts"],
  // the developer's own feature switches and Jev key never reach a test
  setupFiles: ["./test/clean-env.ts"],
};

export default defineConfig({
  test: {
    projects: [
      // the fast tier (`npm test`, CI), split by area so each CI job is named for what it tests; e2e catches every other folder
      { test: { ...shared, name: "unit", include: ["test/unit/**/*.test.ts"], exclude: [...configDefaults.exclude, ...HEAVY] } },
      { test: { ...shared, name: "integration-index", include: [INDEX_STARTUP], exclude: [...configDefaults.exclude, ...HEAVY] } },
      { test: { ...shared, name: "integration", include: ["test/integration/**/*.test.ts"], exclude: [...configDefaults.exclude, ...HEAVY, INDEX_STARTUP] } },
      { test: { ...shared, name: "e2e", include: ["test/**/*.test.ts"], exclude: [...configDefaults.exclude, EVAL, ...HEAVY, "test/unit/**", "test/integration/**"] } },
      { test: { ...shared, name: "heavy", include: HEAVY } },
      { test: { ...shared, name: "eval", include: [EVAL] } },
    ],
  },
});
