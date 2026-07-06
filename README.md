# stacked-search-loom

**A clustered, citation-verified web-research loom for [Claude Code](https://claude.com/claude-code).**

`stacked-search-loom` is a self-contained [Workflow](https://docs.claude.com/en/docs/claude-code) script: a deterministic multi-agent orchestration that turns a research question into a **breadth-covered, trust-separated resource map** — not a single pass, but a decomposition-gated fan-out where every cited source is independently re-fetched and every synthesized claim is adversarially checked against the verified set.

It is the most **portable** loom in its family: its only dependencies are the standard Claude Code Workflow tool plus `WebSearch` / `WebFetch`. No external services, no database, no API keys, no local setup beyond dropping one file in place.

---

## Why it exists

Naive "search and summarize" has two failure modes this loom is built to defeat:

1. **Coverage collapse** — a flat fan-out finds the same keystone result three times and misses whole angles. The loom's **decomposition gate** declares non-overlapping clusters *before* the expensive fan-out, so overlap and gaps surface where they cost ~1 agent, not ~20.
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

[MIT](./LICENSE) — use it, fork it, adapt it.
