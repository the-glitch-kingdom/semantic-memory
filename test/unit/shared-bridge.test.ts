import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS stub
import { runDir as stubRunDir, socketPath } from "../../bin/shared-bridge.js";
import { runDir } from "../../src/core/run-dir.js";
import { parseHello } from "../../src/mcp/daemon.js";

describe("shared-bridge helpers", () => {
  it.each([
    [{ SEMANTIC_MEMORY_RUN_DIR: "/r", XDG_RUNTIME_DIR: "/x" }],
    [{ XDG_RUNTIME_DIR: "/x" }],
    [{}],
  ])("the stub and the daemon resolve the same run directory (%o)", (env) => {
    expect(stubRunDir(env)).toBe(runDir(env));
  });

  it("the socket name carries the version and the install root", () => {
    const env = { SEMANTIC_MEMORY_RUN_DIR: "/r" };
    expect(socketPath("1.36.0", env, "/a")).toBe(socketPath("1.36.0", env, "/a"));
    expect(socketPath("1.36.1", env, "/a")).not.toBe(socketPath("1.36.0", env, "/a"));
    expect(socketPath("1.36.0", env, "/b")).not.toBe(socketPath("1.36.0", env, "/a"));
    expect(socketPath("1.36.0", env, "/a")).toMatch(/^\/r\/d-[0-9a-f]{16}\.sock$/);
  });
});

describe("parseHello", () => {
  it("keeps well-typed fields and drops the rest", () => {
    const h = parseHello(JSON.stringify({ notes: "/n", project: "/p", readOnly: true, model: 3, pooling: "mean", workers: "x", extra: 1 }));
    expect(h).toEqual({ notes: "/n", options: { projectRoot: "/p", readOnly: true, pooling: "mean" } });
  });
  it.each(["not json", "[]", '{"notes":"rel/path"}', '{"notes":5}', '{"notes":"/n","project":"rel"}'])("refuses %s", (line) => {
    expect(parseHello(line)).toBeNull();
  });
});
