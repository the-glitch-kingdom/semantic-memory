import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatContextBlock, isIdentifierShaped, isProjectLookup } from "../../hooks/vault-context.js";

interface Row { id: string; prompt: string; top: number; label: string }
const load = (f: string): Row[] =>
  readFileSync(new URL(`../retrieval-eval/${f}`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("//"))
    .map((l) => JSON.parse(l));

describe("isProjectLookup (prompt classifier)", () => {
  const lookups = [
    "how does the shared daemon pick its socket path?",
    "where is the default location of the index folder",
    "do we have a plan to create this plugin yet?",
    "ok, does the decision record include monitoring and logging?",
    "another question for you. is hewtd optimized for ADR work?",
    "so langchain is how we are able to pick other models than just anthropic?",
    "what command will i need to run to generate the new password?",
  ];
  const notLookups = [
    "merge it and proceed.",
    "ok, thanks",
    "yes, go with option 1",
    "1. approved. 2. approved. 3. approved.",
    "ok, can you investigate these please?",
    "can you look at the git issues and list them?",
    "let's make a persistent plan for this and implement it",
    "are you using semantic-memory much of this?",
    "load developer skill",
    "hi",
  ];
  it.each(lookups)("keeps %s", (p) => expect(isProjectLookup(p)).toBe(true));
  it.each(notLookups)("skips %s", (p) => expect(isProjectLookup(p)).toBe(false));

  // The labelled sets are the measurement (notes.md "Eval results: Phase 9"); these floors catch a regression with
  // the one-case slack a 30-prompt class needs. Dev tuned the rules, held-out was labelled after they were frozen.
  for (const [name, file, minKept, minCut] of [
    ["dev", "injection-prompts.jsonl", 27, 0.78],
    ["held-out", "injection-prompts-heldout.jsonl", 27, 0.83],
  ] as const) {
    it(`labelled ${name} set: keeps the useful lookups and cuts non-lookups`, () => {
      const rows = load(file);
      const useful = rows.filter((r) => r.label === "lookup-useful");
      const non = rows.filter((r) => r.label === "not-lookup");
      expect(useful.filter((r) => isProjectLookup(r.prompt)).length).toBeGreaterThanOrEqual(minKept);
      expect(non.filter((r) => !isProjectLookup(r.prompt)).length / non.length).toBeGreaterThanOrEqual(minCut);
    });
  }
});

describe("'Not in the docs' only for identifier-shaped terms", () => {
  it.each(["code_mode", "GraphBuilder", "src/core/x.ts", "a.b.c", "GATE_TMP", "fn(x"])("%s is an identifier", (t) => expect(isIdentifierShaped(t)).toBe(true));
  it.each(["seperate", "ahh", "reboot", "Amy", "noone"])("%s is not", (t) => expect(isIdentifierShaped(t)).toBe(false));

  const hit = { path: "a.md", score: 0.6, snippet: "x" };
  it("drops typos and filler words from the line, keeps identifiers", () => {
    const block = formatContextBlock("prompt", "q", [{ ...hit, missing_terms: ["seperate", "code_mode"] }]);
    expect(block).toContain("Not in the docs: `code_mode`");
    expect(block).not.toContain("seperate");
  });
  it("omits the line when no missing term is identifier-shaped", () => {
    const block = formatContextBlock("prompt", "q", [{ ...hit, missing_terms: ["ahh", "seperate"] }]);
    expect(block).not.toContain("Not in the docs");
    expect(block).toContain("Instructions: Apply cite-or-deflect");
  });
});

describe("score floor", () => {
  it("SEMANTIC_MEMORY_INJECT_MIN_SCORE moves the floor; the default stays 0.35", async () => {
    const hits = [{ path: "a.md", score: 0.4, snippet: "x" }];
    expect(formatContextBlock("prompt", "q", hits)).toContain("a.md");
    vi.stubEnv("SEMANTIC_MEMORY_INJECT_MIN_SCORE", "0.45");
    vi.resetModules();
    const m = await import("../../hooks/vault-context.js");
    expect(m.formatContextBlock("prompt", "q", hits)).toBe("");
    vi.unstubAllEnvs();
  });
});

describe("hook: SEMANTIC_MEMORY_INJECT_FILTER=1", () => {
  it("emits nothing for a directive without searching, and searches when the filter is off", () => {
    const dir = mkdtempSync(join(tmpdir(), "inject-filter-"));
    try {
      mkdirSync(join(dir, "vault"), { recursive: true });
      writeFileSync(join(dir, "vault", "README.md"), "# seed\nbody\n");
      const run = (prompt: string, filter: string) =>
        spawnSync("node", [new URL("../../hooks/vault-context.js", import.meta.url).pathname], {
          input: JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: dir, prompt }),
          encoding: "utf8",
          cwd: dir,
          env: { ...process.env, SIDEKICK_VAULT_PATH: join(dir, "vault"), SEMANTIC_MEMORY_INJECT_FILTER: filter, SIDEKICK_DEBUG: "1", SEMANTIC_MEMORY_INJECT_MIN_SCORE: "0.01" },
          timeout: 60_000,
        });
      const on = run("ok, merge it and proceed with the release please", "1");
      expect(on.stdout).not.toContain("vault-context");
      expect(on.stderr).toContain("not a project lookup");
      const off = run("ok, merge it and proceed with the release please", "0");
      expect(off.stderr).not.toContain("not a project lookup");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
