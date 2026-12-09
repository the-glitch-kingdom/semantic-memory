// `normalize-config --to-plugin` (v1.34): move a project from .mcp.json servers to the plugin's own servers.
// Removes the .mcp.json entries that run this package for ./.claude/.vault or ./.documentation, and adds the
// plugin-named twin of every project permission rule that names a removed server (old rules stay, so a teammate on
// an older version keeps working).
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const PLUGIN_TOOL_PREFIX = "mcp__plugin_semantic-memory_";
const OURS = /@theglitchking\/semantic-(memory|sidekick)|bin\/semantic-(memory|sidekick)\b/;

export interface PluginMigration {
  mcpServers: Record<string, unknown>; // .mcp.json mcpServers after the move
  removed: { name: string; key: "vault" | "docs" }[];
  kept: { name: string; why: string }[]; // semantic-* entries left in place (the plugin keeps standing down while any remain)
  settings: { path: string; data: any; added: string[] }[]; // settings files that gain rules
}

const readJson = (p: string): any => {
  try {
    const raw = readFileSync(p, "utf8");
    return raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export function planPluginMigration(projectRoot: string, servers: Record<string, any>): PluginMigration {
  const folders = { vault: resolve(projectRoot, ".claude/.vault"), docs: resolve(projectRoot, ".documentation") };
  const mcpServers = { ...servers };
  const removed: PluginMigration["removed"] = [];
  const kept: PluginMigration["kept"] = [];
  for (const [name, entry] of Object.entries(servers)) {
    const args: string[] = Array.isArray(entry?.args) ? entry.args.map(String) : [];
    const i = args.indexOf("--notes");
    if (!/^semantic-/.test(name) || i < 0 || !args[i + 1]) continue;
    const notes = resolve(projectRoot, args[i + 1]);
    const key = (Object.keys(folders) as ("vault" | "docs")[]).find((k) => folders[k] === notes);
    const extra = args.filter((a, j) => a.startsWith("--") && a !== "--notes" && a !== "--read-only" && j !== i + 1);
    const why = !key
      ? `serves ${args[i + 1]}, which the plugin does not`
      : !OURS.test(JSON.stringify([entry.command, ...args]))
        ? "does not run @theglitchking/semantic-memory"
        : extra.length
          ? `has flags the plugin server does not pass: ${extra.join(" ")}`
          : null;
    if (why || !key) kept.push({ name, why: why ?? "" });
    else {
      removed.push({ name, key });
      delete mcpServers[name];
    }
  }
  const settings: PluginMigration["settings"] = [];
  for (const file of ["settings.json", "settings.local.json"]) {
    const path = join(projectRoot, ".claude", file);
    const data = existsSync(path) ? readJson(path) : null;
    if (!data?.permissions) continue;
    const added: string[] = [];
    for (const list of ["allow", "ask", "deny"]) {
      const rules: unknown = data.permissions[list];
      if (!Array.isArray(rules)) continue;
      for (const rule of [...rules]) {
        const r = removed.find((x) => rule === `mcp__${x.name}` || String(rule).startsWith(`mcp__${x.name}__`));
        if (!r) continue;
        const twin = PLUGIN_TOOL_PREFIX + r.key + String(rule).slice(`mcp__${r.name}`.length);
        if (!rules.includes(twin)) { rules.push(twin); added.push(twin); }
      }
    }
    if (added.length) settings.push({ path, data, added });
  }
  return { mcpServers, removed, kept, settings };
}
