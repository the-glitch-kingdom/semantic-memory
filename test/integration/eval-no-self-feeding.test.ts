import { describe, it, expect, afterAll } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "../../src/mcp/server.js";
import { openEval } from "../../src/core/retrieval-eval/runner.js";
import { loadCitationCounts } from "../../src/core/usage-boost.js";
import { appendEvent } from "../../src/core/telemetry.js";
import { createTempVault, cleanupTempDir } from "../setup.js";

const CLI = join(import.meta.dirname, "..", "..", "dist", "cli", "index.js");
const Q = "token bucket rate limiter";
const order = (r: { results: { path: string }[] }) => r.results.map((x) => x.path);

describe("a measurement never feeds on earlier reads (#107)", () => {
  let dir = "";
  afterAll(async () => dir && (await cleanupTempDir(dir)));

  it("a --read-only server's reads re-rank its own searches, but never the eval's arms", async () => {
    dir = await createTempVault();
    const body = (n: number) => `---\ntitle: Rate limiter ${n}\nstatus: active\n---\n# Rate limiter ${n}\n\nThe token bucket rate limiter throttles requests per client to protect the API.\n`;
    await writeFile(join(dir, "limiter-a.md"), body(1), "utf-8");
    await writeFile(join(dir, "limiter-b.md"), body(2), "utf-8");
    await createServer(dir, { watch: false, waitForReady: true });

    const arms = async () => {
      const inProc = await openEval(dir);
      const via = await openEval(dir, { cli: CLI, cwd: dir });
      try {
        return [order(await inProc.tool("search_hybrid")(Q, 5)), order(await via.tool("search_hybrid")(Q, 5))];
      } finally {
        await inProc.close();
        await via.close();
      }
    };
    const before = await arms();
    expect(before[1]).toEqual(before[0]);
    const twins = before[0].filter((p) => p.startsWith("limiter-"));
    const last = twins[1]; // the lower twin: three reads should lift it over the other

    // the agent: a telemetry-on --read-only server, reading the lowest hit three times
    const agent = new Client({ name: "agent", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "--notes", dir, "--read-only", "--wait-for-ready"], cwd: dir, stderr: "ignore" }));
    const text = async (name: string, args: object) => JSON.parse(((await agent.callTool({ name, arguments: args })) as any).content[0].text);
    await text("search_hybrid", { query: Q, limit: 5 });
    for (let i = 0; i < 3; i++) await agent.callTool({ name: "read_note", arguments: { path: last } });
    await new Promise((r) => setTimeout(r, 16_000)); // past the citation TTL
    const drifted = (await text("search_hybrid", { query: Q, limit: 5 })).map((x: any) => x.path);
    await agent.close();
    expect(drifted.indexOf(last)).toBeLessThan(drifted.indexOf(twins[0])); // the agent's own search did drift: the test measures something

    expect(await arms()).toEqual(before);
  }, 180_000);

  it("a read-only server counts only correlated selections", async () => {
    const d = await createTempVault();
    try {
      await appendEvent(d, { kind: "selection", note_path: "a.md", via: "read_note", correlated: true }, undefined, join(d, ".semantic-sidekick-index"));
      await appendEvent(d, { kind: "selection", note_path: "b.md", via: "read_note", correlated: false }, undefined, join(d, ".semantic-sidekick-index"));
      expect(await loadCitationCounts(d, { correlatedOnly: true })).toEqual({ "a.md": 1 });
      expect(await loadCitationCounts(d)).toEqual({ "a.md": 1, "b.md": 1 });
    } finally {
      await cleanupTempDir(d);
    }
  });
});
