import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSharedDaemon, checkSessionServers, checkPluginDepsPruned, checkStaleEmbeddingsJson, daemonSocket } from "../../src/core/upgrade-checks.js";
import { planFixes } from "../../src/core/healthcheck-fix.js";
import { runHealthcheck } from "../../src/core/healthcheck.js";
// @ts-expect-error plain JS stub
import { socketPath } from "../../bin/shared-bridge.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "sm-up-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("upgrade checks", () => {
  it("names the daemon socket like the stub does", () => {
    const env = { SEMANTIC_MEMORY_RUN_DIR: "/x/run" };
    expect(daemonSocket("/r", "1.36.0", env)).toBe(socketPath("1.36.0", env, "/r"));
  });

  it("shared_daemon: absent, another version running", async () => {
    const run = tmp();
    const env = { SEMANTIC_MEMORY_RUN_DIR: run };
    expect((await checkSharedDaemon(env)).summary).toMatch(/no shared daemon/);
    const old = join(run, "d-0123456789abcdef.sock");
    const srv = createServer().listen(old);
    await new Promise((r) => srv.once("listening", r));
    writeFileSync(`${old}.log`, "[daemon] 4242 listening on x\n");
    const f = await checkSharedDaemon(env);
    srv.close();
    expect(f.severity).toBe("warn");
    expect(f.detail).toContain("kill 4242");
  });

  it("session_servers: SHARED=0, a .mcp.json entry without --shared, and with it", () => {
    const root = tmp();
    expect(checkSessionServers(root, { SEMANTIC_MEMORY_SHARED: "0" }).summary).toMatch(/SEMANTIC_MEMORY_SHARED=0/);
    writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { "semantic-memory": { args: ["serve", "--notes", "d"] } } }));
    expect(checkSessionServers(root, {}).severity).toBe("warn");
    writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { "semantic-memory": { args: ["serve", "--shared", "--notes", "d"] } } }));
    expect(checkSessionServers(root, {}).severity).toBe("ok");
  });

  it("plugin_deps_pruned: reports the CUDA library and prints the prune command", () => {
    const data = tmp();
    const dir = join(data, "node_modules", "onnxruntime-node", "bin", "napi-v6", process.platform, process.arch);
    mkdirSync(dir, { recursive: true });
    const lib = join(dir, "libonnxruntime_providers_cuda.so");
    writeFileSync(lib, "x".repeat(10));
    // the byte count rounds to 0 MB, so assert on the command
    const f = checkPluginDepsPruned({ CLAUDE_PLUGIN_DATA: data })!;
    expect(f.severity).toBe("warn");
    expect(f.detail).toContain("prune-ort.js");
    expect(existsSync(lib)).toBe(true); // reporting never deletes
    rmSync(lib);
    expect(checkPluginDepsPruned({ CLAUDE_PLUGIN_DATA: data })!.severity).toBe("ok");
  });

  it("stale_embeddings_json: present and absent; --fix only prints the rm", () => {
    const root = tmp();
    const idx = join(root, ".documentation", ".semantic-sidekick-index");
    mkdirSync(idx, { recursive: true });
    expect(checkStaleEmbeddingsJson(root).severity).toBe("ok");
    writeFileSync(join(idx, "embeddings.bin"), "b");
    writeFileSync(join(idx, "embeddings.json"), "{}");
    writeFileSync(join(idx, "embeddings.json.1.2.tmp"), "");
    const f = checkStaleEmbeddingsJson(root);
    expect(f.severity).toBe("warn");
    expect(f.detail).toContain("embeddings.json.1.2.tmp");
    const plan = planFixes([f]);
    expect(plan.fixes).toEqual([]);
    expect(plan.skipped[0].reason).toContain("rm ");
    expect(existsSync(join(idx, "embeddings.json"))).toBe(true);
  });

  it("the slow tier carries the upgrade findings; the fast tier does not", async () => {
    const root = tmp();
    const slow = await runHealthcheck({ projectRoot: root, tier: "slow", force: true });
    expect(slow.findings.map((f) => f.check)).toEqual(expect.arrayContaining(["shared_daemon", "stale_embeddings_json", "session_servers"]));
    const fast = await runHealthcheck({ projectRoot: root, tier: "fast", force: true });
    expect(fast.findings.some((f) => f.check === "shared_daemon")).toBe(false);
  });

  it("a 1.35-shaped project reports its leftovers through runHealthcheck, and --fix deletes nothing", async () => {
    const root = tmp();
    const idx = join(root, ".documentation", ".semantic-sidekick-index");
    mkdirSync(idx, { recursive: true });
    writeFileSync(join(idx, "embeddings.bin"), "b");
    writeFileSync(join(idx, "embeddings.json"), "{}");
    writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { "semantic-memory": { args: ["serve", "--notes", "d"] } } }));
    const r = await runHealthcheck({ projectRoot: root, tier: "slow", force: true });
    const bad = r.findings.filter((f) => f.severity === "warn").map((f) => f.check);
    expect(bad).toEqual(expect.arrayContaining(["stale_embeddings_json", "session_servers"]));
    const plan = planFixes(r.findings.filter((f) => f.severity !== "ok" && ["stale_embeddings_json", "session_servers"].includes(f.check)));
    expect(plan.fixes).toEqual([]);
    expect(existsSync(join(idx, "embeddings.json"))).toBe(true);
  });
});
