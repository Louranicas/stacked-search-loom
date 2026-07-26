# SSL2 Deep Dive — S1010921 window 4 (`start loom v2 deep dive`)

**Mission.** Vigorously exercise the capacity and features of stacked-search-loom v2 — run and
measured, never read-about — plus the meta-track: test whether geometric/geodesic architectures
value-add to loops, workflows, and the loom itself.

**DONE =** (a) ≥6 capability surfaces exercised with raw measured evidence; (b) ≥2 geodesic/geometric
experiments *executed* with value-add confirmed or refuted honestly; (c) findings sealed here with the
closing sha. No push / deploy / arming. **All three clauses met — closing sha in the commit that
carries this file.**

Baseline: `c8526dc` on `wip/ssl2-S1010921`, binding gate PASS 1264/23 all-counters-0.

## 1. Surfaces exercised (11, all live, all measured)

| # | Surface | Result |
|---|---|---|
| 1 | `just gate` (convenience) | **FAIL at baseline — the finding.** Same 23 suites/1264 tests green, but stage 3's filename heuristic false-flagged `canonical.mjs`/`validate.mjs` (W4-GATE-SEAM, fixed this window) |
| 2 | `just gate-sha c8526dc` (binding) | PASS — TEST_MAP-aware: `canonical→crosslane` (61), `validate→schemas` (114, shared M5); IN-COMMIT TOTAL 1264/23, every counter 0 |
| 3 | `just run-offline` ×2 | outcome `ok`, 2 facts/0 voids, 9 judge requests, receipt VERIFIES; **reproducibility falsifier holds**: byte-identical `evidence_sha256 feeb81cad1cadcb4…` across runs |
| 4 | `ssl2-explain --self-test` | All 9 admission gates walked clean; the two dominant fixture-failure causes documented in its own output |
| 5 | `just verify-receipt` | PASS, core hash `9857a835…` recomputed equal; advisory evidence-ledger MATCH |
| 6 | `just stack-demo` | Both legs ok; downstream cites upstream evidence root (AC-6 provenance) |
| 7 | `--fail-control` | outcome `refused` (the demonstration succeeding), receipt VERIFIES, exit 0 per the CLI contract — which exposed the justfile's false exit-claim (W4-RUN-DOC, fixed) |
| 8 | `stack-demo --refused-upstream` | Leg 1 genuinely refuses; leg 2 **refuses to stack** — `E_NOT_STACKABLE`, cap `refused`, `upstream_outcome refused` recorded in the receipt (AC-6 adverse half, observable not argued) |
| 9 | Depth-3 chain (`--from-run` ×2 hops) | leg1→leg2→leg3 all ok; stacking is recursive; N-deep composition works |
| 10 | Hostile probes (read doors) | Tampered receipt (one field flipped) → verify **FAIL** exit 1 · 70 KB line appended → downstream **refused** · 50,001 records → **refused**; budget refusals recorded in `stack_decision` as `E_BUDGET_EXCEEDED` |
| 11 | Workflow selftest (orchestration layer) | PASS 12/12 truth-table in 8 ms, 0 agents: malformed JSON → `REFUSE(malformed)`, non-missions → `REFUSE(no-mission)`, double-encoded JSON unwrapped |

## 2. Confirmed defects (both fixed this window — register rows W4-GATE-SEAM, W4-RUN-DOC)

1. **The gate seam.** The convenience gate contradicted the binding gate at the same sha (false-FAIL,
   fail-closed direction). Root cause: a *second* floor implementation, blind to `docs/TEST_MAP.md`.
   Fix: stage 3 now snapshots the working tree — **including untracked files, the S1010921 512-test
   scar class** — into an ephemeral commit (temp index; no refs, no stash, gc-collectable) and
   delegates to `test/gate-from-sha.sh`. Mutation-proven both directions (PASS at snapshot `d36b99c`;
   untracked unmapped mutant → FAIL at `22c5fb2`, `missing-suites=1`). The `SSL2_TEST_MIN` env channel
   is closed entirely as a side effect.
2. **The run recipe's exit-contract claim** — `(0 only when receipt.outcome == "ok")` was false;
   proven by `--fail-control` sealing `refused` + verifying receipt + exit 0. Printout corrected.

**Raised-not-taken:** W4-FLAG-SWALLOW (mode-inapplicable/unknown/duplicate flags silently accepted —
needs a deliberate contract loop against 154 frontdoor tests) · W4-FAN-IN (composition is
linear-path-only; multi-upstream merge unsupported — v3 design lead). Details in the register.

**Verified clean:** PARSE_BUDGETS parity census (facts/void/receipt dual-door; `judge-requests.json`
and `ledger-result.json` have **zero read sites** — write-only audit artifacts, no read budget owed;
residual = disk growth only).

## 3. Geodesic/geometric experiments (the meta-track — 4 executed)

- **G1 — geometry differentiation (hb loom), REFUTED at current depth.** `stack` vs `gyroid` on the
  identical intent ("quality gate", 21 nodes) emit the *same* node set and near-identical
  hopf-anchor deployment plans; only `best_for` labels and domain bookkeeping differ. Present
  value-add = intent→tool resolution + micro/meso/macro scale assignment + campaign anchoring, **not**
  distinct execution geometries. (Self-correction en route: my first "hb loom is inert" read was
  wrong — compound multi-clause queries weave 0 nodes while atomic intents weave 21. The engine
  wants *atomic* intents.)
- **G2 — absorbing-refusal geodesic theorem, CONFIRMED by population measurement.** Custom walker over
  every run receipt on disk: 23 runs, 8 composition edges, 4 taint-absorption events,
  **0 laundering violations** — refusal is an absorbing state along every composition path that
  exists. Instrument lesson: the walker read a tampered receipt's forged outcome at face value —
  topology instruments must compose with `verifyReceipt` (claims ≠ integrity).
- **G2b — fan-in boundary, MEASURED.** Two `--from-run` flags → second silently dropped; the
  composition graph is a path, not a DAG. Geodesic-mesh architectures over receipts need a v3
  multi-upstream seam.
- **G3 — fossil reconciliation, EXECUTED + VERIFIED.** `.claude/workflows/stacked-search-loom.js`
  (pre-W4 fossil, 34,984 B, untracked; backup sha `c57a0770…` in session scratchpad) replaced by a
  symlink to the guarded repo copy (51,206 B); the Workflow runtime resolves through it — selftest
  12/12 v3.3 via the `.claude/workflows` path. The drift class is structurally dead: one file, two
  paths, one conformance suite guarding both.

## 4. Architectural synthesis — what geometry actually buys these loops

The geometry that carries **live, measured** value in this stack is SSL2's own composition seam:
content-addressed evidence roots + absorbing refusal give the run graph a metric where trust flows
only along verified paths and dies at the first bad node — the geodesic property, enforced by
receipts rather than declared by topology labels. `hb loom`'s geometries are currently labels over a
flat resolver; its real complement to SSL2 is (a) the **decomposition-gate → atomic-intent** pattern
SSL2 already implements for search feeding loom weaves, and (b) **hopf-anchor campaign fibers** as
cross-loop observability for SSL2 run dirs (each run linked as a fiber on a campaign anchor — plan
emission proven write-free this session). The v3 lead with the highest ceiling: a multi-upstream
stacking seam (fan-in) so receipt-grade provenance can follow DAG geodesics, not just paths.

## 5. Evidence + leads

- Run artifacts were session-scoped (`runs/deepdive-*`) and trashed after measurement — the tampered
  receipt must never enter a snapshot or commit. Numbers above are the evidence of record.
- Workspace-side change (uncommitted, Luke-visible): the G3 symlink in `.claude/workflows/`.
- Open leads carried forward: CMD3's 9 accepted-unfixed harness defects (`ssl2-verify`) ·
  RUNBOOK §7/§8 wording vs justfile (partially fixed here via W4-RUN-DOC; a full RUNBOOK pass
  remains) · W4-FLAG-SWALLOW loop · W4-FAN-IN design study · `judge-requests.json` disk-growth
  residual.
