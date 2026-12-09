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
