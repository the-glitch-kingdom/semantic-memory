# semantic-memory (formerly semantic-sidekick)

> A shelf is retrievable. A prosthesis is present.
> A vault is local. Memory is layered.

> **v1.0.0 rebrand** — `semantic-sidekick` → `semantic-memory`. The npm package, plugin name, MCP server name, and marketplace identity all change. **Internal storage layout (`.semantic-sidekick-index/`, `~/.semantic-sidekick/models/`) is preserved** — existing installs continue to read their indices and model caches without re-indexing or re-downloading. See [CHANGELOG.md](./CHANGELOG.md) for the full migration. The `bin/semantic-sidekick` command remains as an alias for `bin/semantic-memory` during the transition.

semantic-memory is the unified memory-layer plugin for Claude Code. **One MCP server, multiple typed corpora** (vault, code, plans, docs, research, project-map), a unified cross-corpus knowledge graph, conditional tool registration based on which corpora are active, in-process drift detection, and human↔code translation via the babel-fish glossary side-channel.

The original semantic-sidekick framing — activation / mode-routing / capture layer on top of [semantic-pages](https://github.com/TheGlitchKing/semantic-pages) — is preserved as the `vault` corpus's behavior. What's new in 1.0.0 is the multi-corpus architecture that absorbs documentation, code, plans, research, and babel-fish project-maps into the same MCP surface.

## Status

**v1.18.0** (next release; 1.8.0 is the latest on npm), package `@theglitchking/semantic-memory`. Per-version notes are in [CHANGELOG.md](./CHANGELOG.md) and `.documentation/changelog/`. Recent releases:

| Version | What it adds |
|---|---|
| **1.37.0** | Memory at the right moment (#125-#127, [changelog](.documentation/changelog/v1-37-0-right-moment.md)): a where-things-stand card at startup, resume and compaction (on; `SEMANTIC_MEMORY_SESSION_CARD=0`), opt-in notes before editing a cited file (`SEMANTIC_MEMORY_EDIT_HOOK=1`), and a failure hook that shows a fact only when it repeats the error's words (still opt-in) |
| **1.36.0** | One shared background server for all sessions of an install (#118, [upgrade guide](.documentation/deployment/upgrading-to-1-36.md)): N sessions cost one daemon plus about 105 MB each (3 sessions 0.92 GB against 2.64 GB), `hnsw-meta.json` without chunk text, grep steering on `PostToolUse` instead of a denied grep, opt-in per-prompt injection classifier (`SEMANTIC_MEMORY_INJECT_FILTER=1`), per-tool token spend in the eval (#121) |
| **1.35.0** | Memory footprint (#118) and eval graph arm (#119): one binary `embeddings.bin`, chunk text read from the docs, model loaded on first embed, opt-in int8 MiniLM (`--int8`), plugin install 500 MB smaller, `semantic-memory models`, `eval` graph arm and resource gates, same-name wikilinks resolve to the closest note, `compare-release.sh` and a same-index top-3 step in `gate:release`. Results are identical to 1.34.0; the 100 MB settled-RSS goal was not reached (see the changelog) |
| **1.25.0** | Abstention counts searchable docs and spelling variants (#78): hub-only names are flagged, `auto-fill` / `auto_fill` / `AutoFill` count as `autofill`, same flags over stdio, CLI and federation |
| **1.24.0** | Multi-doc recall (#76): `cov@k` and `dominance` in `eval`, multi-hub fixture and sets, `gate:release` checks multi @3/@8, `cov@3` and dominance; no ranking change (two attempts withdrawn, targets missed, see the changelog) |
| **1.23.0** | Abstention for product and tool names (#74): `missing_terms` flags absent names, `passing_terms` for names only mentioned in passing, same answer over stdio, CLI and federation, `gate:release` checks false flags |
| **1.22.0** | MCP metadata gap and long sections (#73): doc metadata installed with the vector index, 1000-char chunks with overlap (schema 11), `eval --via mcp`, `gate:release` checks the stdio path |
| **1.21.0** | Hub doc ranking (#71): grounding ranks by dead refs only (`drift_penalty` 1, `decay.code: false`), whole-doc chunk scored with the best section, PascalCase identifiers, `npm run gate:release` against the previous release |
| **1.18.0** | Query routing: `search_hybrid` labels each query `identifier`, `fact` or `flow` (`query_type`, `mode` override); flow questions get an ordered `reading_path` on result #1 |
| **1.17.0** | Section results: `section`, `anchor`, `code` on each result, `granularity`, copies and pointers fold into their owner (`also_in`), `read_note` `#anchor`; one-time re-embed on upgrade |
| **1.16.0** | Code graph: `code:` / `symbol:` nodes from hewtd's `.hewtd/graph.json` or code spans, drifted and dead cited files rank down (`grounding`), `entity` cards and `undocumented` names for identifier queries |
| **1.15.0** | Usage capture: a PostToolUse hook logs searches, reads and grep fallbacks; `semantic-memory gaps [--json]` reports what the docs missed (hewtd `gaps.v1`); `usage-set` builds an eval set from usage |
| **1.14.0** | Identifier abstention: a query naming an identifier no doc contains gets `no_strong_match` and `missing_terms` (MCP, CLI and hook) |
| **1.13.0** | `semantic-memory eval`: measure retrieval on your own vault (question sets, `eval generate`, `--baseline` / `--check` floors with a noise band) |
| **1.12.0** | Code, table cells and `snake_case` identifiers stay in the indexed text (one-time re-embed on upgrade), pooling and query prompt read from the embedding model's own config (`embedding.pooling`, `embedding.query_prompt`), git decay dates by the last body change |
| **1.11.0** | Notes with no `last_verified` age by their git date (opt out: `decay.missing_last_verified: fresh`), graph boost removed, `[stale: ...]` line in search text, `source` in the `decay` block |
| **1.9.0** | Retrieval and index quality (#41): `search_hybrid` fuses BM25 with vectors and boosts link neighbours, markdown links and typed edges in the graph, archived copies excluded, `confidence` and `no_strong_match`, a ~35% smaller payload, and an index that reconciles with the files before searching (no watcher, edits and offline changes are never stale) |
| **1.8.0** | Skill loop: the reviewer judges existing skills too (prefers updating, rejects duplicates, retires dead entries and whole skills); opt-in auto mode applies its own changes to learned skills (ledgered, rollback); hand-written skills only get suggestions |
| **1.7.2** | Sessions use the indexed docs: the prompt hook searches any `semantic-*` server and skips notifications and archived docs, a grep of an indexed folder is redirected once to the MCP search, `search_hybrid` skips tool search |
| **1.7.1** | Skill-loop queue fixes: temp-directory sessions skipped, `claude` found from cron, resumed sessions re-reviewed |
| **1.7.0** | The skill loop (learned skills between sessions) and jev mode, both opt-in |
| **1.6.1** | Release-audit fixes: invalid frontmatter stays body-only on every reindex, frontmatter `api_key:` values are masked, `--read-only` servers no longer expose `log_event` |
| **1.6.0** | Opt-in fact lookup on failed commands (`PostToolUseFailure`), `eval-failures` |
| **1.5.3** | Secret redaction at every write point, `lint_vault({checks: ["secrets"]})` |
| **1.5.2** | Docs stay fresh: a stale cache is rebuilt at startup, the file watcher works, one bad doc no longer stops indexing, hooks search every `semantic-*` server, capture prompts per session |

## Quickstart as a Claude Code plugin

```bash
# Add the marketplace (from git)
/plugin marketplace add https://github.com/TheGlitchKing/semantic-memory

# Install the plugin
/plugin install semantic-memory@semantic-memory-marketplace
```

On install:
- The plugin serves the MCP server itself (v1.34): `plugin:semantic-memory:vault` for `.claude/.vault` and, when `.documentation/` exists, `plugin:semantic-memory:docs` for it `--read-only` (tools `mcp__plugin_semantic-memory_vault__*` / `…_docs__*`). `/plugin` update upgrades hooks and server together. The first start after an install installs the server's npm dependencies (Claude Code does not), so it may show no tools until you reconnect it in `/mcp`. A project whose `.mcp.json` already has a `semantic-*` server keeps it and the plugin's servers stand down; `/normalize-config --to-plugin` moves it over. Switch the plugin server off for one project in `/mcp`.
- Skills (`vault-first`, `research-mode`, `outage-silence`, `semantic-first`) and commands (`/mode`, `/vault`, `/healthcheck`, `/contract`, `/status`, `/update`, `/policy`, `/relink`, `/normalize-config`) become available.
- Hooks register from `hooks/hooks.json`: `SessionStart` (since 1.37 a where-things-stand card on startup, resume and compaction; `SEMANTIC_MEMORY_SESSION_CARD=0` turns it off), `UserPromptSubmit`, `Stop` and `SessionEnd`, plus `PostToolUseFailure`, which does nothing unless `SEMANTIC_MEMORY_FAILURE_HOOK=1`, `PreToolUse` (Edit, Write, MultiEdit), which shows the facts and docs citing the file only with `SEMANTIC_MEMORY_EDIT_HOOK=1` and never denies, and `PostToolUse` (Grep, Bash), which adds the top 3 semantic hits after a prose grep of an indexed docs folder found nothing and never denies a grep (`SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT=0` turns it off). Since 1.36.0 every session of an install shares one background server (`SEMANTIC_MEMORY_SHARED=0` turns that off): [upgrading to 1.36.0](.documentation/deployment/upgrading-to-1-36.md).

The first server start builds the vector index (`.semantic-sidekick-index/` in each notes folder). To build it ahead of time, run `semantic-memory --notes <folder> --reindex`. After that, the hooks read the cache in under a second, and a running server reindexes when a note changes.

Settings that matter for memory and disk (all opt-in or documented in [the configuration reference](.documentation/reference/configuration-reference.md)):

- `embedding.int8: true` (or `serve --int8`): the int8 MiniLM, about 65 MB less memory, slightly different vectors, its own index (switching reindexes). Do not share that folder with a 1.34.0 server.
- `graph.exclude_hubs: []`: keep hand-written `INDEX.md` and `REGISTRY.md` links in the graph (generated hubs stay out; relax `results.exclude` too to see them in `forwardlinks`/`backlinks`). The default is `["**/INDEX.md", "**/REGISTRY.md"]`.
- `semantic-memory models [--delete]`: list or remove cached embedding models other than the configured one.
- The plugin's dependency install skips onnxruntime's CUDA/TensorRT download and other platforms' binaries (436 MB instead of 939 MB). GPU use through the plugin install is gone; existing installs keep their full `node_modules` until the data folder is rebuilt.

Update an existing install with `claude plugin update semantic-memory@semantic-memory-marketplace` and restart Claude Code (or `/reload-plugins`). That updates the MCP server too, unless the project runs its own from `.mcp.json`.

## Using the modes

| Command | Effect |
|---|---|
| `/mode research` | Enter research-mode. Every source introduced gets filed via `ingest_source`; mandatory `synthesize_note` on exit. Visible `[research]` prefix. |
| `/mode outage-silence` | Enter outage-silence. No proactive vault search. Terse responses. Postmortem drafted as `synthesize_note` on exit. Visible `[outage]` prefix. |
| `/mode vault-first` | Return to default. Project-scoped prose questions trigger vault consultation with cite-or-deflect. |
| `/mode status` | Print the current mode. |
| `/vault <query>` | Explicit vault query. Always works, even in outage-silence. |

## 45 MCP tools

Search (4): `search_semantic`, `search_text`, `search_graph`, `search_hybrid`
Read (3): `read_note`, `read_multiple_notes`, `list_notes`
Write (4): `create_note`, `update_note`, `delete_note`, `move_note`
Metadata (4): `get_frontmatter`, `update_frontmatter`, `manage_tags`, `rename_tag`
Graph (4): `backlinks`, `forwardlinks`, `graph_path`, `graph_statistics`
System (3): `get_stats`, `reindex`, `help`
Patch/Synthesis (9): `apply_patch`, `synthesize_note`, `synthesize_promote`, `ingest_source`, `install_schema`, `verify_note`, `manage_lexicon`, `manage_dossier`, `manage_profile`
Lint (5): `lint_vault`, plus the deprecated `find_schema_violations`, `find_missing_provenance`, `find_stale`, `find_broken_links`
Log/Maintenance (3): `log_event`, `log_query`, `regenerate_index`
Contract (2): `regenerate_contract`, `inspect_contract`
Sessions (4): `session_start`, `session_run`, `session_finish`, `session_status`

A `--read-only` server (the docs folder) exposes 21: search, read, graph, system, lint, `get_frontmatter` and `log_query`. Full reference: [.documentation/reference/mcp-tools-reference.md](.documentation/reference/mcp-tools-reference.md).

## Help (v1.20+)

`semantic-memory help`, the MCP tool `help` and `/help` answer how-do-I questions (add an index, federated search, eval, decay and more). `semantic-memory help <topic>` shows one.

To measure search on your docs against operating targets and fix what it misses, follow [the measure-and-tune guide](docs/measure-and-tune.md) (`semantic-memory help optimize-search`; the `optimize-search` skill runs the same loop).

## Federated search (v1.19+)

`federation.sources` in `vault.schema.yml` (and hit-em-with-the-docs `related_repos`, on by default when its config exists) lets one `search_hybrid` search sibling docs trees too. `federation.project_docs: true` adds the project's own docs tree as one source, so the vault and the docs come back in one calibrated list (and in the prompt hook's context). See [the federation guide](.documentation/operational/federation-guide.md).

## Relationship to semantic-pages

- **Substrate** (retrieval, graph, MCP tools): inherited unchanged from semantic-pages.
- **Upstream remote** tracks semantic-pages for cherry-picking substrate fixes. Push is disabled; sidekick does not push back.
- **What's net-new in sidekick**: activation hooks, mode-routing skills, capture workflows (ingest/synthesize), lint suite, provenance + schema layer.

## Architecture (five layers)

1. **Substrate** — markdown vault + hybrid search + graph + MCP (inherited)
2. **Structure** — schema, provenance frontmatter, atomic `apply_patch`, structured log
3. **Workflows** — `ingest_source`, `synthesize_note`, lint suite
4. **Activation** — SessionStart / UserPromptSubmit / Stop hooks, `vault-first` skill, CLAUDE.md rules
5. **Routing** — mode skills (research / default / outage), signal weighting, transition capture

How the layers fit: [.documentation/architecture/architecture-layers.md](.documentation/architecture/architecture-layers.md).

## Fact lookup on failed commands (opt-in, v1.6+)

Set `SEMANTIC_MEMORY_FAILURE_HOOK=1` (e.g. in `~/.claude/settings.json` → `env`) and a failed Bash/MCP call gets the knowledge-base fact that most likely explains it, when one scores high enough and repeats the error's own words (v1.37). Measured on labelled real failures it was right 22 times in 24, but on too few cases (the default needs 40 shown on held-out with at most 2 wrong), so it is off by default. Facts with the literal error in `symptoms:` are found far more reliably (in a hit-em-with-the-docs tree, read the guide first: hewtd uses `symptoms:` for something else). If you already run another `PostToolUseFailure` hook, both can add a note to the same failure — see [the guide](.documentation/operational/failure-lookup-guide.md).

## The skill loop (opt-in, v1.7+)

`semantic-memory skill-loop on` (or `/skill-loop on`). After a session that failed a command and found the fix, or
was corrected, a background review drafts a skill — a short playbook Claude Code loads the next time the same
thing happens. The session never waits; the reviewer is a fenced, read-only `claude -p`; nothing lands until you
approve it in `/skill-loop review`; unused learned skills go stale at 14 days and are archived at 30. Off (the
default) changes nothing. See [the guide](.documentation/operational/skill-loop.md).

Since 1.8 the reviewer also judges the skills a session touches. It patches one instead of creating a near-copy
(duplicates are rejected in code), drops steps that name paths that no longer exist, and can retire a whole skill.
`semantic-memory skill-loop auto on` lets it apply those changes to learned skills itself. Each change is ledgered,
listed at the next SessionStart and undone with `skill-loop rollback <id>`. Skills you wrote are never changed:
the loop saves suggestions for you to approve.

## Jev mode (opt-in, v1.7+)

`semantic-memory jev-mode on` (or `/jev-mode on`) lets semantic-memory use Jev, TypeSafe's yes/no model, through
[jev-loop](https://github.com/the-glitch-kingdom/jev-loop) for closed-set decisions — whether a fact fits a
failure before the failure hook shows it, whether a learned skill could be general, whether two skills are
duplicates. Needs jev-loop, `TYPESAFE_API_KEY` and python3. See [the guide](.documentation/operational/jev-mode.md).

## Privacy and secrets

Everything stays on your machine (local embedding model, no network telemetry). Since v1.5.3 every write masks API keys, tokens, passwords and private keys before they reach disk, and `lint_vault({ checks: ["secrets"] })` finds ones already in notes. Details and limits: [SECURITY.md](SECURITY.md#secret-redaction-v153).

## Development

```bash
npm install
npm run build
node dist/cli/index.js --version
```

## License

MIT. The skill-eval prompts in `src/core/skill-eval/prompts/` are adapted from Anthropic's skill-creator
(Apache License 2.0): see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt).
