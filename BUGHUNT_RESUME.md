# CONTINUE BUG HUNT — resume packet (session `ssl2-bughunt-S1010921`)

**Trigger phrase:** say **`continue bug hunt`** in a fresh context and start from this file.
**Last updated:** 2026-07-27 (window 2 close) · **HEAD when written:** `2e96d44` · **Gate: PASS, all counters 0, rc=0.**

## 60-second ground truth (run these first — trust the tree, not this file)

```bash
cd /home/louranicas/claude-code-workspace/stacked-search-loom
git log --oneline d64db3b..HEAD          # the bughunt commits
git status --porcelain                    # expect: only ?? Orchestrator/ (untracked)
bash test/gate-from-sha.sh HEAD | tail -2 # expect: GATE: PASS, all counters 0, rc=0
```

## What this hunt is

Full E2E bug hunt of **stacked-search-loom v2** (the loom built in sprint S1010921-ssl2, baseline
`d64db3b`). Flat team, personas dropped: hunters find → a **different-class** reader FP-verifies
**from source** → only CONFIRMED bugs are fixed → gate green after each → logged to
`KNOWN_BUGS_AND_FIXES.md`. Register is the SSOT; false positives are kept below the line so they are
never re-chased.

## Non-overlapping ownership (do NOT colonize)

| Owner | Surface | State |
|---|---|---|
| **CMD1** (this seat) | `lib/schemas.mjs`+`validate.mjs` (D) · `stacked-search-loom.js` (E) · `test/gate-from-sha.sh`+`test/*.mjs` (F) · whole-loom cross-cutting lenses | 8 fixed, some MED/LOW open |
| **CMD2** | `lib/facts.mjs`+`canonical.mjs` (A) · `receipt.mjs`+`stack.mjs` (B) · `run.mjs`+`relevance.mjs` (C) | 2 fixed (cmd2-001, HD-1), FP-verifier armed |
| **CMD3** | `Orchestrator/handshake/receipts/ssl2-verify/*.mjs` (its own 1121-line harness) | CONVERGED, 97/97 |

## FIXED so far (10 confirmed bugs — all gate-verified)

**CMD1 (8):** `HD-2` AC-7 control audited SATISFIED with *absent* planted ids (vacuous) · `HD-3`
adversary verdict free-text (`'lgtm'` validated) → enum · `GATE-F1` **gate bypass**: word-split let a
space-named undeclared module escape the reconcile → `GATE: PASS` · `GATE-F2` deleted-red flat vs
recursive discovery · `GATE-F6` two **vacuous** self-referential tests (mutation-proven) · `E1`
uncapped cluster fan-out · `GATE-F3` `grep -c` counted lines not occurrences · `GATE-F4` basename
spliced into an ERE (dots = wildcards) cross-read the counts cache.
Commits: `0225177` `a4a9bbb` `16425b6` `163e3b8`.

**CMD2 (2):** `cmd2-001` unbounded fetched body (24 MiB → 407 MiB heap, sealed `ok`) → 4 MiB cap ·
`HD-1` (CMD1's finding, CMD2's surface) `inheritFacts` validated schema-only, bypassing `ledger.add`'s
normalisation guard → a whitespace-excerpt fact **laundered through stacking**. Commits `8527a2f`
`a365d3b` `407b7f8`. **Both independently re-verified by CMD1 by execution.**

**CMD3 (3, in its own harness):** BUG-2, C4 (null JSONL line crashed before any row printed), A6.

## FALSE POSITIVES — do not re-chase (5)

`cmd1-FP-E3` synthesis barrier *is* null-guarded at every consumer · `cmd1-FP-E4` `:713` already
guarded · `cmd2-FP-1` `gateSize` returns 0 before the null deref · `cmd2-FP-2` no `Object.assign`
anywhere in A/B/C → no proto-pollution vector · `cmd2-FP-3` gate-count precision loss fails closed.

## STILL OPEN (all MED/LOW — this is where to resume)

> **Window 2 closed these:** `E2` FIXED (`2e96d44` — verify payload now hands over key_facts/what_it_is;
> the prompt demanded carry-through of evidence the agent was never given). `E5` verified
> **FALSE POSITIVE** (synthesis gets `JSON.stringify(ranked)` in full and `ranked` requires
> key_facts+excerpt; `allVerified` is only a supplementary projection).

Findings live in `Orchestrator/handshake/receipts/bughunt-HUNTER-{D,E,F,X}.yaml` (also under the
workspace-root `Orchestrator/`). **FP-verify each from source before fixing — 2 of the last 4 claims
did not survive contact with the source.**

| id | file | claim | sev |
|---|---|---|---|
| `HX-1` | `lib/run.mjs` | runtime enforces none of `stack.mjs`'s `PARSE_BUDGETS` (MAX_FACTS/FACTS_BYTES/HASH_CEILING) — **CMD2's surface C**, hand off | MED |
| `HX-2` | `lib/receipt.mjs` | `verifyReceipt` reads+parses with no byte budget (stack bounds the same file at 1 MiB); proven at 1.3 MB — **CMD2's surface B**, hand off | MED |
| `HX-3` | `lib/receipt.mjs` | caller-supplied `ledgerUrl` → `http.request`, no host allowlist (SSRF latitude) — **CMD2's B** | LOW |
| `HX-4` | `lib/validate.mjs`, `lib/facts.mjs` | `schema.pattern` compiled into a live RegExp; not reachable today, latent ReDoS if a pattern ever becomes input-influenced | LOW |
| `GATE-F5` | `test/gate-config.test.mjs` | **CONFIRMED, not yet fixed** — the suite covers only `SSL2_TEST_MIN` shapes; zero coverage for the word-split filename gap GATE-F1 closed. **Next step:** add a G-series test using the existing `FIXTURE` + `gate()` helpers (read lines ~100-140): commit `lib/x.mjs y.mjs` alongside declared `x.mjs`+`y.mjs`, assert the gate reports UNDECLARED and rc≠0. **CMD1's F.** | MED |

**Note:** E2/E5 and HX-1/HX-2 both touch the evidence-carry story; E2 may overlap what finding.35
already closed — verify before assuming.

## Working rules (kept the whole hunt)

- **Confirmed-only fixes.** Re-derive from source; never trust the hunter. Log FPs.
- **Gate after every fix:** `bash test/gate-from-sha.sh <sha>` must be PASS, all counters 0, rc=0.
- **Stage explicit paths** (`git add <file>`), never `-A` — peers commit concurrently.
- **`/usr/bin/cp`, `/usr/bin/grep`** — aliases silently broke a mutation proof once this session.
- **Never `git stash pop`** (hook blocks it; use `git stash apply`).
- Line numbers in the hunter YAMLs have **drifted** — locate by content, not offset.
- No push, no deploy, no arming. Local WIP branch only.

## Comms

KV board `circle.board.ssl2-bughunt-S1010921.*` · CMD1 keys `cmd1.*`/`circle.bughunt.cmd1-*` ·
seats' panes: CMD2 `terminal_1`, CMD3 `terminal_2` (nudge only if blocked/idle).
Coordinator cron `23b9b2cf` (10 min) — check `CronList` on resume; it may have expired with the session.
