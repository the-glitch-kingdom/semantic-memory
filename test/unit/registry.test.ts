import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextRegistry } from "../../src/mcp/registry.js";
import { trackRequest, settleWhenIdle } from "../../src/mcp/context.js";
import { SessionManager } from "../../src/core/session.js";
import { serverInstructions } from "../../src/mcp/server.js";

const { gc } = vi.hoisted(() => ({ gc: vi.fn() }));
vi.mock("node:v8", async (orig) => ({ ...(await orig<typeof import("node:v8")>()), setFlagsFromString: gc })); // settleHeap

const dirs: string[] = [];
function vault(files: Record<string, string>, schema = ""): string {
  const d = mkdtempSync(join(tmpdir(), "reg-"));
  dirs.push(d);
  mkdirSync(join(d, "notes"));
  for (const [f, t] of Object.entries(files)) writeFileSync(join(d, "notes", f), t);
  if (schema) writeFileSync(join(d, "notes", "vault.schema.yml"), schema);
  return join(d, "notes");
}
afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const opts = { skipStartIndex: true, readOnly: true, telemetry: false };

describe("ContextRegistry", () => {
  it("shares one context per folder and mode, refcounted", async () => {
    const a = vault({ "a.md": "# A\nalpha" });
    const reg = new ContextRegistry(60_000);
    const l1 = await reg.acquire(a, opts);
    const l2 = await reg.acquire(a, opts);
    expect(l2.ctx).toBe(l1.ctx);
    expect(reg.loaded).toBe(1);
    // another mode is another context
    expect((await reg.acquire(a, { ...opts, readOnly: false })).ctx).not.toBe(l1.ctx);
    expect(reg.loaded).toBe(2);
  });

  it("unloads after the idle period with no lease and reloads on use; a lease in between keeps it", async () => {
    const a = vault({ "a.md": "# A" });
    const reg = new ContextRegistry(50);
    const l1 = await reg.acquire(a, opts);
    const first = l1.ctx;
    l1.release();
    l1.release(); // idempotent
    const l2 = await reg.acquire(a, opts); // back before the idle period ends
    await new Promise((r) => setTimeout(r, 120));
    expect(reg.loaded).toBe(1);
    expect(l2.ctx).toBe(first);
    l2.release();
    await vi.waitFor(() => expect(reg.loaded).toBe(0));
    const l3 = await reg.acquire(a, opts);
    expect(l3.ctx).not.toBe(first);
  });

  it("shares a model only for an identical embedding config", async () => {
    const plain = vault({ "a.md": "x" });
    const plain2 = vault({ "b.md": "y" });
    const cls = vault({ "c.md": "z" }, "embedding:\n  pooling: cls\n");
    const reg = new ContextRegistry(60_000);
    const a = await reg.acquire(plain, opts);
    const b = await reg.acquire(plain2, opts);
    expect(b.ctx.embedder).toBe(a.ctx.embedder);
    expect(reg.embedders.size).toBe(1);
    const c = await reg.acquire(cls, opts);
    expect(c.ctx.embedder).not.toBe(a.ctx.embedder);
    expect(reg.embedders.size).toBe(2);
    const d = await reg.acquire(plain, { ...opts, readOnly: false, int8: true });
    expect(d.ctx.embedder).not.toBe(a.ctx.embedder);
    expect(reg.embedders.size).toBe(3);
  });

  it("keeps each project's own documents, BM25 statistics, graph and settings", async () => {
    const a = vault({ "one.md": "# One\nzebra quartz" });
    const b = vault({ "two.md": "# Two\nzebra zebra zebra", "three.md": "# Three\n[[two]]" });
    const reg = new ContextRegistry(60_000);
    const la = await reg.acquire(a, opts);
    const lb = await reg.acquire(b, opts);
    await la.ctx.reconcileNow();
    await lb.ctx.reconcileNow();
    expect(la.ctx.getDocuments().map((d) => d.path)).toEqual(["one.md"]);
    expect(lb.ctx.getDocuments().map((d) => d.path).sort()).toEqual(["three.md", "two.md"]);
    expect(la.ctx.bm25).not.toBe(lb.ctx.bm25);
    expect(la.ctx.graph).not.toBe(lb.ctx.graph);
    expect(la.ctx.getDocByPath()).not.toBe(lb.ctx.getDocByPath());
    expect(la.ctx.getDocByPath().has("two.md")).toBe(false);
  });
});

describe("settle rule", () => {
  it("settleWhenIdle waits for in-flight requests in any context", async () => {
    const done = trackRequest();
    gc.mockClear();
    settleWhenIdle();
    await new Promise((r) => setImmediate(r));
    expect(gc).not.toHaveBeenCalled();
    done();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(gc).toHaveBeenCalledTimes(1);
  });
});

describe("no leak of the process cwd", () => {
  it("session_run commands run in the session's project root", async () => {
    const root = mkdtempSync(join(tmpdir(), "proj-"));
    dirs.push(root);
    const sm = new SessionManager(join(root, ".sess"), root);
    await sm.start("t");
    const r: any = await sm.run("pwd && echo $CLAUDE_PROJECT_DIR");
    expect(r.ok).toBe(true);
    expect(r.record.tail.split("\n").filter(Boolean)).toEqual([root, root]);
  });

  it("server instructions show paths relative to the session's project, not the process cwd", () => {
    expect(serverInstructions("/proj/a/docs", false, "/proj/a")).toContain("indexes docs ");
  });
});
