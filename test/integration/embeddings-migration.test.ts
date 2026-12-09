import { describe, it, expect, afterEach, vi } from "vitest";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "../../src/mcp/server.js";
import { Embedder } from "../../src/core/embedder.js";
import { createTempVault, cleanupTempDir } from "../setup.js";
import { readEmbeddings, writeLegacyEmbeddings } from "../helpers/embeddings.js";

afterEach(() => vi.restoreAllMocks());

describe("embeddings.bin migration", () => {
  it("an unchanged warm start never loads the vector cache; a change migrates 1.34.0 JSON without re-embedding, keeping the JSON", async () => {
    const dir = await createTempVault();
    const bin = join(dir, ".semantic-sidekick-index", "embeddings.bin");
    const json = join(dir, ".semantic-sidekick-index", "embeddings.json");
    try {
      await createServer(dir, { waitForReady: true });
      const legacy = await readEmbeddings(dir);
      await writeLegacyEmbeddings(dir, legacy);
      const jsonBefore = await readFile(json, "utf-8");

      const load = vi.spyOn(Embedder.prototype, "loadEmbeddings");
      const embed = vi.spyOn(Embedder.prototype, "embedBatch");
      const warm = await createServer(dir, { waitForReady: true });
      await (warm as any).close?.();
      expect(load).not.toHaveBeenCalled();
      expect(existsSync(bin)).toBe(false);

      await writeFile(join(dir, "extra-note.md"), "# Extra\n\nA brand new aardvark-protocol note.\n");
      await createServer(dir, { waitForReady: true });
      await vi.waitFor(() => expect(existsSync(bin)).toBe(true), { timeout: 20_000 });
      // only the new note's chunks are embedded, not the vault again
      expect(embed.mock.calls.flatMap((c) => c[0]).length).toBeLessThan(4);
      expect((await readEmbeddings(dir)).length).toBeGreaterThanOrEqual(legacy.length);
      expect(await readFile(json, "utf-8")).toBe(jsonBefore);
    } finally {
      await cleanupTempDir(dir);
    }
  }, 120_000);
});
