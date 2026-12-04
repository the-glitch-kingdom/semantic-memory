import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, chmod, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureIndexDir } from "../../src/core/index-store.js";

describe("ensureIndexDir (#110)", () => {
  it("creates the dir with a self-ignoring .gitignore, and gives an older dir one too", async () => {
    const root = await mkdtemp(join(tmpdir(), "idx-gi-"));
    const fresh = join(root, "new", ".semantic-sidekick-index");
    await ensureIndexDir(fresh);
    expect(await readFile(join(fresh, ".gitignore"), "utf-8")).toBe("*\n");
    const old = join(root, "old");
    await mkdir(old);
    await ensureIndexDir(old);
    expect(existsSync(join(old, ".gitignore"))).toBe(true);
    await rm(root, { recursive: true, force: true });
  });

  it("leaves an existing .gitignore alone", async () => {
    const root = await mkdtemp(join(tmpdir(), "idx-gi-"));
    await writeFile(join(root, ".gitignore"), "mine\n");
    await ensureIndexDir(root);
    expect(await readFile(join(root, ".gitignore"), "utf-8")).toBe("mine\n");
    await rm(root, { recursive: true, force: true });
  });

  it("swallows a failed write (read-only dir)", async () => {
    const root = await mkdtemp(join(tmpdir(), "idx-gi-"));
    await chmod(root, 0o555);
    await expect(ensureIndexDir(root)).resolves.toBeUndefined();
    await chmod(root, 0o755);
    await rm(root, { recursive: true, force: true });
  });
});
