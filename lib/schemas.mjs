/**
 * SSL2 evidence-chain schemas — the single source of truth for the loom's stage contracts.
 *
 * WHY THIS MODULE EXISTS
 * ---------------------
 * In v1 every schema was a top-level `const` inside `stacked-search-loom.js`, a Workflow script
 * with `export const meta` and top-level `await`. Plain `node` cannot import that file, so the
 * schemas were structurally untestable — which is exactly how the MEDIUM-4 evidence drop survived
 * review. Extracting the contract here is a precondition for CMD3's AC-0 (prove RED on v1), not a
 * cosmetic refactor: the untestability was upstream of the bug.
 *
 * DESIGN INVARIANTS (binding — see docs/DESIGN_V2.md)
 * -------------------------------------------------
 * 1. `additionalProperties: false` is preserved EVERYWHERE. v1's defect was not that it was strict;
 *    it was that the strict contract omitted the evidence fields. The fix widens the CONTRACT and
 *    never relaxes the strictness.
 * 2. Evidence must survive verify -> synthesis -> adversary. Each stage may NARROW the fact set it
 *    references; no stage may drop the reference channel itself.
 * 3. A schema can require a non-empty `fact_ids` array but CANNOT require those ids to exist. Id
 *    resolution against the runner-owned ledger is a code-side gate (see `resolveFactIds`).
 */

/** Enum of reasons evidence lands in the void register. Machine-checkable by contract (AC-3). */
export const VOID_REASONS = Object.freeze([
  'unreachable',
  'contradicted',
  'fabricated',
  'low_trust',
  'superseded',
])

/** Closed enum of run outcomes. `ok` is reachable only when every gate passed (AC-4). */
export const OUTCOMES = Object.freeze(['ok', 'partial', 'refused', 'degraded'])

/**
 * A first-class evidence fact. Content-addressed so that an offline rerun of the same fixture
 * yields the same `fact_id` — this is what makes AC-5 (hash-stable reruns) testable.
 *
 * NOTE: `fetched_at` is deliberately NOT part of the id or the hashed core (AC-5 carve-out).
 */
export const FACT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['fact_id', 'text', 'source_url', 'excerpt', 'content_sha256', 'trust_tier'],
  properties: {
    fact_id: { type: 'string', description: 'sha256(source_url + "\\n" + normalised excerpt)[:16]' },
    text: { type: 'string', description: 'the claim this excerpt supports, as stated by the source' },
    source_url: { type: 'string' },
    excerpt: { type: 'string', description: 'verbatim span from the source — never paraphrased' },
    content_sha256: { type: 'string', description: 'sha256 of the full fetched body' },
    fetched_at: { type: 'string', description: 'VOLATILE — excluded from the hashed core (AC-5)' },
    trust_tier: { type: 'string', description: 'primary | secondary | inherited | unverified' },
  },
}

/**
 * A structured void-register entry. Replaces v1's `dropped: array<string>` (js:277), which was
 * retained evidence that could not be machine-checked or joined to a fact (AC-3).
 */
export const VOID_ENTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reason', 'stage'],
  properties: {
    fact_id: { type: 'string' },
    source_url: { type: 'string' },
    claim: { type: 'string', description: 'the claim this void entry invalidated, when applicable' },
    reason: { type: 'string', enum: [...VOID_REASONS] },
    stage: { type: 'string', description: 'fetch | verify | synthesize | adversary | stack' },
    observed_at: { type: 'string', description: 'VOLATILE — excluded from the hashed core' },
  },
}

/** FETCH — resources now carry structured `facts`, replacing v1's `key_facts: string[]` (js:251). */
export const FETCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['cluster', 'resources'],
  properties: {
    cluster: { type: 'string' },
    resources: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'url', 'kind', 'what_it_is', 'facts', 'fetch_status', 'version_sensitive'],
        properties: {
          name: { type: 'string' },
          url: { type: 'string' },
          kind: { type: 'string', description: 'repo | docs | blog | hub | paper | tool | standard | release' },
          what_it_is: { type: 'string' },
          facts: { type: 'array', items: FACT_SCHEMA },
          fetch_status: { type: 'string', description: 'FULL | PARTIAL | FOOTER-ONLY | UNFETCHED' },
          version_sensitive: { type: 'boolean' },
        },
      },
    },
  },
}

/**
 * VERIFY — THE AC-1.a FIX, and the first increment per CMD3's binding ordering constraint.
 *
 * v1 (js:269-274) required 8 scalar fields and, with `additionalProperties:false`, structurally
 * FORBADE `key_facts` from surviving. Widening the synthesis projection while this stage still
 * banned evidence would have been a false green — hence this schema changes first.
 *
 * `fact_ids` is `minItems: 1`: a resource that survived verification with zero supporting evidence
 * is not verified, it is asserted.
 */
export const VERIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['cluster', 'verified', 'void_register'],
  properties: {
    cluster: { type: 'string' },
    verified: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'name', 'url', 'kind', 'what_it_is', 'reachable', 'confidence',
          'fetch_status', 'version_sensitive', 'fact_ids', 'content_sha256',
        ],
        properties: {
          name: { type: 'string' },
          url: { type: 'string' },
          kind: { type: 'string' },
          what_it_is: { type: 'string' },
          reachable: { type: 'boolean' },
          confidence: { type: 'number' },
          fetch_status: { type: 'string' },
          version_sensitive: { type: 'boolean' },
          fact_ids: { type: 'array', minItems: 1, items: { type: 'string' } },
          content_sha256: { type: 'string' },
        },
      },
    },
    void_register: { type: 'array', items: VOID_ENTRY_SCHEMA },
  },
}

/**
 * SYNTHESIS — `spine_claims` become objects carrying `fact_ids` (AC-1.b).
 *
 * v1 (js:316) made these bare strings, so a claim had no structural link to evidence and
 * "unsupported" was unprovable in either direction.
 */
export const SYNTH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['resource_table', 'spine_claims', 'gaps'],
  properties: {
    resource_table: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'url', 'kind', 'role', 'clusters', 'fact_ids'],
        properties: {
          name: { type: 'string' },
          url: { type: 'string' },
          kind: { type: 'string' },
          role: { type: 'string' },
          clusters: { type: 'array', items: { type: 'string' } },
          fact_ids: { type: 'array', minItems: 1, items: { type: 'string' } },
        },
      },
    },
    spine_claims: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['claim', 'fact_ids', 'reasoning'],
        properties: {
          claim: { type: 'string' },
          fact_ids: { type: 'array', minItems: 1, items: { type: 'string' } },
          reasoning: { type: 'string' },
        },
      },
    },
    gaps: { type: 'array', items: { type: 'string' } },
  },
}

/**
 * ADVERSARY — verdicts must cite the facts they were judged against (AC-1.c).
 *
 * In v1 the adversary received only `{name, url, clusters}` (js:494) while being instructed to
 * judge "ONLY against the verified set" (js:495) — structurally unable to do its assigned job.
 * Requiring `facts_considered` makes evidence starvation a schema violation rather than an
 * invisible quality loss.
 */
export const ADVERSARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['claim', 'verdict', 'why', 'facts_considered'],
        properties: {
          claim: { type: 'string' },
          verdict: { type: 'string', description: 'SUPPORTED | UNSUPPORTED | SPECULATIVE' },
          why: { type: 'string' },
          facts_considered: { type: 'array', minItems: 1, items: { type: 'string' } },
        },
      },
    },
  },
}

/** Every stage schema, keyed by stage — lets the AC harness iterate boundaries generically. */
export const STAGE_SCHEMAS = Object.freeze({
  fetch: FETCH_SCHEMA,
  verify: VERIFY_SCHEMA,
  synthesize: SYNTH_SCHEMA,
  adversary: ADVERSARY_SCHEMA,
})
