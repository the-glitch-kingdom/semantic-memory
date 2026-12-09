// Default vault schema shipped with semantic-sidekick.
// Intentionally minimal — the plan is to grow from pain, not preempt it.
// Users can override with a vault.schema.yml at the vault root.

export const DEFAULT_SCHEMA_YAML = `# semantic-sidekick vault schema (minimal starter).
# Override by placing a vault.schema.yml at the vault root.

version: 1

# Provenance fields — apply to all types, enforced by lint.find_missing_provenance.
# sources:         URLs or filesystem paths the note was derived from
# derived_from:    wikilinks to other notes this one synthesizes
# last_verified:   ISO date this note was last confirmed true (YYYY-MM-DD).
#                  Set at creation and by verify_note; NOT bumped on ordinary edits.
#                  Drives confidence decay (see the decay: block below).
# evergreen:       true → the note is pinned against decay while last_verified is
#                  within 365 days; after that it decays normally (re-affirm to reset).
# status:          one of: draft | active | stale | deprecated | archived
# confidence:      one of: high | medium | low
provenance_fields:
  - sources
  - derived_from
  - last_verified
  - status
  - confidence

# Allowed status values (enforced by schema_violations lint).
status_enum: [draft, active, stale, deprecated, archived]
confidence_enum: [high, medium, low]

# Note types. Each type declares its required frontmatter.
# Any field not listed as required is allowed but not enforced.
types:
  note:
    description: Generic note — default type when \`type\` frontmatter is absent
    required: [title, status]

  decision:
    description: Architectural or process decision with dated rationale
    required: [title, status, decided_on, decision_maker]

  gotcha:
    description: Compressed lesson from a past incident/bug/surprise
    required: [title, status, last_verified, severity]

  source:
    description: External reference (paper, blog post, doc) used as provenance
    required: [title, status, source]

  alias:
    description: Learned human→artifact vocabulary entry (v1.4 lexicon). Maps the human's phrasing to a concrete path/symbol.
    required: [canonical]

  dossier:
    description: Entity-centric living note (v1.5). One per critical component — purpose, failure modes, knobs, incident log, current state. Accretes in place.
    required: [title, status, entity]

  profile:
    description: Speaker profile (v1.5). Models how THIS human communicates — severity calibration, chronic omissions, verbosity, shorthand. One human, one profile.
    required: [title, status]

# Severity values for gotcha type.
severity_enum: [low, medium, high, critical]

# Lint policy. Each rule has a default severity that pre-commit/CI consumes.
lint:
  missing_provenance:
    # Triggers when a note type in this list has no sources AND no derived_from.
    applies_to: [note, decision, gotcha]
    severity: warn
  stale:
    # Triggers when last_verified is older than this many days (0 = disabled).
    max_age_days: 180
    severity: warn
  schema_violations:
    # Triggers on missing required fields, unknown type, or enum mismatch.
    severity: error

# Confidence decay (v1.3). Down-weights search results by time since last_verified.
# Composes multiplicatively with load_priority — it never removes notes, only ranks
# them lower (floored). Set enabled: false for byte-identical pre-v1.3 ranking.
decay:
  enabled: true
  # A note with no usable last_verified (missing, unparseable, in the future) is aged by:
  #   git      the date of its last git commit (one "git log" per index build); no repo, or an untracked or edited
  #            file, takes missing_penalty. last_validated is never read: it is not verification.
  #   mtime    its last_updated/updated/date/lastmod, else the file mtime
  #   penalty  flat missing_penalty        fresh  no decay (the behaviour before v1.11)
  missing_last_verified: git
  missing_penalty: 0.85
  default_half_life_days: 365   # multiplier = 0.5 ^ (age_days / half_life)
  per_type:
    decision: 365
    note: 365
    gotcha: 180
    source: null                # null = never decays
    proposal: 14
  floor: 0.1                     # notes never drop below this multiplier
  hotness_boost:
    enabled: false              # extend half-life for heavily-backlinked notes (opt-in)
    cap: 2.0
  # Grounding (code-graph): a doc that cites a file that is gone is down-weighted a little per file (at most 3), never
  # below floor. Drift (cited files changed since the doc was written) is shown on results, not ranked, until
  # drift_penalty is below 1 (e.g. 0.97 per file). "code: false" switches grounding off.
  code:
    enabled: true
    drift_penalty: 1
    dead_penalty: 0.95
    floor: 0.8
    archive_candidate: 0.85       # hewtd verdict archive-candidate

# Path-class ranking (v1.4). Down-weights whole regions of the vault by path glob
# (composes multiplicatively with decay + load_priority). First matching rule wins.
# The default down-weights archived notes so retired docs stop dominating results,
# and "exclude" drops them from search results entirely (set exclude: [] to keep them,
# down-weighted). Globs match with dot: true, so .documentation/archive/ is covered.
path_class:
  enabled: true
  rules:
    - glob: "**/archive/**"
      multiplier: 0.3
    # Keep a large generated-table folder searchable but out of BM25 corpus statistics (#108):
    # - glob: "tables/**"
    #   multiplier: 0.7
    #   corpus_stats: false
  exclude:
    - "**/archive/**"

# Index and search results (v1.9.1). path_class.exclude docs are not indexed: they are graph nodes
# only (frontmatter and links, no chunks, vectors or BM25), so "supersedes" edges still resolve.
# results.exclude docs are indexed and linked but never returned by a search.
results:
  exclude:
    - "**/INDEX.md"
    - "**/REGISTRY.md"
    - "**/reports/link-check-*.md"

# Knowledge graph (v1.9). Generated hub files link to everything, which makes every
# note a neighbour of every other: they are left out of the graph.
graph:
  exclude_hubs:
    - "**/INDEX.md"
    - "**/REGISTRY.md"

# Frontmatter fields authors write to be found (v1.10). "lexical" fields join the text every BM25 chunk
# of a note is also indexed under; "vector" fields become extra metadata chunks (the first of purpose /
# summary / description a note has, plus every symptom phrase). Object-form symptoms are read from
# symptom_keys (error_pattern is regex text: BM25 only). A note's vector score is max(best body cosine,
# meta_weight x best metadata cosine). Notes with "generated: true" are never indexed or returned.
index_fields:
  lexical: [title, purpose, summary, description, keywords, tags, symptoms]
  vector: [purpose, summary, description, symptoms]
  symptom_keys: [user_phrase, error_pattern, alert_name]
  meta_weight: 0.8

# Whole-doc coverage and link prior on the fused search_hybrid candidates (v1.10), applied after fusion:
# score *= 1 + coverage_weight * (idf-weighted share of the query's terms found anywhere in the note), and
# score *= link_prior for a note with >= link_prior_min_links outgoing links. Off by default: on the train
# splits neither gained an answer (retrieval tuning guide). Try coverage_weight 0.3 / link_prior 1.1 and measure.
ranking:
  coverage_weight: 0
  link_prior: 1
  link_prior_min_links: 5
  # score *= 1 + clause_weight * (best cosine at which a note answers two clauses of a question in different sections); 0 (the default) is off
  clause_weight: 0
  # a note's BM25 share in the fused score *= min(1, cosine / best cosine) ^ lexical_agreement, so a note that matches one clause's wording but is weak on meaning cannot outrank the one holding the whole answer (#91); 0 (the default) is off, 0.4 fixes the repro but lost the held-out gate
  lexical_agreement: 0
  # Fold a result whose best chunk is >= threshold cosine to a higher kept result into that result's also_in, so
  # several same-topic notes stop crowding the canonical doc out of the top 3 (#111). Off by default: it lost a
  # multi-facet question on the held-out gate. A bad threshold falls back to 0.8.
  # diversity:
  #   enabled: true
  #   threshold: 0.8

# Cross-encoder rerank of the top 30 fused search_hybrid results (v1.9). Off by default: it
# adds ~0.7 s per search on CPU and the model (~90 MB) downloads on first use. See the
# retrieval-tuning guide for the measured trade-off. Falls back to the fused order if the model is unavailable.
rerank:
  enabled: false
  model: "Xenova/ms-marco-MiniLM-L-6-v2"

# Usage-feedback ranking (v1.5). Boosts notes that get CITED after retrieval (per
# the local selection log) so load-bearing knowledge floats up. Bounded by cap to
# stop a feedback runaway; composes multiplicatively with decay + path_class +
# load_priority. A no-op until the selection log has citations. The complementary
# signal (retrieved-but-never-cited "decoys") is surfaced by lint_vault, NEVER
# auto-down-ranked. Set enabled: false for byte-identical pre-v1.5 ranking.
usage_boost:
  enabled: true
  cap: 1.5            # max multiplier a note can earn from citations
  per_citation: 0.1   # multiplier += per_citation × citation_count, then capped

# Token-frugal tool surface (v1.4). When enabled, the server registers a reduced
# tool set in modes that don't need the full surface (outage-silence → search/read
# only). DEFAULT OFF — mid-session mode switches don't re-register, so opt in and
# dogfood before relying on it.
tools:
  conditional: false

# Selection-logging telemetry (v1.3.1). Records what search returned and which
# note the answer used, to a LOCAL append-only JSONL at
# .claude/.semantic-memory/selection.jsonl (gitignored; for a --read-only server
# it is in the index dir, .semantic-sidekick-index/). Never leaves the machine.
# Feeds the decay_candidates lint and (later) usage-feedback ranking. Set
# enabled: false to disable all logging.
telemetry:
  enabled: true

# Federated search (v1.19). Off until a source is listed: search_hybrid then also searches the docs tree of
# each source (read-only; the index is built under this vault index dir) and labels results with "source".
# path is relative to this vault; weight scales that source (default 1). When hit-em-with-the-docs has
# reconcile.related_repos configured, those sibling repos docs trees join too; related_repos: false opts out
# (related_repos: opt-in adds them as default: false sources). default: false makes a source opt-in: searched only
# when a call names it (sources: [label], CLI --source). locked: true indexes it once and never reconciles it.
# cold_storage: false ignores hit-em-with-the-docs' old docs generations (long-term memory).
# project_docs: true (default off) adds the project's own docs tree (hewtd docs_root, else .documentation) as source
# "docs", so one search_hybrid and the prompt hook return one list over this vault and the docs tree. It builds a second
# index of the docs tree under this vault index dir. Listing that tree under sources: has the same effect.
# federation:
#   sources:
#     - label: platform-docs
#       path: ../platform/.documentation
#       weight: 1
#     - label: legacy
#       path: ../frozen-docs
#       default: false
#       locked: true
#   related_repos: true
#   project_docs: true
#   cold_storage: true
`;
