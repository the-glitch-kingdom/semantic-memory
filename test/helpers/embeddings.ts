import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Embedder } from "../../src/core/embedder.js";

const IDX = ".semantic-sidekick-index";

/** The stored vectors of an index folder (`dir` = the notes folder), as the old embeddings.json held them. */
export async function readEmbeddings(dir: string): Promise<{ key: string; data: number[] }[]> {
  const map = await new Embedder().loadEmbeddings(join(dir, IDX));
  return [...map].map(([key, v]) => ({ key, data: [...v] }));
}

/** Leave the folder as a 1.34.0 server did: embeddings.json only, no embeddings.bin. */
export async function writeLegacyEmbeddings(dir: string, entries: { key: string; data: number[] }[]): Promise<void> {
  await rm(join(dir, IDX, "embeddings.bin"), { force: true });
  await writeFile(join(dir, IDX, "embeddings.json"), JSON.stringify(entries));
}
