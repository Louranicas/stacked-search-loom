# Debiased Re-assessment — SSL2 v2 and the Loom Notion (S1010921 w4c, 2026-07-27)

Re-run of the 7-facet assessment with bias controls, after the first pass was authored by the agent
that had just fixed the subject's defects. **The headline is not a score; it is that the first pass's
error tracked EVIDENCE TIER, not subject quality** — see §5.

## 1 · Method and the bias each control targets

| Bias class | Control |
|---|---|
| Self-enhancement (implementer grades own work) | Independent raters; the implementer only aggregates. For SSL2 the marks are additionally **computed by a mechanical scorer**, not chosen |
| Anchoring | Raters never shown the prior marks (80 / 86) or any prior assessment or memory file |
| Halo / prose bias | Rubric-first behavioral anchors; "eloquent comments are not enforcement"; disconfirming evidence required BEFORE the mark |
| Sycophancy | No operator preference stated in any prompt; raters told inflation and deflation are equally failures; credit = evidence-mark fit only |
| Evidence conflation | Per-probe tiers: e1 executed / e2 source-read / e3 document-or-count proxy. Caps: E3 ≤69, E2 ≤84 |
| Grade inflation | Absolute anchors: 50 = typical internal tooling; 75 = disciplined OSS with enforced gates; 90+ = verification-culture exemplar |
| Favorable weighting | Equal weight is the headline; the prior weighting appears only as a sensitivity line |
| Unexercised-surface credit | Cap ≤89 where a facet's evidence comes only from fixture mode while the live path is untested |
| Discretion in the number | `mark = round(40 + 55 × passed/total)`, **pre-registered before any probe ran** and not retuned afterwards |

Instruments (re-runnable): `scratchpad/facet-score-v2.mjs` (SSL2, 41 probes), `scratchpad/hostile-compose.mjs` (composition attack matrix), `scratchpad/self-objections.md`.

## 2 · SSL2 v2 — mechanical marks @ `11edcb7`

| Facet | Mark | Tier | Probes | Cap applied |
|---|---|---|---|---|
| F1 verifiable composition | 89 | E1 | 7/7 | unexercised live surface |
| F2 fail-closed integrity | 89 | E1 | 7/7 | unexercised live surface |
| F3 decomposition & parallelism | 77 | E1 | 4/6 | — |
| F4 reproducibility & hermeticity | 95 | E1 | 5/5 | — |
| F5 observability & provenance | 89 | E1 | 6/6 | unexercised live surface |
| F6 geometric expressivity | 73 | E1 | 3/5 | — |
| F7 evolution & self-hardening | 95 | E1 | 5/5 | — |

**Equal-weight mean 86.7 — an UPPER BOUND; see §7 for the robustness-adjusted 85.9 and the 81–84
projection once live-path probes are added.** Zero negative probes leaked (no hostile input was
accepted anywhere).
Prior weighting applied to these marks yields 87.5 — the favorable-weighting effect is still positive
but has shrunk to +0.8 (it was +3 in v1).

**Missing capabilities, mechanically established (not opinions):**
1. **Multi-upstream fan-in is absent** — a second `--from-run` is refused; composition is a PATH, never a DAG. Costs F3 and F6.
2. **The run layer is SEQUENTIAL** — `lib/run.mjs` contains no `Promise.all`/`allSettled`; all four `Promise` occurrences are JSDoc types or a retry `setTimeout`. The loom is described as "clustered parallel"; that parallelism exists only in the Workflow layer, and the 1274-test suite never exercises concurrency.
3. **No topology parameter exists** — there is no `--geometry`/`--topology` flag whose value changes composition structure. SSL2 is an honest linear stacker; its geometry is emergent, not selectable.

## 3 · Hostile composition matrix (the highest-value probe of the session)

Chasing a lead from a rater that died mid-finding: does the stacking door accept tampered upstream
evidence? Eight attack shapes, all on copies:

| Attack | Verdict |
|---|---|
| fact text rewritten · content_sha256 rewritten · excerpt rewritten (id kept) · fact deleted · fact appended · **trust tier relabelled** | all `E_LEDGER_MISMATCH` — refused |
| receipt evidence-root flipped · **refused-run relabelled `ok`** (the laundering attack) | both `E_RECEIPT_HASH_MISMATCH` — refused |
| untouched baseline | accepted (correctly) |

**8/8 tampered upstreams refused, 0 leaks.** The composition door is sealed.

**An instrument fault of mine, recorded because it nearly became a published finding:** v1 of this
matrix reported 2 leaks. Both were vacuous mutations — it set `trust_tier='primary'` on a fact
already primary, and `outcome='ok'` on a run already `ok`. A mutation must be asserted DIFFERENT from
the baseline or the case proves nothing. *A green result deserves the same suspicion as a red one —
and so does a red one.*

## 4 · The loom notion — independent rating

One independent rater completed before the session limit (frame-collapse lens, largely E1 executed):
**equal-weight mean 56.0** (F1 60 · F2 68 · F3 47 · F4 58 · F5 62 · F6 42 · F7 55). Its load-bearing
claims were sent for independent re-derivation (results in §6). Headline claims: lease keys bind to
geometry SLOT INDICES rather than to contended resources (so the same tool takes different leases
across queries while unrelated tools share one); `hopf` and `gyroid` emit byte-identical complete
graphs while `nested`/`genus` emit zero edges; and two workflow gates read a model's TRANSCRIPTION of
a shell exit code rather than the exit code itself. It also found `kv-lease` fencing genuinely
exemplary (17/17 executed, fail-closed on an unavailable spine) — the notion's integrity is real
exactly where it is a tested primitive and rhetorical exactly where it becomes "the loom".

## 5 · THE CENTRAL FINDING — bias magnitude tracked evidence tier, not subject quality

| Subject | v1 (implementer-graded) | Independent / mechanical | Delta |
|---|---|---|---|
| SSL2 v2 (I had executed evidence) | 83.1 equal-weight (86 published) | 86.7 | **+3.6, signs mixed** |
| The loom notion (largely doctrine-read) | 77 equal-weight (80 published) | 56.0 | **−21 to −24, systematic** |

Per-facet on SSL2 the mean absolute error was 6.1 with **mixed signs** (F1 −4, F2 −5, F3 +3, F4 +5,
F5 +8, F6 +11, F7 +7) — that is *noise*, i.e. inconsistent calibration, not favouritism. The notion
error was one-directional and four times larger.

**Interpretation:** where I had run the thing, my marks were roughly right but poorly calibrated.
Where I had only read about it, I was inflated by ~24 points. Self-enhancement bias did not scale
with how much I had invested in the code — it scaled with **how little I had executed.**
This is the measurable form of the standing scar *read-about vs execute*, and it means the practical
defence against sycophantic self-assessment is not humility, it is **probes**.

Two further biases in the first pass were confirmed rather than suspected:
- **Favorable weighting (v1):** the chosen weights lifted BOTH subjects above their straight means
  (+3 each) by down-weighting to 7.5% precisely the facet where both scored worst.
- **Evidence-tier conflation (v1):** no tiers were recorded, so document-only facets scored above the
  cap this method imposes (notion F7 = 80 on doctrine evidence, vs 55 independently).

**And the re-run's own instrument was biased too, caught by auditing it rather than trusting it:**
version 1 of the mechanical scorer returned **90.9**. Four of its probes were defective — a geometry
probe that passed on the word "nested" inside a JSDoc sentence about `receipt.core` (a prose match
scoring as a mechanism — the exact violation the rubric forbids), a workflow probe that was a source
regex rather than an execution, a document-count proxy tiered as executed evidence, and no accounting
for the wholly unexercised live path. Fixing those four moved the mean from 90.9 to **86.7**.
A mechanical scorer removes discretion from the *number*, not from the *probe set*.

## 6 · Independent re-derivation of the notion's load-bearing claims

A second agent re-derived the rater's three most consequential claims from scratch, defaulting to
REFUTED. Result: **2 verified, 1 partially verified — with two overclaims corrected.**

| Claim | Verdict | Correction |
|---|---|---|
| Lease keys bind to a geometry SLOT INDEX, not the contended resource | **VERIFIED in its load-bearing half** — `e2e-deploy-orchestrate` holds `loom.v1.meso.18` under one query and `loom.v1.meso.1` under another: the same resource takes a different lease depending on the query | The "unrelated tools SHARE a key" half is **REFUTED** — keys are assigned sequentially per query, so no two tools collide within one plan. Also the real prefix is `loom.v1.*`, not `loom.<geometry>.*` |
| `hopf`/`gyroid` = K21 complete graphs; `nested`/`genus` = zero edges | **VERIFIED** — hopf and gyroid both give all 21 nodes degree 20 (420 edges); nested and genus give every node degree 0 | "**Byte-identical**" is **REFUTED**: `best_for`, `geodesic {p,q}`, `lease_key` and per-node `scale` all differ. Connectivity is identical; metadata is not |
| Two workflow gates branch on a model's transcription of an exit code | **VERIFIED exactly** — `archistrator-loom.js:140-147` branches on `claim.exit_class` from an agent's structured output; `torus-tool-loom.js:76-88` branches on `armed.value`, an agent's transcription of `atuin kv get` | none |

**Bidirectional consequence:** the topology-degeneracy and model-mediated-gate findings stand, so the
notion's low F6 (42) and its fail-closed reservation are supported. But the lease finding is **less
severe than stated** — cross-query instability, not intra-plan collision — so the rater's F3 (47) is
probably a few points harsh. Recording that correction with the same weight as an inflationary one is
the point of a bidirectional pass: a rater who overshoots downward is also miscalibrated.

## 7 · Adversarial critique of the mechanical marks (bidirectional)

An independent critic was asked to attack the marks in BOTH directions, told that overcorrection is
as much a failure as flattery, and pointed at the scorer source with the instruction to judge the
probes rather than the prose.

| Facet | Direction | Defect class | Its evidence |
|---|---|---|---|
| F7 evolution | **TOO HIGH** | Attribution error | The "sabotage-proven harness" probe executes `harness.test.mjs` in `Orchestrator/handshake/receipts/ssl2-verify/` — a **different codebase**. It is evidence about the verifier, not about SSL2 |
| F4 reproducibility | **TOO HIGH** | Unexercised live path, cap not applied | All five probes test offline reproducibility; `live: null` was wrong — live re-run determinism is never exercised |
| F1 · F2 · F5 | TOO HIGH but **correctly capped** | Missing probes | No probe exercises hostile REMOTE input (timeout, 5xx, malformed body from a real source) or live ledger telemetry; the ≤89 cap is the right response |
| F3 · F6 | **OK** | — | The failing probes reflect genuine missing capabilities (DAG fan-in, `Promise.all`, geometry parameter); "probes are correctly failing, not over-capped" |
| — | **No deflationary defect found** | — | It looked for under-marking and reported none |

**Convergent validity:** the critic independently identified the same two defects I had already logged
against my own instrument in `assessment-instruments/self-objections.md` (F7 attribution, F4 missing
live cap), reached from a different direction. Two independent detections of the same two flaws is
better evidence than either alone.

**A formula weakness the critic exposed that I had not seen:** it argued F7 should drop 10–12 points
because the mis-attributed probe supplies 20% of that facet's passing evidence. Under my formula it
drops by **zero** — removing a passing probe from 5/5 leaves 4/4, ratio unchanged. The formula scores
the *pass rate* and is blind to *coverage depth*, so a facet with two passing probes scores identically
to one with ten. I am not patching this mid-flight (that is the tuning I forbade); it is recorded as a
known limitation of the instrument, and the fix belongs in a pre-registered v3: a coverage term, e.g.
`min(1, probes/8)` as a multiplier on the top of the band.

### Three figures, clearly labelled — do not quote one without the others

| Figure | Value | Status |
|---|---|---|
| **Pre-registered mechanical mean** | **86.7** | The result of the formula fixed before any probe ran. The headline |
| Robustness-adjusted (apply F4's live cap, the one agreed correction expressible in the formula) | **85.9** | Post-critique sensitivity, not the pre-registered figure |
| Critic's projection if live-path probes were added | **81–84** | An estimate, not a measurement |

All three agree on direction: **86.7 is an upper bound.** Unknown-unknowns in probe selection only
ever push down, and both independent audits (mine, the critic's) found inflation and no deflation.

## 8 · Limitations that remain (not hidden)
1. **Same-family raters.** Every rater is a Claude model judging Claude-adjacent work; same-family self-preference cannot be excluded. The cross-family seat is the standing fix and was unavailable.
2. **n=1 for the notion.** Three of four raters were killed by a session limit mid-run. The notion has one independent rater plus re-derivation of its top claims; the SSL2 mechanical scorer replaced its two lost raters, which is stronger for arithmetic and weaker for imagination.
3. **Probe-selection bias is the irreducible residual.** 41 probes cannot exhaust seven facets; unknown-unknowns only ever push marks DOWN, so 86.7 is best read as an **upper bound**.
4. **Rubric-authoring bias is common-mode.** I wrote the rubric every rater used; its anchors are mechanism-phrased to limit this, but a rubric I wrote cannot be independent of me.
4b. **The formula is blind to coverage depth** (§7): pass-rate scoring treats two probes and ten probes alike, so a thin facet can score as high as a thoroughly attacked one. Fix belongs in a pre-registered v3 coverage term.
5. **The live path is untested end to end.** Every SSL2 mark rests on fixture mode. F1/F2/F5 carry an explicit cap for it; a live run would move several facets in an unknown direction.

## 9 · Recommendations

**On assessment practice (highest leverage first)**
1. **Never mark a facet you have not probed.** Enforce it structurally: any facet whose evidence is document-only is capped at 69 and labelled E3 in the artifact. This one rule would have removed ~24 points of inflation from the notion assessment.
2. **Pre-register the mark formula and the probe set before running**, and refuse to retune after seeing the result. Disclose post-hoc objections separately (as §3/§8 do) instead of quietly folding them in.
3. **Require a mutation-difference assertion in every negative probe** — assert the sabotage changed the value. Two vacuous mutations produced two false leaks here; the same class produced the `finding.45` recurrence earlier in this campaign.
4. **Score with an adversary who writes probes you would not write.** The arithmetic is the cheap half; probe imagination is the half that finds unguarded doors.
5. **Keep a cross-family rater seat funded.** It is the only control that addresses same-family self-preference, and it has now been unavailable across multiple sessions (the standing A4-class gap).

**On SSL2 v2**
6. **Fan-in (PATH→DAG) is the highest-ceiling change** — it is the single missing capability costing two facets, and it is a receipt-schema migration (`stacked_from_evidence` singular → set), not a patch.
7. **Either parallelise the run layer or stop calling it "clustered parallel."** The claim and the mechanism disagree; the honest cheap fix is the wording, the valuable fix is `Promise.all` over clusters with per-cluster budget accounting.
8. **Exercise the live path once, under a receipt.** Every strength claim is currently fixture-bound. One recorded live run would lift the three capped facets or reveal why they should not be lifted.

**On the loom notion**
9. **Bind lease keys to resource identity, not slot index.** If the independent re-derivation holds (§6), collision-freedom is currently defeated by naming — a sound primitive wired to a meaningless key.
10. **Never let a gate read a model's transcription of an exit code.** Capture the status in JS and branch on it; a fail-closed predicate fed a language model's account of rc is not fail-closed.
11. **Retire or implement the geometry vocabulary.** Where `hopf` and `gyroid` emit identical graphs, the names are decoration; either compute the invariants they claim or drop them from the artifact. Decorative topology is the notion's largest single credibility cost (F6 = 42).
