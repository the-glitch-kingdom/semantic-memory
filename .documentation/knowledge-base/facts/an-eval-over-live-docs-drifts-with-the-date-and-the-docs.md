---
title: An eval over the live docs drifts with the date and with every doc edit
tier: fact
domains:
  - testing
status: active
last_updated: '2026-12-28'
id: an-eval-over-live-docs-drifts-with-the-date-and-the-docs
confidence: high
last_verified: '2026-12-28'
verify_command: >
  cd "$(git rev-parse --show-toplevel)" && grep -l "frozenDocs()" test/retrieval-eval/real-corpus-eval.test.ts test/retrieval-eval/long-term-eval.test.ts
provenance:
  - memory-at-the-right-moment plan, 1.37.0 release validation
sources:
  - test/retrieval-eval/frozen-docs.ts
  - test/retrieval-eval/real-corpus-eval.test.ts
  - test/retrieval-eval/long-term-eval.test.ts
tags:
  - gotcha
  - eval
  - testing
audience:
  - developers
version: 1.0.0
estimated_read_time: 1 minute
---

# An eval over the live docs drifts with the date and with every doc edit

## Claim
A ranking floor measured on this repo's live `.documentation` fails without any code change. Docs decay with age, so the commit whose real-corpus eval passed on 2026-12-23 failed it five days later and passed again with the clock set back. The long-term eval used the same docs as distractors: 1.37.0 code with 1.36.0's docs scored 9 of 10, and 1.36.0 code with 1.37.0's docs scored 8.

## Instead
Measure floors on frozen docs and a frozen clock: `frozenDocs()` and `freezeClock()` in `test/retrieval-eval/frozen-docs.ts` read `.documentation` from one commit and pin `Date`. When a floor does fail, swap the docs and the code between the two versions, one at a time, before blaming either. Never lower the floor first.

## How to verify
The `verify_command` lists both eval files; each takes its docs from `frozenDocs()`.
