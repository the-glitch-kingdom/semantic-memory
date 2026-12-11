import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// v1.36: the real PostToolUse / PostToolUseFailure hook process, as Claude Code runs it: JSON on stdin, additionalContext on stdout.
// The search is a stub CLI at the project-local bin path the hook looks for first, so no model loads.
const HOOK = join(resolve(fileURLToPath(new URL(".", import.meta.url)), "..", ".."), "hooks", "doc-search-redirect.js");

describe("doc-search-redirect hook process", () => {
  let repo: string;
  const run = (input: object, extraEnv: Record<string, string> = {}) => {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT: "", ...extraEnv } });
    return { status: r.status, out: r.stdout.trim(), ms: Date.now() - t0 };
  };
  const base = () => ({ session_id: "s1", cwd: repo });
  const prose = "rotate the signing key";

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "sm-redirect-hook-"));
    await mkdir(join(repo, ".documentation", "runbooks"), { recursive: true });
    await writeFile(join(repo, ".mcp.json"), JSON.stringify({ mcpServers: { "semantic-memory-docs": { command: "node", args: ["x", "--notes", "./.documentation", "--read-only"] } } }));
    const bin = join(repo, "node_modules", "@theglitchking", "semantic-memory", "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "semantic-memory"), `console.log(JSON.stringify([{ path: "runbooks/keys.md", score: 0.7, snippet: "Rotate keys quarterly." }]));\n`);
  });
  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("Grep success with no match: steers with the nearest docs, never denies", () => {
    const r = run({ ...base(), hook_event_name: "PostToolUse", tool_name: "Grep", tool_input: { pattern: prose, path: ".documentation" }, tool_response: { mode: "content", numFiles: 0, filenames: [], content: "", numLines: 0 } });
    expect(r.status).toBe(0);
    const out = JSON.parse(r.out).hookSpecificOutput;
    expect(out.hookEventName).toBe("PostToolUse");
    expect(out.additionalContext).toContain("grep found nothing for this wording");
    expect(out.additionalContext).toContain("`runbooks/keys.md`");
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecision).toBeUndefined();
  });

  it("Bash success (rg, no match), and Bash exit 1 in a compound command", () => {
    const ok = run({ ...base(), hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: `rg -n "${prose}" .documentation` }, tool_response: { stdout: "", stderr: "", returnCodeInterpretation: "No matches found" } });
    expect(JSON.parse(ok.out).hookSpecificOutput.additionalContext).toContain("`runbooks/keys.md`");
    const failed = run({ ...base(), hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: `grep -r "${prose}" .documentation && echo hit` }, error: "Exit code 1" });
    expect(JSON.parse(failed.out).hookSpecificOutput).toMatchObject({ hookEventName: "PostToolUseFailure" });
  });

  it("adds nothing for an exact pattern, a PreToolUse call, an off switch, or bad input; stays fast when it adds nothing", () => {
    const exact = { ...base(), hook_event_name: "PostToolUse", tool_name: "Grep", tool_input: { pattern: "keycloak", path: ".documentation" }, tool_response: { numFiles: 0, filenames: [] } };
    expect(run(exact)).toMatchObject({ status: 0, out: "" });
    expect(run({ ...exact, hook_event_name: "PreToolUse", tool_input: { pattern: prose, path: ".documentation" } }).out).toBe("");
    expect(run({ ...exact, tool_input: { pattern: prose, path: ".documentation" } }, { SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT: "0" }).out).toBe("");
    expect(run({ ...exact, tool_input: { command: "ls -la" }, tool_name: "Bash" }).ms).toBeLessThan(1000);
    const r = spawnSync(process.execPath, [HOOK], { input: "not json", encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });
});
