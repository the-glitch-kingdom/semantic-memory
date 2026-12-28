---
title: Release Process
tier: guide
domains:
  - deployment
audience:
  - developers
tags:
  - deployment
  - release
  - npm
  - publish
  - marketplace
  - plugin
  - offline
status: active
last_updated: '2026-12-28'
version: 1.6.1
purpose: How a semantic-memory release goes out — version fields, PR, npm
  publish, the plugin marketplace, the offline tarball, and the checks after
  each
load_priority: 6
estimated_read_time: 2 minutes
word_count: 337
last_validated: '2026-10-25'
backlinks: []
---

# Release process

> One plugin, one repo, one marketplace. The plugin's own marketplace (`semantic-memory-marketplace`, `.claude-plugin/marketplace.json` in this repo) is what `claude plugin update` reads. The central `glitch-kingdom-of-plugins` catalog no longer lists it. The pre-1.0 submodule procedure is archived as `archive/deployment/marketplace-registration.md`.

## 1. Bump the version: five fields

Every release changes all five, or a channel serves a stale version:

| File | Field |
|---|---|
| `package.json` | `version` |
| `.claude-plugin/marketplace.json` | `metadata.version` and `plugins[0].version` |
| `.claude-plugin/plugin.json` | `version` |
| `AGENTS.md` | frontmatter `version` (or regenerate it with `regenerate_contract` from the new build) |

Then:

```bash
npm install --package-lock-only --ignore-scripts   # lockfile root version
npm run build && node dist/cli/index.js --version   # must print the new version
```

Add the `CHANGELOG.md` entry and a `.documentation/changelog/v1-x-y-<slug>.md` doc (via `npx hewtd integrate … --domain changelog -a`).

## 2. Validate

`npm run lint` and `npm run test:full` must pass. `test:full` runs the fast tier, the heavy tier and the retrieval eval (recall@1 86% / MRR 0.929 on the golden set), one after the other. CI runs only the fast tier, so this local run is the only place the heavy tier and the eval run before a release (`.documentation/testing/tests-and-validation.md`, "Test tiers"). For a release that touches startup, hooks, redaction or packaging, also validate through the real entry points the way the 1.6.1 audit did: a fresh `npm i` of the packed build, a stdio MCP client, the hooks run as processes, and the offline tarball. See `.planning/v161-release-audit/` if it is still present locally.

**Release gate (required before `npm publish`).** After `npm run build`, run `npm run gate:release` (`scripts/gate-release.sh`; pass the previous version to override the default, the newest published version below `package.json`'s). It compares this checkout with that release in one run, each on its own clone, on the held-out real-corpus, hub, long-section, long-section-hard, absent-terms and multi-hub sets, in-process (cli) and through the stdio server (mcp), without an export, with one, and with `git log` slowed to 30 s. It fails when hybrid @1 or multi @1 drops by more than one question on either arm, when flagged negatives drop or flagged answerable questions (false flags) rise by more than one, when local mcp and cli differ in top 3, `related` or the entity card on more than one question (two HNSW builds can differ on one; the differing questions are printed either way), or when the first mcp answers lack titles. It takes about 4–6 minutes, needs network for `npm pack`, never writes into the repo, and never uses the `eval-against-release.sh --cache` results: it always measures both versions fresh. Since 1.35 the gate also has a **same-index step**: it clones the repo (`.documentation` plus fixtures), lets the previous release build one index, copies it, and runs both servers over the held-out sets (and the federation fixture) through `scripts/compare-release.sh`. It fails on any changed top-3 path of `search_hybrid` or `search_semantic`, with no band; score, snippet and graph differences are printed, not gated. A failure is a regression to fix or explain in the PR, not to publish through.

## 3. PR and merge

One branch and one PR per plan. Push, create and merge as the `TheGlitchKing` gh account, then switch back. Create the PR through the API (`gh api repos/the-glitch-kingdom/semantic-memory/pulls -f title=… -f head=… -f base=main -F body=@file`). Merge only once CI is green.

## 4. Publish to npm

From the merged `main`:

```bash
printf '//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n' > /tmp/npmrc-publish   # the token stays in the env, never in a file
NPM_CONFIG_USERCONFIG=/tmp/npmrc-publish npm publish --access public          # prepublishOnly builds
rm /tmp/npmrc-publish
```

**The tarball can 404 for several minutes after a successful publish.** `npm view @theglitchking/semantic-memory version` shows the new version at once, but `npm i` of it can fail with `404 Not Found - GET …/-/semantic-memory-x.y.z.tgz` for about 5 minutes while the registry CDN catches up. This is not a failed publish. Poll until it returns 200, and don't republish (npm refuses a version twice anyway):

```bash
until curl -sfo /dev/null -I https://registry.npmjs.org/@theglitchking/semantic-memory/-/semantic-memory-X.Y.Z.tgz; do sleep 30; done
```

Then clear stale npx caches on machines that use `npx …@latest`: `rm -rf ~/.npm/_npx/*/node_modules/@theglitchking`.

## 5. Plugin channel

Installed plugins update from the git marketplace:

```bash
claude plugin marketplace update semantic-memory-marketplace
claude plugin update semantic-memory@semantic-memory-marketplace   # restart Claude Code to apply
```

Check: `claude plugin list` shows the new version, and the installed `hooks/hooks.json` registers SessionStart, UserPromptSubmit, Stop and PostToolUseFailure.

## 6. Offline tarball (when a target needs one)

`./scripts/build-offline-tarball.sh` on the release commit. Expect about 0.25 GB (1.36.0: 247 MB, only the default model's two files, no CUDA library); a much bigger tarball means junk in the model cache (see [troubleshooting](../troubleshooting/troubleshooting.md)). Install and operate it per the offline section of `.claude/rules/operational-runbook.md`. Check `install-offline.sh --verify` exits 0.

## 7. Usefulness row (the release closes after it)

A release is not closed until what it adds to the agent is measured and recorded in the private benchmark repo's history. The public copy, [usefulness-history.md](../changelog/usefulness-history.md), is updated only when the maintainer decides to publish a round. The row may land in a follow-up PR. The work runs in the private benchmark repo (`glitch-plugin-benchmark`, `agent-efficiency/README.md` "Per-release routine"):

1. After the plugin update, rebuild the pilot snapshot's indexes, then run the core arms (`memory-layer-full`, `no-semantic-memory`, `no-memory-layer`) on both question sets with `ablate.py`, score them with `score.py --judge-v2` and add each with `history.py add`.
2. Run `semantic-retrieval/release-gate.sh <version>` on a quiet machine and add it with `history.py add-gate`. Measure `history.py latency` and add it with the failure-hook counts via `history.py add-hook`.
3. After about a week of real use, run the miner over your own sessions and add the field row with `history.py add-field`.
4. Run `history.py compare <previous row> <new row>` for each row type. Read the drift anchor first: if it says the environment changed, the change is not from the plugin alone.
5. Run `history.py render` and `cleanup.py --apply`. Only once the maintainer has approved publishing the round, run `history.py --doc <this repo>/.documentation/changelog/usefulness-history.md render --public`, and commit that file here. It holds aggregates only, never question, answer or transcript text.

## See also

- [CHANGELOG.md](../../CHANGELOG.md)
- [upgrading-to-1-36.md](upgrading-to-1-36.md): the per-install-path upgrade, rollback and clean-up guide for 1.36.0 (write one like it for a release that changes the process model)
- [installation-guide.md](../quickstart/installation-guide.md)
