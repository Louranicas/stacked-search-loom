# Export Reachability Audit — S1010921 (2026-07-28, post-crash CMD1 window)

> **DONE =** every export classified by an executed reachability instrument + all UNUSED suspects
> FP-verified by hand + findings closed or registered. Instrument (re-runnable):
> `docs/assessment-instruments/export-reachability.mjs` (`node … [--json]`).
> **Provenance:** the w4 lead said "23 suspects" — that enumeration died with a crashed
> conversation and exists nowhere on disk (searched repo, memory, receipts). This audit derives
> the list fresh rather than chasing a ghost number; the 23 is hereby retired as unverifiable.

## Instrument result (executed 2026-07-28)

`modules=37 · reachable=37 · exports-audited=120` →
**8 UNUSED · 44 USED-PROD · 68 USED-TEST-ONLY** (test-only is largely by-design here:
conformance corpus, test seams — the class is reported, not indicted).

## Adjudication of the 8 UNUSED (each hand-verified by grep + read)

| Export | Verdict | Evidence |
|---|---|---|
| `stacked-search-loom.js` `meta` | **FALSE POSITIVE** | Workflow-harness contract — consumer exists outside any static import graph |
| `lib/facts.mjs` `mintFact` | **KEEP — published contract; was UNGUARDED + carried a real bug (fixed, below)** | JSDoc: published for peers (SSL2-UB1), "one helper, one rule, one place"; deleting it recreates the failure it exists to prevent. Zero live external consumers (CMD3's harness at `Orchestrator/handshake/receipts/ssl2-verify/` imports `mintFactId` directly) |
| `lib/facts.mjs` `validateFact` | **KEEP** | `mintFact`'s validator; now test-covered |
| `lib/facts.mjs` `VOLATILE_FACT_FIELDS` (re-export) | **KEEP** | Documented residue of the fixed sixth-seam parity bug (facts.mjs:106) — reference-identity by construction is the point |
| `lib/receipt.mjs` `MAX_LEDGER_BODY_BYTES` | unnecessary export, internally load-bearing | used at receipt.mjs:763 (ledger body cap) |
| `lib/relevance.mjs` `PRODUCTION_REQUIRED_VOTES` | unnecessary export, internally load-bearing — **bug hypothesis REFUTED** | production path DOES use it (relevance.mjs:477,482); quorum is not silently defaulted |
| `lib/stack.mjs` `FACTS_FILE`, `RECEIPT_FILE` | unnecessary exports, internally load-bearing | stack.mjs:484/488, 462/466 |

**Deletions warranted: 0.** The five "unnecessary exports" stay as-is: in a repo with 68
test-only exports, module-constant export is an accepted testability pattern; demoting them buys
nothing and shrinks future test surface.

## The finding the audit surfaced — mint-door parity (FIXED this window)

Probing (not assuming) the uncovered contract: `mintFact({excerpt: '   '})` **minted** a
whitespace-only fact addressing `sha256(url + "\n" + "")` — an address for emptiness — which
`ledger.add` then refused (`excerpt normalises to empty`). The published mint door was a **4th
door missing the HD-1 parity rule** (existing sites: facts.mjs ledger.add, run.mjs:380,
stack.mjs:728). The contract whose purpose is "peers don't hand-roll" handed peers a
guaranteed-refusable artifact.

- **Fix:** guard in `mintFact` via the SSOT `normaliseExcerpt`, same message class as the ledger door.
- **Proof:** test 141 RED pre-fix (`Missing expected exception`) → GREEN post-fix; suite 135→142;
  TEST_MAP row declared; **full gate PASS 1281/23** (map-drift caught the undeclared growth first —
  the w4 binding seam fired exactly as designed).
- **Coverage close:** GROUP 13 (7 tests) now guards the mint contract: documented address formula
  recomputed independently, schema+ledger parity, AC-5 volatility, tier default, refusal paths.

## Raised, not taken

1. **4-site consolidation** of the "normalises to empty" rule (facts.mjs ×2, run.mjs:380,
   stack.mjs:728) into one shared predicate — same blast-radius argument as HD-1's own fix log;
   needs its own window, not a hunt patch.
2. **CORRECTED:** an earlier draft claimed the `ssl2-verify/` tranche was lost — false ("we found
   nothing" ≠ "there is nothing", again). It survives at `Orchestrator/handshake/receipts/ssl2-verify/`,
   uncommitted (Luke's call, unchanged).
3. Instrument limitation (declared in header): template-literal import shapes; `import * as NS`
   escapes degrade to conservative "potentially used".
