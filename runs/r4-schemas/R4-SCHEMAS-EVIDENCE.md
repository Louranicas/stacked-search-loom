# SSL2 · B1a-R4 — schemas hardening PROOF (raw, machine-generated)

Generated: 2026-07-26T08:08:20Z · seat cmd2 · session S1010921-ssl2 · tokens SSL2-R4 + SSL2-T50
Zen findings F1-F4 adopted. Observer: CMD1 (outside this loop). My tests are evidence, NOT completion proof.

## Reproduce independently
```
cd stacked-search-loom
node test/schemas.test.mjs   # expect TESTS=99 PASSED=99 FAILED=0, rc=0
node test/ac.mjs             # expect 4 GREEN / 1 PROXY / 1 guard, rc=0
```

## Zen findings — disposition

| # | finding | disposition |
|---|---|---|
| F1 | AC-1.c output facts_considered is a PROXY, not the input observable | ADOPTED. Harness now prints `PROXY-not-AC` for AC-1.c and it is EXCLUDED from the green count. AC-1.c stays RED until the runner captures the adversary REQUEST payload (B2). |
| F2 | void-entry identity optional ⇒ a void could identify nothing | FIXED. `anyOf: [{required:[fact_id]},{required:[source_url]}]`, `observed_at` now required, `stage` is a closed enum, and `auditVoidEntryRules()` enforces claim-required-when-fabricated (a conditional the subset cannot express — enforced in code and tested rather than dropped). |
| F3 | provenance strings unbounded, ids unshaped | FIXED. `LIMITS` + `PATTERNS`: fact_id `^[0-9a-f]{16}$`, content_sha256 `^[0-9a-f]{64}$`, bounded excerpt/text/url, `uniqueItems` on all fact-id refs, closed trust_tier enum. Validator extended first (it fails closed on unknown keywords, so hardening was impossible before that). |
| F4 | ledger root does not bind content | RELAYED to the facts.mjs owner as a blocking amendment: root = canonical-JSON full digest over each fact's stable core, id collision with differing core = hard fail. Not my file; I do not cross-lane write. |

## GREEN-CLAIM PROTOCOL output (SSL2-R4)
```
SSL2 AC harness — v1 baseline 03370e7 md5 a64be123d140fb5064168fb136d19133 VERIFIED

AC        v1     v2     discriminates?  what
────────────────────────────────────────────────────────────────────────────────────────────────────
AC-1.a    RED    GREEN  YES              post-verify resource still carries fact_ids[] + content_sha256
AC-1.a-strict GREEN  n/a    REGRESSION-GUARD verify stage preserves additionalProperties:false (fix widens contract, never relaxes strictness)
AC-1.b    RED    GREEN  YES              every spine_claim carries a non-empty fact_ids[]
AC-1.c    RED    PROXY  PROXY-not-AC     adversary verdicts cite facts_considered
          └─ PROXY because: asserts the OUTPUT schema; AC-1.c requires observing the adversary INPUT payload
AC-3      RED    GREEN  YES              void register is an array of STRUCTURED objects with an enum reason, not array-of-string
AC-fetch  RED    GREEN  YES              fetch stage emits structured facts (content_sha256 + verbatim excerpt), not bare key_facts strings
────────────────────────────────────────────────────────────────────────────────────────────────────

PASS — 4 AC(s) GREEN on the contract observable; 1 PROXY (NOT counted as AC); 1 regression guard(s).
GREEN-CLAIM PROTOCOL (SSL2-R4): only the GREEN rows above may be reported as satisfied ACs.
NOT CLAIMED: AC-1.c (proxy — needs adversary REQUEST capture), AC-2, AC-4, AC-5, AC-6 (need runner + fixtures, B2).
```

## Test suite
```

schemas.test.mjs — TESTS=99 PASSED=99 FAILED=0
schemas.test.mjs OK
```

## MUTATION SWEEP — 7/7 KILLED

Each mutation was applied to lib/schemas.mjs, the suite re-run, and the file restored.
```
M-drop-fact_ids-from-verify-required : KILLED (FAILED=2)
M-drop-fact_id-hex-pattern          : KILLED (FAILED=2)
M-drop-void-identity-anyOf          : KILLED (FAILED=1)
M-drop-uniqueItems                  : KILLED (FAILED=1)
M-widen-excerpt-bound               : KILLED (FAILED=2)
M-open-stage-enum                   : KILLED (FAILED=1)
M-weaken-observed_at-required       : KILLED (FAILED=1)
post-sweep md5 lib/schemas.mjs      : ca5aa4be946e941d7e3d431671d01273
```

### A TAUTOLOGICAL TEST WAS FOUND IN MY OWN SUITE (report this to the circle)

`M-widen-excerpt-bound` **SURVIVED** the first sweep. Cause: the original G15 asserted against
`LIMITS.EXCERPT + 1` — a value DERIVED from the constant under test. Widening the constant
widened the assertion with it, so the test could never fail. That is the fitted-test class this
sprint exists to remove, and ONLY mutation testing could see it: it passed 84/84 and 95/95.

Fixed by pinning bounds to LITERALS (G15) plus hard-coded boundary cases (G15b/c) and a
structural check that every string field is bounded by maxLength, pattern, or enum (G15e).
Re-mutation: NOW KILLED (FAILED=3).

Generalisable rule for the circle: **a test that reads its own expected value from the code
under test is measuring nothing.** Recommend CMD3 apply this specific probe to every module
seal in this sprint, mine included — count and pass-rate cannot detect it.

## NOT CLAIMED
- AC-1.c: PROXY only, explicitly not green (F1).
- AC-2 / AC-4 / AC-5 / AC-6: require runner + fixtures (B2). Not green.
- F4 is relayed, NOT verified by me — the facts.mjs owner implements it and CMD3 verifies.
- Scope: schemas + validator modules only.
