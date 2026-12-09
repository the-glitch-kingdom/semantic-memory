import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planPluginMigration } from "../../src/core/plugin-migrate.js";

const local = (notes: string, ...extra: string[]) => ({ command: "node", args: ["./node_modules/@theglitchking/semantic-memory/bin/semantic-memory", "--notes", notes, ...extra] });

describe("normalize-config --to-plugin: planPluginMigration", () => {
  let proj: string;
  beforeEach(async () => { proj = await mkdtemp(join(tmpdir(), "pm-")); });
  afterEach(async () => { await rm(proj, { recursive: true, force: true }); });

  it("removes this package's vault and docs entries (local, global and npx forms) and keeps other servers", () => {
    const plan = planPluginMigration(proj, {
      "semantic-vault": local("./.claude/.vault"),
      "semantic-memory-docs": { command: "node", args: ["/usr/lib/node_modules/@theglitchking/semantic-memory/bin/semantic-memory", "--notes", "./.documentation", "--read-only"] },
      github: { command: "gh-mcp" },
    });
    expect(plan.removed).toEqual([{ name: "semantic-vault", key: "vault" }, { name: "semantic-memory-docs", key: "docs" }]);
    expect(plan.kept).toEqual([]);
    expect(Object.keys(plan.mcpServers)).toEqual(["github"]);
    const npx = planPluginMigration(proj, { "semantic-sidekick": { command: "npx", args: ["-y", "@theglitchking/semantic-sidekick@latest", "--notes", join(proj, ".claude/.vault")] } });
    expect(npx.removed).toEqual([{ name: "semantic-sidekick", key: "vault" }]);
  });

  it("keeps (and names) entries the plugin would not replace", () => {
    const plan = planPluginMigration(proj, {
      "semantic-memory": local("./.claude/.vault"),
      "semantic-vault": local("../other-vault"),
      "semantic-docs": { command: "my-server", args: ["--notes", "./.documentation"] },
      "semantic-big": local("./.claude/.vault", "--model", "nomic-ai/nomic-embed-text-v1.5"),
    });
    expect(plan.removed.map((r) => r.name)).toEqual(["semantic-memory"]);
    expect(plan.kept.map((k) => k.name)).toEqual(["semantic-vault", "semantic-docs", "semantic-big"]);
    expect(plan.kept[2].why).toContain("--model");
  });

  it("adds a plugin-named twin of each project permission rule naming a removed server, keeping the old one", async () => {
    await mkdir(join(proj, ".claude"));
    await writeFile(join(proj, ".claude/settings.local.json"), JSON.stringify({ permissions: {
      allow: ["mcp__semantic-memory__search_hybrid", "mcp__semantic-memory", "mcp__github__x", "Bash(ls:*)"],
      deny: ["mcp__semantic-memory-docs__delete_note"],
    } }));
    const plan = planPluginMigration(proj, { "semantic-memory": local("./.claude/.vault"), "semantic-memory-docs": local("./.documentation", "--read-only") });
    expect(plan.settings).toHaveLength(1);
    expect(plan.settings[0].added).toEqual([
      "mcp__plugin_semantic-memory_vault__search_hybrid",
      "mcp__plugin_semantic-memory_vault",
      "mcp__plugin_semantic-memory_docs__delete_note",
    ]);
    expect(plan.settings[0].data.permissions.allow).toContain("mcp__semantic-memory__search_hybrid");
    // semantic-memory must not match semantic-memory-docs rules by prefix
    expect(plan.settings[0].added).not.toContain("mcp__plugin_semantic-memory_vault-docs__delete_note");
  });
});
