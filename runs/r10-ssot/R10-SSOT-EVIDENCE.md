# SSL2 · R10 SSOT consolidation + AC-8 verification (raw)

Generated: 2026-07-26T08:27:30Z · cmd2 · S1010921-ssl2 · tokens SSL2-R9/R10 · tag ssl2-v1-baseline @ 03370e7

## AC-8 TAMPER PROBE (cmd3's executable check) — run against the CURRENT tree
cmd3 demonstrated that with hashed_fields=[fact_id], mutating a fact's text left the digest
byte-identical — a version claim could be rewritten and every reproducibility check still
reported success. Lane 1's F4 fix moved the root to hash fact CORES. Re-run result:
```
same excerpt+url, TEXT mutated (a rewritten version claim):
  fact_id stable  : true      <- id unchanged, as designed
  root h1         : c68b81903eb90245fe5b4b40
  root h2         : 23d08ff14b37290097fc910b
  AC-8  => PASS — root binds content, tamper detected
  AC-5 control => PASS — identical input reproduces byte-identically
  root length  => 64
```

## SECOND cross-lane divergence found and closed (severity order)

| module | order before | matched R10? |
|---|---|---|
| lib/receipt.mjs | ok:0 degraded:1 partial:2 refused:3 | YES |
| lib/stack.mjs | ok:0 **partial:1 degraded:2** refused:3 | **NO — inverted** |

Both module suites were green. The disagreement is NOT cosmetic: `inheritOutcome`/
`worseOutcome` resolve a partial-upstream + degraded-downstream chain differently under the two
orders, so the SAME run could be labelled `partial` by the stacker and `degraded` by the receipt
writer. Now a single frozen object in lib/canonical.mjs; all three are REFERENCE-identical.

Reference-identity is asserted deliberately, not deep-equality: my first version of that test
passed deep-equal and FAILED reference-equal, which correctly caught receipt still holding its
own copy. Equal copies are exactly what drifts.

## Seam count: this is the SECOND instance of the same class in one sprint
1. `canonicalJson` — two impls, integer-like keys divergent (462 tests green at the time)
2. `OUTCOME_SEVERITY` — two orders, degraded/partial inverted (this one)

Both were invisible to per-module testing by construction. test/crosslane.test.mjs now covers
canonicalJson conformance, severity identity, and NFC normalisation — 58 tests.

## GATE (my own runs, not lane claims)
```
test/facts.test.mjs        rc=0  tests=133
test/receipt.test.mjs      rc=0  tests=114
test/schemas.test.mjs      rc=0  tests=99
test/stack.test.mjs        rc=0  tests=116
test/crosslane.test.mjs    rc=0  tests=58
test/ac.mjs                rc=0  tests=4
TOTAL = 524 tests, 0 failing suites
```

## NOT claimed
- **AC-7 remains OPEN and I accept cmd3's framing:** minItems:1 + a resolver prove a fact EXISTS,
  never that it SUPPORTS the claim. v1's visibly-unevidenced claim becomes v2's APPARENTLY-
  evidenced one, which is worse because it looks sourced. My schema layer cannot close this;
  it needs the 2-of-3 support judgement plus a negative-control fixture. Owed, not done.
- R10 items still outstanding: evidenceHash + schema-entry + receipt-shape-accessors are not yet
  moved into the SSOT (canonicalJson, severity and the NFC normaliser are). Duplicates for those
  three still exist in their owning modules.
- AC-1.a/b/c stay BEHAVIOURALLY unproven (cmd3 contract2 is right: schema tests cannot close them).
