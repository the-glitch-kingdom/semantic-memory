#!/usr/bin/env bash
# Proves a build moves nothing: runs the same questions through a published release and this checkout's dist/ (MCP, telemetry off)
# and diffs top-k paths, order, scores (1e-6), snippets, matchedChunk, entity cards and the graph (compare-release.mjs). Needs `npm run build`.
#
#   scripts/compare-release.sh --prev <version|cli.js> --corpus <git checkout> --notes <rel> [options]
#
#   --prev      a published version (npm pack, node_modules linked from here) or the path of a release's dist/cli/index.js
#   --corpus    a git checkout (never written: each arm works on a `cp -a` copy)
#   --notes     the notes folder inside it, e.g. .documentation or content/en/docs
#   --arm       same (default): <prev> builds the index once, the folder is copied, and <prev> and local each serve a copy;
#               fresh: each builds its own index (HNSW is random per build: the result says how much that moves); both
#   --arm shared  the local build served through the shared daemon (`serve --shared`) while a SECOND project (a copy of the federation fixture) is loaded in the
#               same daemon before and during the run: compared with <prev> (shared-prev) and with local dedicated (shared-dedicated), same index, no band.
#               Needs a build that has `serve --shared` (exit 3 if not: Phase 4 of the shared-server plan adds it)
#   --base      with same/shared: a copy of the corpus whose index <prev> already built (skips the build)
#   --set       question sets (default: the held-out sets of gate-release.sh)
#   --fixtures  copy the fixture dirs the default sets need into <notes> (when the corpus is this repo)
#   --federation  also run the two-source set (test/fixtures/docs-vault as primary, test/fixtures/vault as source "vault")
#   --out       directory for the JSON reports (default: printed only)
# Per tool, every run also prints the estimated reply tokens (p50/p95/total) of <prev> and local; a tool whose p50 or p95 rose by more than
# TOKEN_TOLERANCE (default 0.1) fails the arm. Every server gets its own SEMANTIC_MEMORY_RUN_DIR: nothing here reaches a live daemon.
# Set COMPARE_TMP to keep the work dir. Exit 1 when any arm differs.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREV=""; CORPUS=""; NOTES=""; ARM=same; BASE=""; SETS=(); FIX=0; FED=0; OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --prev) PREV="$2"; shift ;; --corpus) CORPUS="$(cd "$2" && pwd)"; shift ;; --notes) NOTES="$2"; shift ;;
    --arm) ARM="$2"; shift ;; --base) BASE="$(cd "$2" && pwd)"; shift ;; --set) SETS+=("$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"); shift ;;
    --fixtures) FIX=1 ;; --federation) FED=1 ;; --out) OUT="$2"; mkdir -p "$OUT"; shift ;;
    -h|--help) sed -n 2,20p "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$PREV" ] && [ -n "$CORPUS" ] && [ -n "$NOTES" ] || { echo "usage: $0 --prev <version|cli.js> --corpus <dir> --notes <rel> [--arm same|fresh|both] [--base dir] [--set f]... [--fixtures] [--federation] [--out dir]" >&2; exit 2; }
[ ${#SETS[@]} -gt 0 ] || for f in real-corpus-heldout real-hub-heldout long-section-heldout long-section-hard-heldout absent-terms-heldout multi-hub-heldout whole-answer-heldout identifier-tier-heldout; do SETS+=("$REPO/test/retrieval-eval/$f.jsonl"); done

if [ -n "${COMPARE_TMP:-}" ]; then T="$COMPARE_TMP"; mkdir -p "$T"; else T="$(mktemp -d "${TMPDIR:-/tmp}/compare-release.XXXXXX")"; trap 'rm -rf "$T"' EXIT; fi
if [ -f "$PREV" ]; then PCLI="$PREV"
else
  pkg="${EVAL_CACHE:-$HOME/.cache/semantic-memory-eval}/pkg-$PREV"
  if [ ! -d "$pkg/package" ]; then mkdir -p "$pkg" && (cd "$pkg" && npm pack -q "@theglitchking/semantic-memory@$PREV" >/dev/null && tar xzf ./*.tgz) && ln -s "$REPO/node_modules" "$pkg/package/node_modules"; fi
  PCLI="$pkg/package/dist/cli/index.js"
fi
LCLI="$REPO/dist/cli/index.js"
[ -f "$PCLI" ] && [ -f "$LCLI" ] || { echo "missing dist/ (run npm run build)" >&2; exit 1; }
export SEMANTIC_MEMORY_NO_TELEMETRY=1
status=0

if [ $FIX = 1 ]; then # the sets' fixture docs sit inside the notes folder of this repo, as eval-against-release.sh puts them
  FXDIR="$T/corpus"; cp -a "$CORPUS" "$FXDIR"; CORPUS="$FXDIR"
  for fx in long-section long-section-hard multi-hub identifier-tier; do mkdir -p "$CORPUS/$NOTES/$fx" && cp "$REPO"/test/fixtures/$fx/*.md "$CORPUS/$NOTES/$fx/"; done
fi
reindex() { (cd "$2/${3:-.}" && timeout 3600 node "$1" --notes "$NOTES" --reindex </dev/null >/dev/null 2>&1); }
run() { # name, a-root, b-root, sets..., then extra mjs args after --
  local name="$1" a="$2" b="$3"; shift 3
  echo "== $name"
  node "$REPO/scripts/compare-release.mjs" --a "${ACLI:-$PCLI}@$a" --b "$LCLI@$b" --notes "$NOTES" --token-tolerance "${TOKEN_TOLERANCE:-0.1}" ${OUT:+--out "$OUT/$name.json"} "$@" || status=1
}

if [ "$ARM" = same ] || [ "$ARM" = both ]; then
  if [ -n "$BASE" ]; then base="$BASE"; else base="$T/base"; cp -a "$CORPUS" "$base"; reindex "$PCLI" "$base"; fi
  cp -a "$base" "$T/same-a"; cp -a "$base" "$T/same-b"
  run same-index "$T/same-a" "$T/same-b" --set "${SETS[@]}"
fi
if [ "$ARM" = shared ]; then
  node "$LCLI" serve --help 2>&1 | grep -q -- --shared || { echo "shared arm: this build has no \`serve --shared\` yet" >&2; exit 3; }
  if [ -n "$BASE" ]; then base="$BASE"; else base="$T/base"; cp -a "$CORPUS" "$base"; reindex "$PCLI" "$base"; fi
  cp -a "$base" "$T/same-a"; cp -a "$base" "$T/same-b"
  # the second project: a copy of the federation fixture, indexed by the local build, in the same run directory as the shared side
  mkdir -p "$T/second" && cp -a "$REPO/test/fixtures/docs-vault/." "$T/second/" && node "$REPO/scripts/compare-release.mjs" --warm "$LCLI@$T/second" --notes .
  SECOND=(--second "$LCLI@$T/second" --second-notes .)
  run shared-prev "$T/same-a" "$T/same-b" --b-args --shared "${SECOND[@]}" --set "${SETS[@]}"
  ACLI="$LCLI" run shared-dedicated "$T/same-b" "$T/same-b" --b-args --shared "${SECOND[@]}" --set "${SETS[@]}"
fi
if [ "$ARM" = fresh ] || [ "$ARM" = both ]; then
  cp -a "$CORPUS" "$T/fresh-a"; cp -a "$CORPUS" "$T/fresh-b"; reindex "$PCLI" "$T/fresh-a"; reindex "$LCLI" "$T/fresh-b"
  run fresh-build "$T/fresh-a" "$T/fresh-b" --set "${SETS[@]}"
fi
if [ $FED = 1 ]; then
  NOTES=.; fed() { # dir: a docs-vault copy whose source "vault" is its own copy of the vault fixture
    mkdir -p "$1" && cp -a "$REPO/test/fixtures/docs-vault/." "$1/" && cp -a "$REPO/test/fixtures/vault" "$1/../$(basename "$1")-vault"
    printf 'federation:\n  related_repos: false\n  sources:\n    - {label: vault, path: %s}\n' "$1/../$(basename "$1")-vault" >"$1/vault.schema.yml"
  }
  if [ "$ARM" = fresh ]; then
    fed "$T/fed-a"; fed "$T/fed-b"
    node "$REPO/scripts/compare-release.mjs" --warm "$PCLI@$T/fed-a" --notes . --wait-source vault
    node "$REPO/scripts/compare-release.mjs" --warm "$LCLI@$T/fed-b" --notes . --wait-source vault
  else # same index: the primary and its source index are built once by <prev>, then copied (the source path inside the schema is rewritten)
    fed "$T/fed-base"; node "$REPO/scripts/compare-release.mjs" --warm "$PCLI@$T/fed-base" --notes . --wait-source vault
    for s in a b; do cp -a "$T/fed-base" "$T/fed-$s"; cp -a "$T/fed-base-vault" "$T/fed-$s-vault"; sed -i "s#fed-base-vault#fed-$s-vault#" "$T/fed-$s/vault.schema.yml"; done
  fi
  run federation "$T/fed-a" "$T/fed-b" --wait-source vault --set "$REPO/test/retrieval-eval/golden-federation-heldout.jsonl" "$REPO/test/retrieval-eval/golden-federation.jsonl"
fi
exit $status
