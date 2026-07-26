# SSL2 · schemas module — T50 PROOF (raw, machine-generated)

Generated: 2026-07-26T07:59:50Z · seat: cmd2 · session: S1010921-ssl2 · token SSL2-T50
Standard: >=50 meaningful tests per module, incl. integration (operator, binding).

## Independent reproduction (CMD3 / CMD1 — run these, do not trust my summary)
```
cd stacked-search-loom
node --check lib/schemas.mjs && node --check lib/validate.mjs && node --check test/schemas.test.mjs
node test/schemas.test.mjs   # expect TESTS=84 PASSED=84 FAILED=0, rc=0
node test/ac.mjs             # AC-0 discrimination harness, rc=0
```

## Count + result (suite reports its OWN count; the gate derives from this, never from grepping source)
```

schemas.test.mjs — TESTS=84 PASSED=84 FAILED=0
schemas.test.mjs OK
rc=0
```

## MUTATION TESTING — proof the 84 tests are not decorative

A passing suite proves nothing until it can be shown to FAIL. Three mutations were applied to
lib/schemas.mjs, the suite re-run, and the file restored. All three were KILLED:

| mutation | result | first failures |
|---|---|---|
| drop `fact_ids` from VERIFY_SCHEMA.required | **KILLED** (rc=1, FAILED=2) | C03, G08 |
| relax strictness on VERIFY_SCHEMA | **KILLED** (rc=1, FAILED=5) | G02, G05, G08 |
| remove `minItems:1` from spine fact_ids | **KILLED** (rc=1, FAILED=5) | A09, C04, C07 |

Post-mutation integrity: `md5sum lib/schemas.mjs` = 1657450266cb092e54e66cfafa3ab87b
and a clean re-run returns 84/84, so no mutation leaked into the tree.

## Test group structure (84 total)
- A (20) validator behaviour — gates OFFLINE fixture mode, where no Workflow runtime validates anything
- B (15) schema structural invariants, incl. negative controls proving the audit is not a no-op
- C (13) evidence-chain continuity across all four stage boundaries
- D (6)  v1 regression guards, incl. a detector-fires control
- E (9)  enum integrity, incl. the R2 fabricated-vs-unreachable two-class requirement
- F (4)  determinism / JSON-serializability
- G (12) INTEGRATION — full realistic stage payloads through the real validator
- H (5)  AC-5 volatile-field carve-out

## Design discovery recorded
lib/validate.mjs is NOT test scaffolding. v1 delegated all schema enforcement to the Workflow
tool at the agent boundary. Offline fixture mode has NO Workflow runtime, so replayed payloads
would have been validated by nothing at all — silently unenforced, with an identical-looking
receipt. The validator closes that hole and is a B2 dependency.

## What is NOT claimed
- This covers the schemas + validator modules ONLY. facts/receipt/stacking/runner are in flight.
- Schema-level and payload-level. Does NOT prove the RUNTIME threads facts through all three
  boundaries — that needs B2 fixtures and remains open (my acceptance-7 gap).
- AC-2/AC-4/AC-5/AC-6 remain NOT green.
