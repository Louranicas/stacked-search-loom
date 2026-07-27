# TEST MAP — module → suite (CMD1 R8: "no padding, declare docs/TEST_MAP.md")

The ≥50-tests-per-module standard is satisfied per MODULE, not per file-pair. Some suites cover more
than one module. Declaring that here is the ruled alternative to writing a padded duplicate suite so
a 1:1 counter goes green — a suite that exists to satisfy a counter is the Goodhart failure the
standard is meant to prevent.

**Counts below are DERIVED from each suite's own `SSL2-COUNT` line, regenerated at 2026-07-26T09:22:54Z.**
They are not typed by hand: the previous version of this file said 625/7 while the tree held 658/8,
which is the staleness class this whole sprint has been chasing.

| module | covering suite | tests | notes |
|---|---|---|---|
| `lib/facts.mjs` | `test/facts.test.mjs` | 142 | runner-owned ledger, F4 content-binding root, forgery gate, mint-contract parity (GROUP 13) |
| `lib/receipt.mjs` | `test/receipt.test.mjs` | 129 | `finalOutcome` chokepoint, core/envelope split, fail-soft ledger POST, HX-2 receipt-budget parity with `stack.mjs` |
| `lib/schemas.mjs` | `test/schemas.test.mjs` | 114 | stage contracts + AC-7 negative-control contract; shared with `validate.mjs` |
| `lib/validate.mjs` | `test/schemas.test.mjs` | *(same 114)* | **No 1:1 suite by design.** Groups A + A15b–e test the validator directly; it exists only to enforce the schemas, so contract and enforcer are tested together against one payload corpus. Splitting would duplicate every fixture. |
| `bin/ssl2-run.mjs` | `test/frontdoor.test.mjs` | 164 | **THE FRONT DOOR.** What `just run-offline` / `just stack-demo` actually invoke, spawned as a real subprocess + structural invariants over every `runMission` call site. Was untested: the T50 walk covered `lib/` only, so the one file a user runs was held to nothing |
| `bin/ssl2-explain.mjs` | `test/frontdoor.test.mjs` | 164 | Admission diagnostic — reports which gate a claim stops at, gate by gate. `explainAdmission` was written to unblock a verifier and then sat unreachable behind a required harness; this is its front door. Shares the frontdoor suite (declared, R8) |
| `stacked-search-loom.js` | `test/workflow-conformance.test.mjs` | 104 | **THE WORKFLOW ENTRY POINT.** Runs in a sandbox with no module resolution, so it cannot import `lib/schemas.mjs` — the v2 contract is inlined and this suite asserts the copy matches the SSOT, that the PROMPT agrees with the schema, and that the void register is actually consumed. v1 shipped `dropped: array<string>` and nothing read it |
| `test/gate-from-sha.sh` | `test/gate-config.test.mjs` | 70 | **THE GATE'S OWN CONFIG.** Vendored Zen finding.39: invalid/overlong/over-ceiling `SSL2_TEST_MIN` used to print a NOTE, fall back to the floor and EXIT 0 — a caller asking for a tighter bar got a green run at the loosest. Runs the REAL gate against a synthetic fixture repo, so it cannot recurse into the gate that runs it |
| `test/declare-verifypoint.sh` | `test/declarations.test.mjs` | 52 | Declaration minting — numbers PARSED from gate output, never typed (R25(1)), and each verdict records the gate that ISSUED it |
| `test/audit-verifypoints.sh` | `test/declarations.test.mjs` | 52 | Declaration audit — classifies CURRENT/SCOPED/DIRTY read-only; surfaced by the finding.43 inventory reconcile as genuinely undeclared coverage |
| `lib/stack.mjs` | `test/stack.test.mjs` | 165 | composition contract, anti-laundering, CRIT-3 upstream void ingestion, A-9 address verify. +5 at the S1010921 hunt for **HD-1** (whitespace-only excerpt laundering across the stacking seam): `inheritFacts` now enforces `ledger.add`'s normalise-empty and blank-source guards, so the two doors agree |
| `lib/relevance.mjs` | `test/relevance.test.mjs` | 93 | AC-7 runtime relevance gate, 2-of-3 consensus, injected judges |
| `lib/run.mjs` | `test/run.test.mjs` | 122 | **THE RUNNER.** Closes AC-1.a/b/c, AC-2, AC-4, AC-5, AC-6, AC-7 BEHAVIOURALLY — everything before it proved the contract carried evidence; only an end-to-end run proves the runtime threads it. +6 at the S1010921 hunt for **cmd2-001** (fetched-body byte budget): the gate's own map-drift check caught this row at 102 and FAILED the fix commit until it was declared honestly |
| `lib/canonical.mjs` | `test/crosslane.test.mjs` | 61 | SSOT: canonicalJson · OUTCOME_SEVERITY · normaliseExcerpt · evidenceRoot · receipt accessors — plus cross-seam conformance |
| *(cross-version)* | `test/ac.mjs` | 4 GREEN | AC-0 discrimination harness (v1 vs v2), not unit coverage. 1 row is PROXY and excluded. |
| *(adversarial)* | `test/adverse.test.mjs` | 19 rows | **Zen's probe, vendored.** Currently **0 defects / 19**. Merge-blocking per R16. |

**Total: derived, never typed.** Run `test/gate-from-sha.sh <sha>` — it prints `IN-COMMIT TOTAL` and now FAILS on any per-row drift. A hardcoded total here read "718 module tests across 8 suites" against an actual 1166 across 23: stale by 448 tests and 15 suites, because the drift check covers per-module rows and nothing covered this line. A number no mechanism derives is decoration.
EXTRACTION of the commit — never the working tree.

## Why `test/crosslane.test.mjs` exists as its own suite

It asserts something no module suite can: that two modules AGREE. A per-module suite catches a
mutation to its own side; the DISAGREEMENT between two internally-correct sides is asserted nowhere.
It found exactly that defect while 462 tests were green, and then a **second** instance (severity
order) and a **third** (evidence root) and a **fourth** (receipt shape). Four seam divergences in one
sprint — the class is systemic, not incidental.

## Count derivation (never a source grep)

Every suite emits `SSL2-COUNT <n>` as its last-but-one line — and as of this revision that is
actually TRUE for all of them. `facts.test.mjs` and `receipt.test.mjs` did NOT emit it; the gate's
fallback parser read their prose format instead, so the gate total stayed correct while this
document's stated contract was false. Regenerating the counts from the contract is what exposed it.
The hook was added to both rather than the claim softened. The gate parses that, not
`grep -c 'test('` — a source grep inflates the moment someone adds a helper or a loop, and this
sprint exists to remove proxy metrics. A suite that will not report its own count is a **FAIL**, not
a zero.
