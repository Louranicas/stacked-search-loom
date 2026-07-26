// stacked-search-loom — clustered, citation-verified web-research loom for Claude Code
// Copyright (C) 2026 Luke O'Mahoney
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This program is free software: you can redistribute it and/or modify it under
// the terms of the GNU Affero General Public License as published by the Free
// Software Foundation, either version 3 of the License, or (at your option) any
// later version. It is distributed WITHOUT ANY WARRANTY; without even the implied
// warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
// AGPL for the full terms: <https://www.gnu.org/licenses/>.
//
// Dual-licensed: a COMMERCIAL license is available for organizations that cannot
// comply with the AGPL — contact lukeomahoney@gmail.com. See LICENSING.md.
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// stacked-search-loom  v3 (S1008398) — HARDENED REFACTOR
//
// Refactor assimilating the session's own observations + the v1 run's self-critique:
//
//  v3-1  DECOMPOSITION GATE (headline): a single cheap planner DECLARES the clusters +
//        their scope + expected non-overlap + a coverage map BEFORE the expensive fan-out.
//        Overlap/gaps surface up front where they cost ~1 agent, not after ~20. This is the
//        real fix behind the v2 "keystone found 3× before recognition" symptom — that was a
//        downstream cluster-overlap artifact. If clusters are supplied via args, the gate
//        CRITIQUES them for overlap/gaps instead of inventing.
//  v3-2  TWO-TIER TRUST, made structural: verified_resources (URLs independently re-fetched,
//        high trust) are kept SEPARATE from interpretation (one agent's synthesis narrative),
//        and a cheap SYNTHESIS ADVERSARY judges each spine claim SUPPORTED / UNSUPPORTED /
//        SPECULATIVE strictly against the verified set — closing the v2 gap where the receipts
//        covered the nouns but not the story.
//  v3-3  BUDGET / SCALE control: mode = pulse|full + a budget guard + maxSourcesPerCluster, so
//        the loom scales to the ask instead of always spending ~1M tokens (the "over-built for a
//        single run" critique). pulse = cheap wiring proof (~11 agents); full = deep (~23).
//  v3-4  RECENCY LANE: version-sensitive resources (repos/tools/releases) are checked "is this
//        the latest as of sessionDate" — catches the cached-index staleness v1 only noticed post-hoc.
//  v3-5  CONFIDENCE end-to-end: the N lowest-confidence survivors are auto-promoted into caveats.
//  v3-6  WARRANTED broaden: each built-on idea carries a warrant (verified-by-reading /
//        inferred-from-pattern / conjecture) so interpretation isn't read as fact.
//
//  v3.2 (S1008567) MISSION INTEGRITY — run the mission you're GIVEN, or refuse:
//    · robust intake: args accepted as an OBJECT or a JSON STRING (both observed at this tool boundary);
//      a bare non-JSON string is taken as the topic.
//    · NO stale default: if no topic reaches the script the loom RETURNS AN ERROR (refuses) instead of
//      silently searching a previous run's hardcoded topic (the wrong-mission scar: it ran a stale
//      "Kun Chen" default when args did not propagate, returning 33 verified-but-irrelevant resources).
//    · scriptPath path: set the MISSION (+ MISSION_DATE / MISSION_CLUSTERS) constants in CONFIG for a
//      reliable by-scriptPath run — the documented workaround when args don't propagate.
//    · de-contaminated: the BROADEN phase's author-specific "author's resources" framing became generic
//      "anchor resources", so output aligns with WHATEVER mission is given, not one author-shaped one.
//    · the resolved mission is echoed to the log + returned in the output (auditable alignment).
//
//  v3.3 (S1008567) FACET OPTIMIZATION (to the 90s) — built on v3.2:
//    · intake hardened: malformed JSON / arrays / numbers / punctuation-only REFUSE (no garbage topic);
//    · MISSION requires MISSION_ARMED=true — a leftover MISSION can NEVER silently run (the B2 stale-default fix);
//    · SELFTEST mode (args:{selftest:true}) — deterministic, NO web: asserts the intake/guard truth-table;
//    · de-contamination COMPLETED (phases meta + BROADEN comment + scout prompt no longer author-shaped);
//    · mission-type tag (gate) shapes the Broaden; a mission-coherence backstop flags wrong-mission runs;
//    · output carries loom_version, schema_version, mission_source, mission_type, mission_aligned, trust_spine_shed.
//
//  INVOCATION CONTRACT (S1008567, verified): `scriptPath` reads the file FRESH + propagates args — the
//  PROVEN path. `name`-invocation uses a registry CACHED at session start (mid-session edits invisible,
//  args unreliable) — only safe for the committed, no-args form, or after a session restart.
//
//  VERIFICATION CHECKLIST (run for EVERY change — the unit-green/integration-red cure): 1) AsyncFunction
//  compile · 2) node unit-test intake/guard · 3) SELFTEST via scriptPath · 4) LIVE scriptPath mission run ·
//  5) LIVE refusal run. No "verified" claim until 4 + 5 return.
//
//  TODO(v3.4) — measured backlog (the loom's own v-next, honestly deferred): E1 license/last-commit/stars
//  gate column (downrank copyleft/unmaintained reuse candidates); E2 'closest-single-artifact' lane; E3
//  local-ground-truth lane (grep the local repo/binary for facts the web can't settle); E4 ingest the
//  consuming project's locked decisions as constraints; E5 NEEDS-LIVE-SPIKE adversary verdict tier.
//
//  Carried from v2: RRF recurrence-ranking · per-source fetch_status + retry · verifiable-or-void.
//  Honest lineage: composes conceptually with research-fanout / horizon-hunt / cluster-chain; the
//  DIFFERENTIATOR is the decomposition-gate + citation-verify + synthesis-adversary spine, NOT raw
//  fan-out. Trust is reported as a ledger (verified vs interpreted), not faked WFE/lease wiring.
// ─────────────────────────────────────────────────────────────────────────────
export const meta = {
  name: 'stacked-search-loom',
  description: 'Clustered parallel WWW search loom (v3.3, hardened) — a decomposition gate declares non-overlapping clusters BEFORE fan-out; each cluster is a stacked scout→deep-fetch→citation-verify pipeline (per-source fetch-status + retry, verifiable-or-void); an optional recency lane; RRF recurrence-ranked synthesis with verified-vs-interpreted trust separation; a synthesis adversary that judges spine claims against the verified set; and a warranted broaden pass. Scales pulse|full to budget. Fail-closed (refuses without a mission); deterministic selftest mode.',
  whenToUse: 'Clustered, citation-verified WWW research where coverage breadth + trust separation matter (resource maps, landscape scans, due-diligence). Composes with research-fanout/horizon-hunt; differentiator is the gate + verify + adversary spine. Pass args:{topic, clusters?, mode?, clusterCount?, maxSourcesPerCluster?, sessionDate?}. If args do not propagate at the tool boundary, set the MISSION constant in CONFIG and run by scriptPath; with no topic the loom REFUSES rather than running a stale default (S1008567).',
  phases: [
    { title: 'Decompose', detail: 'plan/critique non-overlapping clusters + coverage map (gate)' },
    { title: 'Cluster Scout', detail: 'one architect-scout per cluster, WebSearch the angle' },
    { title: 'Deep Fetch', detail: 'WebFetch top sources per cluster, with fetch-status' },
    { title: 'Citation Verify', detail: 'retry weak renders; drop void URLs (judge outside loop)' },
    { title: 'Recency', detail: 'version-sensitive resources: latest-as-of sessionDate (budget-gated)' },
    { title: 'Synthesize', detail: 'RRF recurrence-ranked dedup; verified vs interpreted' },
    { title: 'Adversary', detail: 'judge spine claims SUPPORTED/UNSUPPORTED/SPECULATIVE vs verified set' },
    { title: 'Broaden', detail: 'warranted build-on ideas + anchor resources + loom v-next' },
  ],
}

// ── CONFIG ──
// Mission intake is belt-and-suspenders AND fail-closed: at this tool boundary args may arrive as an
// OBJECT, a JSON STRING, a bare string, or not at all (all observed). Parse robustly — a malformed JSON
// payload, an array/number, or a missing/trivial mission REFUSES rather than running garbage or a stale
// default (S1008567 B1/B2/B3).
function _parseArgs(a) {
  if (a == null) return {}
  if (typeof a === 'object') return Array.isArray(a) ? {} : a            // object passes; array rejected
  if (typeof a === 'string') {
    const s = a.trim()
    if (!s) return {}
    if (s[0] === '{' || s[0] === '[') {                                   // looks like JSON…
      try { const p = JSON.parse(s); return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {} }
      catch (_e) { return { __malformed: s } }                            // …but failed → REFUSE downstream (no garbage topic)
    }
    return { topic: s }                                                   // a bare non-JSON string is an intended topic
  }
  return {}                                                              // number/boolean/etc → empty → refuse
}
const A = _parseArgs(typeof args !== 'undefined' ? args : undefined)

// SELFTEST (L2, S1008567) — deterministic, NO web: assert the intake/guard truth-table, return pass/fail.
// Cheap regression gate: Workflow({scriptPath:<this>, args:{selftest:true}}) — or set SELFTEST_CONST=true.
const SELFTEST_CONST = false
const SELFTEST = A.selftest === true || A.mode === 'selftest' || SELFTEST_CONST

// SCRIPTPATH RUNS: invoke by scriptPath (the PROVEN path — `name` uses a session-cached registry + has
// unreliable args; see header CONTRACT). Set MISSION here and ARM it. A MISSION is honored ONLY when
// MISSION_ARMED===true, so a leftover MISSION string can never silently run a stale mission (B2). MISSION
// lives ONLY in a per-run snapshot — NEVER commit a non-empty MISSION to the canonical.
const MISSION = ''
const MISSION_ARMED = false
const MISSION_DATE = ''
const MISSION_CLUSTERS = null   // e.g. ['cluster intent A', 'cluster intent B', …]

const _argTopic = (A.topic != null && String(A.topic).trim()) || ''
const _missionTopic = (MISSION_ARMED && MISSION && MISSION.trim()) || ''
const TOPIC = _argTopic || _missionTopic || null
const MISSION_SOURCE = _argTopic ? 'args' : (_missionTopic ? 'CONFIG' : 'none')
const _trivial = (t) => !t || t.replace(/[\s\p{P}]+/gu, '').length < 2
const MODE = A.mode === 'pulse' ? 'pulse' : 'full'
const SESSION_DATE = (A.sessionDate && String(A.sessionDate).trim()) || (MISSION_DATE && MISSION_DATE.trim()) || 'UNKNOWN (recency checks must say so rather than guess)'
// E1: `A.clusterCount ||` was uncapped — a caller-supplied count fanned out without bound (each
// cluster costs a scout + fetch + verify agent). Clamp to a hard ceiling; the default is unchanged.
const MAX_CLUSTERS = 12
const TARGET_CLUSTERS = Math.max(1, Math.min(Number(A.clusterCount) || (MODE === 'pulse' ? 3 : 6), MAX_CLUSTERS))
const MAX_SOURCES = A.maxSourcesPerCluster || (MODE === 'pulse' ? 3 : 6)
const SEED_CLUSTERS = Array.isArray(A.clusters) ? A.clusters
  : (Array.isArray(MISSION_CLUSTERS) ? MISSION_CLUSTERS : null)   // optional clusters to CRITIQUE

// ── SELFTEST MODE — returns before any web work (deterministic intake/guard truth-table) ──
if (SELFTEST) {
  const resolve = (raw, mission, armed) => {
    const a = _parseArgs(raw)
    if (a.__malformed) return { refuse: true, reason: 'malformed' }
    const at = (a.topic != null && String(a.topic).trim()) || ''
    const mt = (armed && mission && mission.trim()) || ''
    const t = at || mt || null
    if (_trivial(t)) return { refuse: true, reason: 'no-mission' }
    return { refuse: false, topic: t, source: at ? 'args' : 'CONFIG' }
  }
  const T = [
    { in: { topic: 'X1' }, m: '', armed: false, topic: 'X1', refuse: false },
    { in: '{"topic":"Y1"}', m: '', armed: false, topic: 'Y1', refuse: false },
    { in: 'plain topic', m: '', armed: false, topic: 'plain topic', refuse: false },
    { in: '   spaced  ', m: '', armed: false, topic: 'spaced', refuse: false },
    { in: '{bad json', m: '', armed: false, topic: null, refuse: true },
    { in: '...!!', m: '', armed: false, topic: null, refuse: true },
    { in: ['a'], m: '', armed: false, topic: null, refuse: true },
    { in: 42, m: '', armed: false, topic: null, refuse: true },
    { in: undefined, m: '', armed: false, topic: null, refuse: true },
    { in: '   ', m: '', armed: false, topic: null, refuse: true },
    { in: undefined, m: 'MeaningfulMission', armed: false, topic: null, refuse: true },
    { in: undefined, m: 'MeaningfulMission', armed: true, topic: 'MeaningfulMission', refuse: false },
  ]
  const results = T.map((c) => {
    const r = resolve(c.in, c.m, c.armed)
    const ok = c.refuse ? r.refuse === true : (r.refuse === false && r.topic === c.topic)
    return { input: (JSON.stringify(c.in) || String(c.in)), expect: c.refuse ? 'REFUSE' : c.topic, got: (r.refuse ? `REFUSE(${r.reason})` : r.topic), ok }
  })
  return { selftest: true, loom_version: '3.3', pass: results.every((r) => r.ok), failed: results.filter((r) => !r.ok), results }
}

// MISSION GUARD (fail-closed) — refuse rather than run a garbage/stale/placeholder mission (S1008567).
if (A.__malformed) {
  return { error: 'MALFORMED ARGS — a JSON-looking string failed to parse; refusing rather than running it as a topic.', sample: String(A.__malformed).slice(0, 80), received_args_type: typeof args }
}
if (_trivial(TOPIC)) {
  return {
    error: 'NO MISSION — stacked-search-loom refuses to run without a real topic (it will not silently search a stale default).',
    how_to_fix: 'scriptPath + args:{topic:"…"} (object or JSON string), OR MISSION + MISSION_ARMED=true in CONFIG run by scriptPath. `name`-invocation uses a session-cached registry — restart the session to pick up edits.',
    received_args_type: typeof args, mission_source: MISSION_SOURCE,
  }
}

// Budget guard: when the turn has a token target and it's running low, shed the optional lanes
// (recency, adversary) and cap clusters — the loom degrades toward pulse rather than overrunning.
const budgetTight = budget && budget.total ? budget.remaining() < 250_000 : false
const DO_RECENCY = MODE === 'full' && !budgetTight
const DO_ADVERSARY = !budgetTight
const TRUST_SPINE_SHED = budgetTight   // F2 — surfaced in output so a thin run isn't mistaken for a full one
const N_LOW_CONF = 5   // lowest-confidence survivors auto-promoted to caveats

// ── Schemas ──
const DECOMP_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['clusters', 'coverage_map', 'overlap_warnings', 'partition_ok', 'mission_type'],
  properties: {
    clusters: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['key', 'angle', 'scope', 'non_overlap_rationale'],
        properties: {
          key: { type: 'string' },
          angle: { type: 'string' },
          scope: { type: 'string', description: 'what this cluster OWNS (and what it explicitly does NOT)' },
          non_overlap_rationale: { type: 'string' },
        },
      },
    },
    coverage_map: { type: 'array', items: { type: 'string' }, description: 'facets of the topic and which cluster covers each' },
    overlap_warnings: { type: 'array', items: { type: 'string' } },
    partition_ok: { type: 'boolean', description: 'do the clusters partition the topic with full coverage + minimal overlap?' },
    mission_type: { type: 'string', description: 'classify the mission: author-toolchain | landscape | due-diligence | code-target | other' },
  },
}

const SCOUT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['cluster', 'queries', 'findings'],
  properties: {
    cluster: { type: 'string' },
    queries: { type: 'array', items: { type: 'string' } },
    findings: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['claim', 'url', 'source', 'summary'],
        properties: { claim: { type: 'string' }, url: { type: 'string' }, source: { type: 'string' }, summary: { type: 'string' } },
      },
    },
  },
}

const FETCH_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['cluster', 'resources'],
  properties: {
    cluster: { type: 'string' },
    resources: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['name', 'url', 'kind', 'what_it_is', 'key_facts', 'fetch_status', 'version_sensitive'],
        properties: {
          name: { type: 'string' }, url: { type: 'string' },
          kind: { type: 'string', description: 'repo | docs | blog | hub | paper | tool | standard | release' },
          what_it_is: { type: 'string' },
          key_facts: { type: 'array', items: { type: 'string' } },
          fetch_status: { type: 'string', description: 'FULL | PARTIAL | FOOTER-ONLY | UNFETCHED' },
          version_sensitive: { type: 'boolean', description: 'true if a release/version/recency claim is load-bearing (→ recency lane)' },
        },
      },
    },
  },
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// V2 CONTRACT, INLINED BY NECESSITY — kept honest by test/workflow-conformance.test.mjs
//
// This file is a WORKFLOW SCRIPT: it runs in a sandbox with no module resolution, so it CANNOT
// `import` from lib/schemas.mjs even though that is the SSOT. The duplication is forced by the
// runtime, not chosen. What is chosen is whether the copy is allowed to drift — and it had:
//
//   v1 shipped `dropped: array<string>` — "name + why void/unreachable" as free prose.
//
// A void recorded as a sentence cannot be resolved, cannot be counted against a receipt's void_count,
// and cannot be ingested by a downstream loom: `ingestUpstreamVoids` would quarantine every entry. So
// the entry point a user actually invokes was emitting adverse evidence in a shape nothing downstream
// could read, while lib/ grew a structured register beside it. That is why the same conformance
// discipline that catches TEST_MAP drift is applied here: if the copies cannot be shared, the copies
// must be ASSERTED equal. `VOID_REASONS`/`STAGES` below must stay identical to schemas.mjs.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Mirrors schemas.mjs VOID_REASONS. Conformance-tested — and the test earned its keep immediately: my
 * first version of this line read `[... 'superseded', 'out_of_scope']`, inventing a reason the SSOT does
 * not have and omitting `low_trust`. I typed the enum from memory while writing a comment claiming it
 * mirrored the SSOT. That is the exact drift this whole section exists to prevent, committed by the
 * person adding the prevention.
 */
const VOID_REASONS = ['unreachable', 'contradicted', 'fabricated', 'low_trust', 'superseded']
/**
 * Mirrors schemas.mjs STAGES. Also caught wrong on the first pass: I wrote `decompose` first and dropped
 * `stack`, because THIS FILE HAS A 'Decompose' PHASE and the name felt inevitable. But the contract's
 * STAGES are the evidence-chain stages a void can be observed AT — fetch, verify, synthesize, adversary,
 * stack — not this workflow's display phases. Conflating a pipeline's phase names with the contract's
 * stage enum is how a plausible value gets into a shared vocabulary. A void found while decomposing is
 * recorded at the stage where the evidence was actually touched.
 */
const STAGES = ['fetch', 'verify', 'synthesize', 'adversary', 'stack']
/** Mirrors schemas.mjs PATTERNS.FACT_ID. Conformance-tested. */
const FACT_ID_PATTERN = '^[0-9a-f]{16}$'

/** Mirrors schemas.mjs VOID_ENTRY_SCHEMA — a void that identifies nothing is unauditable (Zen F2). */
const VOID_ENTRY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['reason', 'stage', 'observed_at'],
  anyOf: [{ required: ['fact_id'] }, { required: ['source_url'] }],
  properties: {
    fact_id: { type: 'string', pattern: FACT_ID_PATTERN },
    source_url: { type: 'string' },
    claim: { type: 'string', description: 'REQUIRED when reason=fabricated — what the void invalidated' },
    reason: { type: 'string', enum: VOID_REASONS },
    stage: { type: 'string', enum: STAGES },
    observed_at: { type: 'string', description: 'VOLATILE — excluded from the hashed core, but REQUIRED so a void is always dated' },
  },
}

const VERIFY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['cluster', 'verified', 'void_register'],
  properties: {
    cluster: { type: 'string' },
    verified: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        // ─────────────────────────────────────────────────────────────────────────────────────────
        // DECLARED DIVERGENCE FROM lib/schemas.mjs — and a correction of my own previous commit.
        //
        // Last commit I required `fact_ids` (16-hex, resolvable) and `content_sha256` here, copying the
        // library contract wholesale. BOTH ARE UNSATISFIABLE IN THIS RUNTIME:
        //   · there is no ledger in a workflow — nothing mints or resolves a fact id (0 occurrences of
        //     mintFactId/createLedger/facts.jsonl in this file);
        //   · the sandbox has no crypto, so neither this script nor an agent can compute a sha256.
        // An LLM asked for a field it cannot compute produces a PLAUSIBLE VALUE. So the effect of that
        // requirement was to mandate fabricated evidence pointers — hex that addresses nothing, and a
        // hash of nothing — in the name of a contract about not fabricating evidence. Requiring what
        // cannot be computed does not raise the bar; it converts a missing field into a fake one, which
        // is strictly worse because it looks like provenance.
        //
        // AC-1.a asks that the verified resource still carry its EVIDENCE across the verify boundary.
        // What this runtime can honestly carry is the evidence ITSELF: `key_facts` (the extracted claims)
        // and `excerpt` (a verbatim span a reader can check against the live URL). That is weaker than a
        // content address and stronger than an invented one, and the difference is stated rather than
        // papered over.
        //
        // AC-1's ORDERING CONSTRAINT is what this closes: `key_facts` was REQUIRED at fetch (line ~246)
        // and BANNED here by additionalProperties:false, so the citation critic had to DROP the evidence
        // text it was just given. That is the second of v1's two strips, and it was still live — fixing
        // `dropped` last commit did nothing about it. cmd3 warned in the contract that widening the
        // synthesis projection while this ban stood would be a FALSE GREEN; the same applies to
        // migrating the void register while it stood.
        // ─────────────────────────────────────────────────────────────────────────────────────────
        required: ['name', 'url', 'kind', 'what_it_is', 'reachable', 'confidence', 'fetch_status', 'version_sensitive', 'key_facts', 'excerpt'],
        properties: {
          name: { type: 'string' }, url: { type: 'string' }, kind: { type: 'string' },
          what_it_is: { type: 'string' }, reachable: { type: 'boolean' }, confidence: { type: 'number' },
          fetch_status: { type: 'string' }, version_sensitive: { type: 'boolean' },
          // AC-1.a — THE EVIDENCE CROSSES THE BOUNDARY. Carried through from fetch, not re-derived.
          key_facts: {
            type: 'array', minItems: 1,
            items: { type: 'string' },
            description: 'the extracted claims, carried through from fetch — never dropped at verify',
          },
          // A VERBATIM span. The reader-checkable substitute for a content address in a runtime that
          // cannot compute one: it can be found in the live page or it cannot.
          excerpt: {
            type: 'string',
            description: 'verbatim span from the source supporting key_facts — never paraphrased',
          },
        },
      },
    },
    void_register: { type: 'array', items: VOID_ENTRY_SCHEMA },
  },
}

const RECENCY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['checks'],
  properties: {
    checks: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['name', 'url', 'latest_known', 'as_of', 'stale_risk'],
        properties: {
          name: { type: 'string' }, url: { type: 'string' },
          latest_known: { type: 'string', description: 'latest version/release found, or UNCONFIRMED' },
          as_of: { type: 'string', description: 'date the latest-claim is anchored to, or UNKNOWN' },
          stale_risk: { type: 'string', description: 'LOW | MEDIUM | HIGH | UNKNOWN' },
        },
      },
    },
  },
}

const SYNTH_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['resource_table', 'spine_claims', 'gaps'],
  properties: {
    resource_table: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        // finding.35, the founding MEDIUM-4: this projected to five fields and DROPPED key_facts and
        // excerpt, so the evidence that survived the verify boundary died here. The whole loom must not
        // drop evidence — a resource table that names sources without carrying what they SAID is a
        // bibliography, not a chain.
        required: ['name', 'url', 'kind', 'role', 'clusters', 'key_facts', 'excerpt'],
        properties: {
          name: { type: 'string' }, url: { type: 'string' }, kind: { type: 'string' },
          role: { type: 'string' }, clusters: { type: 'array', items: { type: 'string' } },
          key_facts: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'carried through from verify — never re-derived' },
          excerpt: { type: 'string', description: 'verbatim span from the source, carried through' },
        },
      },
    },
    // SPINE CLAIMS NOW CITE. They were `array<string>`: bare assertions with nothing to check them
    // against, which is the v1 defect this project exists to close — a claim that looks sourced because
    // it sits beside a resource table is worse than one that visibly is not.
    // `supported_by` is a URL list rather than a fact_id list because a workflow has NO LEDGER and no
    // crypto (see the DECLARED DIVERGENCE above); a URL from the verified set is what this runtime can
    // resolve. minItems 1 proves the claim CITES something. It does NOT prove support — that is exactly
    // what the adversary is for, and conflating the two is the AC-7 error.
    spine_claims: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['claim', 'supported_by', 'excerpts'],
        properties: {
          claim: { type: 'string', description: 'the load-bearing cross-cluster interpretation (INTERPRETED, not verified)' },
          supported_by: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'URLs from the VERIFIED set this claim rests on — existence, not support' },
          excerpts: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'verbatim spans the claim rests on, copied from the verified set' },
        },
      },
    },
    gaps: { type: 'array', items: { type: 'string' } },
  },
}

const ADVERSARY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['claim', 'verdict', 'why'],
        properties: {
          claim: { type: 'string' },
          verdict: { type: 'string', description: 'SUPPORTED | UNSUPPORTED | SPECULATIVE — judged ONLY against the verified resource set' },
          why: { type: 'string' },
        },
      },
    },
  },
}

const BROADEN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['anchor_resources', 'built_on_ideas', 'loom_vnext', 'recommendations'],
  properties: {
    anchor_resources: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['name', 'url', 'why_anchor'],
        properties: { name: { type: 'string' }, url: { type: 'string' }, why_anchor: { type: 'string' } },
      },
    },
    built_on_ideas: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['idea', 'warrant'],
        properties: {
          idea: { type: 'string' },
          warrant: { type: 'string', description: 'verified-by-reading | inferred-from-pattern | conjecture' },
        },
      },
    },
    loom_vnext: { type: 'array', items: { type: 'string' }, description: 'further improvements to THIS loom' },
    recommendations: { type: 'array', items: { type: 'string' } },
  },
}

// ── The loom ──
log(`MISSION (${MISSION_SOURCE}): ${TOPIC.length > 160 ? TOPIC.slice(0, 160) + '…' : TOPIC}`)
log(`stacked-search-loom v3.3 [${MODE}] — target ${TARGET_CLUSTERS} clusters, ≤${MAX_SOURCES} sources/cluster, recency=${DO_RECENCY}, adversary=${DO_ADVERSARY}${budgetTight ? ' (budget-tight → trust spine shed)' : ''}`)

// PHASE 0 — DECOMPOSITION GATE (cheap, runs before fan-out).
// v3.1 (S1008398): operator-supplied clusters are a HARD CONSTRAINT, not raw material to reframe.
// The S1008398 X-run exposed the flaw — the gate, told only to "partition with minimal overlap",
// silently rewrote 3 explicit X-focused clusters into a cleaner identity/SOTA partition and dropped
// the operator's X-candidate intent. The fix: the gate may REFINE non-overlap WITHIN the supplied
// clusters (tighten scope, split/merge a genuine overlap) but may NOT discard or reframe their
// stated intent away. Topic-coverage cleanliness is subordinate to honoring what was asked for.
const seedBlock = SEED_CLUSTERS
  ? `HARD CONSTRAINT — the operator SUPPLIED these clusters and their intent MUST be preserved:\n${JSON.stringify(SEED_CLUSTERS, null, 2)}\n\n` +
    `You MAY refine each cluster's scope/wording to reduce genuine overlap, and split or merge a cluster ONLY if it has a true internal overlap — but you may NOT drop a cluster's stated intent, swap its subject, or reframe the set into a different topic partition. Every supplied cluster's intent must map to exactly one returned cluster. If a constraint makes a clean partition impossible, KEEP the intent and record the residual overlap in overlap_warnings rather than reframing it away.`
  : `Propose ${TARGET_CLUSTERS} clusters.`
const decomp = await agent(
  `You are the decomposition planner (the gate before an expensive parallel web search). Topic:\n"${TOPIC}"\n\n${seedBlock}\n\n` +
  `Return ${SEED_CLUSTERS ? SEED_CLUSTERS.length : TARGET_CLUSTERS} thematic clusters with full coverage and MINIMAL overlap${SEED_CLUSTERS ? ' WHILE preserving every supplied cluster\'s intent (the hard constraint above)' : ''}. ` +
  `For each: key, angle (the search objective), scope (what it owns AND what it explicitly does not), non_overlap_rationale. ` +
  `Then a coverage_map (topic facet → owning cluster), overlap_warnings, partition_ok (true only if coverage is full and overlap minimal), and mission_type (author-toolchain | landscape | due-diligence | code-target | other). ` +
  `This is a CHECKABLE artifact — be honest if the partition is weak or if the operator constraint forces residual overlap.`,
  { phase: 'Decompose', label: 'decompose', schema: DECOMP_SCHEMA },
)
// When seeds are supplied, the returned set must be at least as large as the seeds (intent-preservation
// guard); fall back to the raw seeds if the gate under-delivered rather than honor a reframed subset.
const _decompN = SEED_CLUSTERS ? SEED_CLUSTERS.length : TARGET_CLUSTERS
const _gateClusters = decomp && decomp.clusters ? decomp.clusters : []
const CLUSTERS = (SEED_CLUSTERS && _gateClusters.length < SEED_CLUSTERS.length)
  ? SEED_CLUSTERS                                   // gate dropped intent → use seeds verbatim
  : (_gateClusters.length ? _gateClusters.slice(0, _decompN) : (SEED_CLUSTERS || []))
const MISSION_TYPE = (decomp && decomp.mission_type) || 'other'
log(`Gate: partition_ok=${decomp ? decomp.partition_ok : 'n/a'} · ${CLUSTERS.length} clusters [${CLUSTERS.map((c) => c.key).join(', ')}]${decomp && decomp.overlap_warnings && decomp.overlap_warnings.length ? ` · ${decomp.overlap_warnings.length} overlap warning(s)` : ''}`)
if (!CLUSTERS.length) return { error: 'decomposition gate produced no clusters', decomp }

// MESO: each cluster is a STACKED pipeline (scout → deep-fetch → verify), no barrier between tiers.
const clusterResults = await pipeline(
  CLUSTERS,
  (c) => agent(
    `Web research scout. Cluster: "${c.key}". Scope: ${c.scope}\nObjective: ${c.angle}\n\n` +
    `Run several distinct WebSearch queries, then return the strongest findings. Each finding MUST carry a real, reachable URL ` +
    `(verifiable-or-void — no real URL, drop the claim). Prefer primary sources (official repos, docs, canonical/maintainer pages). ` +
    `Stay INSIDE your scope — do not stray into a sibling cluster's territory. Raw data only.`,
    { agentType: 'architect-scout', phase: 'Cluster Scout', label: `scout:${c.key}`, schema: SCOUT_SCHEMA },
  ),
  (scout, c) => {
    if (!scout || !scout.findings || scout.findings.length === 0) return null
    const urls = scout.findings.slice(0, MAX_SOURCES).map((f) => `${f.source}: ${f.url}`).join('\n')
    return agent(
      `Web research fetcher. Cluster: "${c.key}". WebFetch these candidate sources and extract what each resource IS:\n${urls}\n\n` +
      `For each reachable resource: name, url, kind, one-line what_it_is, 2-4 key_facts, fetch_status (FULL|PARTIAL|FOOTER-ONLY|UNFETCHED — be honest about render quality), ` +
      `and version_sensitive (true if a release/version/recency claim is load-bearing). Skip 404s / off-topic. Raw data only.`,
      { agentType: 'architect-scout', phase: 'Deep Fetch', label: `fetch:${c.key}`, schema: FETCH_SCHEMA },
    )
  },
  (fetch, c) => {
    if (!fetch || !fetch.resources || fetch.resources.length === 0) return null
    // E2: this projected to name/url/fetch_status, so the agent was TOLD to "carry through its
    // key_facts from the fetch step — do not re-derive" (below) while never being HANDED them. The
    // only way to satisfy that instruction was to re-derive or invent. Same evidence-drop class as
    // finding.35, one boundary earlier: hand over what the next stage is required to preserve.
    const list = fetch.resources.map((r) => {
      const facts = Array.isArray(r.key_facts) && r.key_facts.length
        ? `\n    key_facts: ${JSON.stringify(r.key_facts)}` : ''
      const what = r.what_it_is ? `\n    what_it_is: ${r.what_it_is}` : ''
      return `${r.name} — ${r.url}  [fetch:${r.fetch_status || '?'}]${what}${facts}`
    }).join('\n')
    const weak = fetch.resources.filter((r) => r.fetch_status === 'FOOTER-ONLY' || r.fetch_status === 'UNFETCHED')
    const retry = weak.length
      ? `\nRETRY QUEUE — these rendered FOOTER-ONLY/UNFETCHED; WebFetch them AGAIN (try a deeper path, a raw/README URL, or an alternate page) before deciding:\n${weak.map((r) => `${r.name} — ${r.url}`).join('\n')}\n`
      : ''
    return agent(
      `Citation critic (judge outside the loop). Cluster: "${c.key}". Default to disbelief.\n` +
      `For each resource, WebFetch its URL and confirm it resolves to a real, on-topic page. Mark reachable + 0..1 confidence. ` +
      // THE PROMPT HAD TO MOVE WITH THE SCHEMA. It still said "VOID → 'dropped' with the reason" after
      // VERIFY_SCHEMA required `void_register`, so the agent would have emitted the v1 field, failed
      // validation, and the whole verify stage would have returned null — a schema migration that
      // silently breaks the runtime. Nothing catches that here because a workflow is not executed by
      // any test, which is exactly why the conformance suite asserts the prompt and the schema agree.
      `A URL that cannot be confirmed is VOID → add a 'void_register' ENTRY, not a sentence. Each entry is an ` +
      `OBJECT: {source_url, reason, stage:"verify", observed_at:"<ISO8601>"} where reason is one of ` +
      `${VOID_REASONS.join(' | ')}. A void recorded as prose cannot be resolved, counted, or ingested by a ` +
      `downstream loom — it would be quarantined. Include 'claim' when reason=fabricated.\n` +
      `Down-weight confidence for anything still FOOTER-ONLY after retry. ` +
      `Preserve fetch_status + version_sensitive on each verified item, and CARRY THROUGH its key_facts ` +
      `from the fetch step — do not drop, summarise or re-derive them; the evidence must survive this ` +
      `boundary. Add one 'excerpt': a VERBATIM span from the page supporting those key_facts, copied ` +
      `exactly and never paraphrased, so a reader can find it in the live source. ` +
      `Do NOT invent ids or hashes: this runtime cannot compute a content address, and a plausible one ` +
      `is worse than none because it looks like provenance.\n${retry}\n${list}\n\n` +
      `Return verified resources in 'verified', and every rejection as a structured entry in 'void_register'.`,
      { agentType: 'architect-scout', phase: 'Citation Verify', label: `verify:${c.key}`, schema: VERIFY_SCHEMA },
    )
  },
)

const liveClusters = clusterResults.filter(Boolean)
const allVerified = liveClusters.flatMap((v) => (v.verified || []).map((r) => ({ ...r, cluster: v.cluster })))
if (!allVerified.length) return { error: 'no resources survived verification', decomp, liveClusters: liveClusters.length }

// RECENCY LANE (budget-gated): one agent re-checks version-sensitive survivors for staleness.
let recency = null
const versioned = allVerified.filter((r) => r.version_sensitive)
if (DO_RECENCY && versioned.length) {
  const vlist = versioned.map((r) => `${r.name} — ${r.url}`).join('\n')
  recency = await agent(
    `Recency verifier. Session date: ${SESSION_DATE}. For each version-sensitive resource below, WebFetch to find its LATEST release/version and the date that's anchored to. ` +
    `If you cannot confirm the latest as of the session date, say UNCONFIRMED — do NOT guess. Flag stale_risk LOW/MEDIUM/HIGH/UNKNOWN ` +
    `(HIGH = the page likely shows a cached/old version relative to the session date).\n\n${vlist}`,
    { agentType: 'architect-scout', phase: 'Recency', label: 'recency', schema: RECENCY_SCHEMA },
  )
}

// RRF recurrence ranking: cross-cluster appearance = the rank signal (computed, not eyeballed).
const RRF_K = 5
const byUrl = new Map()
liveClusters.forEach((v, ci) => {
  (v.verified || []).forEach((r) => {
    const key = (r.url || r.name || '').replace(/\/+$/, '').toLowerCase()
    // EVIDENCE IS ACCUMULATED HERE, NOT DISCARDED (finding.35 root).
    // This aggregation used to keep only name/url/kind/clusters/confidence, so `key_facts` and `excerpt`
    // — which the verify boundary now carries — were dropped BEFORE synthesis existed. Fixing the
    // adversary alone would have achieved nothing: the evidence was already gone by the time it ran.
    // key_facts UNION across clusters (the same source can support different claims in different
    // clusters); excerpt keeps the FIRST verbatim span seen, because a span is a quotation from one
    // place and concatenating spans from several would fabricate a passage that exists nowhere.
    const e = byUrl.get(key) || { name: r.name, url: r.url, kinds: new Set(), clusters: new Set(), confs: [], rrf: 0, key_facts: new Set(), excerpt: null }
    e.clusters.add(v.cluster); e.kinds.add(r.kind); e.confs.push(r.confidence || 0); e.rrf += 1 / (RRF_K + ci)
    for (const kf of (r.key_facts || [])) e.key_facts.add(kf)
    if (e.excerpt === null && typeof r.excerpt === 'string' && r.excerpt !== '') e.excerpt = r.excerpt
    byUrl.set(key, e)
  })
})
const ranked = [...byUrl.values()].map((e) => ({
  name: e.name, url: e.url, kind: [...e.kinds][0], clusters: [...e.clusters], cluster_count: e.clusters.size,
  key_facts: [...e.key_facts], excerpt: e.excerpt,
  mean_confidence: Number((e.confs.reduce((a, b) => a + b, 0) / e.confs.length).toFixed(3)),
  rrf_score: Number((e.rrf + e.confs.reduce((a, b) => a + b, 0) / e.confs.length).toFixed(4)),
})).sort((a, b) => b.cluster_count - a.cluster_count || b.rrf_score - a.rrf_score)

// CONFIDENCE end-to-end: auto-promote the N lowest-confidence survivors into caveats.
const lowConf = [...ranked].sort((a, b) => a.mean_confidence - b.mean_confidence).slice(0, N_LOW_CONF)
  .map((r) => `${r.name} (conf ${r.mean_confidence}, ${r.cluster_count}×)`)
log(`Verified ${allVerified.length} → ${ranked.length} unique, RRF-ranked (top: ${ranked.slice(0, 3).map((r) => `${r.name}×${r.cluster_count}`).join(', ')})`)

// SYNTHESIS (barrier) — RRF-ranked dedup; resource_table is VERIFIED, spine_claims are INTERPRETED.
const synthesis = await agent(
  `Synthesis weaver. MISSION: "${TOPIC}".\nRRF-ranked verified resources from ${liveClusters.length} clusters (cluster_count = independent clusters that surfaced it; high counts ARE the spine):\n` +
  `${JSON.stringify(ranked, null, 2)}\n\nUnderlying verified detail:\n${JSON.stringify(allVerified.map((r) => ({ name: r.name, url: r.url, what: r.what_it_is, conf: r.confidence, cluster: r.cluster })), null, 2)}\n\n` +
  `Produce resource_table (name, url, kind, role, clusters) ORDERED by the RRF ranking — each 'role' stating how the resource serves the MISSION. ` +
  // THE PROMPT MOVES WITH THE SCHEMA. When I migrated the verify boundary and left its prompt asking for
  // the old field, the agent would have emitted it, failed validation, and the stage would have returned
  // null — a schema change that silently breaks the runtime. Nothing here executes a workflow in tests,
  // so the conformance suite asserts prompt/schema agreement instead.
  `For EACH resource_table row, CARRY THROUGH its key_facts and its verbatim excerpt from the verified ` +
  `set below — do not summarise, re-derive or drop them. A resource table that names sources without ` +
  `what they SAID is a bibliography, not an evidence chain.\n` +
  `Then spine_claims — the load-bearing CROSS-CLUSTER interpretation claims (lead with highest cluster_count). ` +
  `Each is an OBJECT: {claim, supported_by:[urls from the VERIFIED set], excerpts:[verbatim spans you copied ` +
  `from those sources]}. At least one of each. These are INTERPRETATION, not verified fact; a separate ` +
  `adversary judges them, so state them as falsifiable claims and cite what they rest on. Citing proves ` +
  `the evidence EXISTS — it does not assert the evidence SUPPORTS you; that is the adversary's call. ` +
  `Then gaps (include unfetched/footer-only sources and the lowest-confidence items: ${JSON.stringify(lowConf)}).`,
  { phase: 'Synthesize', label: 'synthesize', schema: SYNTH_SCHEMA },
)

// SYNTHESIS ADVERSARY (budget-gated) — judge spine claims ONLY against the verified set. No web; reasons over provided context.
let adversary = null
if (DO_ADVERSARY && synthesis && synthesis.spine_claims && synthesis.spine_claims.length) {
  adversary = await agent(
    `You are a synthesis adversary (judge outside the loop). Default to skepticism. Below are interpretation 'spine claims' and the VERIFIED resource set they must rest on.\n` +
    // AC-1.c AT THE ENTRY POINT: the adversary was handed `{name, url, clusters}` — NAMES AND URLS ONLY.
    // It was asked to judge whether the verified set backs each claim while being shown nothing the set
    // actually said. That is evidence starvation, the founding defect verbatim, and any verdict it
    // returned was about plausibility rather than support. It now receives key_facts and the verbatim
    // excerpt, which is what "judge ONLY against the verified set" requires in order to mean anything.
    `Spine claims (each cites supported_by URLs + excerpts):\n${JSON.stringify(synthesis.spine_claims, null, 2)}\n\nVerified resources — the ONLY evidence you may use, WITH what each source actually said:\n${JSON.stringify(ranked.map((r) => ({ name: r.name, url: r.url, clusters: r.clusters, key_facts: r.key_facts, excerpt: r.excerpt })), null, 2)}\n\n` +
    `For each claim, return verdict SUPPORTED (the excerpts and key_facts directly back it), UNSUPPORTED ` +
    `(the verified set contradicts it or is silent where it should not be), or SPECULATIVE (plausible but ` +
    `the verified set does not speak to it), plus a one-line why quoting the span you relied on. Judge ONLY ` +
    `against the verified set — not your own knowledge. A claim whose cited excerpts do not bear it out is ` +
    `UNSUPPORTED even if it is true in the world: you are judging the CHAIN, not the fact.`,
    { phase: 'Adversary', label: 'adversary', schema: ADVERSARY_SCHEMA },
  )
}

// MISSION-COHERENCE BACKSTOP (L4, budget-gated) — flag a wrong-mission run (resources don't serve the stated mission).
let coherence = null
if (DO_ADVERSARY) {
  coherence = await agent(
    `Mission-coherence judge (outside the loop). MISSION: "${TOPIC}".\nCluster keys: ${CLUSTERS.map((c) => c.key).join(', ')}\n` +
    `Top resources: ${JSON.stringify(ranked.slice(0, 6).map((r) => r.name))}\n\n` +
    `Do these clusters + resources actually serve the STATED mission? Return aligned (yes|partial|no) + a one-line why. ` +
    `Answer 'no' if they look like a DIFFERENT topic than the mission — a wrong-mission run that must be surfaced loudly.`,
    { phase: 'Adversary', label: 'coherence', schema: { type: 'object', additionalProperties: false, required: ['aligned', 'why'], properties: { aligned: { type: 'string', description: 'yes | partial | no' }, why: { type: 'string' } } } },
  )
}

// BROADEN (barrier) — warranted build-on ideas + anchor resources + loom v-next.
const broaden = await agent(
  `Broaden the research. MISSION: "${TOPIC}" (mission_type: ${MISSION_TYPE}).\n\nResource table:\n${JSON.stringify(synthesis && synthesis.resource_table, null, 2)}\n\n` +
  `Spine claims + adversary verdicts:\n${JSON.stringify({ spine: synthesis && synthesis.spine_claims, verdicts: adversary && adversary.verdicts }, null, 2)}\n\n` +
  `Do four things:\n` +
  `1) anchor_resources — the canonical/fixture resources in THIS space that practitioners consistently return to (author/toolchain mission: the author's own fixtures; landscape/prior-art mission: the de-facto-standard tools, repos, or docs), each with why it is an anchor.\n` +
  `2) built_on_ideas — concrete extensions of the findings. Each MUST carry a warrant: verified-by-reading (backed by a SUPPORTED claim / verified resource), inferred-from-pattern, or conjecture. Do NOT dress conjecture as fact.\n` +
  `3) loom_vnext — further improvements to THIS clustered-parallel-search loom.\n` +
  `4) recommendations — what to adopt, honestly ranked.`,
  { phase: 'Broaden', label: 'broaden', schema: BROADEN_SCHEMA },
)

// TRUST LEDGER — the honest separation (verified vs interpreted), reported, not faked.
const supported = adversary ? adversary.verdicts.filter((v) => v.verdict === 'SUPPORTED').length : null

// THE VOID REGISTER IS NOW CARRIED. NOTHING CONSUMED v1's `dropped`.
// Every cluster's citation critic was asked for its rejections, the agent produced them, the schema
// accepted them — and no line of this file ever read the field. The adverse-evidence channel was
// collected and dropped on the floor, so a reader of the result could not tell a clean run from one
// where half the sources were unreachable. That is worse than not asking: it looks like AC-3 coverage.
// A void register is only evidence if something downstream can READ it, so it is aggregated here,
// cluster-tagged, and counted beside the verified set it is the counterweight to.
const voidRegister = liveClusters.flatMap((v) => (v.void_register || []).map((e) => ({ ...e, cluster: v.cluster })))
return {
  loom_version: '3.4',
  // BUMPED. v1 emitted `dropped: array<string>`; consumers keying on schema_version 1 would otherwise
  // be handed a differently-shaped adverse channel under the old number.
  schema_version: 2,
  mission: TOPIC,
  mission_source: MISSION_SOURCE,
  mission_type: MISSION_TYPE,
  mission_aligned: coherence ? coherence.aligned : null,
  session_date: SESSION_DATE,
  mode: MODE,
  trust_spine_shed: TRUST_SPINE_SHED,
  gate: { partition_ok: decomp && decomp.partition_ok, clusters: CLUSTERS.map((c) => c.key), overlap_warnings: decomp && decomp.overlap_warnings, coverage_map: decomp && decomp.coverage_map },
  clusters_live: liveClusters.length,
  trust_ledger: {
    verified_resources: ranked.length,                 // HIGH trust: every URL independently re-fetched
    spine_claims: synthesis ? (synthesis.spine_claims || []).length : 0,
    spine_supported: supported,                          // of the interpretation, how much the verified set actually backs
    lowest_confidence: lowConf,
    recency_high_risk: recency ? recency.checks.filter((c) => c.stale_risk === 'HIGH').map((c) => c.name) : [],
    // Reported BESIDE the verified count, deliberately. A trust ledger showing only what survived is a
    // survivorship report, not a ledger — the reader needs the denominator to judge the numerator.
    voided: voidRegister.length,
  },
  ranked,
  synthesis,
  adversary,
  coherence,
  recency,
  broaden,
  verified: allVerified,
  void_register: voidRegister,
}
