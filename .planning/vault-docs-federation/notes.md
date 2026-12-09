# Notes: vault-docs-federation (#105)

## Key Findings (2026-12-03, main 59ddf7f, v1.32.0)
- **The premise is partly wrong.** `loadFederation` (`src/core/federation.ts` ~47) reads `federation.sources` from the primary's `vault.schema.yml`: any path, absolute or relative, with label, weight, default and locked. It works without any hewtd config: `test/integration/federation-notes.test.ts:30` ("no hewtd config … federation works without it").
  - hewtd `related_repos` and `cold_storage` are added on top.
- Sources open read-only, with `telemetry: false` and their index under the primary's index dir (`src/mcp/sources.ts:88,115`, `sourceIndexPath`). They share the primary's embedder, so cosine is comparable.
- `mergeSources` (`src/core/federation-merge.ts`) interleaves pages by a BM25-calibrated key: the source's corpus self-top replaces the per-query best. It keeps each source's order and applies the source weight. The reporter's "scores comparable" ask is already met there.
- **Real gaps:**
  1. No documented vault+docs recipe and no setup wiring (`hooks/reconcile.js` adds the `semantic-memory-docs` server entry but no federation).
  2. The prompt hook `searchSources` (`hooks/vault-context.js:129-137`) runs one CLI `search` per source and sorts by **raw** score: the uncalibrated merge the reporter describes.
  3. Agents see two servers and search one, then maybe the other (the reporter's observation; skill text may encourage it; check `skills/`).
- Cost: federating the docs tree from the vault builds a second index of it under the vault's index dir.

## Docs to touch
- `.documentation/operational/federation-guide.md`
- `reference/configuration-reference.md`
- `architecture/injection-points.md`
- `README.md`
- `src/core/help/topics.ts`
- `docs/smart-middle-activation.md`, `docs/corpora-json.md` (banner: superseded)
- `skills/`

## Append-Only Log
### 2026-12-03
- Investigated; no repro needed (existing tests cover schema-listed sources).

## Eval results: Phase 2
- No ranking numbers (tests only). `test/integration/vault-docs-federation.test.ts`: 4 guards pass (both directions, dedupe-by-path with a differently labelled `sources` entry, false/absent), 3 `it.fails`: `project_docs: true` adds `docs`; `project_docs` honours hewtd `docs_root`; the hook labels docs hits `docs` (today `semantic-sidekick`, per-server raw merge).
- The hook's path order already equals search_hybrid's on this small fixture, so the order assertion alone cannot discriminate; the label assertion is what fails today. Phase 4 should keep both.
- Decay off in every fixture tree (no last_verified), so nothing depends on the calendar.

## Eval results: Phase 3
- No ranking numbers (wiring, default off). Collision rules fall out of the existing dedupe: project_docs is appended after `sources`, so a `docs` label or the same real path in `sources` wins; a docs_root escaping the repo falls back to `.documentation`. Invalid project_docs value: warning, treated as false.
- Phase 3 full validation: lint, build green; `npm test` 1398 passed, 1 failed (stdin-eof, known load flake, passes alone); `npm run eval` 284 passed, real-corpus-eval beforeAll hit the 600 s index-build timeout under load (known), passes alone (16 passed, 1 expected fail).

## Eval results: Phase 4
Warm-path latency of the hook's search, wall time per CLI spawn, 10 queries x 3 rounds each, run twice, nothing else running. Vault = copy of ../sidekick-test-vault listing this repo's .documentation as source `docs`; indexes prebuilt.
- one federated call (`--source primary --source docs`): median 2756-2778 ms, p95 2844-2847 ms
- two parallel plain searches (today's path): median 2465 ms, p95 2526-2529 ms
- The federated call costs about +0.3 s (it runs the MCP server in-process and loads both indexes), far inside the hook's 30 s per-call cap. It buys calibrated merging.
- Fallback: if the federated call returns nothing parseable (timeout while a source is still indexing, error), the hook falls back to the per-source search.

## Eval results: Phase 5
By hand, not an eval: 10 questions of my own written for this check (7 about this repo's docs, 3 about the test vault's topics), `search_hybrid` over MCP stdio from the built branch, limit 6. Vault = copy of `../sidekick-test-vault` (155 MB, 24 top-level dirs, InvestorHub notes) with `federation.sources: [{path: <repo>/.documentation, label: docs, default: false}]`; the same as `project_docs: true` but `default: false` so `sources: ["primary"]` is the vault alone (named `primary` also pulls in every default source). Separate lists: `["primary"]` and `["docs"]`; merged: `["primary","docs"]`. Scores printed are per-source raw; the order of the merged list is the calibrated one.

| # | question | merged vs the two lists |
|---|---|---|
| 1 | publish a release to npm | hurts a little: vault `keycloak-custom-image-workflow` (0.516, off topic) lands at rank 5, pushing `configuration-reference` out of the 6; docs ranks 1-4 intact |
| 2 | what does federation related_repos do | same as docs alone (no vault hit made the cut) |
| 3 | how the prompt hook injects vault context | hurts a little: vault `vault-phases-2-3-completion` (off topic) takes rank 6 from `hooks-reference` (relevant) |
| 4 | why does search say still indexing | hurts: vault `expert-chat-agent-schema` (0.612, off topic) at rank 3, above `federation-guide` and `indices-and-storage` |
| 5 | configure usage boost ranking | hurts a little: vault `ai-coach-...` at rank 6 |
| 6 | the index lock and when to remove it | hurts: vault `draft` (0.509) at rank 3, above `mcp-internals` |
| 7 | set up the offline tarball install | hurts: two vault hits (`vault-backup-restore-operations`, `setup-guide`) at ranks 3 and 6; `v1-6-1-release-audit`, relevant to the docs, drops out |
| 8 | deploy a keycloak custom image | helps: identical to the vault list; the docs list is junk (0.574 regex doc, then <0.22), and none of it intrudes |
| 9 | security standards for secrets management | helps: both sides relevant; docs `secret-redaction` (0.672) lands at rank 3 and `v1-5-3-secret-redaction` at rank 6, among the vault's standards docs |
| 10 | write a runbook for deploying | helps a little: vault `operations-guide` and docs `release-process` interleave; either list alone is half of the useful answer |

- **Where the merge helps:** questions whose answer spans both trees (9, 10) or lives only in the vault (8). One list instead of two to read; the agent no longer has to pick a server first. The off-topic docs hits do not intrude in 8.
- **Where it hurts:** a docs question (1, 3-7) gets the vault's best hit, relevant or not, at rank 3-6. The merge keeps each source's order and calibrates the sources' top hits against each other, so a source's weak best hit still places by its calibrated score instead of being dropped. The docs' own top 2 were never displaced; it costs one or two of the lower slots (rank 5-6 usually, rank 3 in 4, 6 and 7). Not tuned or changed in this plan (these 10 questions are not a set to tune on); a floor under the merge (drop a source's hits with no strong match) would be a separate plan.
- Only question 2 stayed clean: 6 of the 7 docs questions got at least one off-topic vault hit.

**Second-index cost** (docs tree, 24 MB on disk including its own index):
- Disk: `<vault index dir>/sources/docs-<hash>/` = 23.9 MB (embeddings 15.9, docs.cache 3.0, hnsw 3.4 + 1.3 meta, graph 0.7, manifest 0.05), vs 23 MB for the docs server's own index of the same tree. The primary vault's index is 142 MB; the second index adds ~17% to it.
- First build: ~42 s wall in a long-lived MCP server (first federated search polled until the source answered; 16 polls, 2 s apart), against 5 min 6 s for the vault's own first build (CLI, same machine, same run). Warm federated call over MCP: ~0.3 s over a plain one (Phase 4 numbers).
- Cost-reuse option (Open Question 2: reuse the docs server's own index dir): saves 23.9 MB and ~42 s once per vault; not needed, so not pursued.

**Found while measuring (not fixed here):** a one-shot CLI `search --source primary --source docs` against a vault whose docs source has never been built does not finish building it: each call starts the build and exits, leaving `embeddings.json.<pid>.<rand>.tmp` files behind (about 10 MB of them after 25 calls over 2 minutes), the source is never `ready`, and it answers `skipped, still indexing` every time. `--source docs` alone fails ("None of the named sources can answer") instead of waiting. The MCP server in a session finishes the build (it stays alive). So a hook-only user (no federated MCP search ever run) keeps the fallback path of Phase 4 until a session's MCP server has built it. Open: whether to have the CLI wait for sources (search-sources.ts waits only when the tool's text/notes say so; the "still indexing" line reaches stderr, not the content).

## Eval results: no-slippage check
Phase 8, fresh (no --cache), `scripts/eval-against-release.sh` 1.32.0 local over all 16 train + held-out sets (real-corpus, real-hub, long-section, long-section-hard, absent-terms, multi-hub, whole-answer, identifier-tier), one combined table; local is 1.33.0 branch code.

| run | hyb@1 | hyb@3 | sem@1 | multi@1/3/8 | cov@1/3/8 | dom | #1+rel | neg flagged |
|---|---|---|---|---|---|---|---|---|
| 1.32.0 cli | 188/282 | 242 | 167/282 | 40/64/68 of 85 | 0.63/0.87/0.91 | 60 | 211 | 88/101 |
| 1.32.0 mcp | same | | | | | | | |
| local cli | 188/282 | 242 | 167/282 | 40/64/68 of 85 | 0.63/0.87/0.91 | 60 | 211 | 88/101 |
| local mcp | same | | | | | | | |

Every count identical; no drop, no re-measure needed. Fresh `BAND=1 bash scripts/gate-release.sh 1.32.0`: PASS, held-out (139 q) hyb@1 90 vs 90 (export 92 vs 92), multi 19/28/31 vs same (export 20/28/32), dominance 34 vs 34 (export 28 vs 28), negatives 43 vs 43, false flags 7 vs 7, mcp vs cli 0/186 differ, first answer ~1.25 s.
Suite: `npm test` 1400 pass, 1 fail (skill-loop-cron, passes alone: load flake); `npm run eval` 300 pass + 6 expected fail.
Independent review (claude -p, diff only): no bugs. Its two worries rejected: hook paths resolve against projectRoot (hooks/vault-context.js:70); federation.ts seeds seenPaths with the notes path so a docs-as-primary self-source is deduped. Nit (no status check before JSON.parse in the no-federation test) left.

## Eval results: Phase 9
Doc edits only plus topics.ts/skill text. `npm test`: 1400 pass, stdin-eof flaked (passes alone). `npm run eval` (twice): real-corpus-eval hook timeout at 600 s under full-directory load, other 30 files pass (284 pass, 5 expected fail); alone: 16 pass, 1 expected fail in 78 s. No floor moved, no question ids changed.
