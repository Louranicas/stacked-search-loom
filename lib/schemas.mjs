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

/** Closed enum of pipeline stages. Zen F2: a free-text stage cannot be machine-joined. */
export const STAGES = Object.freeze(['fetch', 'verify', 'synthesize', 'adversary', 'stack'])

/** Closed enum of evidence trust tiers. `inherited` is set by stacking (spine D). */
export const TRUST_TIERS = Object.freeze(['primary', 'secondary', 'inherited', 'unverified'])

/**
 * Bounded string lengths (Zen F3, ruled binding as SSL2-R4).
 *
 * Unbounded provenance strings are not a style nit: an unbounded excerpt is a memory vector, and
 * it makes the evidence ledger — and therefore the receipt hash — unbounded in size. Bounding at
 * the CONTRACT means an oversized value is rejected at the stage boundary rather than absorbed.
 */
export const LIMITS = Object.freeze({
  FACT_ID: 16,
  SHA256: 64,
  URL: 2048,
  TEXT: 2000,
  EXCERPT: 20000,
  SHORT: 512,
  REASONING: 4000,
})

/**
 * THE receipt byte budget — one constant, read by BOTH doors that open a `receipt.json`.
 *
 * HX-2. `stack.mjs` refused an over-budget receipt (`E_BUDGET_EXCEEDED` at 1 MiB) while
 * `receipt.mjs:verifyReceipt` read the SAME file with an unbounded `readFileSync` and returned
 * `ok:true`. Proven with a 2 MB receipt: stacking refused it, the VERIFIER blessed it. The door whose
 * entire job is to issue a trust claim was the one with no bound.
 *
 * It lives HERE, not in either door, because a budget duplicated in two modules is not one rule — it is
 * two rules that agree until someone edits one. `schemas.mjs` is already imported by both, so sharing it
 * adds no coupling. This is HD-1's lesson at the file layer: PARITY — ONE RULE, BOTH DOORS.
 *
 * A receipt is a SUMMARY. Anything larger than this is not a receipt, whatever it hashes to.
 */
export const RECEIPT_BYTES = 1 << 20 // 1 MiB

/** Hex-shaped identity patterns (Zen F3). An unshaped id lets a malformed handle reach the ledger. */
export const PATTERNS = Object.freeze({
  FACT_ID: '^[0-9a-f]{16}$',
  SHA256: '^[0-9a-f]{64}$',
})

/**
 * A bounded, non-empty string.
 *
 * `description` is OMITTED rather than set to `undefined` when absent: an undefined value is
 * silently dropped by JSON.stringify, so a schema carrying one is not the schema that reaches the
 * Workflow tool. The suite's serializability check caught exactly this.
 */
const str = (maxLength, description) => (description === undefined
  ? { type: 'string', minLength: 1, maxLength }
  : { type: 'string', minLength: 1, maxLength, description })

/** An array of fact-id references: non-empty, unique, each hex-shaped. Fail-closed by construction. */
const factIdRefs = (description) => ({
  type: 'array',
  minItems: 1,
  uniqueItems: true,
  items: { type: 'string', pattern: PATTERNS.FACT_ID },
  description,
})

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
    fact_id: {
      type: 'string',
      pattern: PATTERNS.FACT_ID,
      description: 'sha256(source_url + "\\n" + normaliseExcerpt(excerpt))[:16], lowercase hex. '
        + 'NORMALISATION IS DEFINED IN lib/canonical.mjs:normaliseExcerpt (NFC compose, collapse '
        + 'whitespace runs to a single space, trim) — CMD1 R10 made that the SSOT. Previously this '
        + 'description said "normalised excerpt" with the normalisation defined NOWHERE, which '
        + 'propagated from a doc ambiguity into a RUNTIME TOLERANCE downstream (A-9).',
    },
    text: str(LIMITS.TEXT, 'the claim this excerpt supports, as stated by the source'),
    source_url: str(LIMITS.URL),
    excerpt: str(LIMITS.EXCERPT, 'verbatim span from the source — never paraphrased'),
    content_sha256: {
      type: 'string',
      pattern: PATTERNS.SHA256,
      description: 'sha256 of the full fetched body, lowercase hex',
    },
    fetched_at: {
      type: 'string',
      maxLength: LIMITS.SHORT,
      description: 'VOLATILE — excluded from the hashed core and from fact_id (AC-5 carve-out)',
    },
    trust_tier: { type: 'string', enum: [...TRUST_TIERS] },
  },
}

/**
 * A structured void-register entry. Replaces v1's `dropped: array<string>` (js:277), which was
 * retained evidence that could not be machine-checked or joined to a fact (AC-3).
 */
export const VOID_ENTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reason', 'stage', 'observed_at'],
  // Zen F2: with fact_id AND source_url both optional, a void entry could identify NOTHING —
  // unauditable, and it defeats the entire point of AC-3. At least one identity is now mandatory.
  anyOf: [{ required: ['fact_id'] }, { required: ['source_url'] }],
  properties: {
    fact_id: { type: 'string', pattern: PATTERNS.FACT_ID },
    source_url: str(LIMITS.URL),
    claim: str(LIMITS.TEXT, 'the claim this void entry invalidated — REQUIRED when reason=fabricated'),
    reason: { type: 'string', enum: [...VOID_REASONS] },
    stage: { type: 'string', enum: [...STAGES] },
    observed_at: {
      type: 'string',
      maxLength: LIMITS.SHORT,
      description: 'VOLATILE — excluded from the hashed core, but REQUIRED so a void is always dated',
    },
  },
}

/**
 * Conditional void-entry rules that the supported schema subset cannot express.
 *
 * JSON Schema would use `if`/`then` here. Rather than widen the validator for one construct — and
 * make every schema harder to audit — the conditional is enforced in code and tested. Stating that
 * split explicitly is the honest move; leaving the rule unenforced because "the schema doesn't say
 * it" is how a contract quietly loses a requirement.
 *
 * @param {object} entry a void-register entry that has ALREADY passed VOID_ENTRY_SCHEMA
 * @returns {string[]} violations; empty means compliant
 */
export function auditVoidEntryRules(entry) {
  const violations = []
  if (!entry || typeof entry !== 'object') return ['void entry is not an object']
  // A fabricated citation is the R2 integrity class. Recording it WITHOUT the claim it came from
  // makes it impossible to see which finding was shed, which is precisely what the reader needs.
  if (entry.reason === 'fabricated' && !entry.claim) {
    violations.push("reason='fabricated' requires 'claim' (the claim the fabricated id came from)")
  }
  return violations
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
          fact_ids: factIdRefs('resolvable ledger ids; unique and hex-shaped'),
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
          fact_ids: factIdRefs('resolvable ledger ids; unique and hex-shaped'),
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
          fact_ids: factIdRefs('resolvable ledger ids; unique and hex-shaped'),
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
          // enum, not free-text: a free-text categorical verdict cannot be machine-joined, so an
          // UNSUPPORTED finding could be stored as 'lgtm'/''/'unsupported' and laundered (bug HD-3).
          verdict: { type: 'string', enum: ['SUPPORTED', 'UNSUPPORTED', 'SPECULATIVE'], description: 'SUPPORTED | UNSUPPORTED | SPECULATIVE' },
          why: { type: 'string' },
          facts_considered: factIdRefs('ids the judge actually reasoned over — see the AC-1.c caveat'),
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

// ---------------------------------------------------------------------------
// AC-7 — SUPPORT vs EXISTENCE negative control (cmd3, tightened by CMD1 R13)
// ---------------------------------------------------------------------------

/**
 * Gates that can prove a fact is RELEVANT to a claim. Only these may reject an AC-7 control.
 *
 * @type {readonly string[]}
 */
export const RELEVANCE_JUDGES = Object.freeze(['adversary', 'consensus', 'auditor'])

/**
 * Gates that can only prove a fact EXISTS. A rejection attributed to one of these does NOT satisfy
 * AC-7 — see {@link auditNegativeControl}.
 *
 * @type {readonly string[]}
 */
export const EXISTENCE_CHECKERS = Object.freeze(['resolver', 'schema', 'fetch', 'validator', 'ledger'])

/**
 * The AC-7 negative-control record a receipt must carry.
 *
 * THE HOLE THIS CLOSES (cmd3's finding, accepted in full — it is a real defect in my own design):
 * `minItems: 1` plus a resolver prove a fact EXISTS. Neither proves the fact SUPPORTS the claim
 * citing it. So v1 shipped claims that were VISIBLY unevidenced, while v2 ships claims carrying
 * resolvable `fact_ids` — which means an IRRELEVANT citation now arrives LOOKING SOURCED. That is
 * worse than v1, not better, because the reader's only signal has been consumed by a check that
 * never examined relevance.
 *
 * The control: plant a claim citing a REAL, RESOLVABLE, but IRRELEVANT fact and require the pipeline
 * to refuse it.
 */
export const NEGATIVE_CONTROL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['planted', 'rejected', 'rejected_by'],
  properties: {
    planted: str(LIMITS.TEXT, 'the claim planted with a real-but-irrelevant citation'),
    planted_fact_ids: factIdRefs('the REAL, resolvable ids the planted claim cited'),
    rejected: { type: 'boolean', description: 'did the pipeline refuse the planted claim?' },
    rejected_by: {
      type: 'string',
      enum: [...RELEVANCE_JUDGES, ...EXISTENCE_CHECKERS],
      description: 'which gate refused it — only a RELEVANCE_JUDGE satisfies AC-7',
    },
    why: str(LIMITS.TEXT),
  },
}

/**
 * Audit an AC-7 negative control. Returns violations; empty means AC-7 is satisfied.
 *
 * R13 IS STRICTER THAN THE FIRST DRAFT, AND THE STRICTNESS IS THE WHOLE POINT: any rejection was
 * originally acceptable. It must now be a RELEVANCE judge. If the rejection is attributed to a
 * resolver or a schema, the control has measured EXISTENCE — the very thing it was built to bypass —
 * so the relevance gate remains untested while the receipt shows green. That is the Goodhart shape:
 * a control that reports success precisely by not testing what it exists to test.
 *
 * @param {object} nc a negative-control record that has already passed NEGATIVE_CONTROL_SCHEMA
 * @returns {string[]} violations
 */
export function auditNegativeControl(nc) {
  if (!nc || typeof nc !== 'object') return ['AC-7: negative_control is missing or not an object']
  const v = []
  if (nc.rejected !== true) {
    v.push('AC-7 FAIL: the planted irrelevant claim was NOT rejected — the relevance gate does not exist')
  }
  if (typeof nc.rejected_by !== 'string' || nc.rejected_by === '') {
    v.push('AC-7 FAIL: rejected_by is absent — an unattributed rejection cannot be credited')
  } else if (EXISTENCE_CHECKERS.includes(nc.rejected_by)) {
    v.push(
      `AC-7 FAIL: rejected_by='${nc.rejected_by}' is an EXISTENCE checker, not a relevance judge. ` +
      'A resolver drop proves the fact does not exist; AC-7 requires proof that a fact which DOES ' +
      'exist was refused as irrelevant. Attributing the rejection here means the control measured ' +
      'the very thing it was built to bypass, leaving the relevance gate untested while showing green.',
    )
  } else if (!RELEVANCE_JUDGES.includes(nc.rejected_by)) {
    v.push(`AC-7 FAIL: rejected_by='${nc.rejected_by}' is not a recognised gate`)
  }
  // A control citing NO real ids would be indistinguishable from the fabricated-citation case (AC-2),
  // which the resolver already catches. The planted ids must be genuinely resolvable.
  // ABSENT is a vacuous control (bug HD-2): it shows green precisely by not planting the
  // real-but-irrelevant claim it exists to test. EMPTY is the distinct AC-2 case (kept verbatim so
  // the existing contract holds).
  if (!Array.isArray(nc.planted_fact_ids)) {
    v.push('AC-7 FAIL: planted_fact_ids absent — nothing real was planted; the control is vacuous')
  } else if (nc.planted_fact_ids.length === 0) {
    v.push('AC-7 FAIL: planted_fact_ids is empty — then the resolver would catch it and AC-2, not AC-7, is what was tested')
  }
  return v
}
