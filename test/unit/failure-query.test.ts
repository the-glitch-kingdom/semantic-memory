import { describe, it, expect } from "vitest";
import {
  failureQuery, errorSignal, commandVerbs, phraseWords, factPhraseText, sharedErrorPhrase, commandPrograms, failureEvidence, noErrorText,
} from "../../src/core/failure-query.js";

describe("commandVerbs", () => {
  it("keeps program + subcommand per segment, dropping cd/env noise", () => {
    expect(commandVerbs("cd ~/repo && git push origin main")).toBe("git push origin");
    expect(commandVerbs("NODE_ENV=test npm run build | tee log")).toBe("npm run build, tee log");
    expect(commandVerbs("pkill -f 'node server.js'")).toBe("pkill -f");
    expect(commandVerbs("/usr/bin/python3 -m pytest tests/")).toBe("python3 -m pytest");
  });

  it("handles empty input", () => {
    expect(commandVerbs("")).toBe("");
  });
});

describe("errorSignal", () => {
  it("strips paths to basenames, ids, timestamps, hex and long numbers", () => {
    const s = errorSignal(
      "2026-10-24T18:14:09.243Z ERROR open /home/u/proj/src/app/config.yaml: no such file (pid 123456, req 3f2b8c1e-9d4a-4f6b-8e2c-1a7d9b3e5f0c, sha 733bc75a1f)"
    );
    expect(s).toContain("ERROR open config.yaml: no such file");
    expect(s).not.toContain(" :");
    for (const gone of ["2026-10-24", "/home/u", "123456", "3f2b8c1e", "733bc75a1f"]) expect(s).not.toContain(gone);
  });

  it("keeps the error lines and the exit code, drops stack frames and chatter", () => {
    const s = errorSignal(
      ["Exit code 144", "starting worker", "Traceback (most recent call last):", '  File "/x/y/z.py", line 3, in <module>', "    at Object.<anonymous> (/a/b.js:1:1)", "PermissionError: [Errno 13] Permission denied"].join("\n")
    );
    expect(s).toContain("Exit code 144");
    expect(s).toContain("Permission denied");
    expect(s).not.toContain("starting worker");
    expect(s).not.toContain("line 3");
    expect(s).not.toContain("Object.<anonymous>");
  });

  it("falls back to the first lines when nothing looks like an error", () => {
    expect(errorSignal("weird output\nsecond")).toBe("weird output\nsecond");
  });

  it("strips ANSI colors, URL paths and redaction marks", () => {
    const s = errorSignal("\x1b[31merror\x1b[0m: GET https://api.example.com/v1/items?id=9 returned 403 [REDACTED]");
    expect(s).toBe("error: GET api.example.com returned 403");
  });

  it("caps the length and dedupes repeated lines", () => {
    const s = errorSignal(Array(50).fill("error: same thing").join("\n") + "\n" + "error: " + "x".repeat(1000));
    expect(s).toBe("error: same thing");
  });
});

describe("failureQuery", () => {
  it("joins verbs and signal", () => {
    expect(failureQuery("Exit code 144\nTerminated", "pkill -f vite")).toBe("pkill -f vite: Exit code 144");
  });

  it("tolerates missing parts", () => {
    expect(failureQuery("", "git status")).toBe("git status");
    expect(failureQuery("fatal: not a git repository", "")).toBe("fatal: not a git repository");
  });
});

// v1.37 (#125): the evidence gate. Invented fixtures only (the labelled failure set is private).
describe("phraseWords", () => {
  it("lowercases and drops paths, hashes and numbers", () => {
    expect(phraseWords("Error: /home/u/app/src/x.ts:12 failed at deadbeef1 with 404")).toEqual(["error", "failed", "at", "with"]);
  });
});

describe("factPhraseText", () => {
  it("keeps the body and the symptoms lines, not the rest of the frontmatter", () => {
    const t = factPhraseText("---\ntitle: Port clash\ntags: [vite]\nsymptoms:\n  - \"address already in use\"\n---\n# Port clash\nbody text\n");
    expect(t).toContain("body text");
    expect(t).toContain("address already in use");
    expect(t).not.toContain("tags");
  });
  it("returns text without frontmatter unchanged", () => {
    expect(factPhraseText("# Just a body")).toBe("# Just a body");
  });
});

describe("sharedErrorPhrase", () => {
  const fact = "When the dev server starts twice you get Error: Port 5173 is already in use. Stop the old one first.";
  it("finds a run of five error words in the fact, numbers ignored", () => {
    expect(sharedErrorPhrase("Error: Port 3000 is already in use\n    at Server.listen (net.js:1:1)", fact)).toBe("error port is already in");
  });
  it("needs two words that are not stopwords", () => {
    expect(sharedErrorPhrase("it is not in the", "it is not in the list")).toBeNull();
  });
  it("skips stack frames", () => {
    expect(sharedErrorPhrase("boom\n    at Server.listen the dev server starts twice", fact)).toBeNull();
  });
  it("is null for a topic match without a shared run", () => {
    expect(sharedErrorPhrase("Error: Cannot find module 'vite'", fact)).toBeNull();
  });
  it("honours the run length", () => {
    expect(sharedErrorPhrase("port is already in use", fact, 6)).toBeNull();
    expect(sharedErrorPhrase("port is already in use", fact, 4)).toBe("port is already in");
  });
});

describe("commandPrograms", () => {
  it("lists each segment's program once, without cd, env or paths", () => {
    expect(commandPrograms("cd x && FOO=1 /usr/bin/pkill -f vite; npm run dev | tee log; pkill y")).toEqual(["pkill", "npm", "tee"]);
  });
});

describe("failureEvidence", () => {
  const pkill = "pkill -f with a pattern from your own command line kills the calling shell, which fails with Exit code 144.";
  it("prefers the shared phrase", () => {
    expect(failureEvidence("Error: Port 1 is already in use", "npm run dev", "Error: Port 5173 is already in use")).toBe('"error port is already in"');
  });
  it("matches a bare exit code that the fact names with the program", () => {
    expect(failureEvidence("Exit code 144", "pkill -f 'vite --port 5173'; npm run dev", pkill)).toBe("pkill, exit code 144");
  });
  it("rejects exit codes 1 and 2, another code, or another program", () => {
    expect(failureEvidence("Exit code 1", "pkill -f vite", "pkill exits with exit code 1")).toBeNull();
    expect(failureEvidence("Exit code 137", "pkill -f vite", pkill)).toBeNull();
    expect(failureEvidence("Exit code 144", "docker stop x", pkill)).toBeNull();
  });
  it("a ugrep fact does not show for an npm failure", () => {
    const ugrep = "ugrep needs -Q to search for a literal string; without it the pattern is a regex and npm-style ranges fail with Exit code 141.";
    expect(failureEvidence("npm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree", "npm install", ugrep)).toBeNull();
    expect(failureEvidence("Exit code 141", "npm install", ugrep)).toBeNull(); // same code, another program
    expect(failureEvidence("Exit code 141", "ugrep -r 'a[1-2]' .", ugrep)).toBe("ugrep, exit code 141");
  });
  it("does not take a program inside another word", () => {
    expect(failureEvidence("Exit code 144", "kill 12", "pkill -f fails with Exit code 144")).toBeNull();
  });
});

describe("noErrorText", () => {
  it("is true for short errors and bare exit codes 1 and 2", () => {
    expect(noErrorText("Exit code 1")).toBe(true);
    expect(noErrorText(" Exit code 2 ")).toBe(true);
    expect(noErrorText("failed")).toBe(true);
    expect(noErrorText("Exit code 144")).toBe(false);
    expect(noErrorText("fatal: not a git repository")).toBe(false);
  });
});
