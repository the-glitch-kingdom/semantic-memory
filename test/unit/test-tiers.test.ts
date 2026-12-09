import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEAVY } from "../../vitest.config.js";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");

// A renamed HEAVY file would quietly move into the fast tier (and CI) while its stale entry here matches nothing.
describe("test tiers (vitest.config.ts)", () => {
  it("every HEAVY entry is an existing test file outside the eval tier", () => {
    const bad = HEAVY.filter((p) => !existsSync(join(ROOT, p)) || p.startsWith("test/retrieval-eval/") || !p.endsWith(".test.ts"));
    expect(bad).toEqual([]);
  });
  it("lists no file twice", () => {
    expect(new Set(HEAVY).size).toBe(HEAVY.length);
  });
});
