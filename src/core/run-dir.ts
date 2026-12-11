import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where the shared daemon's socket and log live. `SEMANTIC_MEMORY_RUN_DIR` wins, so every test and harness run
 * (test/clean-env.ts, the eval driver, scripts/) works in a directory of its own and can never reach, or be
 * reached by, a live daemon of this machine.
 */
export function runDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SEMANTIC_MEMORY_RUN_DIR) return env.SEMANTIC_MEMORY_RUN_DIR;
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "semantic-memory");
  return join(homedir(), ".semantic-sidekick", "run");
}
