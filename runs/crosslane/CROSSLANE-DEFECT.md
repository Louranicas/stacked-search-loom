# SSL2 · CROSS-LANE CONFORMANCE DEFECT (raw)

Found: 2026-07-26T08:16:00Z · seat cmd2 · session S1010921-ssl2 · SEV HIGH · BLOCKING AC-5 end-to-end

## Reproduce
```
cd stacked-search-loom && node test/crosslane.test.mjs   # rc=1 while divergent
```

## Raw output
```
case                          facts.mjs === receipt.mjs ?
------------------------------------------------------------------------
flat, keys reversed           MATCH   facts-stable=true receipt-stable=true
nested reorder                MATCH   facts-stable=true receipt-stable=true
array order is semantic       MATCH   facts-stable=true receipt-stable=true
unicode value                 MATCH   facts-stable=true receipt-stable=true
empty object / array          MATCH   facts-stable=true receipt-stable=true
null and false                MATCH   facts-stable=true receipt-stable=true
numeric-ish keys              DIVERGE   facts-stable=true receipt-stable=true
    facts  : {"10":"a","2":"b"}
    receipt: {"2":"b","10":"a"}
deep nesting                  MATCH   facts-stable=true receipt-stable=true
------------------------------------------------------------------------
SSL2-COUNT 8
DIVERGENT — 1 case(s). evidence_sha256 and receipt core hash are NOT computed under the same rules.
rc=1
```

## Why no lane could catch this
`canonicalJson` exists in BOTH lib/facts.mjs and lib/receipt.mjs — a duplicate I authorised so the
lanes would not serialise on a shared file. Each implementation is INTERNALLY consistent: V8 stores
integer-like object keys in ascending numeric order regardless of insertion order, so each module's
own key-order-independence tests pass. facts.mjs then sorts lexicographically ("10" < "2") while
receipt.mjs preserves that engine order. Neither module is wrong ON ITS OWN.

Module suites at the time of discovery: facts 133/133, receipt 114/114, schemas 99/99, stack 116/116,
ac 4-GREEN — **462 tests, zero failures, and the seam was broken.**

## Generalisable lesson (recommend as a standing sprint criterion)
Per-module mutation testing cannot reach an integration-seam defect, because a mutation to either
side is caught by that side's own suite while the DISAGREEMENT between two correct-looking sides is
never asserted anywhere. **Duplicated logic needs a conformance test between the copies, not just
tests within each.** This is the third distinct proxy-failure class this sprint has surfaced:
  1. tautological test (assertion derived from the value under test) — my schemas suite
  2. parallel declaration that can drift from the logic it governs — Lane 2's OK_REQUIRES
  3. duplicated implementation whose copies are each self-consistent but mutually divergent — here

## Resolution required (NOT taken unilaterally)
One canonical implementation as SSOT (e.g. lib/canonical.mjs) imported by facts + receipt + stack,
plus test/crosslane.test.mjs kept in the gate. I did not pick a winner: changing the rule changes
BOTH peers' hashes, so it is CMD1's call as observer. Recorded, not silently patched.
