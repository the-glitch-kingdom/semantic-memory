# template-ai-workspace — Operational Runbook

> Auto-loaded every session. Contains operational knowledge that cannot be derived from code.
> This file grows over time as the team discovers gotchas, quirks, and procedures.
> **Edit this file manually** — it is NOT overwritten on regeneration.

## Environment Differences

<!-- TODO: Document how dev/staging/prod differ (DB, deploy method, secrets, URLs) -->

| | Dev | Staging | Production |
|---|---|---|---|
| **URL** | | | |
| **Database** | | | |
| **Deploy** | | | |
| **Secrets** | | | |

## Known Issues & Workarounds

<!-- This section fills in naturally. When you hit a non-obvious issue, add it here. -->
<!-- Examples: "HMR doesn't work on WSL2", "port 6543 breaks migrations" -->

_When you encounter a non-obvious problem and its solution, add it here so future sessions don't re-discover it._

- **Stale `index.lock`** (v1.9.0+): `<notes>/.semantic-sidekick-index/index.lock` holds `{pid, at}` while a server writes the index. A dead pid or a lock older than 10 minutes is taken over automatically; only if saves keep being skipped with no live semantic-memory process for that folder, remove it with `rm <notes>/.semantic-sidekick-index/index.lock`. Never while a server runs. See `.documentation/troubleshooting/troubleshooting.md`.

- **Model-cache `.tmp` files** (v1.35+): dead `model.onnx.<pid>.<ts>.tmp` partial downloads are swept before every model download, so the manual `rm` is no longer needed; `semantic-memory models [--delete]` lists or removes cached models other than the configured one. The offline tarball stays about 0.55 GB (its onnxruntime is pruned to linux x64 by `bin/prune-ort.js`).

- **Shared daemon** (v1.36.0+): one `semantic-memory daemon` per install and version serves every session. Socket, log and lock: `$SEMANTIC_MEMORY_RUN_DIR`, else `$XDG_RUNTIME_DIR/semantic-memory`, else `~/.semantic-sidekick/run` (`d-<hash>.sock`, `.sock.log`, `.sock.lock`). Find it: `pgrep -af "semantic-memory.* daemon"`; stop it with `kill <pid>` (sessions restart it); off: `SEMANTIC_MEMORY_SHARED=0`. Tests and scripts that start servers must set `SEMANTIC_MEMORY_RUN_DIR` to a scratch folder so they never touch your real daemon. See `.documentation/troubleshooting/troubleshooting.md` and `.documentation/deployment/upgrading-to-1-36.md`.

- **Plugin MCP server shows no tools** (v1.34+): `plugin:semantic-memory:vault` installs its npm dependencies on the first start after an install or a dependency change (Claude Code installs none), into `~/.claude/plugins/data/semantic-memory-*/` (`install.status` = npm exit code, `install.log`); reconnect in `/mcp` once done. In a project whose `.mcp.json` has its own `semantic-*` server the plugin servers stand down on purpose (`normalize-config --to-plugin` moves it). Test the plugin server for real with `npm pack`, untar, `claude -p --plugin-dir <untarred package>` (data dir `~/.claude/plugins/data/semantic-memory-inline`).

## Test Tiers (when to run what)

Three vitest projects (`vitest.config.ts`). The heavy tiers build real corpus indexes and take ~35 min together, so they
run **at fixed points, never on every change and never in CI** (user, 2026-12-09).

| Tier | Command | What | When |
|---|---|---|---|
| fast | `npm test` | projects `unit`, `integration-index`, `integration`, `e2e` (everything but `HEAVY` and `test/retrieval-eval/`, ~2 min locally) | before every commit; CI runs one job per project, named for it (target: all checks green < 2 min) |
| heavy | `npm run test:heavy` | the `HEAVY` list: real-index integration and multi-server e2e | out of band only (below) |
| eval | `npm run eval` | retrieval eval and ranking floors | out of band only (below) |
| all | `npm run test:full` | fast, then heavy, then eval, sequentially | out of band only (below) |

- **While iterating:** only the tests for what you touched: `npx vitest run <files>` or `npx vitest related <src files> --run` (works for any tier).
- **Once per plan, in its final validation phase:** `npm run test:full`, if the plan touched search, ranking, indexing,
  embedding, federation, `hooks/` or the eval itself. Otherwise `npm test`.
- **Before every publish:** `npm run test:full` and `BAND=1 bash scripts/gate-release.sh <last release>`.
- A new test file that builds a real corpus index or runs a multi-server e2e (>= ~20 s in CI) goes on the `HEAVY` list
  or under `test/retrieval-eval/`. `test/unit/test-tiers.test.ts` checks that every `HEAVY` entry exists.

## Deploy Procedures

### npm publish checklist

Before running `npm publish` (or bumping the version):

1. **Sync the CLI version string** — `src/cli/index.ts` has a `.version(...)` call in the
   `program` definition. It must match `package.json`. It currently reads dynamically from
   `package.json` via `createRequire`, so this is automatic — but if that line ever gets
   reverted to a hardcoded string, `semantic-pages --version` will lie.
   **Verify:** `node dist/cli/index.js --version` should print the version from `package.json`.

2. **Build before publish** — `prepublishOnly` runs `npm run build` automatically, but confirm
   the build is clean before tagging.

3. **Clear npx cache after publish** — consumers using `npx ... @latest` may be served a stale
   cached version. After publishing, clear the cache on affected machines:
   ```bash
   rm -rf ~/.npm/_npx/*/node_modules/@theglitchking
   ```

4. **Bump all five version fields** — `package.json`, both `version` fields in
   `.claude-plugin/marketplace.json`, `.claude-plugin/plugin.json`, and `AGENTS.md` frontmatter.
   Then `npm install --package-lock-only --ignore-scripts`. A missed marketplace field means
   `claude plugin update` keeps serving the old version.

5. **The tarball 404s for a few minutes after publish** — `npm view` shows the new version at
   once, but `npm i …@X.Y.Z` can fail with `404 Not Found - GET …/-/semantic-memory-X.Y.Z.tgz`
   for ~5 minutes. Not a failed publish: wait, don't republish.

Full procedure: `.documentation/deployment/release-process.md`.

### Offline / air-gapped tarball

Upgrading from 1.35.0: `.documentation/deployment/upgrading-to-1-36.md`. Self-contained `.tgz` for installs on RHEL 9 / RHEL 10 / Ubuntu 24.04 (x86_64) with
no npm, no Hugging Face, and no GitHub access. The tarball bundles the plugin, vendored
`node_modules`, the embedding model + tokenizer cache, and a self-bundled installer.

**Build (on a connected host running Ubuntu 24.04 + Node 22):**

```bash
./scripts/build-offline-tarball.sh
# → ~/.semantic-sidekick/dist-offline/semantic-sidekick-offline-<version>-<sha>-x64.tgz
```

Build flags:
- `--force` — rebuild even if a tarball with the same name exists
- `--allow-dirty` — build with uncommitted git changes (manifest gitSha will reflect HEAD)
- `--out DIR` — override output directory
- `--skip-model` / `--skip-npm` / `--skip-build` — fast iteration on script changes

The build refuses by default if the working tree is dirty — the manifest's gitSha must mean something.

**Expected size: ~0.25 GB** (1.36.0: 247 MB: only the default model's two files, no CUDA library; 1.6.1: 557 MB). Several GB means junk in
`~/.semantic-sidekick/models/`: `model.onnx.<pid>.<ts>.tmp` files from downloads killed mid-way
(1.6.0 and earlier re-downloaded the model on every server start). 1.6.1's build skips `*.tmp`;
reclaim the space with `rm ~/.semantic-sidekick/models/*/model.onnx.*.tmp`.

**Install (on the air-gapped target):**

```bash
tar -xzf semantic-sidekick-offline-<version>-<sha>-x64.tgz
cd semantic-sidekick-offline-<version>-<sha>-x64
./install-offline.sh
```

Defaults:
- Plugin lands at `~/.semantic-sidekick/plugin/`
- Model cache at `~/.semantic-sidekick/models/`
- HF_HUB_OFFLINE export written to `~/.semantic-sidekick/env.sh` — operator sources it themselves
  (or pass `--persist-rc` to append a sourcing line to `~/.bashrc`)

Install flags:
- `--force` — reinstall same version (no-op otherwise)
- `--force-overwrite-local-edits` — proceed even if existing install has hand-edits
- `--persist-rc` — append `source` line to `~/.bashrc`
- `--prefix DIR` — install root override (testing)
- `--dry-run` — print what would happen, no changes
- `--rollback` — swap `.previous/` back into place
- `--status` — print installed state, no side effects
- `--verify` — exit non-zero if installed state has drifted

**Update flow (every release):**

1. Bump version, commit, build:
   ```bash
   ./scripts/build-offline-tarball.sh
   ```
2. Transport new tarball to target.
3. On target, extract and run `./install-offline.sh`. Behavior:
   - Same version already installed → no-op
   - Different version → atomic swap; previous version preserved at `.previous/`
   - Drift on existing install → refused unless `--force-overwrite-local-edits`

**Rollback** is a single command at the target: `./install-offline.sh --rollback`.

**Drift detection surfaces:**
- Tarball corruption (transport): caught at install time via tarball-level `MANIFEST.json` sha256 verify
- Destination hand-edits: caught pre-swap via plugin-level `MANIFEST.json` sha256 verify
- Post-install integrity: `./install-offline.sh --verify` (cron-friendly, exits non-zero on mismatch)

Glibc baseline confirmed safe for the entire fleet:
- Highest GLIBC symbol required by any native binding is 2.29 (`hnswlib-node`)
- RHEL 9 has 2.34, RHEL 10 / Ubuntu 24.04 have 2.39 — all well above the requirement

See `.planning/offline-packaging/` for the full design doc and diagnostic notes.

## Key Commands

| Command | What It Does |
|---------|-------------|
| `python .claude/project-map/generate.py --force` | Force-regenerate project map |
| `python .claude/project-map/grader.py` | Grade map quality (0-100%) |
| `bash .githooks/install.sh` | (Re)install git hooks |
| `bash .claude/install.sh` | Re-run full plugin installer |

## Dev Credentials

<!-- Add test/dev credentials here (NEVER production secrets) -->
