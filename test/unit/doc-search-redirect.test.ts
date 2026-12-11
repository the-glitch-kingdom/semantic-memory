import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, bashSearchArgs, bashPattern, classifyPattern, grepOutcome } from "../../hooks/doc-search-redirect.js";

// v1.36: a prose grep of an indexed docs folder gets the nearest docs as context after it ran; nothing is ever denied.
describe("doc search redirect (PostToolUse)", () => {
  let repo: string;
  let n = 0;
  const sid = () => `s${++n}`;
  const none = { mode: "files_with_matches", numFiles: 0, filenames: [] as string[] };
  const grep = (path: string | undefined, extra: object = {}, response: object = none, pattern = "rotate the signing key") => ({
    hook_event_name: "PostToolUse", tool_name: "Grep", cwd: repo, session_id: sid(), tool_input: { pattern, ...(path ? { path } : {}), ...extra }, tool_response: response,
  });
  const bash = (command: string, stdout = "", extra: object = {}) => ({
    hook_event_name: "PostToolUse", tool_name: "Bash", cwd: repo, session_id: sid(), tool_input: { command }, tool_response: { stdout, returnCodeInterpretation: stdout ? undefined : "No matches found" }, ...extra,
  });
  const hits = [
    { path: "runbooks/keys.md", score: 0.71, snippet: "Rotate\n the signing   keys quarterly.", no_strong_match: false },
    { path: "archive/old.md", score: 0.6, snippet: "old" },
    { path: "features/auth.md", score: 0.5, snippet: "Auth." },
  ];
  const calls: string[] = [];
  const search = async (_root: string, _src: unknown, q: string) => (calls.push(q), hits);
  const run = (input: object, env: Record<string, string> = {}) => decide(input, env, search);
  const env = {};

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "sm-redirect-"));
    await mkdir(join(repo, ".documentation", "features"), { recursive: true });
    await mkdir(join(repo, ".claude", ".vault"), { recursive: true });
    await mkdir(join(repo, "src"));
    await writeFile(join(repo, ".documentation", "features", "auth.md"), "# Auth\n");
    await writeFile(
      join(repo, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "semantic-memory": { command: "node", args: ["x.mjs", "--notes", "./.claude/.vault"] },
          "semantic-memory-docs": { command: "node", args: ["x.mjs", "--notes", "./.documentation", "--read-only"] },
          playwright: { command: "npx", args: ["@playwright/mcp"] },
        },
      })
    );
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("steers a zero-match prose grep (Grep tool, Bash, compound Bash failure) with the top hits, never archive/", async () => {
    for (const input of [
      grep(".documentation"),
      bash('grep -rn "rotate the signing key" .documentation | head'),
      bash("rg -l 'rotate the signing key' .documentation"),
      { ...bash('grep -r "rotate the signing key" .documentation && echo found'), hook_event_name: "PostToolUseFailure", error: "Exit code 1" },
    ]) {
      const ctx = await run(input);
      expect(ctx, JSON.stringify(input)).toContain("grep found nothing for this wording; these docs may use other words:");
      expect(ctx).toContain("`runbooks/keys.md` (score 0.71): Rotate the signing keys quarterly.");
      expect(ctx).toContain("`features/auth.md`");
      expect(ctx).not.toContain("archive/");
      expect(ctx).toContain("mcp__semantic-memory-docs__search_hybrid");
    }
  });

  it("adds nothing for an exact pattern, a matching grep in a small corpus, or a failure that is not a bare exit 1", async () => {
    calls.length = 0;
    expect(await run(grep(".documentation", {}, none, "keycloak"))).toBeNull();
    expect(await run(grep(".documentation", {}, none, "rotate_signing_key"))).toBeNull();
    expect(await run(grep(".documentation", {}, none, "rotate.*key"))).toBeNull();
    expect(await run(bash('grep -rn "ENOENT: no such file" .documentation'))).toBeNull();
    expect(await run(grep(".documentation", {}, { numFiles: 1, filenames: ["x.md"] }))).toBeNull(); // matched
    expect(await run(bash('grep -rn "rotate the signing key" .documentation', "a.md:1:rotate the signing key\n"))).toBeNull();
    expect(await run({ ...bash('grep -r "rotate the signing key" .documentation && cat nope'), hook_event_name: "PostToolUseFailure", error: "Exit code 1\ncat: nope: No such file" })).toBeNull();
    expect(await run({ ...bash('grep -r "rotate the signing key" .documentation'), hook_event_name: "PreToolUse" })).toBeNull();
    expect(calls).toEqual([]); // none of these reached the search
  });

  it("adds nothing for a grep of a folder that is not indexed, or of a single file", async () => {
    expect(await run(grep("src"))).toBeNull();
    expect(await run(grep(undefined))).toBeNull();
    expect(await run(grep(".documentation/features/auth.md"))).toBeNull();
    expect(await run(bash('rg -n "rotate the signing key" src/'))).toBeNull();
    expect(await run(bash("ls .documentation"))).toBeNull();
    expect(await run({ hook_event_name: "PostToolUse", tool_name: "Read", cwd: repo, tool_input: {}, tool_response: {} })).toBeNull();
  });

  it("skips when every hit is no_strong_match, when there are no hits, and when the search fails", async () => {
    const weak = async () => hits.map((h) => ({ ...h, no_strong_match: true }));
    expect(await decide(grep(".documentation"), env, weak)).toBeNull();
    expect(await decide(grep(".documentation"), env, async () => [])).toBeNull();
  });

  it("steers a large result only in a big corpus, and skips it when grep already hit the top file", async () => {
    const many = Array.from({ length: 60 }, (_, i) => `.documentation/features/f${i}.md:1:rotate the signing key`).join("\n");
    const loud = () => bash('grep -rn "rotate the signing key" .documentation', many);
    expect(await run(loud())).toBeNull(); // 1 doc: small corpus
    expect(await run(loud(), { SEMANTIC_MEMORY_STEER_BIG_CORPUS: "1" })).toContain("grep returned a lot for this wording");
    expect(await run(loud(), { SEMANTIC_MEMORY_STEER_BIG_CORPUS: "1", SEMANTIC_MEMORY_STEER_MAX_LINES: "100" })).toBeNull();
    const withTop = many + "\n.documentation/runbooks/keys.md:3:x";
    expect(await run(bash('grep -rn "rotate the signing key" .documentation', withTop), { SEMANTIC_MEMORY_STEER_BIG_CORPUS: "1" })).toBeNull();
  });

  it("is off with the env switch, the repo config, in outage-silence, and inside a skill-loop review", async () => {
    expect(await run(grep(".documentation"), { SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT: "0" })).toBeNull();
    expect(await run(grep(".documentation"), { SEMANTIC_MEMORY_REVIEWER: "1" })).toBeNull();
    await mkdir(join(repo, ".claude", ".semantic-memory"), { recursive: true });
    await writeFile(join(repo, ".claude", ".semantic-memory", "config"), "skill_loop: on\ndoc_search_redirect: off\n");
    expect(await run(grep(".documentation"))).toBeNull();
    await writeFile(join(repo, ".claude", ".semantic-memory", "config"), "doc_search_redirect: on\n");
    expect(await run(grep(".documentation"))).toBeTruthy();
    await writeFile(join(repo, ".claude", ".semantic-memory", "mode"), "outage-silence");
    expect(await run(grep(".documentation"))).toBeNull();
  });

  it("adds nothing in a repo with no semantic-* server (the advice would name a missing tool)", async () => {
    await writeFile(join(repo, ".mcp.json"), JSON.stringify({ mcpServers: { playwright: { command: "npx", args: [] } } }));
    expect(await run(grep(".claude/.vault"))).toBeNull();
    expect(await run(grep(".documentation"))).toBeNull();
    await rm(join(repo, ".mcp.json"));
    expect(await run(grep(".claude/.vault"))).toBeNull();
  });

  it("classifies a pattern: identifiers, paths, regex and quoted errors are exact; plain words are prose", () => {
    const table: [string, string][] = [
      ["keycloak", "exact"], ["rotate_signing_key", "exact"], ["rotateSigningKey", "exact"], ["src/core/x.ts", "exact"], ["a.b.c", "exact"],
      ["rotate.*key", "exact"], ["foo|bar", "exact"], ["^import", "exact"], ["\\bkey\\b", "exact"], ["ENOENT: no such file", "exact"],
      ['"Cannot read" x', "exact"], ["TODO(me) fix", "exact"], ["", "exact"],
      ["rotate the signing key", "prose"], ["how do we deploy", "prose"], ["cross-project dedupe", "prose"], ["don't block", "prose"],
    ];
    for (const [p, want] of table) expect(classifyPattern(p), p).toBe(want);
  });

  it("reads the pattern and the outcome out of a grep", () => {
    expect(bashPattern('rg -n "rotate the key" docs | head')).toBe("rotate the key");
    expect(bashPattern("cd x && grep -ri -e 'two words' .documentation")).toBe("two words");
    expect(bashPattern("git grep -n foo -- docs")).toBe("foo");
    expect(bashPattern("ls")).toBeNull();
    expect(grepOutcome({ tool_name: "Grep", tool_response: { numFiles: 0, filenames: [], content: "" } })).toMatchObject({ zero: true });
    expect(grepOutcome({ tool_name: "Grep", tool_response: { numFiles: 2, filenames: ["a.md", "b.md"] } })).toMatchObject({ zero: false, lines: 2 });
    expect(grepOutcome({ tool_name: "Bash", tool_response: { stdout: "", returnCodeInterpretation: "No matches found" } })).toMatchObject({ zero: true });
    expect(grepOutcome({ tool_name: "Bash", tool_response: { stdout: "" } })).toMatchObject({ zero: true }); // egrep: no interpretation
    expect(grepOutcome({ tool_name: "Bash", hook_event_name: "PostToolUseFailure", error: "Exit code 2\nbad" })).toBeNull();
  });

  it("parses the search arguments of each segment of a command", () => {
    expect(bashSearchArgs('FOO=1 rg -n "ab" docs && grep -r x .documentation; ls')).toEqual(["ab", "docs", "x", ".documentation"]);
    expect(bashSearchArgs("ls -la | wc -l")).toEqual([]);
  });
});
