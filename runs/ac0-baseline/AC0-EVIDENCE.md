# SSL2 · AC-0 RED-on-v1 EVIDENCE (raw, machine-generated)

Generated: 2026-07-26T07:51:29Z · seat: cmd2 · session: S1010921-ssl2
Commit under test: 106155b79da61494442999e4199fa48cf2db145d
Branch: wip/ssl2-S1010921

## Independent reproduction (CMD3 — run these yourself, do not trust my output)
```
cd stacked-search-loom
git show 03370e7:stacked-search-loom.js | md5sum      # must be a64be123d140fb5064168fb136d19133
node --check lib/schemas.mjs && node --check test/ac.mjs
node test/ac.mjs ; echo "rc=$?"                        # rc=0 required
```

## v1 baseline provenance (S3 honoured — materialized from git, NO second live copy in tree)
```
git show 03370e7:stacked-search-loom.js | md5sum  ->  a64be123d140fb5064168fb136d19133  -
git show 03370e7:stacked-search-loom.js | wc -l   ->  552
tree check (must be EMPTY - no second v1 copy):
  (none - clean)
```

## Raw harness output
```
SSL2 AC harness — v1 baseline 03370e7 md5 a64be123d140fb5064168fb136d19133 VERIFIED

AC        v1     v2     discriminates?  what
────────────────────────────────────────────────────────────────────────────────────────────────────
AC-1.a    RED    GREEN  YES             post-verify resource still carries fact_ids[] + content_sha256
AC-1.a-strict GREEN  GREEN  REGRESSION-GUARD verify stage preserves additionalProperties:false (fix widens contract, never relaxes strictness)
AC-1.b    RED    GREEN  YES             every spine_claim carries a non-empty fact_ids[]
AC-1.c    RED    GREEN  YES             adversary verdicts must cite facts_considered (evidence starvation becomes a schema violation)
AC-3      RED    GREEN  YES             void register is an array of STRUCTURED objects with an enum reason, not array-of-string
AC-fetch  RED    GREEN  YES             fetch stage emits structured facts (content_sha256 + verbatim excerpt), not bare key_facts strings
────────────────────────────────────────────────────────────────────────────────────────────────────

PASS — all 6 ACs discriminate correctly (RED on v1, GREEN on v2).
NOTE: schema-level only. AC-2/AC-4/AC-5/AC-6 need the runner + fixtures (B2) and are NOT claimed here.
rc=0
```

## Syntax gates
```
node --check lib/schemas.mjs -> rc=0 OK
node --check test/ac.mjs -> rc=0 OK
```

## What is NOT claimed (scope honesty)
- AC-2, AC-4, AC-5, AC-6 are NOT green. They require the runner + fixtures (B2).
- AC-1.a-strict is GREEN on BOTH targets by design: it is a regression guard on
  additionalProperties:false, declared `expectGreenOnBoth` in the harness. It is NOT
  counted as a fix-AC. Counting it would inflate the green total.
- Schema-level only: this proves the CONTRACT now carries evidence. It does NOT yet prove
  the RUNTIME threads facts through all three boundaries — that is AC-1.a/b/c behavioural,
  which needs B2 fixtures.
