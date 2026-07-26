# TEST MAP — module → suite (CMD1 R8: "no padding, declare docs/TEST_MAP.md")

The ≥50-tests-per-module standard is satisfied per MODULE, not per file-pair. Some suites cover more
than one module. Declaring that here is the ruled alternative to writing a padded duplicate suite so
a 1:1 counter goes green — a suite that exists to satisfy a counter is the Goodhart failure the
standard is meant to prevent.

| module | covering suite | tests | notes |
|---|---|---|---|
| `lib/facts.mjs` | `test/facts.test.mjs` | 133 | runner-owned ledger, F4 content-binding root |
| `lib/receipt.mjs` | `test/receipt.test.mjs` | 114 | `finalOutcome` chokepoint, core/envelope split |
| `lib/schemas.mjs` | `test/schemas.test.mjs` | 114 | shared with `validate.mjs` (below); incl. AC-7 contract |
| `lib/validate.mjs` | `test/schemas.test.mjs` | *(same 114)* | **No 1:1 suite by design.** Groups A + A15b–e (≈30 cases) test the validator directly; it exists only to enforce the schemas, so contract and enforcer are tested together against one payload corpus. Splitting would duplicate every fixture. |
| `lib/stack.mjs` | `test/stack.test.mjs` | 133 | composition contract, anti-laundering, CRIT-3 upstream void ingestion |
| `lib/relevance.mjs` | `test/relevance.test.mjs` | 68 | AC-7 runtime relevance gate, injected judges |
| `lib/canonical.mjs` | `test/crosslane.test.mjs` | 59 | SSOT serializer + cross-seam conformance |
| *(cross-version)* | `test/ac.mjs` | 4 GREEN | AC-0 discrimination harness, not unit coverage |

**Total: 625 tests across 7 suites, all rc=0.** Derived by `test/gate-from-sha.sh`, which gates a
`git archive` EXTRACTION of the commit — never the working tree.

## Why `test/crosslane.test.mjs` exists as its own suite

It asserts something no module suite can: that two modules AGREE. A per-module suite catches a
mutation to its own side; the DISAGREEMENT between two internally-correct sides is asserted nowhere.
This suite found exactly that defect while 462 tests were green (see `runs/crosslane/`).

## Count derivation (never a source grep)

Every suite emits `SSL2-COUNT <n>` as its last-but-one line. The gate parses that, not
`grep -c 'test('` — a source grep inflates the moment someone adds a helper or a loop, and this
sprint exists to remove proxy metrics.
