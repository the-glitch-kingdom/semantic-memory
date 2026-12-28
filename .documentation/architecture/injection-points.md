---
title: Injection Points
tier: reference
domains: [architecture]
audience: [developers]
tags: [hooks, skills, injection, context, debugging, v1.7.0, v1.7.2, v1.37.0]
status: active
last_updated: '2026-12-23'
version: '1.37.0'
purpose: Every place semantic-sidekick touches Claude's context — symptom→check table
load_priority: 8
---

# Injection points — everywhere sidekick touches Claude's context

> Four mechanisms put vault-derived content into Claude's working memory. Understanding which one is firing for a given symptom is 80% of troubleshooting. v1.7 adds one opt-in line to SessionStart (the skill-loop drafts note, 3c) and an opt-in gate on the failure hook (jev mode, 3b). v1.7.2 adds a PreToolUse redirect (3d) and the MCP server's own instructions (7). v1.37 adds the where-things-stand card (1), an evidence rule on the failure hook (3b) and an opt-in pre-edit hook (3e).

## 1. SessionStart hook — `<vault-state-since>` + `<vault-context>` blocks

**When:** every session boot.
**Source:** `hooks/vault-context.js` → `handleSessionStart`.
**Output shape:**
```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "<vault-state-since ...>...</vault-state-since>\n\n<vault-context source=\"sessionstart\" query=\"<seed>\">...</vault-context>"
  }
}
```
**Two blocks composed:**
- `<vault-state-since>` — 14-day summary of log.md kinds + the 6 most recent entries. Lets future-Claude see what past-Claude was doing.
- `<vault-context source="sessionstart">` — hybrid search results seeded from `{project basename} {git branch}`. Only when there is no session digest to page in (see below).

**Which corpora are searched (v1.5.2+):** every `semantic-vault` / `semantic-sidekick` / `semantic-memory` entry in `.mcp.json` whose `--notes` folder exists, in parallel (one CLI spawn each), hits merged by score. With the standard setup (`semantic-memory` + `semantic-memory-docs` since v1.26.0, `semantic-vault` + `semantic-sidekick` before) that is both the vault (`.claude/.vault`) and the docs (`.documentation --read-only`). When more than one corpus is searched each hit is labelled with its server — `` `path` (semantic-sidekick, score: 0.43) `` — so you know which `read_note` to call; with one corpus the format is unchanged. Before 1.5.2 only the first entry was searched, so an empty vault meant the docs never surfaced.

**Where the hook writes:** log events, dossiers, session digests and the speaker profile use one path — the first entry *without* `--read-only` (falling back to the first entry). `SIDEKICK_VAULT_PATH` overrides the whole lookup with a single path (search and writes).

**Side effects:**
- Resets `.claude/.sidekick-mode` to `vault-first`.
- If prior mode was non-default, logs `kind=mode_change` event so the reset is visible in log.md.

**v1.37 where-things-stand card (#127, on by default):** on `startup`, `resume` and `compact`, a `<vault-card>` block **replaces** `<vault-state-since>` and the seeded search (the drift check, speaker profile and curated digest stay; `clear` keeps the output above). Source: `hooks/session-card.js` `buildCard`. Lines, each left out when its source is missing:
```
<vault-card>
Today 2026-12-23.
Branch feat/x, last commit 1a2b3c4 <subject>.
Open PRs on this branch: #12 <title>.        (gh pr list --head <branch>, 2 s timeout)
Plan <slug>: Phase 2: <name>. Status: <the plan's Status line>.
Since the last session (2026-12-22 18:04Z): 3 docs changed, 1 fact added (<name>), 2 PRs merged (#7, #8).
</vault-card>
```
The "since" line needs the last-session marker, `.claude/.semantic-memory/last-session.json`, written atomically by a `SessionEnd` hook (`vault-context.js`, before any vault lookup, so it works with no vault). No marker means no "since" line. The card is capped at 300 tokens (~125 typical); 0.06 s without `gh`, ~0.5-0.75 s with it. Off: `SEMANTIC_MEMORY_SESSION_CARD=0`; `SEMANTIC_MEMORY_CARD_NO_GH=1` skips only the PR line. Why it replaced rather than joined: injected session-start paths were used later only 3-16% of the time, while 71% of compactions (54% of resumes) re-discovered branch, PR and plan state in their first 10 tool calls.

**Latency:** ~0.7s on cache hit, ~6s on cache miss. Searching two corpora in parallel adds ~130 ms (~0.67 s → ~0.8 s measured on a two-server project, v1.5.2).

## 2. UserPromptSubmit hook — `<vault-context source="prompt">` block

**When:** every user prompt, except (v1.36: with `SEMANTIC_MEMORY_INJECT_FILTER=1` a deterministic classifier `isProjectLookup` also skips the search for prompts that are not project lookups):
- Mode is `outage-silence` (hard-suppressed — see Layer 5 contract).
- Prompt is <8 characters.
- The prompt's normalized sha1 is in the fingerprint ring (last 10 prompts) — avoids re-injecting the same context for rephrased questions.
- The prompt is a background-task notification (`<task-notification>…`) or a subagent hand-back (`<agent-message …>`) (v1.7.2). Claude Code runs UserPromptSubmit for those turns too; before 1.7.2 the hook searched their XML (210 times in real transcripts).

**Which servers:** every `.mcp.json` entry named `semantic-*` with a `--notes` folder, e.g. `semantic-memory` +
`semantic-memory-docs` (v1.7.2; before, only `semantic-vault`, `semantic-sidekick` and `semantic-memory`).
**Filtering:** hits under an `archive/` folder at any depth are dropped (v1.7.2: they were in 83 of 141 injected
blocks on real prompts), then the score gate (`SEMANTIC_MEMORY_INJECT_MIN_SCORE`, 0.35) and the top 3.
**v1.36 injection measure (held-out, 33 useful lookups, 191 non-lookups):** floor 0.45 loses 6% of useful lookups and cuts 42% of non-lookups; the classifier (opt-in) loses 15% and cuts 86%, 10,099 against 33,052 tokens per 100 prompts. It missed the bar for a default (at most 1 lost in 50), so the default stays floor 0.35 with no classifier. "Not in the docs" lists only identifier-shaped terms (default on), so filler and typos are never reported as missing.

**Source:** `hooks/vault-context.js` → `handlePrompt`.

**Federated path (v1.33.0):** when the write vault's `federation` covers every other configured server (matched by real path, via `dist/core/federation.js`), the hook makes one `search --source primary --source <labels>` call, so the list is calibrated and labelled with the federation's labels. Otherwise, or if that call returns nothing parseable, it runs one search per server and sorts by raw score. SessionStart and the failure hook share `searchSources`, so they get the same list. Setup: [federation guide](../operational/federation-guide.md).
**Output shape:** identical to SessionStart but with `source="prompt"` and `query="<user prompt>"`. Searches the same corpora as SessionStart (above).

**Side effect:** capture-cue detection. If the prompt matches one of:
- `\bbecause\b`
- `\bdecided\b | \bwe chose\b | \bthe decision\b`
- `\bturned out to be\b | \bthe bug was\b | \bthe fix was\b`
- `\bgotcha\b | \bworkaround\b | \bhack\b`
- `\bnew convention\b | \bfrom now on\b | \bgoing forward\b`

…the prompt excerpt + cue is appended to `.claude/.semantic-memory/capture-pending.json` (legacy `.claude/.sidekick-capture-pending.json`) for the Stop hook to consume. Since v1.5.2 each item carries the hook input's `session_id`: a session's Stop asks about and clears only its own items, and SessionStart clears only its own, so concurrent sessions in one project never see each other's cues. Items without a `session_id` (written before 1.5.2) go to whichever session's Stop reads them first; other sessions' items older than a week are pruned.

**Fingerprint cache:** `.claude/.sidekick-fingerprints.json` — ring buffer of 10 sha1 hashes. Cleared on Phase 1 test runner invocation; otherwise persists across prompts within a session and across sessions.

## 3. Stop hook — `decision: "block"` with mode-specific reason

**When:** every session close, if capture is warranted.
**Source:** `hooks/vault-context.js` → `handleStop`.
**Output shape (blocking):**
```json
{
  "decision": "block",
  "reason": "<vault-transition-capture mode=\"research\">...</vault-transition-capture>"
}
```

Stop hook **does NOT use** `hookSpecificOutput` — Claude Code's schema rejects it for Stop. Top-level `decision` + `reason` only.

**Three variants:**

| Mode | Trigger | Reason block |
|---|---|---|
| `research` | pending.length > 0 | `<vault-transition-capture mode="research">` — synthesize_note dry-run instruction |
| `outage-silence` | always (end of outage) | `<vault-transition-capture mode="outage-silence">` — postmortem draft instruction |
| `vault-first` | pending.length > 0 | `<vault-capture-prompt>` — generic "name each item, file or acknowledge" |

**Non-blocking emit:** `{}` (empty object) — Stop hook schema validates this as valid no-op.

**Loop guard:** `CLAUDE_STOP_HOOK_ACTIVE=1` env var short-circuits — Claude is already mid-response to our prior block; don't re-block.

## 3b. PostToolUseFailure hook — `<vault-fact source="tool-failure">` (v1.6+, opt-in)

**When:** a Bash or `mcp__*` tool call fails, **only** with `SEMANTIC_MEMORY_FAILURE_HOOK=1`. Registered in `hooks/hooks.json` (matcher `Bash|mcp__.*`); when off it exits before any lookup (~30 ms).
**Source:** `hooks/vault-context.js` → `handleFailure`.
**What it does:** builds a query with `failureQuery(error, command)` (`dist/core/failure-query.js`), searches every `semantic-*` notes path, and injects the first hit under `facts/*.md` scoring ≥ `SEMANTIC_MEMORY_FAILURE_MIN_SCORE` (default 0.50) **that carries evidence** (v1.37, `failureEvidence`): the fact's body or `symptoms:` repeat a run of 5 words from the error's first lines (stack frames, paths, hashes and numbers removed; at least 2 non-stopwords), or the error is a bare exit code other than 1/2 that the fact names together with the failed command's program. The block says which: `it names "<phrase>"` or `it names pkill, exit code 144`. Errors under 10 characters and bare exit codes 1 and 2 (this includes a compound grep with no match) are skipped before searching. One fact; the same fact at most once per session (`.claude/.semantic-memory/failure-shown.json`, current session only). The snippet is redacted.
**Skips:** interrupts, user denials, other tools, `outage-silence` mode.
**Why opt-in:** before 1.37 it was right 22 times in 293 on labelled real failures (dev split). With the evidence rule: dev 18 of 19, held-out 4 of 5, counting only facts that existed at the failure, and it shows on ~1.5% of failures instead of 41.9%. The default needs at least 40 shown on held-out with at most 2 wrong; the held-out set has only 20 answerable failures, so it stays opt-in. See [failure-lookup-guide.md](../operational/failure-lookup-guide.md).

**In jev mode (v1.7, `SEMANTIC_MEMORY_JEV=1`):** the candidate is chosen as without jev mode (first fact at >= 0.50). One live Jev call (`hooks/jev-bridge.py` → jev-loop `router.ask`) asks whether the fact fits this failure, and a confident no (<= 0.05) **vetoes** it; a yes or an unsure answer lets it through, marked `checked="jev"`. An error, a timeout or the daily ceiling (`SEMANTIC_MEMORY_JEV_DAILY_TOKENS`) injects nothing. Jev mode only ever makes the hook quieter: measured, Jev's no's are 99.7% right but it never says yes at >= 0.95. The whole lookup has a budget, `SEMANTIC_MEMORY_JEV_HOOK_BUDGET_MS` (1500). `SEMANTIC_MEMORY_FAILURE_HOOK=0` wins. See [jev-mode.md](../operational/jev-mode.md).

## 3c. SessionStart skill-loop note — `[skill loop] N skill drafts waiting` (v1.7, opt-in)

**When:** session start (`startup` or `resume`), only with the skill loop on and at least one draft in `.claude/.semantic-memory/skill-drafts/`. Once per session; nothing on `clear` or `compact`.
**Source:** `hooks/skill-loop.js`, a third SessionStart command after `session-start.js` and `vault-context.js`. Its `additionalContext` is merged with theirs.
**What it says:** `[skill loop] N skill draft(s) waiting for review (/skill-loop review).` It never shows a draft's content. Landed learned skills load through Claude Code's normal skill mechanism (section 4), not through a hook.
**Side effect:** starts the curator detached (`skill-loop curate --auto`) when due. It injects nothing.
**Off:** returns at once. Also returns at once under `SEMANTIC_MEMORY_REVIEWER=1`. See [skill-loop.md](../operational/skill-loop.md).

## 3d. PostToolUse grep steering (v1.36, replaces the v1.7.2 PreToolUse redirect; on by default)

**When:** after a `Grep` or a Bash `grep`/`egrep`/`fgrep`/`rg`/`ag`/`ack`/`git grep` whose path is a **folder** inside a corpus that a `semantic-*` server indexes (its `--notes` folder, or a glob under it). Three events, because Claude Code reports a grep's outcome differently: `PostToolUse` for the Grep tool and for a bare Bash grep (a no-match is a success with "No matches found", not a failure; see [the fact](../knowledge-base/facts/a-bare-grep-with-no-match-is-a-posttooluse-not-a-failure.md)), and `PostToolUseFailure` for a compound command (`grep x && y`) whose `error` is exactly "Exit code 1".
**Source:** `hooks/doc-search-redirect.js` (file name kept), matcher `Grep|Bash` on both events in `hooks/hooks.json`; there is no `PreToolUse` entry any more.
**What it does:** never denies. A pattern is *prose* when it has two or more plain words; identifiers, paths, quoted errors, regex syntax and single words are *exact* and add nothing. For a prose grep that found nothing, it appends the top 3 hits (redacted one-line excerpts, `archive/` dropped) under "grep found nothing for this wording; these docs may use other words:". At 1,000 docs or more, a prose grep that returned more than 50 lines is steered too (`SEMANTIC_MEMORY_STEER_BIG_CORPUS`, `SEMANTIC_MEMORY_STEER_MAX_LINES`).
**Adds nothing when:** grep already hit a top-3 file, or every hit is `no_strong_match`.
**Never acts on:** Read, Glob, `find`, a search of one named file, a search with no corpus path, outage-silence mode, a skill-loop reviewer run, or a repo whose `.mcp.json` has no `semantic-*` server and no plugin serving it.
**Cost:** about 27 ms when nothing is added; a steered call runs the one-shot CLI search: p50 921 ms, p95 1,196 ms.
**Off:** `SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT=0`, or `doc_search_redirect: off` in `.claude/.semantic-memory/config`.

## 3e. PreToolUse pre-edit notes — `<vault-context source="pre-edit">` (v1.37, opt-in)

**When:** before an `Edit`, `Write` or `MultiEdit` of a file that a doc or fact cites, **only** with `SEMANTIC_MEMORY_EDIT_HOOK=1` (`1`/`on`/`true`/`yes`). Matcher `Edit|Write|MultiEdit` in `hooks/hooks.json`, timeout 5 s.
**Source:** `hooks/pre-edit.js`. It never denies and never spawns the CLI or loads the model: it reads `code-refs.json` in each notes folder's `.semantic-sidekick-index/`, a path → citing-docs map that the server writes (tmp + rename, only when changed) as soon as the code graph lands after a load, sync or reindex. An index that has not been opened by a 1.37 server has no sidecar, so the hook adds nothing there.
**What it shows:** at most 3 lines, gotcha facts (with `## Instead`) first, then other facts, then docs, each `` `path` `` with a one-line excerpt (redacted). Once per file per session (`.claude/.semantic-memory/edit-shown.json`, current session only).
**Skips:** files nothing cites, generated files (INDEX.md, REGISTRY.md, lockfiles, `dist/`), files under a notes folder, `changelog/` docs, files outside the repo, outage-silence mode.
**Cost:** p50 ~36 ms, p95 ~44 ms on a 1.3k-doc corpus (a bare `node` start is ~17 ms); ~125-150 tokens per showing.
**Why opt-in:** about half of the notes are on target (44% dev, 48% held-out) and a replay shows no token saving to pay for ~900 tokens per session that edits cited files (net-saving rule).

## 4. Skill descriptions (always active, no hook involvement)

**When:** Claude evaluates which skill to use on every turn. This is the LLM-level routing layer, not a hook.

**Sources:**
- `skills/vault-first/SKILL.md` — default mode; triggers on project-scoped prose questions.
- `skills/research-mode/SKILL.md` — aggressive vault; triggers on "I'm researching", multiple sources, explicit `/mode research`.
- `skills/outage-silence/SKILL.md` — incident mode; triggers on "down", "broken", "customers", pasted stack traces, or explicit `/mode outage-silence`.
- `skills/semantic-first/SKILL.md` — docs lookup + research-notes routing; names the servers by role and the result fields (`missing_terms`, `passing_terms`, `entity`, …). Tests tie them to the release.

**Contract:** the `description:` YAML field in each SKILL.md is the classifier. Strong signals beat weak; explicit `/mode` is ground truth regardless of cues.

**No file on disk captures "current active skill"** — it's evaluated per-turn by Claude. The mode file captures the *mode*, which is a stronger behavioral anchor than which skill is active.

## 5. CLAUDE.md project rule (always-loaded context)

**When:** every session. Claude Code loads `.claude/CLAUDE.md` as project-level system prompt.
**Source:** `.claude/CLAUDE.md` — has two sidekick-owned rule blocks:
- **Vault-first rule** — cite-or-deflect contract for project questions.
- **Routing / mode indicator rule** — visible `[research]` / `[outage]` prefix, transition-capture requirement, `/vault` always respected.

**Contract:** these rules are the backstop when skill descriptions fail to fire or the hook injected no context.

## 6. Slash commands (`/mode`, `/vault`)

**When:** user types `/mode ...` or `/vault ...`.
**Source:** `commands/mode.md`, `commands/vault.md` — markdown files with frontmatter declaring `description`, `argument-hint`, `allowed-tools`.

**Mechanism:** Claude Code interprets the command file as a prompt template, substitutes `$ARGUMENTS`, and runs the body as instructions Claude follows.

**Effects:**
- `/mode` — writes `.claude/.sidekick-mode`, emits transition-capture prompts on research/outage exit, reports transition visibly.
- `/vault` — runs `search_hybrid` + `read_note`, works in any mode including outage-silence.

## 7. MCP server instructions and the always-loaded search tool (v1.7.2)

**When:** session start. Claude Code loads each MCP server's `instructions` even while its tools are deferred behind
tool search.
**Source:** `src/mcp/server.ts` `serverInstructions`. The text names the indexed folder (relative to the server's
working directory), says whether it is read-only, and says to call `search_hybrid` there before grepping it
(writable vaults also point at `synthesize_note`). Under Claude Code's 4,096-character limit.
**Always-loaded tool:** `search_hybrid` carries `_meta: {"anthropic/alwaysLoad": true}` in `tools/list`, so Claude
can call it without a `ToolSearch` first (Claude Code 2.1.285+; checked on 2.1.312 with a project `.mcp.json`).
The other tools stay deferred. To load every tool of one server, set `"alwaysLoad": true` on its `.mcp.json` entry.

## Summary — debugging "why didn't X happen?"

| Symptom | First check |
|---|---|
| No vault context at session start | `SIDEKICK_DEBUG=1 claude` — look for `[vault-context] event=SessionStart` in stderr; verify `.mcp.json` points at a real vault path |
| Vault context appears but seems stale | Since v1.5.2 the server rebuilds a stale cache at startup and the watcher reindexes edits; if it still looks stale, rebuild by hand — `semantic-memory --notes <vault> --reindex` — and check stderr for `Invalid frontmatter in …` / `Skipping …` |
| No `<vault-fact>` after a failed command | The failure hook is opt-in: set `SEMANTIC_MEMORY_FAILURE_HOOK=1`. It injects facts only (`facts/*.md`), at score ≥ 0.50, once per session per fact, and since 1.37 only when the fact repeats a run of the error's words (or names a bare exit code and the program) — `SIDEKICK_DEBUG=1` shows the search |
| No card at session start, or the old `<vault-state-since>` block instead | The card shows on `startup`/`resume`/`compact` only; `clear` and `SEMANTIC_MEMORY_SESSION_CARD=0` keep the old output. Not a git repo: no card. No "since" line: no `last-session.json` marker yet (written at `SessionEnd`) |
| No note before editing a file the docs cite | The pre-edit hook is opt-in (`SEMANTIC_MEMORY_EDIT_HOOK=1`). It reads `<notes>/.semantic-sidekick-index/code-refs.json`, written by a 1.37 server once the code graph loads: open a session (or `reindex`) first. Once per file per session; the path must be cited as a file of this repo |
| No `<vault-fact>` after a failed command in jev mode | Jev said no or unsure, or the call failed, timed out or hit `SEMANTIC_MEMORY_JEV_DAILY_TOKENS`: each injects nothing by design. `SIDEKICK_DEBUG=1` prints the reason. `jev-mode status` says whether jev-loop and the key are reachable. Is `SEMANTIC_MEMORY_FAILURE_HOOK=0` set? |
| No "skill drafts waiting" note | The skill loop is off (`skill-loop status`), there are no drafts (`skill-loop review`), or the event was `clear`/`compact`. |
| Docs never appear in `<vault-context>` | Pre-1.5.2 hooks searched only the first `.mcp.json` entry. Pre-1.7.2 hooks skipped a docs server not named `semantic-vault`/`semantic-sidekick`/`semantic-memory` (e.g. `semantic-memory-docs`). On 1.7.2+, check the entry's name starts with `semantic-`, it has an existing `--notes` folder, and a built index (`<docs>/.semantic-sidekick-index/`). `SIDEKICK_DEBUG=1` prints `search=` with every folder searched |
| Only archived docs would match | Hits under `archive/` are never injected (v1.7.2); search them with the MCP tools |
| Hits were added after a grep ("grep found nothing for this wording") | The grep steering (3d, v1.36). A grep is never denied any more; turn the added hits off with `SEMANTIC_MEMORY_DOC_SEARCH_REDIRECT=0` |
| No injection on a prompt that should trigger it | Fingerprint collision — `cat .claude/.sidekick-fingerprints.json` and check if your prompt's sha1 is there, or mode is outage-silence — `cat .claude/.sidekick-mode` |
| Stop hook doesn't fire capture prompt | Check `.claude/.semantic-memory/capture-pending.json` — no items with this session's `session_id` = no cues matched this session's prompts |
| Claude doesn't cite notes | vault-first skill didn't fire — check `ls .claude/skills/vault-first` (should be symlink to `skills/vault-first`); CLAUDE.md rule may also be missing |
| `[outage]` prefix on non-incident turn | `cat .claude/.sidekick-mode`; if it says `outage-silence`, run `/mode vault-first` |
| `/mode` command doesn't persist | Permission issue writing to `.claude/.sidekick-mode` — check the command ran via `/mode status` afterward |
