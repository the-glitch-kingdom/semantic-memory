# Measure and tune search on your docs

One loop across two tools: `semantic-memory` measures what search returns, and hit-em-with-the-docs (`hewtd`, `/reconcile`) fixes the docs. The `optimize-search` skill walks Claude through the same steps.

```
measure -> diagnose -> route each miss -> fix -> re-measure -> hold the gain
```

## 1. Setup

- semantic-memory 1.31.0 or later (the Targets table, the diagnosis and `eval init`).
- hit-em-with-the-docs 3.4.0 or later for the Targets section of `hewtd audit` (a project pinned to 2.x does not print it: check `npx hewtd --version` and update the package), and 3.x for `/reconcile --gaps`.
- The eval dir defaults to `<repo root>/.claude/.semantic-memory/eval/`, which is gitignored. Pass `--dir <folder>` to keep sets and floors somewhere else, for example a committed folder to share them.
- A full cold index build before you measure: `semantic-memory serve --reindex --notes .documentation`. An index built up by incremental edits can differ from a cold build.
- For every run, write down the corpus commit (`git rev-parse HEAD`), the semantic-memory and hewtd versions, and the config (`semantic-memory eval` prints the settings it ran with). A number without these cannot be compared later.

## 2. The targets

`semantic-memory eval init --notes .documentation` writes `targets.json` into the eval dir. Edit the values; the eval reads the file on every run. A value of `null` means "shown, not judged". A file that is not valid JSON stops the run and names the file. Rates are 0 to 1; `p95_ms` is milliseconds.

| metric | default | why it matters |
|---|---|---|
| `hybrid_at1` | 0.75 | below this an agent re-searches or guesses on a quarter of questions |
| `hybrid_at3` | 0.95 | the answer should be on the first screen almost always |
| `exact_at1` | 0.90 | keyword questions should be near-solved |
| `paraphrase_at1` | 0.75 | harder than keyword, but where users and agents actually live |
| `related_at1` | 0.85 | the top hit plus its linked neighbours should cover the answer |
| `verified_top3` | 0.80 | the returned docs should have been checked against the code |
| `no_missing_refs_top3` | 0.90 | the returned docs should not point at things that no longer exist |
| `negatives_flagged` | 0.85 | say "no strong match" when the answer is not in the docs |
| `false_flags` | 0.03 | a false "no match" on an answerable question costs more than a missed abstention |
| `p95_ms` | 100 | interactive budget |

Which tool owns which metric: the first five and the two negatives rows are search quality, measured by `semantic-memory eval`. `verified_top3` and `no_missing_refs_top3` are doc health seen through search; you fix them in the docs. The docs-wide version (purpose, verified, missing refs, unreviewed, secrets, flows) is the advisory Targets section of `npx hewtd audit`. `p95_ms` is machine speed.

## 3. Question sets

A set is a `.jsonl` file in the eval dir, one object per line: `{id, tier, q, facets, blind}`, with optional `expected` doc paths.

- `tier` is `exact` (keyword), `paraphrase`, `multi` (the answer spans docs) or `negative` (the docs do not answer it; mark it `negative: true`).
- `facets` are regexes the answering text must match.
- `blind: true` marks a question the docs did not write.

**Targets are only validated against a blind set.** With no case marked blind the report prints `not validated` and judges nothing.

Writing a blind set:

1. Take questions from outside the docs: the code, git history, issues, and queries people or agents actually typed (`semantic-memory gaps --root . --json` and `usage-set` show real ones).
2. Write the facets from the answer you know is right, as regexes.
3. Run the leakage check. An agent that writes "blind" questions has already read `CLAUDE.md`, `AGENTS.md` and `.claude/rules/`. Grep each question's distinctive terms in those files and rewrite any that came from them. On one real first draft, 16 of 35 questions did.
4. Mark the file `"blind": true` on each case.

Write each facet as prose the answering doc would contain, never a code-line facet (a regex copied from a line of code: `class Foo:`, `x = 1`, `a => b`, a line ending in `;` or `{`). It will not match prose docs, so the case reads as coverage. In #101 the same questions gave 25/25 coverage with code-line facets, against 11 coverage, 6 ranking, 3 grounding and 5 answered with prose facets. The eval warns on stderr for each such facet; labels do not change.

Two rules follow:

- **Fixing a set's misses makes it non-blind.** Once you edit the docs those misses land on, the set has been used to tune the docs. Write a fresh held-out set before each docs pass, and flip the old one to `"blind": false`.
- **`eval generate` output is not blind.** It samples the docs, so the questions are written from them. It writes `blind: false`. Use it for a floor, not for validating targets.

## 4. The loop

1. `semantic-memory eval init --notes .documentation` writes `targets.json`, `BLIND-SETS.md` and a question template. Existing files are left alone. The eval needs at least one `.jsonl` set in the eval dir (or `--set <file>`); with none it stops with `No question sets`. Copy the template to a `.jsonl` file and write your blind set (section 3), and for a floor add `semantic-memory eval generate --notes .documentation` (not blind).
2. `semantic-memory eval --notes .documentation`. Read the Targets table. The `all` column covers every set; `blind` covers only blind cases, and `met` is judged on that column. A metric the blind set has no case for shows `-`. The noise line says `1/n`: a change of one question is not a signal, so do not celebrate or revert on it.
3. Read the Diagnosis section. Every miss gets one label, with a grep oracle result (`grep finds it at 8` or `grep misses it too`):
   - **coverage**: no doc answers it.
   - **grounding**: a doc answers it at #1, but the top docs are unverified or cite things that no longer exist.
   - **ranking**: a doc answers it but is not first.
   `--no-oracle` skips the grep oracle and the diagnosis when you only want the table.
4. Route each label:
   - coverage: `semantic-memory eval --notes .documentation --gaps-out gaps.json`, then `/reconcile --gaps gaps.json` (it proposes docs and phrases; nothing is applied without your acceptance), or write the doc. Each coverage line ends with `nearest: <path> k/n` (the non-archive doc holding the most facets, k of n) or `nearest: none`: a high k/n means extend that doc, none means write a new doc. `--gaps-out` also carries `id`, `tier`, `blind`, `facets`, `missing_facets`, `nearest_doc` and `expected` per entry. Real-usage gaps come from `semantic-memory gaps --root . --json`.
   - grounding: `/reconcile --changed`, or `/reconcile --next 10`.
   - ranking: the settings in `semantic-memory help tune-ranking` (`coverage_weight`, `clause_weight`, `lexical_agreement` for two-part questions, all off by default), chosen on your train split only; or report it (section 6).
   - docs-wide health: `npx hewtd audit`.
   Never hand-edit `INDEX.md` or `REGISTRY.md`; `npx hewtd maintain --quick` regenerates them.
5. Re-measure on a fresh blind set, with a cold build, and compare with the recorded run. Ignore changes of `1/n` or less.
6. Hold the gain: `semantic-memory eval --notes .documentation --baseline` once the change holds, and `semantic-memory eval --notes .documentation --check` afterwards to fail on a regression.

Never choose a setting, a threshold or a docs fix from the held-out questions. Choose from the train split and the misses, and report held-out as measured.

## 5. A worked example

One real docs tree, before and after a docs reconcile pass:

| set | @1 before | @1 after |
|---|---|---|
| non-blind (written from the docs) | 0.64 | 0.91 |
| blind (written from outside) | 0.27 | 0.30 |

The non-blind set improved by 27 points because the pass fixed exactly its misses. The blind set moved by 3 points, about one question in the set. The grep oracle found only 0.35 @1 on the blind set too, which says most blind misses were coverage: the docs did not hold the answer, so no ranking change could surface it. Without a blind set and the oracle, the first table reads as victory.

## 6. Reporting a ranking problem

If a ranking miss is not fixed by the settings, file an issue with an anonymised repro: a few docs that show the problem (names and content you are happy to share) and the questions as `{id, tier, q, facets}` JSONL, plus the Targets table and Diagnosis section from `semantic-memory eval --notes .documentation --json`. Include the versions and the commit from step 1. File it on the semantic-memory GitHub repository.

## 7. Graph and resources (v1.35)

`--baseline` and `--check` also hold the knowledge graph and, with `--via mcp`, the server's memory and speed.

- **Graph arm.** The eval parses your links itself and compares `forwardlinks`/`backlinks` per note (precision, recall, and the exact list), 30 seeded `graph_path` pairs, `graph_statistics` and `search_graph`. Editing a link changes a list, so `--check` fails until you re-record with `--baseline`; the corpus-changed warning says so.
- **What `graph.exclude_hubs` drops.** By default `**/INDEX.md` and `**/REGISTRY.md` are not graph nodes, hand-written ones included, and the report prints how many edges and notes that removed. `generated: true` notes are dropped regardless. `exclude_hubs: []` keeps hand-written index pages; since the default `results.exclude` also hides them from `forwardlinks` and `backlinks`, relax that too, restart, and re-record.
- **Same-name wikilinks.** A bare `[[name]]` shared by notes in several folders resolves to the note sharing the most leading folders with the source (a tie gives no edge). After upgrading to 1.35 re-record the baseline.
- **Entity probes.** An optional `entities.json` in the eval dir: `[{ "name": "Foo", "path": "docs/foo.md" }]` (`path` optional). The card's path must match; a card that goes missing fails `--check`. A project without `.git` gets a warning that entity cards and code grounding are off.
- **Resources.** `semantic-memory eval --via mcp [--cold] [--tolerance 0.2]` samples the real server from Linux `/proc` (first answer, start-up peak, peak and settled RSS, CPU, load) and with `--cold` times a reindex of a copy of your notes. `--check` fails when first answer, peak or settled RSS, or the cold wall and peak grow by more than the tolerance (and an absolute floor: 500 ms, 20 MB, 2 s). A busy machine moves these numbers: re-run before believing a failure.
- **Comparing two builds.** `scripts/compare-release.sh` diffs a published release against this checkout through MCP; see the [retrieval eval guide](../.documentation/operational/retrieval-eval-guide.md#graph-arm-resources-and-entity-probes-v135).
