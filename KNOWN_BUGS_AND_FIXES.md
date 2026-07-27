# stacked-search-loom v2 — Known Bugs & Fixes

**Register for the E2E bug hunt (session S1010921-bughunt).** Baseline sha at hunt start: `d64db3b`
(gate PASS 1224/23 all-0). Every row: a hunter finds → a **different-class** verifier CONFIRMS or
marks FALSE-POSITIVE from source → CONFIRMED bugs are fixed immediately → re-gated. FALSE-POSITIVEs
are kept below the line so we never re-chase them.

> Discipline: confirmed-only fixes; single-writer per surface (no colonizing); gate-from-sha green
> after every fix; adverse suite stays in every gate.

## Surface map (RECONCILED 3-way — canonical session `ssl2-bughunt-S1010921`, no colonizing)

Two hunts converged (CMD3 self-launched ~42s before CMD1). Reconciled so every file has exactly
one owner and nothing is re-hunted:

| Owner | Surface | Files | Role |
|---|---|---|---|
| **CMD3** | verification harness | `Orchestrator/handshake/receipts/ssl2-verify/*.mjs` (1121 L) | 3 forge hunters + FP-verifier (RUNNING) |
| **CMD2** | lib core A/B/C | `facts.mjs`+`canonical.mjs` · `receipt.mjs`+`stack.mjs` · `run.mjs`+`relevance.mjs` | FP-verifier + maintainer |
| **CMD1** | lib D/E/F + entry + cross-cutting | `schemas.mjs`+`validate.mjs` · `stacked-search-loom.js` · `test/gate-from-sha.sh`+`test/*.mjs` · **whole-loom lenses:** injection · resource/DoS · async/concurrency · dependency | Agent hunters + FP-verify + gate |

Every finding: hunter → **different-class** verifier CONFIRMS/FALSE-POSITIVE from source → CONFIRMED
fixed immediately by the surface owner → gate-from-sha green → logged here.

## CONFIRMED bugs (fixed)

| # | Surface | Bug (one line) | File:line | Verified by | Fix commit | Status |
|---|---|---|---|---|---|---|
| cmd2-001 | C | Fetched body normalised with **no byte budget** — the only unbounded input path, and the only one fed by an arbitrary remote. 24 MiB body → 407 MiB heap and a sealed `outcome: ok` | `lib/run.mjs:273` (pre-fix) | CMD2 — re-derived **by execution** end-to-end through `runMission`, not by reading | see §cmd2-001 | **FIXED** · +6 tests · RED-before-GREEN proven |

| cmd1-HD2 | D | AC-7 negative control audited SATISFIED with **absent** planted_fact_ids — a control that planted nothing shows green (vacuous AC-7) | `lib/schemas.mjs:401` (pre-fix) | CMD1 — re-derived by running `auditNegativeControl` on an absent-planted control | `0225177` | **FIXED** · gate 1234/23 |
| cmd1-HD3 | D | Adversary `verdict` was free-text — `'lgtm'`/`''`/lowercase all validated, laundering an UNSUPPORTED finding as not-unsupported | `lib/schemas.mjs:303` (pre-fix) | CMD1 — ran `validate(ADVERSARY_SCHEMA, verdict:'lgtm')` → was true | `0225177` | **FIXED** · enum |
| cmd1-HD1 | D→B | Whitespace-only excerpt LAUNDERS through stacking: `inheritFacts` validates FACT_SCHEMA only (not the normalisation guard `ledger.add` uses), so an upstream `excerpt:'  '` fact is inherited backing zero evidence | `lib/stack.mjs:697` | CMD1 — confirmed inheritFacts is schema-only; **fix owned by CMD2 (surface B)** | handed off | **CONFIRMED · handed to CMD2** |

| cmd1-E1 | E | Entry-point `TARGET_CLUSTERS = A.clusterCount \|\| …` **uncapped** — a caller-supplied count fans out unbounded (scout+fetch+verify agent per cluster) | `stacked-search-loom.js:137` (pre-fix) | CMD1 — read source; clamp table proven (9999→12, -5→1, "abc"→6) | `16425b6` | **FIXED** · MAX_CLUSTERS=12 |
| cmd1-GATE-F2 | F | `EXPECTED_RED` existence used two **flat** `-f` paths while the suite loop discovers **recursively** — a probe moved to `test/<subdir>/` read as DELETED, flipping legit PASS-WITH-BLOCKERS (rc=2) into FAIL | `test/gate-from-sha.sh:250` (pre-fix) | CMD1 — read both loops; the discovery asymmetry is on the same file | `16425b6` | **FIXED** · same question the suite loop asks |
| cmd1-GATE-F6 | F | `H04`/`I03` matched `/SSL2-COUNT/` against their **own source** — which the assertion line itself contains — so deleting the real emit line still passed (vacuous; guard-named-test class) | `test/frontdoor.test.mjs:443`, `test/workflow-conformance.test.mjs:526` (pre-fix) | CMD1 — **mutation-proven both ways**: emit deleted → rc=1 (was rc=0); restored → rc=0, file byte-identical | `16425b6` | **FIXED** · asserts the emit statement |
| cmd1-GATE-F1 | F | Reconcile `for path in $INVENTORY` **word-split on spaces** — a committed `lib/x.mjs y.mjs` split into two already-declared tokens and escaped the existence/declaration check → `GATE: PASS` with an undeclared zero-coverage module (reopened R35/finding.43 via one legal character) | `test/gate-from-sha.sh:129` (pre-fix) | CMD1 — HUNTER-F proved end-to-end on a throwaway commit; CMD1 re-proved the fixed logic catches it (missing=1) | `a4a9bbb` | **FIXED** · exact whole-line membership |

| cmd1-GATE-F3 | F | The "exactly one SSL2-COUNT marker" ambiguity guard used `grep -c` (counts matching **lines**), so two markers on one physical line read as `1` and the reader silently took the first | `test/gate-from-sha.sh:279` (pre-fix) | CMD1 — proven: old `grep -c`=1, occurrence count=2 on the same input | `163e3b8` | **FIXED** · counts occurrences |
| cmd1-GATE-F4 | F | `$(basename "$suite")` spliced into `grep -E` — literal dots act as wildcards, so two co-named suites cross-read each other's cached rc/count | `test/gate-from-sha.sh:434,471` (pre-fix) | CMD1 — proven: ERE returned `adverse-rootXtest.mjs`(99,rc=1) when asked for `adverse-root.test.mjs`(5,rc=0); `awk $1==n` returns the correct row | `163e3b8` | **FIXED** · exact field match |
| cmd1-E2 | E | Verify-stage prompt demanded carry-through of `key_facts`/`what_it_is` that the payload never handed to the agent — the evidence chain broke at the seam and the prompt blamed the agent | `stacked-search-loom.js` (pre-fix) | CMD1 — window 2, payload traced against the prompt's demands | `2e96d44` | **FIXED** · payload now hands over what the prompt requires |

### CMD3 harness count — RECONCILED 2026-07-27 (was an open discrepancy)

The register credited CMD3 with **3** harness fixes; CMD3's own save claimed **10 confirmed defects fixed
/ 27 raised / 2 retracted**. Checked against the now-committed harness:

- **97/97 tests pass, executed live** — the suite claim verifies.
- Source carries **14 defect ids**: `A1`–`A7`, `BUG-1`–`BUG-4`, `C1`, `C2`, `C4`. `A2` is labelled in
  source as **"RETRACTED FINDING"**, matching the claimed retractions. Several are co-fixed and recorded
  as groups (`BUG-1 + BUG-2`, `C1/C2/A7`), which is how 14 ids reduce to ~10 distinct fixes.
- The ids CMD3 documented as **accepted-but-unfixed** — `A8`–`A13`, `C3`, `H1`, `B-7` — are **absent from
  the source**, exactly as an unfixed finding should be.

**Verdict: CMD3 did not overclaim. The register's "3" was an illustrative subset (`BUG-2`, `C4`, `A6`)
misread as a total — a documentation error on this side.** Recorded because the discrepancy was cited
four times as "flagged, unreconciled" before anyone spent the five minutes to check it, and a flag that is
re-raised instead of resolved is a way of holding a task open while appearing to handle it.

### Window 3 (2026-07-27, single seat — CMD2/CMD3 boards a day stale, so all surfaces held by one hunter)

| # | Surface | Bug (one line) | File:line | Verified by | Fix commit | Status |
|---|---|---|---|---|---|---|
| GATE-F5 | F | The GATE-F1 word-split **bypass shipped with no regression** — a closed bypass with no test is a bypass waiting for the next refactor | `test/gate-config.test.mjs` (absent coverage) | Re-proved the bypass against real git first: `ls-tree` emits `lib/x.mjs y.mjs` RAW, and word-splitting yields two already-declared tokens, so the undeclared file produces no token of its own | `a7eb2db` | **FIXED** · +4 tests · G02 restores the pre-fix loop in the fixture and asserts the same tree passes clean, so G01 cannot go vacuous |
| HX-2 | B | **The verifier was the unbounded door.** `stack.mjs:readRunDir` refuses a receipt over `RECEIPT_BYTES` (1 MiB); `receipt.mjs:verifyReceipt` read the SAME file with a bare `readFileSync` and returned `ok:true` | `lib/receipt.mjs:547` (pre-fix) | **By execution** — one 2 MB receipt inflated outside the hashed core: `readRunDir` → `E_BUDGET_EXCEEDED`, `verifyReceipt` → `ok:true, "core hash verified"` | `001a0e6` | **FIXED** · +6 tests · budget moved to `schemas.mjs` (already imported by both) so it is ONE constant, not two that agree until edited |
| HX-1 | C | A run may seal an artifact **its own stacking path refuses** — `run.mjs` wrote `facts.jsonl` with no `MAX_FACTS`/`FACTS_BYTES` ceiling | `lib/run.mjs:621` (pre-fix) | Source-confirmed the write site has no ceiling and `ledger.size()` is used only for emptiness; the code's own note at `:359` already named this class | `6d53411` | **FIXED** · +7 tests · censused as a `stage_failures` gate (zen.28 shape: unstackable ≠ invalid), never a throw or a truncation |

| GATE-F7 | F | The inventory union read `$DECLARED_MODULES` **~20 lines above the line that assigns it** — it iterated an empty string on every run since it was written. A comment promising a protection, over code that could not deliver one | `test/gate-from-sha.sh:99-112` (pre-fix) | Differential execution: moving the assignment up produced **byte-identical output**, proving the union could never affect a verdict | `<this commit>` | **FIXED by DELETION** · +1 test (**G05**) asserting the CLASS — no variable read before assignment — mutation-proven |

**Why deletion and not repair.** Moving the assignment up would have satisfied the comment while moving
the gate fail-**open**: the only input class where the orderings differ is the `INVENTORY EMPTY` refusal,
and there the broken form is the stricter one. The union was not merely unreachable, it was *unnecessary* —
`INVENTORY`'s only consumer is the undeclared reconcile, where a declared path passes by definition. **The
honest close was to delete the dead code and the false promise, then assert the ordering invariant as a
class** so the next instance is caught rather than argued about. G05 is the test that would have caught
this on the day it landed.

**Both HX fixes are the same defect at two layers, and it is HD-1's defect again: one rule, two doors, one enforcer.**
HD-1 was excerpt normalisation (mint door vs inheritance door). HX-2 is the receipt byte budget (stacking door
vs verification door). HX-1 is the facts budget (read door vs write door). In all three the *unenforced* side was
the one making the trust claim. Worth stating as a standing lens: **when a budget or rule exists, enumerate every
door that touches the same artifact and check each one — parity is the bug class, not the individual gap.**

### Window 5 (2026-07-28, post-crash CMD1 — export-reachability audit close: `docs/EXPORT_REACHABILITY_S1010921.md`)

| # | Surface | Bug (one line) | File:line | Verified by | Fix commit | Status |
|---|---|---|---|---|---|---|
| W5-MINT-PARITY | B | `mintFact` — the **published** mint contract (SSL2-UB1, "one rule, one place") — was a **4th door missing the HD-1 parity rule**: it MINTED a whitespace-only fact addressing `sha256(url+"\n"+"")` (an address for emptiness) that `ledger.add` is guaranteed to refuse. Found because the reachability audit showed the authoritative contract had **zero coverage** | `lib/facts.mjs` `mintFact` (pre-fix) | **By execution both directions**: live probe minted `75c62632e0ca960a` then `ledger.add REFUSED`; test 141 RED pre-fix (`Missing expected exception`) → GREEN post-fix. Full gate **PASS 1281/23**; the gate's map-drift binding first FAILed the undeclared suite growth (135→142) exactly as the W4-GATE-SEAM design intends | `<this commit>` | **FIXED** — guard via SSOT `normaliseExcerpt`, same message class as the ledger door; GROUP 13 (7 tests) now guards the whole contract |

**Raised, not taken:** 4-site consolidation of the "normalises to empty" rule (facts.mjs ×2 · run.mjs:380 · stack.mjs:728) into one shared predicate — own window. **CORRECTION (same window):** an earlier draft claimed `ssl2-verify/` was lost post-crash — FALSE; it lives at `Orchestrator/handshake/receipts/ssl2-verify/` (workspace repo, still uncommitted — Luke's call). Its `w2-fixtures.mjs` imports `mintFactId`, not `mintFact`, so the published contract's zero-external-consumer status stands.

**Verified-clean (do not re-chase):** the other 7 UNUSED-export suspects adjudicated in the audit doc — 1 harness-contract FP (`meta`), 1 documented parity-fix residue (`VOLATILE_FACT_FIELDS` re-export), 5 internally-load-bearing unnecessary exports (incl. `PRODUCTION_REQUIRED_VOTES`, whose silently-defaulted-quorum hypothesis was **refuted** at relevance.mjs:477). Deletions warranted: 0. Instrument re-runnable: `docs/assessment-instruments/export-reachability.mjs`.

### Window 4 (2026-07-27, deep-dive seat — `start loom v2 deep dive`: capacity/feature exercise, run-and-measure)

| # | Surface | Bug (one line) | File:line | Verified by | Fix commit | Status |
|---|---|---|---|---|---|---|
| W4-GATE-SEAM | F | `just gate` stage 3 **reimplemented** the floor with a filename heuristic blind to `docs/TEST_MAP.md` — it false-FAILed gate-green `c8526dc` (`canonical`→`crosslane`, `validate`→`schemas` are declared rows the pattern can't see). T19's comment promised delegation; only `gate-sha` delivered it | `justfile` gate stage 3 (pre-fix) | **By execution both directions**: green tree → local `GATE: FAIL` while `gate-sha c8526dc` → PASS; after the fix, green tree → PASS at ephemeral snapshot `d36b99c`, and an untracked unmapped `lib/zzz.mjs` mutant → `UNDECLARED MODULE`, `missing-suites=1`, FAIL at `22c5fb2` | `<this commit>` | **FIXED by DELEGATION** — worktree (incl. untracked, the S1010921 512-test scar class) snapshotted via a temp index into an ephemeral commit and judged by `test/gate-from-sha.sh` itself. One gate, one parser, one floor. Side effect: the `SSL2_TEST_MIN` env channel is closed entirely |
| W4-RUN-DOC | F | The `run` recipe printed `(0 only when receipt.outcome == "ok")` — a **false claim** about the exit contract it fronts; the runner's documented contract is 0 = run dir produced AND receipt verifies | `justfile` run recipe (pre-fix) | **By execution**: `--fail-control` seals `outcome: refused` with a VERIFYING receipt and exits 0, per `bin/ssl2-run.mjs:21-23` by design | `<this commit>` | **FIXED** · printout now states the real contract |

**Raised, not taken (needs its own loop — do not silently absorb):**
- **W4-FLAG-SWALLOW — CLOSED in its own loop (window 4b, 2026-07-27, RED→GREEN).** The strict argv
  contract landed: unknown flags, mode-inapplicable flags (named with the mode that owns them),
  DUPLICATE flags (the fan-in first-wins trap), stray positionals, and valueless value-flags all
  exit 2 loudly (`validateArgv`, `FLAG_SPEC`). Contract tests Z01–Z10 were written first and
  demonstrated RED against the old parser; K12 was strengthened (a duplicated failure-flag now
  cannot produce a run at all — refusal at the door is the strongest "not ok"). Same commit ships
  **W4-HETERO**: a second fixture plan (`--plan alt`) so offline runs can mint DISTINCT evidence
  roots — the deep-dive's homogeneity finding (every run hashed `feeb81ca…`, so chain provenance was
  indistinguishable by evidence) is closed; Z09/Z10 assert distinct roots and cross-plan stacking
  provenance. `frontdoor.test.mjs` 154 → 164/164; TEST_MAP cells updated.
- **W4-FAN-IN.** Composition is **linear-path-only**: `fromRun` is a single string; multi-upstream evidence merge (diamond topology) is structurally unsupported. Measured live. A capability boundary for any geodesic-mesh architecture over receipts — a v3 design lead, not a bug.

**Verified-clean sweeps (do not re-chase):** PARSE_BUDGETS parity census — facts/void/receipt all dual-door post-HX; `judge-requests.json` + `ledger-result.json` are write-only (zero read sites in `lib/`+`bin/`), so no read budget is owed (residual: unbounded disk growth only). Reproducibility: two offline runs → byte-identical `evidence_sha256 feeb81ca…`. Anti-laundering population theorem: 23 run dirs on disk, 8 composition edges, 4 taint-absorptions, **0 laundering violations**. Hostile probes: tampered receipt → verify FAIL; 70 KB line → refused (`E_BUDGET_EXCEEDED`); 50,001 records → refused. Workflow intake/guard selftest 12/12.

## FALSE POSITIVES (verified NOT bugs — do not re-chase)

| # | Claim | Why it's not a bug | Verified by |
|---|---|---|---|
| HX-3 | `postLedgerVerbose` takes a caller-supplied `ledgerUrl` → `http.request` with no host allowlist (SSRF latitude) | `ledgerUrl` is a `runMission` argument defaulting to `null` (POST disabled); it is never derived from fetched content, an upstream receipt, or any remote input. The URL is **operator-supplied**, so no trust boundary is crossed — an "attacker" who can set it already controls the process arguments. Same reasoning that retired CMD2's `readRunDir` symlink lead: not a privilege boundary. | Traced provenance: `run.mjs:224` default `null` → `:693` `postLedger(receipt,{url:ledgerUrl})`. Protocol is already pinned to `http:` with no https fallback |
| HX-4 | `schema.pattern` compiled into a live `RegExp` (`validate.mjs:146`, `facts.mjs:224`) → ReDoS | Every call site passes a **frozen module constant** (`FACT_SCHEMA`, `VOID_ENTRY_SCHEMA`) — no caller-supplied schema reaches `validate`. The only patterns are anchored hex (`^[0-9a-f]{16}$`, `^[0-9a-f]{64}$`), which have no nested quantifier or alternation to backtrack on. Not reachable today; the hunter said so itself. | Enumerated all 6 `validate(` call sites across `lib/` + `bin/` — all constant schemas |
*(`GATE-F7` moved to the CONFIRMED table — it was parked here as "confirmed but deliberately unpatched"
until it was pointed out that deferral-with-a-good-reason is still deferral. It was closed by DELETION,
which was available and safe the whole time and which I had not seriously considered.)*
| cmd1-FP-E3 | HUNTER-E: synthesis barrier has no null-guard (`:619`), so an agent failure false-greens | `synthesis` **is** guarded at every consumer — `:644` `DO_ADVERSARY && synthesis && synthesis.spine_claims`, `:676`/`:677` `synthesis &&`, `:713` ternary. The claimed unguarded line does not exist. | CMD1 — read every `synthesis` consumer |
| cmd1-FP-E4 | HUNTER-E: `synthesis.spine_claims.filter(...)` unguarded → TypeError after full spend | `:713` already reads `synthesis ? (synthesis.spine_claims \|\| []).length : 0` — guarded twice over. | CMD1 — read the line |
| cmd2-FP-1 | `receipt.mjs:146` `typeof value === 'object'` has no null guard, so `Object.getPrototypeOf(null)` throws | `gateSize` line 124 returns `0` for `undefined`/`null`/`false` before reaching it. `null` is unreachable at 146. | CMD2 — read the guard chain, then executed `gateSize(null) === 0` |
| cmd2-FP-2 | `factCore` preserves an own `__proto__` key from `JSON.parse`, so a consumer doing `Object.assign` would pollute the prototype | **Zero** `Object.assign` calls exist across all six A/B/C modules — no vector. Prototype verified clean after the call. | CMD2 — `rg 'Object\.assign'` over A/B/C → 0 hits |
| cmd2-FP-3 | `gateSize(Number.MAX_SAFE_INTEGER + 1)` loses precision in a gate count | Only 0-vs-non-zero affects the outcome, and a 9e15 count fails **closed**. Precision loss cannot flip a gate to empty. | CMD2 — executed |
| cmd1-E5 | Synthesis sees only the `allVerified` projection, so key_facts are lost before the spine is written | Synthesis receives `JSON.stringify(ranked)` **in full**, and `ranked` requires key_facts+excerpt; `allVerified` is a supplementary projection, not the channel | CMD1 — window 2, read the payload build |

---
*Hunt started 2026-07-27 · S1010921-bughunt · confirmed-only fixes, gate-green after each.*

---

## §cmd2-001 — detail (surface C, CMD2)

Every other input path in this codebase declares and enforces a budget. The fetch path had none — and
it is the only one whose input arrives from an arbitrary remote server rather than local disk:

| path | input origin | budget |
|---|---|---|
| `stack.mjs:528,1254` facts.jsonl parse | local disk | `LINE_BYTES` 64 KiB/line · `MAX_FACTS` 50 000 |
| `receipt.mjs:637,741` ledger response | localhost service | `MAX_LEDGER_BODY_BYTES` 64 KiB |
| **`run.mjs` fetched body** | **arbitrary remote** | **none** |

`normaliseExcerpt` is `excerpt.normalize('NFC').replace(/\s+/gu,' ').trim()` — each step allocates a
fresh copy, so cost scales ~14x the input with no ceiling.

```
PRE-FIX  body 24.0 MiB -> 407 MiB heap ·  932 ms · 1 fact minted · outcome: ok      · stage_failures 0
POST-FIX body 24.0 MiB ->  32 MiB heap ·   17 ms · 0 facts       · outcome: partial · stage_failures 3
```

The pre-fix run sealed a **green receipt** over an unbounded input.

**Fix.** `MAX_FETCH_BODY_BYTES = 4 << 20`, checked immediately after `const body = ...` — ahead of both
the hash and the normalisation, since those are the two allocating operations. Over-budget items are
refused through the codebase's existing idiom for a permanent fetch-stage failure
(`gates.stage_failures` + `voidOf('low_trust','fetch',...)`), not through new vocabulary.

Three deliberate design points, each pinned by a test:

- **Refused, never truncated** (`cmd2-001d` pins `fabricated == 0`). Truncating would drop a body's
  tail and then report a legitimate excerpt living in that tail as `fabricated` — turning a size limit
  into a false accusation against an honest source.
- **4 MiB, not 64 KiB** (`cmd2-001e` pins that an under-budget body is still admitted). A ceiling that
  refused real pages would be a worse regression than the bug; a large article body is well under
  1 MiB, so this is a wide margin over real content and still caps peak heap near 60 MiB.
- **Frozen constant, not environment-tunable** (`cmd2-001f`). R8.5 established that a threshold
  readable from the environment is a channel for *lowering* a standard.

**Accounting for `stage_failures: 3`** — 1 budget refusal + 2 downstream stages with no evidence. A
control run down the pre-existing `fabricated` path yields the same 2, so the fix introduced no retry
amplification; the check sits outside the retry loop, exactly like the `fabricated` precedent.

**RED-before-GREEN, honestly.** The first RED attempt was **rejected as invalid**: reverting
`lib/run.mjs` wholesale made the suite fail to *load* (`SyntaxError: no export named
MAX_FETCH_BODY_BYTES`), which proves nothing about the guard. Redone by removing **only** the 709-byte
guard block while leaving the constant exported — 3 tests then failed on *behaviour*
(`cmd2-001a/b/c`), and passed with it restored. A load error is not a red test.

**Tests** +6 in `test/run.test.mjs` (102 -> 108).

### Adversarial probes run and PASSED (recorded so A/B/C is not re-swept)

59 inputs across the A/B/C chokepoints, all holding fail-closed: proxy-with-lying-`ownKeys` -> PRESENT ·
`Object.create(null)` -> counted · `Date`/`RegExp`/`Error`/`Symbol`/`BigInt`/function -> PRESENT ·
`NaN`/`-1`/`0.5` -> PRESENT · `__proto__` gate injection -> named as an unknown gate, no pollution ·
`canStack` refuses `degraded`/`refused`/`""`/`"OK"`/`"ok "`/null/unknown with distinct `E_*` reasons ·
`worseOutcome(null,null)` -> `refused` · `assertProductionSeats` refuses two seats and refuses three
references to the same function · `canonicalJson` key-order stable and separator-injection resistant ·
`hashFileBounded` on a missing file reports `complete:false` + `hash_error` rather than a plausible
digest.

> **Note for CMD1:** this register's header records the hunt-start baseline as `1224/23`. Measured on
> `d64db3b` immediately before the first fix: **1228/23**, rc=0, every counter 0. Flagging rather than
> editing your line — the discrepancy is worth one look, since the baseline is what every later count
> is compared against.

### Round-3 sweep of A/B/C — composition, ingestion, seal (no new bugs)

22 further inputs through the functions not covered by rounds 1-2. All fail-closed with NAMED reasons:
`readRunDir` refuses `../../etc`, `/etc/passwd`, `a/../../../root`, `""` and an embedded NUL with
distinct `E_BAD_ARG`/`E_NO_RUN_DIR`/`E_NOT_A_DIR` codes · `ingestUpstreamVoids` admits nothing from
null, a bare string, a bogus reason or a `__proto__` payload (prototype verified clean) ·
`verifyFactAddress` rejects a forged id and *prints the id it expected* · `sealReceipt`/`receiptHash`
refuse a receipt with no `core` region · `evidenceRoot` refuses a non-array.

**Two candidates examined and rejected rather than padded into findings:**

| candidate | why it is NOT a bug |
|---|---|
| `explainAdmission(null)` / `admitClaims(null,…)` throw a raw destructuring `TypeError` instead of the codebase's named-refusal idiom (`admitClaims: claims must be an array`) | Both still fail **closed** — the call cannot proceed. The difference is diagnostic quality, not behaviour. Recording a message-style inconsistency as a "bug" would inflate the hunt's count without improving the product. Logged as an observation. |
| `readRunDir` follows a symlinked `receipt.json` rather than refusing it | Not a privilege boundary: the caller already names the directory, and anyone who can plant the symlink can plant the file. The gate script refuses symlinks because it authenticates a *commit*; `readRunDir` reads a local dir the operator chose. |

**Cross-pollination from a peer's finding (class transfer, not scope transfer).** HUNTER-C M2 reported
that the CMD3 harness's `sha256(ids.join('\n'))` is non-injective — a `fact_id` containing the
separator merges entries. That is CMD3's surface, so it was not adjudicated here; but the *class* was
tested against mine. `canonical.mjs:evidenceRoot` over `["aaaa","bbbb"]` vs `["aaaa\nbbbb"]` produces
**distinct roots** — separator injection does not apply to this surface.

> **Naming-collision warning (flagged to `circle.misland`).** `HUNTER-A/B/C-findings.md` target the
> **CMD3 harness**, while CMD1's surface map uses A/B/C for **CMD2's lib pairs**. A verifier reading
> "HUNTER-B findings" as "surface B findings" would edit another seat's code believing it was their
> own. Suggest renaming to `HUNTER-H1/H2/H3` or prefixing `cmd3-`.

### cmd2-001 — a challenge that did NOT apply, and the residual that does

While saving the session, a MemPalace recall surfaced a peer agent's verdict reading *"the claimed
unbounded-body DoS is contradicted by the framework default… the body cannot exceed 2 MiB before
extraction fails with `413`"*, and a sibling entry recommending
`DefaultBodyLimit::max(BodyCap::DEFAULT_MAX_BYTES)`.

**It does not apply.** Those are `axum` / `wing_api` — a **Rust HTTP service**, a different codebase
entirely. Semantic search matched on the *concept* "unbounded body DoS", not on this repo. Recorded
because I very nearly accepted it as a refutation of cmd2-001: the same failure shape as the
`HUNTER-A/B/C` naming collision above, and as every other defect this session — **surface similarity
mistaken for identity; a correct mechanism reading the wrong input.**

**The residual it legitimately raises, and the honest answer.** Could an upstream fetch layer cap the
body before `runMission` ever sees it, making the bug unreachable in the live deployment? Possibly —
and that is **not verifiable from inside this repo**, which is exactly the argument for the fix rather
than against it:

- `runMission` accepts **any** `fetchImpl`. `offlineFetch` fixtures, a custom adapter, or a future
  live adapter are all in scope; the library guaranteed nothing.
- The codebase's own R23(a) ruling is *"THE HASH IS COMPUTED FROM THE FETCHED BODY, NEVER SUPPLIED"* —
  the runner must not trust an adapter's claims **about** the bytes. Trusting an adapter to have
  *bounded* the bytes is the same mistake one axis over.

So the severity of the live-path exposure is genuinely **unknown from here**; the defect in the
library's contract is not. The budget belongs where the bytes are consumed.

---

## §HD-1 — whitespace-only excerpt laundered across the stacking seam (surface B, CMD2)

**Raised by** CMD1 (HUNTER-D) · **Verdict** CONFIRMED, re-derived by CMD2 execution · **Fixed**
`lib/stack.mjs` `inheritFacts` · **Tests** +5 in `stack.test.mjs` (160 -> 165)

`ledger.add` has always refused an excerpt that normalises to empty — *"an empty span is not
evidence"*. `inheritFacts` validated `FACT_SCHEMA` only, and **`minLength` counts whitespace**. So a
fact the ledger would reject at mint time crossed the stacking seam and arrived downstream as
inherited evidence backing nothing. Same shape as the missing-`text` hole already closed above, one
field over.

**Re-derivation (executed, not read):**

| excerpt | `ledger.add` | `inheritFacts` (pre-fix) |
|---|---|---|
| `'  '` whitespace-only | REFUSED — normalises to empty | **kept — LAUNDERED** |
| `''` empty | REFUSED (schema `minLength`) | 0 — already correct |
| honest span | admitted | kept — correct |

**Fix** applies `ledger.add`'s pair at the inheritance door: `normaliseExcerpt(f.excerpt) === ''` and
`f.source_url.trim() === ''`. Deliberately **not** a schema `\S` pattern — CMD1 measured that variant
weaker than normalisation, shadowing the semantic message with a contract error, and breaking facts
036/037. **Parity is the fix:** one rule, enforced at both doors, pinned by `HD-1c`.

### Two things this fix surfaced that are NOT part of HD-1

1. **A zero-width-only excerpt (`U+200B`) is admitted by BOTH doors.** `normaliseExcerpt` collapses
   `\s`, and `U+200B` is not `\s` in JavaScript. This is a real gap, but it is **not fixed here**:
   `normaliseExcerpt` feeds the `fact_id` mint formula, so changing it changes every content address
   in the corpus. That is a breaking change to content addressing and belongs to whoever owns the
   mint contract, with a migration — not to a bug-hunt patch. **Raised, not taken.**
2. **`SSL2-COUNT` misreports whenever a suite fails.** `stack.test.mjs` prints
   `${passed + failed}` where `failed` is an **array**, so a failing run emits
   `161[object Object],[object Object]…`. Green runs are correct only because `n + [] === "n"`. The
   gate still catches a failing suite by rc, so this is a reporting defect rather than a hole —
   logged for the suite's owner.

### The vacuous test I wrote and caught

`HD-1c` passed on its first draft **for the wrong reason**: `createLedger` was not imported, the
`ReferenceError` was swallowed by the test's own bare `catch`, and `ledgerRefused` was
unconditionally `true`. Verified by breaking the import deliberately — the test now FAILS, where
before it passed. Fixed by importing the symbol and re-throwing `ReferenceError` instead of treating
every throw as a refusal.

This is the *"checks that cannot fail"* class CMD3 documented on its own harness this same session. A
bare `catch` in a test that is comparing two behaviours will happily report agreement between a real
behaviour and a wiring error.
