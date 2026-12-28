import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCard, readActivePlan, readMarker, writeMarker } from "../../hooks/session-card.js";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const HOOK = join(ROOT, "hooks", "vault-context.js");
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e.x", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e.x" };
const sh = (cwd: string, ...a: string[]) => spawnSync("git", a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: "utf8" });

let dir: string;
const marker = () => join(dir, ".claude", ".semantic-memory", "last-session.json");

// an invented repo: a plan, two docs, one fact, a merge commit
function fixture() {
  mkdirSync(join(dir, ".planning", "demo"), { recursive: true });
  writeFileSync(join(dir, ".planning", "demo", "task_plan.md"), "# Plan\n- [x] Phase 1: setup\n- [ ] Phase 2: wire it\n\n## Status\n**Phase 1 done.** Next: Phase 2.\n");
  mkdirSync(join(dir, "docs", "knowledge-base", "facts"), { recursive: true });
  writeFileSync(join(dir, "docs", "a.md"), "a\n");
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  sh(dir, "checkout", "-qb", "feat/x");
  sh(dir, "checkout", "-q", "main");
  writeFileSync(join(dir, "m.txt"), "m\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "on main");
  sh(dir, "checkout", "-q", "feat/x");
  writeFileSync(join(dir, "docs", "a.md"), "a\nb\n");
  writeFileSync(join(dir, "docs", "knowledge-base", "facts", "fact-one.md"), "f\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "add fact");
  sh(dir, "merge", "-q", "--no-ff", "-m", "Merge pull request #7 from o/x", "main"); // a merge on this branch
}

function hook(input: object, env: Record<string, string> = {}, timeout = 15_000) {
  const t = Date.now();
  const r = spawnSync("node", [HOOK], { input: JSON.stringify({ cwd: dir, ...input }), cwd: dir, encoding: "utf8", timeout, env: { ...process.env, SIDEKICK_VAULT_PATH: join(dir, "docs"), CLAUDE_PROJECT_DIR: dir, ...env } });
  return { status: r.status, ms: Date.now() - t, ctx: r.stdout ? (JSON.parse(r.stdout).hookSpecificOutput?.additionalContext ?? "") : "" };
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "card-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("card rendering", () => {
  it("renders every part from a fixture repo", async () => {
    fixture();
    const card = await buildCard({ projectRoot: dir, notesPaths: [join(dir, "docs")], since: "2000-01-01T00:00:00Z", now: new Date("2026-12-20T10:00:00Z"), env: { ...process.env, SEMANTIC_MEMORY_CARD_NO_GH: "1" } });
    expect(card).toContain("Today 2026-12-20.");
    expect(card).toMatch(/Branch feat\/x, last commit [0-9a-f]+ Merge pull request #7/);
    expect(card).toContain("Plan demo: Phase 2: wire it. Status: Phase 1 done. Next: Phase 2.");
    expect(card).toContain("2 docs changed");
    expect(card).toContain("1 fact added (fact-one)");
    expect(card).toContain("1 PR merged (#7)");
    expect(card.startsWith("<vault-card>")).toBe(true);
    expect(card.length / 4).toBeLessThanOrEqual(300);
  });

  it("says the local date, not the UTC one (an evening in Phoenix is already tomorrow in UTC)", async () => {
    fixture();
    const tz = process.env.TZ;
    process.env.TZ = "America/Phoenix";
    try {
      const card = await buildCard({ projectRoot: dir, now: new Date("2026-12-28T02:45:00Z"), env: { ...process.env, SEMANTIC_MEMORY_CARD_NO_GH: "1" } });
      expect(card).toContain("Today 2026-12-27.");
    } finally {
      if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
    }
  });

  it("leaves out each missing source and says nothing when only the date is left", async () => {
    // no git, no plan, no marker
    expect(await buildCard({ projectRoot: dir, notesPaths: [] })).toBe("");
    // plan only, no git
    mkdirSync(join(dir, ".planning", "p"), { recursive: true });
    writeFileSync(join(dir, ".planning", "p", "task_plan.md"), "- [ ] Phase 1: go\n");
    const c = await buildCard({ projectRoot: dir, notesPaths: [] });
    expect(c).toContain("Plan p: Phase 1: go.");
    expect(c).not.toContain("Branch");
    // git but no marker: no "since" line
    fixture();
    const g = await buildCard({ projectRoot: dir, notesPaths: [join(dir, "docs")], env: { ...process.env, SEMANTIC_MEMORY_CARD_NO_GH: "1" } });
    expect(g).toContain("Branch feat/x");
    expect(g).not.toContain("Since the last session");
  });

  it("caps at 300 tokens even with a huge plan line", async () => {
    fixture();
    writeFileSync(join(dir, ".planning", "demo", "task_plan.md"), `- [ ] Phase ${"x".repeat(5000)}\n## Status\n${"y".repeat(5000)}\n`);
    const c = await buildCard({ projectRoot: dir, notesPaths: [join(dir, "docs")], since: "2000-01-01T00:00:00Z", env: { ...process.env, SEMANTIC_MEMORY_CARD_NO_GH: "1" } });
    expect(c.length / 4).toBeLessThanOrEqual(300);
  });

  it("parses plan and phase: first unchecked phase, skips the archive, falls back when all done", () => {
    mkdirSync(join(dir, ".planning", ".archive", "old"), { recursive: true });
    writeFileSync(join(dir, ".planning", ".archive", "old", "task_plan.md"), "- [ ] Phase 9: archived\n");
    expect(readActivePlan(dir)).toBeNull();
    mkdirSync(join(dir, ".planning", "done"), { recursive: true });
    writeFileSync(join(dir, ".planning", "done", "task_plan.md"), "- [x] Phase 1\n");
    expect(readActivePlan(dir)?.phase).toBe("all phases done");
    fixture();
    expect(readActivePlan(dir)).toMatchObject({ name: "demo", phase: "Phase 2: wire it" });
  });

  it("counts since the marker: nothing changed before it", async () => {
    fixture();
    const c = await buildCard({ projectRoot: dir, notesPaths: [join(dir, "docs")], since: "2099-01-01T00:00:00Z", env: { ...process.env, SEMANTIC_MEMORY_CARD_NO_GH: "1" } });
    expect(c).not.toContain("Since the last session");
  });
});

describe("last-session marker", () => {
  it("round-trips and ignores junk", () => {
    expect(readMarker(marker())).toBeNull();
    expect(writeMarker(marker(), "s1", new Date("2026-12-20T10:00:00Z"))).toBe(true);
    expect(readMarker(marker())).toBe("2026-12-20T10:00:00.000Z");
    writeFileSync(marker(), "{not json");
    expect(readMarker(marker())).toBeNull();
  });

  it("two concurrent sessions both write: the file stays valid JSON and the later one wins", async () => {
    const run = (id: string) => new Promise<void>((ok) => {
      const p = spawn("node", [HOOK], { cwd: dir, env: { ...process.env, SIDEKICK_VAULT_PATH: join(dir, "docs") } });
      p.on("close", () => ok());
      p.stdin.end(JSON.stringify({ hook_event_name: "SessionEnd", cwd: dir, session_id: id }));
    });
    await Promise.all(Array.from({ length: 6 }, (_, i) => run(`s${i}`)));
    const m = JSON.parse(readFileSync(marker(), "utf8"));
    expect(m.session_id).toMatch(/^s\d$/);
    expect(readdirSync(join(dir, ".claude", ".semantic-memory")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    writeMarker(marker(), "early", new Date("2026-01-01T00:00:00Z"));
    writeMarker(marker(), "late", new Date("2026-02-01T00:00:00Z"));
    expect(JSON.parse(readFileSync(marker(), "utf8")).session_id).toBe("late");
  });
});

describe("hook e2e (real stdin)", () => {
  beforeEach(() => { fixture(); writeMarker(marker(), "old", new Date("2000-01-01T00:00:00Z")); });
  const env = { SEMANTIC_MEMORY_CARD_NO_GH: "1" };

  it.each(["startup", "resume", "compact"])("source=%s emits the card and not the old block", (source) => {
    const r = hook({ hook_event_name: "SessionStart", source }, env);
    expect(r.status).toBe(0);
    expect(r.ctx).toContain("<vault-card>");
    expect(r.ctx).toContain("Branch feat/x");
    expect(r.ctx).not.toContain("<vault-state-since");
  });

  it("source=clear keeps today's output (no card)", () => {
    const r = hook({ hook_event_name: "SessionStart", source: "clear" }, env);
    expect(r.ctx).not.toContain("<vault-card>");
    expect(r.ctx).toContain("<vault-state-since");
  });

  it("SEMANTIC_MEMORY_SESSION_CARD=0 restores today's output", () => {
    const r = hook({ hook_event_name: "SessionStart", source: "startup" }, { ...env, SEMANTIC_MEMORY_SESSION_CARD: "0" });
    const clear = hook({ hook_event_name: "SessionStart", source: "clear" }, env);
    expect(r.ctx).not.toContain("<vault-card>");
    expect(r.ctx.replace(/date="[^"]*"/, "")).toBe(clear.ctx.replace(/date="[^"]*"/, ""));
  });

  it("after a cd the marker and the card stay at the project root (no stray sub/.claude)", () => {
    mkdirSync(join(dir, "sub"), { recursive: true });
    const sub = (input: object) => hook({ cwd: join(dir, "sub"), ...input });
    expect(sub({ hook_event_name: "SessionEnd", session_id: "cd" }).status).toBe(0);
    expect(JSON.parse(readFileSync(marker(), "utf8")).session_id).toBe("cd");
    expect(existsSync(join(dir, "sub", ".claude"))).toBe(false);
    const fromSub = hook({ hook_event_name: "SessionStart", source: "compact", cwd: join(dir, "sub") }, env).ctx;
    expect(fromSub).toContain("Plan ");
    expect(fromSub).toBe(hook({ hook_event_name: "SessionStart", source: "compact" }, env).ctx);
  });

  it("SessionEnd writes the marker", () => {
    rmSync(marker());
    const r = hook({ hook_event_name: "SessionEnd", session_id: "abc" });
    expect(r.status).toBe(0);
    expect(JSON.parse(readFileSync(marker(), "utf8")).session_id).toBe("abc");
  });
});

describe("failure paths: exit 0, quiet, inside the budget", () => {
  it("a hanging gh is cut at 2 s and the card still renders", () => {
    fixture();
    const bin = join(dir, "fakebin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nsleep 30\n");
    chmodSync(join(bin, "gh"), 0o755);
    const r = hook({ hook_event_name: "SessionStart", source: "startup" }, { PATH: `${bin}:${process.env.PATH}` });
    expect(r.status).toBe(0);
    expect(r.ms).toBeLessThan(4000);
    expect(r.ctx).toContain("Branch feat/x");
    expect(r.ctx).not.toContain("Open PRs");
  });

  it("a working gh adds the open PRs", () => {
    fixture();
    const bin = join(dir, "fakebin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), "#!/bin/sh\necho '#9 Add the thing'\n");
    chmodSync(join(bin, "gh"), 0o755);
    expect(hook({ hook_event_name: "SessionStart", source: "startup" }, { PATH: `${bin}:${process.env.PATH}` }).ctx).toContain("Open PRs on this branch: #9 Add the thing.");
  });

  it("gh missing: skipped silently", () => {
    fixture();
    const r = hook({ hook_event_name: "SessionStart", source: "startup" }, { PATH: dirname_node() });
    expect(r.status).toBe(0);
    expect(r.ctx).not.toContain("Open PRs");
  });

  it("not a git repo: exits 0 and emits no card", () => {
    mkdirSync(join(dir, "docs"), { recursive: true });
    const r = hook({ hook_event_name: "SessionStart", source: "startup" }, { GIT_CEILING_DIRECTORIES: tmpdir() });
    expect(r.status).toBe(0);
    expect(r.ctx).not.toContain("<vault-card>");
  });

  it("a read-only folder: SessionEnd and SessionStart still exit 0", () => {
    fixture();
    mkdirSync(join(dir, ".claude"), { recursive: true });
    chmodSync(join(dir, ".claude"), 0o555);
    try {
      expect(hook({ hook_event_name: "SessionEnd", session_id: "x" }).status).toBe(0);
      expect(hook({ hook_event_name: "SessionStart", source: "startup" }, { SEMANTIC_MEMORY_CARD_NO_GH: "1" }).status).toBe(0);
    } finally { chmodSync(join(dir, ".claude"), 0o755); }
    expect(existsSync(marker())).toBe(false);
  });
});

function dirname_node() { return resolve(process.execPath, ".."); }
