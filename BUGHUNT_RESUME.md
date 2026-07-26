# CONTINUE BUG HUNT — resume packet (session `ssl2-bughunt-S1010921`)

**Trigger phrase:** say **`continue bug hunt`** in a fresh context and start from this file.
**Last updated:** 2026-07-27 (window 3 close) · **HEAD when written:** `6d53411` · **Gate: PASS 1256/23, all counters 0, rc=0.**

> **WINDOW 3 CLOSED THE OPEN TABLE.** All five items that were open are resolved: `GATE-F5` FIXED
> (`a7eb2db`), `HX-2` FIXED (`001a0e6`), `HX-1` FIXED (`6d53411`), `HX-3` and `HX-4` verified
> **FALSE POSITIVE**. One new finding (`GATE-F7`) was confirmed-but-inert and deliberately not
> patched — see the register. **Peers were gone:** CMD2/CMD3 board writes were a day stale, so the
> no-colonizing rule had no live counterparty and one seat held every surface.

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

## STILL OPEN — nothing from the prior table; here is where to resume

Findings live in `Orchestrator/handshake/receipts/bughunt-HUNTER-{D,E,F,X}.yaml` (also under the
workspace-root `Orchestrator/`). **FP-verify each from source before fixing — 4 of the last 8 claims
did not survive contact with the source.**

**The prior open table is CLOSED.** `GATE-F5` FIXED `a7eb2db` · `HX-2` FIXED `001a0e6` · `HX-1` FIXED
`6d53411` · `HX-3` + `HX-4` verified FALSE POSITIVE. Where to hunt next, in priority order:

| # | Lead | Why it is the next-best place to look |
|---|---|---|
| 1 | **Enumerate every remaining parity pair** | Three confirmed bugs (HD-1, HX-2, HX-1) were the SAME defect: one rule, two doors, one enforcer — and each time the *unenforced* side was the one making the trust claim. `PARSE_BUDGETS` still declares `VOID_BYTES`, `LINE_BYTES`, `MAX_VOIDS`, `HASH_CEILING_BYTES`. For each, list every door touching that artifact and check each one. A mechanical sweep with a proven hit rate, not a hunch. |
| 2 | **CMD3's abandoned harness backlog** | Its tranche is UNCOMMITTED and it logged ~9 accepted-but-unfixed defects: A8/A9 (`w3-seal.mjs:76` asserts only AC-5; two empty ledgers seal as "reproducible"), A10 (`regression-probe.mjs:54` bare `catch` ⇒ passes on ANY throw), A11 (`:97` reads `undefined` as "gate has teeth"), A12/A13, C3, H1, B-7 (three zero-test files, 334 lines), B-8 (`grep -c '^test('` undercounts 25/91 — **the same counts-lines-not-occurrences defect as GATE-F3**). Source: auto-memory `session-1010921-cmd3-verify-seat.md`. **RESOLVED 2026-07-27 (deep-dive w4b; workspace commits `770b48f7`+`daa50678`):** all 9 closed + 4 found en route; `harness.test.mjs` 18/18 (sabotage REDs asserted-applied); verify-receipt 97/97; C3 = F-C3 stale (closed by product `VOID_REASONS`); H1 definition unrecoverable — recorded, not invented. |
| 3 | **The pre-W4 workflow fossil** | `.claude/workflows/stacked-search-loom.js` is 34,984 B vs the repo's 50,298 B (`key_facts` 3 vs 22), and the 104-test conformance suite does NOT guard it (`WF_PATH` = repo copy only). Running it reproduces the defect W4 closed. **Two copies with one guard is worse than two with none.** |
| 4 | `GATE-F7` (latent, logged not fixed) | Confirmed use-before-assignment in the gate's inventory union; proven inert by differential execution. Left alone because repairing it moves the gate fail-**open** and no test could fail today. Becomes live the moment anything besides the undeclared reconcile iterates `INVENTORY`. |
| 5 | CMD2's raised-not-taken | A zero-width (`U+200B`) excerpt passes BOTH excerpt doors because `U+200B` is not `\s`. Deferred deliberately: `normaliseExcerpt` feeds the `fact_id` mint formula, so it needs a migration, not a hunt patch. |

**The lens that found all three of this window's bugs, worth carrying:** *when a codebase declares a
budget or rule, enumerate every door that touches the same artifact and check each one.* Parity is the
bug class; the individual gap is only its symptom. It is also how `cmd2-001` was found ("three paths
had ceilings; one didn't") — the same question, asked four times now, four hits.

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
