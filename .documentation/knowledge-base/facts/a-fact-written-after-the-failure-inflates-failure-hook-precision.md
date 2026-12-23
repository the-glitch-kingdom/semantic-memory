---
title: Facts written after a failure inflate failure-hook precision in a replay
tier: fact
domains:
  - testing
status: active
last_updated: '2026-12-23'
id: a-fact-written-after-the-failure-inflates-failure-hook-precision
confidence: high
last_verified: '2026-12-23'
provenance:
  - memory-at-the-right-moment plan (#125), Phase 3
sources:
  - src/core/failure-query.ts
  - scripts/eval-failures/build-set.mjs
tags:
  - gotcha
  - eval
  - failure-hook
audience:
  - developers
version: 1.0.0
estimated_read_time: 1 minute
---

# Facts written after a failure inflate failure-hook precision in a replay

## Claim
Replaying old failures against today's notes counts facts that were written after the failure, often because of it and quoting its error. Those match the error's words almost perfectly, so the evidence rule looks far better than a live hook would see: on the 1.37 sets, 30 of 39 right on dev with every fact, against 18 of 19 counting only facts that existed at the failure: about half of the facts shown in the first count were written later.

## Instead
Count only facts whose first commit to the docs predates the failure (`git log --diff-filter=A` per corpus) when reporting failure-hook precision. Report the all-facts number only as a regression reference for the same code.

## How to verify
Re-run `semantic-memory eval-failures --gate phrase --hits-in <hits> --judgments <judgments> --cases <split>` and compare with the time-filtered count in the plan notes.
