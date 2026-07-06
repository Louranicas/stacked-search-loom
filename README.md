# stacked-search-loom

**A clustered, citation-verified web-research *loom* for [Claude Code](https://claude.com/claude-code).**

`stacked-search-loom` is a self-contained [Workflow](https://docs.claude.com/en/docs/claude-code) script: a deterministic multi-agent orchestration that turns a research question into a **breadth-covered, trust-separated resource map** — not a single pass, but a decomposition-gated fan-out where every cited source is independently re-fetched and every synthesized claim is adversarially checked against the verified set.

It is a **loom** — and the most *portable* one in its family. Its only dependencies are the standard Claude Code Workflow tool plus `WebSearch` / `WebFetch`. No external services, no database, no API keys. This README first explains **what a loom is**, then shows how this repo is a single loom you can drop in and run today, and finally how looms *stack* into larger distributed-intelligence systems.

---

## What is a loom?

A **loom** is a *bounded, recursive, multi-agent orchestration cell* — a reusable unit of coordinated work with proof built in.

The name is the mechanism. A weaver's loom holds a **warp** (fixed threads under tension) and passes **weft** (working threads) through it against a **pattern card**; the finished cloth is the result. A software loom keeps the same shape:

| Weaving | Loom (software) |
|---|---|
| Pattern card (Jacquard) | The plan / contract / success criteria |
| Warp (tensioned frame) | The **anchor spine** — the shared state everything aligns to |
| Weft (working threads) | The agents woven through the frame, each doing one bounded job |
| Pattern corrections | Verifier feedback that re-shapes work mid-run |
| Finished, inspected cloth | The **receipted** artifact — no proof, no green status |

A loom is therefore *not* just "call some agents." It is agents run under a discipline that makes the output **trustworthy**: bounded scope, one owner per surface, verification separated from execution, a receipt for everything, durable memory, and a safe way to fail.

## Anatomy of a loom

A single loom cell is **recursive across three scales**, wrapped around a shared anchor spine, with operational side-channels for governance:

<p align="center">
  <img src="assets/loom-cell-architecture.png" alt="Loom Cell: bounded recursive orchestration — MACRO campaign containing MESO stages containing MICRO proof loops, aligned to an anchor spine, with lease/owner/verifier/receipt/memory/rollback side-channels and the six loom principles." width="100%">
</p>

**The three nested scales** (MACRO ⊃ MESO ⊃ MICRO):

- **MACRO — the campaign loop.** Bounds scope, policy, risk tolerance, arming gates, and final outcomes. The outer container.
- **MESO — the stages.** Decompose the campaign into coordinated workstreams, each with local goals, dependencies, and budgets.
- **MICRO — the proof loops.** Fine-grained loops that execute tasks, run checks, generate artifacts, and produce **local proof** *before* promoting anything upward.

Everything is aligned vertically to the **anchor spine** — the shared reference (state, contract, ID) that keeps parallel work from diverging.

**The operational side-channels** (governance, per cell):

| Lane | Role |
|---|---|
| 🔑 **Lease** | Acquire ownership of a surface *before* mutating it. Defines scope, TTL, constraints. |
| 👤 **Owner** | Exactly one owner per mutable surface, accountable for changes. |
| 🛡️ **Verifier** | Evaluates proof artifacts **outside** the work loop (judge ≠ author). |
| 🧾 **Receipt** | Immutable record of what was done, by whom, when, with what result. |
| 💾 **Memory** | Durable write of artifacts and state transitions. |
| ↩️ **Rollback** | Roll back, refuse, or escalate on any violation, failure, or policy breach. |

**The six loom principles** (the invariants that make output trustworthy):

1. **Bounded scope** — every cell has clear boundaries and gates.
2. **One owner** — a single accountable owner per surface.
3. **Independent proof** — verification is separated from execution.
4. **Receipt everything** — no proof, no green status.
5. **Memory is durable** — write once, reference forever.
6. **Fail safely** — rollback, refuse, or escalate; never silently proceed.

## Stacking looms — the loom-of-looms

The key property of a loom is that **it composes with itself**. Because every loom has the same shape (bounded cell + anchor + the six lanes), a loom's MICRO proof loop can itself *be* another whole loom. Stack them and you get a **loom-of-looms**: a scale ladder from a single operation up to a multi-week campaign.

- **L1 · SUBMICRO — operation loom** — steps & checks, bounded by invariants and local proofs.
- **L2 · MICRO — task loom** — execution & proof, bounded by leases and receipts.
- **L3 · MESO — stage loom** — orchestration & plans, bounded by contracts and interfaces.
- **L4 · MACRO — campaign loom** — strategy & goals, bounded by policy and guardrails.

Two structures make stacking safe rather than chaotic:

- **Hopf fibers** — the layers are linked by *non-colliding* topological fibers. Each fiber family carries a distinct concern across scales; because the linkages never cross, there are **no collisions and no overwrites** even with many looms running in parallel.
- **A shared medium** — a durable, gyroid-like coordination substrate that holds the shared state every layer reads and writes *through controlled interfaces* (leases, receipts, convergence, memory, an arming gate) — never by direct overwrite.

Across the stack, each layer exposes the same **macro handles** — Planning, Implementation, Validation, Deployment, Memory, Comms — and runs the same **control-plane loop**: Observe → Decide → Coordinate → Verify → Escalate/Rollback. Contained · Linked · Proven · Safe to escalate, at every scale.

## Stacked looms as distributed intelligence: coordination & tool-calling clusters

When you *operationalize* a stack of looms, the layers resolve into **agent clusters** arranged around a **Shared Coordination Fabric**. This is where looms become a distributed-intelligence system: many specialized agents, each calling their own tools, coordinated through one durable fabric instead of talking point-to-point.

<p align="center">
  <img src="assets/loom-synergy-clusters.png" alt="Synergy Clusters: operationalizing stacked looms — Architect, Builder, Verifier, Memory and Release clusters of tool-calling agents arranged around a Shared Coordination Fabric (KV store, workflow engine, lease manager, fiber registry, receipt ledger, event bus, graph memory, audit log), with an 8-step command ingress and a production gate." width="100%">
</p>

**The command ingress** — every unit of work flows through eight gates:

> **Intent → Plan → Lease → Execute → Verify → Receipt → Memory → Release**

**The Shared Coordination Fabric** (the hub all clusters read/write through): KV store · Workflow engine · Lease manager · Fiber registry · Receipt ledger · Event bus · Graph memory · Audit log.

**The tool-calling clusters** (distributed intelligence — each a team of agents with a distinct charter):

| Cluster | Agents (examples) | Charter |
|---|---|---|
| 🟦 **Architect** | Planner · System Modeler · Risk Analyst · Interface Designer · Constraint · Spec | Design · Decompose · Model · Specify |
| 🟩 **Builder** | Code · Refactor · Integrate · Test Author · Docs · Config | Implement · Integrate · Document · Package |
| 🟪 **Verifier** | Review · Static Analyzer · Security Scanner · Test Runner · Compliance · Judge | Inspect · Test · Judge · Validate |
| 🟦 **Memory** | Graph Writer · Indexer · Summarizer · Provenance · Retriever · Retention | Persist · Index · Link · Recall · Retain |
| 🟥 **Release** | Gate · Policy · Canary · Deploy · Monitor · Rollback | Gate · Deploy · Monitor · Promote · Rollback |

Work ends at a **production gate**: **PASS** → promote, or **BLOCK** → stop · fix · re-verify. Four fabric-level invariants hold the whole system honest:

- **One owner per surface** — all writes require an active lease.
- **No direct overwrite** — every change flows *through* the fabric.
- **Judge outside the loop** — verification is independent of execution.
- **Receipts are truth** — no green status without a receipt and proof.

## How `stacked-search-loom` maps onto this

This repo is **one loom cell** (schematic 1) specialized for research. The abstract anatomy is not decoration — every part is present:

| Loom concept | In `stacked-search-loom` |
|---|---|
| **MACRO** campaign | The research **mission** (your `topic`), bounded by the decomposition gate |
| **MESO** stages | The **clusters** — non-overlapping research angles declared up front |
| **MICRO** proof loops | Per-source `scout → deep-fetch → citation-verify` pipelines |
| **Anchor spine** | The resolved mission, echoed and carried through every phase |
| **Verifier (judge outside loop)** | The **synthesis adversary** — judges each spine claim against the verified set |
| **Receipt / "no proof, no green"** | `verified_resources` — every cited URL independently re-fetched (verifiable-or-void) |
| **Durable memory** | The output **trust ledger** (verified vs. interpreted, each with a warrant) |
| **Fail safely** | **Fail-closed** — refuses to run without a mission rather than searching a stale default |

So the same discipline that scales up to a whole factory (schematics 2–3) runs, in miniature, inside this single portable file.

---

## Why this loom exists

Naive "search and summarize" has two failure modes this loom is built to defeat:

1. **Coverage collapse** — a flat fan-out finds the same keystone result three times and misses whole angles. The **decomposition gate** declares non-overlapping clusters *before* the expensive fan-out, so overlap and gaps surface where they cost ~1 agent, not ~20.
2. **Trust laundering** — a confident narrative gets read as fact. The loom keeps **verified resources** (URLs independently re-fetched) structurally separate from **interpretation** (one agent's synthesis), and a synthesis adversary judges every spine claim `SUPPORTED` / `UNSUPPORTED` / `SPECULATIVE` strictly against the verified set.

The output is a **ledger**: what was verified vs. what was interpreted, each built-on idea carrying a warrant (`verified-by-reading` / `inferred-from-pattern` / `conjecture`).

## The spine

```
Decompose  → declare/critique non-overlapping clusters + coverage map (the gate)
Cluster    → one scout per cluster, WebSearch the angle
Deep-fetch → re-fetch each candidate source; record fetch_status; retry (verifiable-or-void)
Recency    → optional lane: is this version-sensitive resource current as of sessionDate?
Synthesize → RRF recurrence-ranked; verified vs. interpreted kept separate
Adversary  → judge each spine claim against the verified set
Broaden    → warranted "built-on" ideas from the anchor resources
```

## Install

Copy the loom into your Claude Code workflows directory:

```bash
mkdir -p .claude/workflows
cp stacked-search-loom.js .claude/workflows/
```

## Run

Invoke it through the Workflow tool. Pass your research question as `args`:

```jsonc
// args
{
  "topic": "open-source vector databases with hybrid (BM25 + dense) retrieval",
  "mode": "full",            // "pulse" (~11 agents, cheap wiring proof) | "full" (~23, deep)
  "clusterCount": 4,          // how many non-overlapping angles to split into
  "maxSourcesPerCluster": 6,  // budget guard per cluster
  "sessionDate": "2026-07-06" // grounds the recency lane
}
```

You can also pre-declare the clusters (the gate will *critique* them for overlap/gaps instead of inventing them):

```jsonc
{ "topic": "...", "clusters": ["landscape / who", "benchmarks / how fast", "licensing / cost", "integration / SDKs"] }
```

**Fail-closed by design:** with no `topic`, the loom **refuses** rather than silently running a stale default. If your harness doesn't propagate `args` at the tool boundary, set the `MISSION` / `MISSION_DATE` / `MISSION_CLUSTERS` constants in the `CONFIG` block and run by `scriptPath` — that path always reads the file fresh.

## Selftest (no web calls)

A deterministic mode asserts the intake/guard truth-table without touching the network:

```jsonc
{ "selftest": true }
```

Returns `{ selftest: true, pass: <bool>, results: [...] }`. Use it in CI or after any edit to confirm the mission-integrity guards still hold.

## Output shape

The loom returns an object carrying, among other fields:

| field | meaning |
|---|---|
| `verified_resources` | sources independently re-fetched (high trust) |
| `interpretation` | the synthesis narrative (kept separate from the above) |
| `trust_spine` | each spine claim + `SUPPORTED`/`UNSUPPORTED`/`SPECULATIVE` verdict |
| `caveats` | the lowest-confidence survivors, auto-promoted |
| `mission_source` / `mission_aligned` | auditable proof it ran the mission you gave it |
| `loom_version` / `schema_version` | provenance |

## Design notes

- **Verifiable-or-void**: a claim with no re-fetchable source is dropped or flagged, never dressed as fact.
- **RRF recurrence-ranking**: sources surfaced by multiple clusters rank higher (reciprocal-rank fusion).
- **Budget-aware**: `pulse` vs `full` plus a token-budget guard sheds optional lanes when running low, so the loom scales to the ask.
- **Composes with** `research-fanout` / `horizon-hunt` / `cluster-chain`; the differentiator is the *decomposition-gate + citation-verify + synthesis-adversary* spine, not raw fan-out.

## License

**`stacked-search-loom` is dual-licensed** — see [LICENSING.md](./LICENSING.md):

- **Open source — [AGPL-3.0-or-later](./LICENSE).** Free to use, study, modify, and share. Note the network clause: if you run a *modified* version as a hosted/network service, you must offer its complete source to that service's users.
- **Commercial.** For proprietary/closed-source or SaaS use that can't accept copyleft, a commercial license is available — contact **`lukeomahoney@gmail.com`**.

Copyright © 2026 Luke O'Mahoney.

---

<sub>Loom architecture schematics © 2026 Luke O'Mahoney. The loom model (bounded recursive orchestration · loom-of-looms · synergy clusters) is a general pattern for trustworthy multi-agent systems; `stacked-search-loom` is one portable instance of it.</sub>
