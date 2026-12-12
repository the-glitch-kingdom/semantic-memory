---
title: Retrieval Eval Guide
tier: guide
domains:
  - operational
audience:
  - developers
  - admin
tags:
  - eval
  - retrieval
  - baseline
  - floors
  - question-sets
  - v1.13.0
status: active
last_updated: '2026-11-07'
version: 1.13.0
purpose: How to measure retrieval on your own vault with semantic-memory eval -
  question sets, generated questions, floors, the noise band, all versus clean.
load_priority: 5
estimated_read_time: 3 minutes
word_count: 448
last_validated: '2026-11-08'
backlinks: []
---

# Retrieval Eval Guide

`semantic-memory eval` (v1.13.0) measures retrieval on your own notes through the live search path. It is the same engine as this repo's `npm run eval` (`src/core/retrieval-eval/`). In this repo `npm run eval` runs out of band only: in a plan's final validation and before a publish, never in CI (`.documentation/testing/tests-and-validation.md`, "Test tiers"). It never re-embeds your index and never writes search or selection logs: it refuses to run with no index (`run --reindex first`) and opens the server read-only with the model, pooling and query prompt recorded in `meta.json`. If notes changed since the last index, those files are indexed first, as on any server start.

One caveat: if the notes changed since the last index, opening the server reconciles them and updates the index for the changed files only.

To validate operating targets on a blind set and fix what the eval misses, follow [the measure-and-tune guide](../../docs/measure-and-tune.md).

## Run it

```bash
semantic-memory eval --notes <dir>                 # all *.jsonl in the eval dir
semantic-memory eval --notes <dir> --set a.jsonl   # chosen sets
semantic-memory eval --notes <dir> --json          # machine-readable
```

Arms: `search_hybrid`, `search_semantic`, `search_text` and a `grep` baseline. `eval` prints the settings (granularity, decay, `decay.code`) and, per arm, `related` per #1. Per arm and tier it prints answer @1/@3/@8, found@k, MRR, p50/p95 latency, and negatives flagged per kind. A question whose document no longer exists is skipped and reported as stale.

## MCP path (v1.22)

`eval --via mcp [--cwd <repo>] [--server <cli>] [--settle] [--wait-for-ready]` runs the same sets through the stdio server as the plugin launches it, querying as soon as it answers, so the first-answer state is scored. The report gains an `mcp` block (first answer time, `related` per #1, entity cards) and `probes` (top 3, related, entity per question). `--settle` retries answers marked `_meta.stale`. Long-section sets (`test/retrieval-eval/long-section*.jsonl`, fixtures in `test/fixtures/long-section*/`) are used by `scripts/eval-against-release.sh` and the gate, not by `npm run eval`.

**`eval-against-release.sh --cache`** (v1.25.1) keeps a published version's unpacked package, indexed clone and results in `$EVAL_CACHE` (default `~/.cache/semantic-memory-eval`), for measurements taken while choosing what to try.
- **Key:** version, `--export`, `--docs-only` and `--slow-git`; the committed tree (`HEAD^{tree}`, or the `.documentation` contents with `--docs-only`); the copied fixtures; and the set files.
- **What's reused:** the cli arm. The mcp arm is driven by this checkout's `dist/`, so it is also keyed on a hash of `dist/` and re-runs on the cached index when that changes.
- **`local`:** never cached.
- **Why counts are safe to reuse:** two fresh builds of the same release gave identical per-question results (0 of 144 differ, every arm, with and without the export).
- **What isn't same-run:** a cached row reads `(cached)`, and its p95, cold-index and first-answer times come from the run that filled it.
- The release gate and a plan's final comparison never use `--cache`.
- Without `--cache`, nothing is reused, even from a `GATE_TMP` you point at again.

## Question sets

The eval dir is `<repo root>/.claude/.semantic-memory/eval/` (override with `--dir`). Before 1.31.0 it was derived from `--notes`, so `--notes .documentation` used `.documentation/.claude/.semantic-memory/eval/`; an eval dir already there is still used, so existing floors stay put. It is gitignored, so floors there are personal; point `--dir` at a committed folder to share them.

One JSON object per line: `{id, tier, q, facets}`. `facets` are regexes the answer must match; `negative: true` marks a question the vault does not answer (scored as a negative; a row with neither tier nor facets is refused naming its id); optional `expected` (doc paths, enables found@k and MRR), `split` and `negative_kind`. Tiers: exact, paraphrase, symptom, nofield, multi.

## Absent-name sets (v1.23)

`test/retrieval-eval/absent-terms.jsonl` (train) and `absent-terms-heldout.jsonl` hold negatives that name a product or tool absent from the docs (three per file named only in passing) plus answerable controls. Tune on train only. Read "negatives flagged" with the false-flag count beside it. `gate:release` includes the held-out set. See [v1.23.0](../changelog/v1-23-0-abstention-product-names.md).

## Multi-hub sets and facet metrics (v1.24)

`test/retrieval-eval/multi-hub.jsonl` (train) and `multi-hub-heldout.jsonl` run on `test/fixtures/multi-hub/`: long hub docs, narrow one-facet docs and one-chunk broad docs. Each has `expected` docs and facets. `eval` and `eval --json` report `cov@k` (mean share of a multi question's facets found in the top k) and `dominance` (top-3 slots one doc takes on questions it does not answer). Read dominance against the previous release, not against 3: a real catch-all doc fills slots on every version. `gate:release` includes the held-out set. See [v1.24.0](../changelog/v1-24-0-multi-doc-recall.md).

## Generate questions

```bash
semantic-memory eval generate --notes <dir> [--docs 20] [--model <name>] [--dir <dir>]
```

The host agent (`claude`) writes blind questions from sampled documents: keyword, paraphrase, multi-doc and negative. Each is validated (the question must not copy the document's own title or rare terms, facets must match the document) and rejected otherwise. The result is `generated.jsonl`, with the document, its sha256 and the generator version and model recorded. Half the questions go to the `tune` split and half to held-out, by the parity of the first hex digit of sha256(question). Re-running overwrites the file; a real model gives different questions each time.

## Limit-stable ranking (v1.27)

`test/retrieval-eval/limit-stable.test.ts` checks that `search(q, k)` equals `search(q, 8).slice(0, k)` (paths equal, scores within 1e-6) for k = 1, 3, 5, on MCP `search_hybrid`, `search_semantic` and the CLI, over 10 queries on `.documentation`. `limit-edge.test.ts` covers limits 1, 8, 20, 50, a corpus smaller than the pool, filters, MCP vs CLI parity and build-twice. `reproducible-build.test.ts` builds twice and compares. Run them with `npx vitest run test/retrieval-eval/limit-stable.test.ts`.

## Identifier and whole-answer sets (v1.28)

`identifier-tier(-heldout).jsonl` (8 + 8, flat fixture `test/fixtures/identifier-tier/`) and `whole-answer(-heldout).jsonl` (12 + 12, over the multi-hub fixture) are facet sets. They have little headroom at @1/@3 on 1.27.1 (identifier 8/8, whole-answer 11/12 and 10/12), so the identifier test also counts "top-3 all identifier docs" (main 0/8, branch 8/8). `multi-clause.test.ts` holds the clause fixture; its two-part tests stay `it.fails` while `clause_weight` is 0. Floors are in `baseline.json` `newSets` (whole-answer hybrid @1/@3 11/12 train, 10/11 held-out; identifier top-3 8/8), enforced by `new-sets-floor.test.ts` with one case of slack. `gate-release.sh` gates both held-out sets against the previous release. `cold-build-ready.test.ts` checks a first answer equals a later one after a cold build.

## Floors and the noise band

```bash
semantic-memory eval --notes <dir> --baseline      # write baseline.json
semantic-memory eval --notes <dir> --check [--band 1]
```

`--check` exits 1 when answered @1/@3/@8 or negatives flagged drop by more than `--band` questions (default 1) on any arm. HNSW is random per build, so one question of drift is noise; the output prints the binomial SD and the flipped questions. `--baseline` and `--check` are separate runs. A changed corpus or question set only warns (the corpus hash uses mtimes, so a fresh checkout always warns). A missing baseline makes `--check` exit 1.

## All versus clean

`all` counts every question. `clean` leaves out the `tune` split, so it is the number to report; the two differ only when a set carries `split` values. Tune only on `tune`; read held-out as measured.

## Operating targets and blind sets (v1.31.0)

Floors say "do not get worse". Targets say "good enough". The loop that ties them to doc fixes is [the measure-and-tune guide](../../docs/measure-and-tune.md); the `optimize-search` skill (`skills/optimize-search/SKILL.md`) walks Claude through it and drives hit-em-with-the-docs `/reconcile` and `audit` without changing them.

```bash
semantic-memory eval init --notes <dir>   # targets.json, BLIND-SETS.md, a question template
semantic-memory eval --notes <dir> --dir <eval dir> --gaps-out gaps.json     # coverage misses as gaps.v1
semantic-memory eval --notes <dir> --dir <eval dir> --no-oracle              # skip the diagnosis and the grep oracle
```

- **targets.json** is a flat `{metric: {value, why}}` file in the eval dir (`hybrid_at1` 0.75, `hybrid_at3` 0.95, `exact_at1` 0.90, `paraphrase_at1` 0.75, `related_at1` 0.85, `verified_top3` 0.80, `no_missing_refs_top3` 0.90, `negatives_flagged` 0.85, `false_flags` 0.03, `p95_ms` 100). `eval init` writes it and leaves existing files alone; `eval` writes the defaults, with one stderr line, when it is missing. Edit the values and the reasons. `null` is "shown, not judged". A malformed file stops the run and names it; unknown keys warn.
- **Blind sets.** A case marked `"blind": true` was not written from the docs. The report's Targets table shows an `all` and a `blind` column, and `met` is judged on the blind cases only. With no blind case it prints `not validated` and judges nothing. A blind case whose facet matches no doc stays live and counts as a coverage miss; non-blind cases keep the stale handling. Run the leakage check (grep each question's terms in `CLAUDE.md`, `AGENTS.md` and `.claude/rules/`) before marking a set blind. `eval generate` writes `blind: false`.
- **Noise.** The report prints `noise: 1/n` over the blind answerable cases. A change of one question is not a signal.
- **Diagnosis.** Each miss gets one label: `coverage` (no doc answers it: `--gaps-out`, then `/reconcile --gaps`), `grounding` (answered at #1 but the top docs are unverified or cite missing refs: `/reconcile --changed`) or `ranking` (a doc answers it but is not first: tune, on the train split only). Each line carries the grep oracle's result. Coverage lines end with `nearest: <path> k/n` (the non-archive doc with the most of the case's facets) or `nearest: none`: high k/n means extend that doc, none means a new doc. `--gaps-out` adds `id`, `tier`, `blind`, `facets`, `missing_facets`, `nearest_doc` `{path, facet_coverage, rank}` and `expected` to each gaps.v1 entry (a topic-absent entry omits `nearest_doc`; the five classic fields are unchanged, so `hewtd reconcile --gaps` still reads it). Facet shape: write facets as prose the answering doc would contain; a facet copied from a code line (`class Foo:`, `x = 1`, a line ending in `;` or `{`) matches no prose doc, so every such case reads as coverage, and the eval prints one stderr warning per such facet (labels and stdout unchanged). See [the KB fact](../knowledge-base/facts/facets-copied-from-code-lines-score-every-blind-question-as-coverage.md). `--json` gains `targets` and `diagnosis` keys; `content[0]` of MCP responses is unchanged.
- **Lesson from #96, numbers only.** After a docs pass, the non-blind set rose from 0.64 to 0.91 @1 while the blind set moved from 0.27 to 0.30 (one question).
- **Floors.** `--baseline` and `--check` count blind coverage misses as misses, only for sets marked blind.

## Token spend per tool (v1.36)

`eval --baseline` and `--check` also record the reply size of every search tool as estimated tokens, `ceil(characters / 4)` (`src/core/eval-spend.ts`; an estimate, not a tokenizer: JSON with paths runs nearer 3 characters a token, so never compare it with a real token count and never change the divisor without re-measuring every baseline). The report's per-tool table lists p50, p95 and total per tool (`search_hybrid`, `search_semantic`, `search_text`, `search_graph`, `graph_statistics`). `--check` fails when a tool's p50 or p95 rose by more than `--token-tolerance` (default 0.1, also `compare-release.sh` via `TOKEN_TOLERANCE`); a fall never fails. Read it as: a rise means the answer got longer for the same question, which costs the agent context on every call. 1.36.0 measured no rise on any tool (k8s `search_hybrid` 1661 / 1993 p50 / p95). Old `baseline.json` files without the section still check the search counts.

## Graph arm, resources and entity probes (v1.35)

`eval --baseline` and `--check` also measure the knowledge graph (#119). The eval parses the links itself to build a truth graph (archived, generated and results-excluded notes are left out and counted separately), then compares:

- **`forwardlinks` / `backlinks`:** precision, recall and the exact per-note list. `--check` fails when any list differs from the baseline, so an edit that changes a link also fails: the report shows a corpus-changed warning. Re-record the baseline after intentional link edits.
- **`graph_path`:** 30 seeded connected pairs (`types: link, wikilink`) frozen into `baseline.json` and re-run on `--check`. A pair no longer connected in the files is stale, not a failure.
- **`graph_statistics`** beside the truth counts (changes are noted, not failed), p50/p95 per graph tool, and `search_graph` as an arm of the search band (no score, so no negatives).
- **`exclude_hubs`:** the report says how many truth edges and notes `graph.exclude_hubs` removed. See [configuration-reference](../reference/configuration-reference.md) for `exclude_hubs: []` (hand-written index pages) and why `results.exclude` must be relaxed too.
- **Entity probes:** an optional `entities.json` in the eval dir, `[{ "name": "...", "path": "optional/path.md" }]`. With `path` the entity card's path must equal it (a probe whose path is not in the repo is skipped with a warning); `--check` fails when a card that was there disappears. No file, no entity line. A project with no `.git` gets a warning that entity cards and code grounding are off.
- **Resources (`--via mcp`):** the real server process (the largest-RSS process under the transport pid, so a launcher shim is tolerated) is sampled from `/proc`: first answer, start-up peak, peak and settled RSS, CPU seconds, load average. `--cold` adds a cold reindex of a copy of the notes. `--check` gates first answer, peak and settled RSS and cold wall/peak at `--tolerance` (default 0.2) plus an absolute floor; CPU seconds and the start-up peak are reported only. Linux only; elsewhere skipped. An older `baseline.json` without these sections still checks the search counts.

**No-regression compare (v1.35).** `scripts/compare-release.sh --prev <version> --corpus <git checkout> --notes <rel> [--arm same|fresh|both] [--fixtures] [--federation]` runs the held-out sets through a published release and this build over MCP and diffs top-k paths and order, scores (1e-6), snippets, `matchedChunk`, entity cards, `related`, forwardlinks/backlinks of every note, `graph_path` and `graph_statistics`. `same` copies one index so both serve it (any difference is a code change); `fresh` builds each side's own (HNSW is random per build). Exit 1 on any difference. It needs the previous release from npm and `npm run build`.

## Gotchas

- Generation needs `claude` on the PATH, or write a set by hand. CI uses the fake `test/bin/claude`.
- Generator thresholds (facet share 20 percent, rare term = df <= max(2, 10 percent of docs)) are untuned.
- A set stops being blind once you fix the docs its misses land on: [KB fact](../knowledge-base/facts/a-blind-set-stops-being-blind-once-its-misses-are-fixed.md).
- `commander` options: `eval` has `enablePositionalOptions()`, so a root-level option must precede the subcommand name.

See also: [Retrieval tuning guide](./retrieval-tuning-guide.md), [CLI reference](../reference/cli-reference.md), [v1.13.0 changelog](../changelog/v1-13-0-builtin-eval.md).
