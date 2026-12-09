---
title: The vitest CLI --exclude is ignored when the config's projects set their own exclude
tier: fact
domains:
  - testing
status: active
last_updated: '2026-12-09'
id: vitest-cli-exclude-is-ignored-when-projects-set-exclude
confidence: high
last_verified: '2026-12-09'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && npx vitest list --project unit --filesOnly | wc -l
provenance:
  - fast-ci plan (PR #115), vitest 4.1.12
sources:
  - vitest.config.ts
  - package.json
tags:
  - gotcha
  - vitest
  - ci
---

# The vitest CLI --exclude is ignored when the config's projects set their own exclude

## Claim
With `test.projects` in `vitest.config.ts` (vitest 4.1.12), each project that sets `exclude` keeps it and a
`vitest run --exclude <glob>` on the command line has no effect on that project, so a filter built from CLI excludes
silently selects every file.

## Instead
Split the files into named projects in the config (`unit`, `integration-index`, `integration`, `e2e`, `heavy`,
`eval`) and select with `vitest run --project <name>`. `test/unit/test-tiers.test.ts` keeps the `HEAVY` list honest.

## How to verify
`npx vitest list --project unit --filesOnly` lists only `test/unit/**` files that are not on the `HEAVY` list.

## Consequences
Every tier change edits `vitest.config.ts`, not the npm scripts' flags.
