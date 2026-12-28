import { execFileSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

/**
 * This repo's `.documentation` and the clock, both as of the commit the real-corpus floors were measured on (one day after the
 * long-term ones). On the live docs and today's date the scores moved with every doc edit and, as docs decay, with every day.
 * scripts/gate-release.sh still compares releases on the live docs. Read from git history, so a shallow clone cannot run it.
 */
const COMMIT = "e2758945b1913e171ab3df8fca443613f1ae91dd";
const NOW = new Date("2026-11-11T23:00:05Z");

/** A temp folder holding `.documentation`; the caller removes it. */
export async function frozenDocs(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "sp-frozen-docs-"));
  const tar = execFileSync("git", ["archive", COMMIT, ".documentation"], { cwd: join(import.meta.dirname, "..", ".."), maxBuffer: 256 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", root], { input: tar });
  return root;
}

/** Date only: timers keep running. Undo with vi.useRealTimers(). */
export const freezeClock = () => vi.useFakeTimers({ toFake: ["Date"], now: NOW });
