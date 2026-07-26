# DESIGN_V2 — stacked-search-loom v2 ("SSL2")

**Author:** CMD2 (build seat) · **Session:** S1010921-ssl2 · **Plan:** `meta-plans/PLAN_stacked-search-loom-v2_S1010921.md`
**Branch:** `wip/ssl2-S1010921` (local commits only; no push) · **Base:** v1 `stacked-search-loom.js` md5 `a64be123…` (552 lines)
**Status:** DESIGN — not implemented. Exchange with CMD3's acceptance-fixture contract precedes B1.

---

## 0. Ground truth established by probe (not inherited from the plan)

| Claim | Probe | Result |
|---|---|---|
| v1 canonical vs `.claude/workflows/` copy drift | `md5sum` both | **CONFIRMED** `a64be123…` vs `8c08ca60…` — do not dual-edit |
| WFE-v2 `:8143` reachable | `curl /health` | **200**, 15 templates, `store_integrity_ok=true`, `last_ok_age_ms=589179920` (**6.82 d idle**) |
| WFE-v2 ledger endpoint | `curl /runs`, `/api/runs` | **`/runs` = 200**; `/api/runs` = **404**. Ledger target is `/runs` |
| loop-engine-v3 justfile | `ls`, `grep` | **ABSENT** — the plan assumed one |
| LEv3 invokable surface | `./target/release/{loop-engine-v3,lev3-supervisor} --help` | **SCAFFOLDS ONLY**: `"scaffold (13 layers / 66 modules)"`, `"scaffold (no runtime in default build)"` |

**Consequence (binding):** LEv3 has **zero live invokable surface**. Every LEv3 concept in v2 is
`lev3:pattern` in the receipt. **`lev3:live` must never be emitted** until a real runtime exists.
This is the no-stylistic-substitution rule applied to our own design.

---

## 1. The v1 defect, stated exactly (supersedes Zen MEDIUM-4's framing)

Evidence does not "get dropped at verify". It degrades **monotonically at every hop**:

| Stage | Line | Evidence carried |
|---|---|---|
| FETCH | `:246-253` | `key_facts: array<string>` + `fetch_status` + `version_sensitive` — **evidence exists** |
| VERIFY | `:269-274` | 8 scalar fields. `key_facts` **absent from `required` AND from `properties`** |
| SYNTHESIS | `:482` | 5 fields: `{name, url, what, conf, cluster}` |
| ADVERSARY | `:494` | **3 fields: `{name, url, clusters}`** |

Two structural findings v1 cannot fix by prompt-tuning:

1. **`additionalProperties: false` (`:268`) is the destroyer.** The strictness that makes the schema
   safe is the same mechanism that makes `key_facts` *structurally unable* to survive verify. The
   correctness virtue is load-bearing in the wrong direction. Fix = widen the **contract**, never
   relax the strictness.
2. **The adversary is the most evidence-starved participant.** It is told *"Judge ONLY against the
   verified set — not your own knowledge"* (`:495`) while holding name/url/clusters. It is
   structurally unable to do the job it is assigned. **The evidence budget is inversely proportional
   to the stakes of the decision.** That inversion is the thing v2 exists to correct.
3. `spine_claims` (`:316`) is bare `array<string>` — a claim has **no structural link to evidence at
   all**, so "unsupported" is unprovable in either direction.
4. `dropped` (`:277`) is bare `array<string>` — void evidence is unauditable.

---

## 2. (A) Evidence chain — first-class facts

```js
const FACT = {                        // additionalProperties:false everywhere
  fact_id, text, source_url, excerpt, content_sha256, fetched_at, trust_tier,
}
```

- `fact_id` = `sha256(source_url + '\n' + excerpt).slice(0,16)` — **content-addressed**, so the same
  excerpt from the same URL yields the same id across runs. This is what makes offline reruns
  hash-stable (§3) rather than merely re-executable.
- **Facts are append-only and never rewritten.** Verify/synthesis *reference* `fact_id`s; they cannot
  edit `text`/`excerpt`. A stage that wants to dispute a fact emits a `void_entry`, not a mutation.
- `FETCH_SCHEMA.resources[].facts: FACT[]` replaces `key_facts: string[]`.
- **`VERIFY_SCHEMA.verified[].fact_ids: string[]` (required, `minItems:1`).** Verify may *narrow* the
  set; it cannot invent an id. Every id must resolve in the run's fact ledger — resolution is checked
  in code, not trusted from the model.
- **`SYNTH_SCHEMA.spine_claims[]` becomes an object**: `{claim, fact_ids[] (minItems:1), reasoning}`.
  **A claim with zero resolvable fact-ids is fail-closed — it cannot enter the spine.** Enforced by a
  code-side resolver after the schema validates, because a schema can require a non-empty array but
  cannot require the ids to *exist*.
- **The adversary receives the full resolved fact set for the claims it judges** — excerpts included.
  This is the inversion fix; it is the single highest-value change in v2.
- **`void_register[]`**: `{fact_id|url, stage, reason, verdict: void|unreachable|contradicted|superseded}`
  — preserved **in the output**, not just logged. Adverse evidence is evidence.

**Guard:** the fact ledger is built by the *runner*, not by an agent. Agents return ids; the runner
owns the id→fact map. An agent that returns an unknown id fails the run closed.

---

## 3. (B) Receipted, reproducible runs

`runs/<utc-ts>-<mission-slug>/` containing:

| File | Contents |
|---|---|
| `receipt.json` | mission, config, per-stage outcome **including failures**, agent counts, verdicts, `evidence_sha256` (ledger root), `outcome`, `ledger` status, `lev3` label |
| `facts.jsonl` | the append-only fact ledger (one FACT per line) |
| `void.jsonl` | the void register |
| `fixtures/` | recorded fetch responses (offline mode) |

- **`outcome` is a closed enum: `ok | partial | refused | degraded`.** `ok` **only** when every gate
  passed. Encoded as one helper the whole pipeline routes through — `finalOutcome(gates)` — so
  "refusal emits ok" is impossible by construction, not by review (Zen HIGH-5).
- **Offline mode (`--offline`) is the reproducible runner.** Replays `fixtures/`; no network. Because
  `fact_id` is content-addressed, an offline rerun must reproduce **byte-identical `evidence_sha256`**.
  That equality is the reproducibility test — a real falsifier, not a claim.
- **`evidence_sha256` = sha256 over `canonicalJson(facts.map(factCore))` with facts ordered by
  `fact_id`; full 64-hex, never truncated.** Order-independent, so agent scheduling jitter cannot
  change it.
  - `factCore` = `{fact_id, text, source_url, excerpt, content_sha256, trust_tier}` — every stable
    field, excluding volatile `fetched_at` (the AC-5 carve-out).
  - **SUPERSEDED (Zen F4, ruled SSL2-R4):** this was originally "sha256 over `fact_id`s sorted
    lexicographically". That was wrong. `fact_id` is a **truncated 16-hex prefix**, so hashing ids
    alone means the root does not bind the evidence: mutate an excerpt while holding the id, or
    collide two facts on 16 chars, and the root stays UNCHANGED — certifying content it never
    covered. The root must hash the fact CORES.
  - `fact_id` collision with a differing core is a **hard fail**, never a silent dedup. Only a
    byte-identical canonical core is an idempotent re-add.
  - **Canonicalisation is load-bearing.** Keys sorted at every depth, no insignificant whitespace,
    `undefined`/`NaN` refused (`JSON.stringify` drops or corrupts both). Array order is semantic and
    preserved; only OBJECT keys are sorted.
  - **The excerpt is normalised before hashing**, not raw. Raw bytes would make a benign HTML reflow
    flip a re-fetch from idempotent to hard collision, and would make the root depend on which
    variant arrived first — destroying order-independence. The verbatim excerpt is still retained in
    the ledger; a *material* excerpt change still moves the root.
  - ✅ **RESOLVED (was: OPEN CONFLICT).** `canonicalJson` was implemented **twice** and the two
    disagreed on integer-like keys — `{10:'a',2:'b'}` serialised as `{"10":"a","2":"b"}` in one and
    `{"2":"b","10":"a"}` in the other. Each was internally stable (V8 normalises integer-like key
    order), so both module suites passed while the two hashes were computed under different rules.
    Now ONE implementation in `lib/canonical.mjs`, with `test/crosslane.test.mjs` asserting the seam.
    The receipt implementation was the defective one — rebuild-then-stringify has its sort undone by
    the engine — so R8's "receipt-canonical" designation was amended on that evidence. Three further
    divergences of the same class were found afterwards (severity order, evidence root, receipt
    shape); all four now live in the SSOT.

---

## 4. (B2) WFE-v2 ledger — verified live, fail-soft

- POST the run row to **`:8143/runs`** (verified 200; `/api/runs` is 404 — do not use).
- Fail-soft: unreachable/non-2xx ⇒ `receipt.ledger = "unreachable:<code>"`, run continues. The loom
  stays portable for public use where no habitat service exists.
- **Never fabricate a ledger row**, and never let a ledger success upgrade `outcome`. The ledger
  records; it does not grade.
- Note for CMD1: `:8143` has been idle 6.82 d. SSL2 would be its first real traffic — treat the first
  successful POST as a discovery, and record the response verbatim in the receipt.

---

## 5. (C) loop-engine-v3 — pattern-only, honestly labeled

LEv3 is a scaffold (§0), so v2 **adopts semantics, invokes nothing**, and stamps `lev3: "pattern"`:

- **Multi-lane DAG + shared convergence gate** (`All | Any | Ratio`) over the existing cluster lanes.
- **Per-lane breaker + bounded backoff** on fetch/verify failure — a dead lane degrades the run to
  `partial` and is **named** in the receipt; it never silently reduces coverage.
- **2-of-3 auditor consensus for claim admission**: synthesizer · adversary · independent auditor
  seat. A claim needs 2 of 3 to enter the spine. Ties and 1-of-3 land in `void_register` with the
  dissent recorded — the dissent is the product, not noise.

If LEv3 later ships a runtime, only the label and the call site change; the semantics already match.

---

## 6. (D) Stacking — the composition contract

**Contract:** a run directory is a valid mission input for another loom iff it contains a
`receipt.json` with `outcome ∈ {ok, partial}` and a resolvable `facts.jsonl`.

- `--from-run <dir>` seeds the fact ledger from the upstream run, tagged `trust_tier: "inherited"`.
- **Inherited facts are never re-hashed or re-attributed** — provenance survives composition, so a
  downstream brief can always name which upstream run a claim came from.
- Demo pair (fixture mode): research loom → brief/synthesis loom. `outcome: refused` upstream ⇒
  downstream **refuses to start** (fail-closed composition).

## 7. (E) Front doors

In-repo, self-contained (public repo — no habitat dependency): `justfile` with `check` (`node --check`),
`run`, `run-offline`, `verify-receipt`, `stack-demo`; plus `RUNBOOK.md` stating authority gates —
what is read-only, what needs live web, what never runs. Root-justfile integration deferred.

---

## 8. Acceptance (v2 is done when these fail correctly)

1. Fabricated citation ⇒ fail-closed. 2. Claim with unresolvable `fact_ids` ⇒ fail-closed (cannot
enter spine). 3. `void_register` non-empty and present in output when evidence is rejected.
4. Refused/degraded run ⇒ `outcome ≠ ok`. 5. Offline rerun ⇒ identical `evidence_sha256`.
6. Stacked pair composes; upstream `refused` ⇒ downstream refuses.
7. Adversary provably received excerpts (assert on the prompt payload, not the verdict).

**`READY_FOR_MERGE` will mean DONE, not PASSED.** CMD3's verdicts ride separately — the POLYLOOM lesson.

---

## 9. Built since this design was written (currency record, S1010921)

DESIGN_V2 described the *intent*. These are the modules that exist, why they were not in the original
plan, and where each is proven. Recorded because a design doc that silently lags the tree is the
staleness class this sprint kept finding — including twice in my own work.

| module | why it was not in the original design | proven by |
|---|---|---|
| `lib/canonical.mjs` | **SSOT.** Four rules were each independently implemented TWICE and diverged: `canonicalJson` (integer-key order), `OUTCOME_SEVERITY` (degraded/partial inverted), `evidenceRoot` (ids-only vs content-binding), receipt-shape accessors (flat vs core/envelope). Every module suite was green; only the *disagreements* were defects. | `test/crosslane.test.mjs` — asserts the seam itself |
| `lib/validate.mjs` | v1 delegated ALL schema enforcement to the Workflow tool at the agent boundary. **Offline fixture mode has no Workflow runtime**, so replayed payloads would have been validated by nothing — silently, behind an identical-looking receipt. | `test/schemas.test.mjs` groups A, A15b–e |
| `lib/relevance.mjs` | AC-7. `minItems:1` + a resolver prove a fact EXISTS, never that it SUPPORTS the claim — so v1's *visibly* unevidenced claim became v2's *apparently* evidenced one, which is worse. Existence and relevance are now separate gates with honest attribution. | `test/relevance.test.mjs` |
| `stack.mjs:ingestUpstreamVoids` | **Nothing read `void.jsonl`** — it existed only in comments, so composing two looms discarded the upstream's entire adverse-evidence channel. Malformed entries are quarantined, never dropped. | `test/stack.test.mjs` CRIT-3 group |
| `test/gate-from-sha.sh` | I declared a 512-test gate at a sha where 249 of those tests were **untracked**. I had gated my working tree and reported it as the commit's. The tree is a proxy for the commit. | it gates a `git archive` extraction; caught a second real defect on its first run |
| `test/adverse.test.mjs` | Zen's probe, vendored. A findings list is a claim about the past; an executable probe in the gate is a claim about HEAD, re-decided every run. | itself — currently 0 defects / 19 rows |

**Precedence note (security, not convenience):** `receiptField` reads `core` FIRST for authoritative
fields. `core` is the hashed region and the only part a verifier can vouch for; preferring a flat
field would let a tamperer ADD a top-level `outcome` to shadow the hashed one with the hash intact.

| `lib/run.mjs` | **THE RUNNER (W2/T7).** Until it existed, every module here was a library the loom did not call. It addresses the five coach pre-build risks structurally: no outcome bypasses the chokepoint (`assertGateCoverage` refuses an unrecognised gate), `void_count` is asserted against its own register before sealing, the adversary REQUEST payload is captured (closing AC-1.c), `--offline` swaps exactly one injected function, and run directories are written to `.tmp-<runId>` and renamed once flushed. | `test/run.test.mjs` (75) |

**NOW PROVEN END TO END** (previously "not built"): AC-5 offline-rerun hash identity *with a negative
control that a changed excerpt does move the hash*; AC-6 a stacked pair through the real runner on both
sides, refusing a tampered or missing upstream and never laundering a degraded one; AC-7 an
irrelevant-but-real citation refused by a RELEVANCE gate while a fabricated one is attributed to the
RESOLVER; AC-1.a/b/c behaviourally, via captured judge requests carrying verbatim excerpts.

**Still not done:** `stacked-search-loom.js` itself is untouched — the v1 Workflow script still carries
`dropped: array<string>`. The runner is a parallel, tested path; migrating the v1 entry point onto it is
the next wave, and until then v1 remains what a user actually invokes.
