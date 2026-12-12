#!/usr/bin/env node
// The plugin's own MCP servers (.claude-plugin/plugin.json mcpServers, v1.34): `plugin-server.js vault|docs`.
// Dependency-free until it hands over to the real server: Claude Code (2.1.340) installs no npm dependencies for an
// npm-sourced plugin, so the first start installs them into ${CLAUDE_PLUGIN_DATA} and links them into the plugin root.
// Standing down (the project's .mcp.json has its own semantic server) or still installing: a server with no tools,
// which connects cleanly in /mcp, instead of an exit, which shows as failed.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginSources } from "../hooks/reconcile.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
// Claude Code (2.1.340) gave up on a server that has not answered initialize after ~5 s ("version negotiation probe timed
// out"; 2.1.346 waits ~27 s), so a longer install leaves this start on the stub and the next start serves.
const WAIT_MS = Number(process.env.SEMANTIC_MEMORY_DEPS_WAIT_MS ?? 3_000);
const STALE_LOCK_MS = 10 * 60_000;

const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };

// Minimal MCP over stdio (newline-delimited JSON-RPC): initialize, an empty tools/list, ping.
export function stub(instructions) {
  let buf = "";
  const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
  process.stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined) continue; // notification
      if (m.method === "initialize") {
        send({ id: m.id, result: {
          protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "semantic-memory", version: pkg.version },
          ...(instructions ? { instructions } : {}),
        } });
      } else if (m.method === "tools/list") send({ id: m.id, result: { tools: [] } });
      else if (m.method === "ping") send({ id: m.id, result: {} });
      else send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
    }
  });
}

// The dependencies, without the package's own scripts (its postinstall registers hooks in a project).
const manifest = () =>
  JSON.stringify({ name: "semantic-memory-plugin-deps", private: true, dependencies: pkg.dependencies }, null, 2) + "\n";

function depsReady(data) {
  return read(join(data, "package.json")) === manifest() && read(join(data, "install.status"))?.trim() === "0";
}

// One install at a time across sessions (a lock dir); it outlives this process, so a slow first install finishes.
// shortcut: POSIX sh only; on Windows use the npm install + .mcp.json route.
function startInstall(data) {
  const lock = join(data, ".installing");
  mkdirSync(data, { recursive: true });
  try {
    mkdirSync(lock);
  } catch {
    if (Date.now() - statSync(lock).mtimeMs < STALE_LOCK_MS) return; // another session is installing
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock);
  }
  writeFileSync(join(data, "package.json"), manifest());
  rmSync(join(data, "install.status"), { force: true });
  // ONNXRUNTIME_NODE_INSTALL=skip: no 260 MB CUDA/TensorRT download. Then drop the other platforms' binaries (~245 MB).
  // A prune failure is only logged: the install still works, just bigger.
  const child = spawn("sh", ["-c", 'npm install --omit=dev --no-audit --no-fund > install.log 2>&1; s=$?; [ $s = 0 ] && node "$PRUNE" node_modules >> install.log 2>&1; echo $s > install.status; rmdir .installing'], {
    cwd: data, detached: true, stdio: "ignore",
    env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: "skip", PRUNE: join(root, "bin", "prune-ort.js") },
  });
  child.on("error", (e) => { // no sh: record a failure instead of crashing the server
    writeFileSync(join(data, "install.log"), `could not start sh: ${e.message}\n`);
    writeFileSync(join(data, "install.status"), "127\n");
    rmSync(lock, { recursive: true, force: true });
  });
  child.unref();
}

// null once the dependencies resolve from the plugin folder; else what the server tells Claude instead of its tools.
async function ensureDeps(key) {
  const link = join(root, "node_modules");
  if (existsSync(link)) return null;
  const data = process.env.CLAUDE_PLUGIN_DATA;
  if (!data) return "semantic-memory: CLAUDE_PLUGIN_DATA is not set, so the plugin server cannot install its dependencies.";
  if (!depsReady(data)) {
    startInstall(data);
    for (const until = Date.now() + WAIT_MS; Date.now() < until && !depsReady(data); ) await new Promise((r) => setTimeout(r, 500));
  }
  if (!depsReady(data)) {
    const status = read(join(data, "install.status"))?.trim();
    const log = join(data, "install.log");
    return status && status !== "0"
      ? `semantic-memory ${pkg.version} could not install its dependencies (npm exit ${status}; log: ${log}). ` +
          `It retries on the next start: tell the user, then reconnect plugin:semantic-memory:${key} in /mcp.`
      : `semantic-memory ${pkg.version} is installing its dependencies (first start after an install or upgrade; ` +
          `log: ${log}). Its tools appear once that finishes: tell the user to reconnect ` +
          `plugin:semantic-memory:${key} in /mcp in a minute or two.`;
  }
  if (!existsSync(link)) rmSync(link, { force: true }); // a dangling link left by a wiped data dir; re-checked, the other server may have just linked it
  try { symlinkSync(join(data, "node_modules"), link, "dir"); } catch (e) { if (e.code !== "EEXIST") throw e; } // vault and docs start together
  return null;
}

async function main() {
  const key = process.argv[2];
  const project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const source = pluginSources(project, { ...process.env, CLAUDE_PLUGIN_ROOT: process.env.CLAUDE_PLUGIN_ROOT || root })
    .find((s) => s.key === key);
  if (!source && key !== "vault") return stub(); // docs: the project's .mcp.json serves it, or there is no .documentation
  // The vault server installs the dependencies even when standing down: the plugin's CLI needs them
  // (normalize-config --to-plugin, the hooks' searches).
  const notReady = await ensureDeps(key);
  if (!source) return stub(); // the project's .mcp.json serves it
  if (notReady) return stub(notReady);

  if (!source.readOnly) mkdirSync(source.path, { recursive: true });
  // The shared daemon serves the session by default (v1.36); SEMANTIC_MEMORY_SHARED=0 gives it a dedicated server as before.
  if (process.env.SEMANTIC_MEMORY_SHARED !== "0") return (await import("./shared-bridge.js")).bridge({ notes: source.path, readOnly: source.readOnly });
  process.argv = [process.argv[0], join(root, "bin", "semantic-memory"), "serve", "--notes", source.path, ...(source.readOnly ? ["--read-only"] : [])];
  await import("../dist/cli/index.js");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    process.stderr.write(`[semantic-memory] plugin server: ${e?.stack || e}\n`);
    stub(`semantic-memory plugin server failed to start: ${e?.message || e}`);
  });
}
