/**
 * SSL2 — schemas + validator suite.
 *
 * Standard (operator, binding, token SSL2-T50): ≥50 MEANINGFUL tests per module, including
 * integration. No fitted tests, no padding: every case below either probes real behaviour or
 * guards a specific regression with a named cause.
 *
 * Companion suites: test/ac.mjs is the AC-0 cross-version DISCRIMINATION harness (v1 vs v2) — a
 * different job from this file, which is unit + integration coverage of the contract itself.
 *
 * Run: node test/schemas.test.mjs   ·   exit 0 = pass, 1 = fail
 */

import assert from 'node:assert/strict'
import {
  FACT_SCHEMA, VOID_ENTRY_SCHEMA, FETCH_SCHEMA, VERIFY_SCHEMA,
  SYNTH_SCHEMA, ADVERSARY_SCHEMA, STAGE_SCHEMAS, VOID_REASONS, OUTCOMES,
} from '../lib/schemas.mjs'
import {
  validate, auditSchema, findV1RegressionFields, V1_REGRESSION_FIELDS, SchemaSupportError,
} from '../lib/validate.mjs'

let passed = 0
let failed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed++
  } catch (e) {
    failed++
    failures.push(`${name}: ${e.message}`)
  }
}

// ---------------------------------------------------------------------------
// Fixtures — realistic payloads, reused so integration tests exercise real shapes.
// ---------------------------------------------------------------------------

const fact = (over = {}) => ({
  fact_id: 'a1b2c3d4e5f60718',
  text: 'Zellij supports pane-id addressed actions.',
  source_url: 'https://zellij.dev/documentation/cli-actions',
  excerpt: 'dump-screen accepts --pane-id',
  content_sha256: 'f'.repeat(64),
  trust_tier: 'primary',
  ...over,
})

const verifiedResource = (over = {}) => ({
  name: 'zellij docs',
  url: 'https://zellij.dev/documentation/cli-actions',
  kind: 'docs',
  what_it_is: 'official CLI action reference',
  reachable: true,
  confidence: 0.9,
  fetch_status: 'FULL',
  version_sensitive: true,
  fact_ids: ['a1b2c3d4e5f60718'],
  content_sha256: 'f'.repeat(64),
  ...over,
})

const spineClaim = (over = {}) => ({
  claim: 'Pane-id addressing removes the focus-walk hazard for reads.',
  fact_ids: ['a1b2c3d4e5f60718'],
  reasoning: 'The CLI reference documents --pane-id on dump-screen.',
  ...over,
})

const verdict = (over = {}) => ({
  claim: 'Pane-id addressing removes the focus-walk hazard for reads.',
  verdict: 'SUPPORTED',
  why: 'Directly documented.',
  facts_considered: ['a1b2c3d4e5f60718'],
  ...over,
})

const ALL_SCHEMAS = {
  FACT_SCHEMA, VOID_ENTRY_SCHEMA, FETCH_SCHEMA, VERIFY_SCHEMA, SYNTH_SCHEMA, ADVERSARY_SCHEMA,
}

// ---------------------------------------------------------------------------
// GROUP A — validator behaviour. The validator gates offline fixture mode, where no
// Workflow runtime exists; if it is wrong, offline runs are silently unenforced.
// ---------------------------------------------------------------------------

test('A01 valid fact passes', () => {
  assert.equal(validate(FACT_SCHEMA, fact()).valid, true)
})

test('A02 missing required field is reported with its path', () => {
  const f = fact(); delete f.content_sha256
  const r = validate(FACT_SCHEMA, f)
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('content_sha256') && e.includes('missing required')))
})

test('A03 additional property is rejected (strictness is enforced, not decorative)', () => {
  const r = validate(FACT_SCHEMA, { ...fact(), sneaky: 1 })
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('sneaky')))
})

test('A04 wrong scalar type is reported with expected and actual', () => {
  const r = validate(FACT_SCHEMA, fact({ text: 42 }))
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('expected string') && e.includes('number')))
})

test('A05 optional field may be omitted', () => {
  const f = fact(); delete f.fetched_at
  assert.equal(validate(FACT_SCHEMA, f).valid, true)
})

test('A06 optional field is still type-checked when present', () => {
  assert.equal(validate(FACT_SCHEMA, fact({ fetched_at: 99 })).valid, false)
})

test('A07 null is not an object', () => {
  assert.equal(validate(FACT_SCHEMA, null).valid, false)
})

test('A08 array is not an object', () => {
  assert.equal(validate(FACT_SCHEMA, []).valid, false)
})

test('A09 minItems:1 rejects an empty evidence array (the fail-closed core)', () => {
  const r = validate(VERIFY_SCHEMA.properties.verified.items, verifiedResource({ fact_ids: [] }))
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('at least 1')))
})

test('A10 minItems:1 accepts exactly one item (boundary, not off-by-one)', () => {
  assert.equal(
    validate(VERIFY_SCHEMA.properties.verified.items, verifiedResource({ fact_ids: ['x'] })).valid,
    true,
  )
})

test('A11 enum accepts every declared void reason', () => {
  for (const reason of VOID_REASONS) {
    assert.equal(validate(VOID_ENTRY_SCHEMA, { reason, stage: 'verify' }).valid, true, reason)
  }
})

test('A12 enum rejects an undeclared reason', () => {
  const r = validate(VOID_ENTRY_SCHEMA, { reason: 'because', stage: 'verify' })
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('not in enum')))
})

test('A13 nested array item errors carry an index', () => {
  const r = validate(FETCH_SCHEMA, {
    cluster: 'c', resources: [{ ...fetchResource(), facts: [fact(), fact({ text: 1 })] }],
  })
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('[1]')))
})

test('A14 multiple independent errors are all collected, not short-circuited', () => {
  const f = fact({ text: 1, trust_tier: 2 }); delete f.excerpt
  const r = validate(FACT_SCHEMA, f)
  assert.ok(r.errors.length >= 3, `expected >=3 errors, got ${r.errors.length}`)
})

test('A15 unsupported schema keyword throws SchemaSupportError (fail-closed, never silent-skip)', () => {
  assert.throws(() => validate({ type: 'string', pattern: '^a' }, 'a'), SchemaSupportError)
})

test('A16 missing type throws SchemaSupportError rather than passing everything', () => {
  assert.throws(() => validate({}, 'anything'), SchemaSupportError)
})

test('A17 bad DATA never throws — only bad SCHEMAS do', () => {
  assert.doesNotThrow(() => validate(FACT_SCHEMA, { totally: 'wrong' }))
})

test('A18 boolean type is checked strictly (truthy string is not true)', () => {
  assert.equal(validate(VERIFY_SCHEMA.properties.verified.items, verifiedResource({ reachable: 'yes' })).valid, false)
})

test('A19 number type accepts 0 confidence (falsy but valid)', () => {
  assert.equal(validate(VERIFY_SCHEMA.properties.verified.items, verifiedResource({ confidence: 0 })).valid, true)
})

test('A20 valid payload yields an empty error array, not undefined', () => {
  assert.deepEqual(validate(FACT_SCHEMA, fact()).errors, [])
})

function fetchResource(over = {}) {
  return {
    name: 'zellij docs',
    url: 'https://zellij.dev/documentation/cli-actions',
    kind: 'docs',
    what_it_is: 'official CLI action reference',
    facts: [fact()],
    fetch_status: 'FULL',
    version_sensitive: true,
    ...over,
  }
}

// ---------------------------------------------------------------------------
// GROUP B — schema structural invariants. The v1 defect was a SCHEMA bug (an omitted
// field); no payload validation would ever have caught it. These would have.
// ---------------------------------------------------------------------------

for (const [name, schema] of Object.entries(ALL_SCHEMAS)) {
  test(`B-${name} audits clean (strictness + required/properties coherence, recursive)`, () => {
    assert.deepEqual(auditSchema(schema, name), [])
  })
}

test('B01 auditSchema DETECTS a permissive object (the audit itself must not be a no-op)', () => {
  const bad = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }
  assert.ok(auditSchema(bad).some((v) => v.includes('additionalProperties:false')))
})

test('B02 auditSchema DETECTS required naming an undeclared property', () => {
  const bad = {
    type: 'object', additionalProperties: false,
    properties: { a: { type: 'string' } }, required: ['a', 'ghost'],
  }
  assert.ok(auditSchema(bad).some((v) => v.includes("required 'ghost'")))
})

test('B03 auditSchema recurses into array items (a nested leak is still a leak)', () => {
  const bad = {
    type: 'object', additionalProperties: false, required: ['xs'],
    properties: { xs: { type: 'array', items: { type: 'object', properties: {} } } },
  }
  assert.ok(auditSchema(bad).length > 0)
})

test('B04 every stage schema is strict at the TOP level', () => {
  for (const [stage, s] of Object.entries(STAGE_SCHEMAS)) {
    assert.equal(s.additionalProperties, false, stage)
  }
})

test('B05 no schema declares an empty required array (a contract requiring nothing is not a contract)', () => {
  for (const [name, s] of Object.entries(ALL_SCHEMAS)) {
    if (Array.isArray(s.required)) assert.ok(s.required.length > 0, name)
  }
})

test('B06 no required list contains duplicates', () => {
  for (const [name, s] of Object.entries(ALL_SCHEMAS)) {
    const r = s.required || []
    assert.equal(new Set(r).size, r.length, name)
  }
})

test('B07 STAGE_SCHEMAS exposes exactly the four pipeline stages', () => {
  assert.deepEqual(Object.keys(STAGE_SCHEMAS).sort(), ['adversary', 'fetch', 'synthesize', 'verify'])
})

test('B08 STAGE_SCHEMAS entries are the SAME objects as the named exports (no divergent copy)', () => {
  assert.equal(STAGE_SCHEMAS.fetch, FETCH_SCHEMA)
  assert.equal(STAGE_SCHEMAS.verify, VERIFY_SCHEMA)
  assert.equal(STAGE_SCHEMAS.synthesize, SYNTH_SCHEMA)
  assert.equal(STAGE_SCHEMAS.adversary, ADVERSARY_SCHEMA)
})

test('B09 STAGE_SCHEMAS is frozen against mutation', () => {
  assert.ok(Object.isFrozen(STAGE_SCHEMAS))
})

// ---------------------------------------------------------------------------
// GROUP C — evidence-chain continuity. THE point of v2. Each hop must keep a
// reference channel; v1 lost it twice (verify, then the synthesis projection).
// ---------------------------------------------------------------------------

test('C01 fetch emits structured facts, not bare strings', () => {
  assert.equal(FETCH_SCHEMA.properties.resources.items.properties.facts.items.type, 'object')
})

test('C02 fetch facts carry verbatim excerpt AND content_sha256', () => {
  const req = FETCH_SCHEMA.properties.resources.items.properties.facts.items.required
  assert.ok(req.includes('excerpt') && req.includes('content_sha256'))
})

test('C03 verify REQUIRES fact_ids (the AC-1.a fix)', () => {
  assert.ok(VERIFY_SCHEMA.properties.verified.items.required.includes('fact_ids'))
})

test('C04 verify fact_ids is fail-closed via minItems:1', () => {
  assert.equal(VERIFY_SCHEMA.properties.verified.items.properties.fact_ids.minItems, 1)
})

test('C05 synthesis spine_claims are OBJECTS, not strings (v1 made them strings)', () => {
  assert.equal(SYNTH_SCHEMA.properties.spine_claims.items.type, 'object')
})

test('C06 every spine_claim REQUIRES fact_ids (AC-1.b)', () => {
  assert.ok(SYNTH_SCHEMA.properties.spine_claims.items.required.includes('fact_ids'))
})

test('C07 spine_claim fact_ids is fail-closed via minItems:1', () => {
  assert.equal(SYNTH_SCHEMA.properties.spine_claims.items.properties.fact_ids.minItems, 1)
})

test('C08 resource_table rows also carry fact_ids (the table is evidence too)', () => {
  assert.ok(SYNTH_SCHEMA.properties.resource_table.items.required.includes('fact_ids'))
})

test('C09 adversary verdicts REQUIRE facts_considered (AC-1.c — starvation becomes a schema violation)', () => {
  assert.ok(ADVERSARY_SCHEMA.properties.verdicts.items.required.includes('facts_considered'))
})

test('C10 adversary facts_considered is fail-closed via minItems:1', () => {
  assert.equal(ADVERSARY_SCHEMA.properties.verdicts.items.properties.facts_considered.minItems, 1)
})

test('C11 CONTINUITY: all four stages expose an evidence-reference channel (no hop drops it)', () => {
  const channels = {
    fetch: FETCH_SCHEMA.properties.resources.items.properties.facts,
    verify: VERIFY_SCHEMA.properties.verified.items.properties.fact_ids,
    synthesize: SYNTH_SCHEMA.properties.spine_claims.items.properties.fact_ids,
    adversary: ADVERSARY_SCHEMA.properties.verdicts.items.properties.facts_considered,
  }
  for (const [stage, ch] of Object.entries(channels)) {
    assert.ok(ch, `${stage} has NO evidence channel`)
    assert.equal(ch.type, 'array', stage)
  }
})

test('C12 CONTINUITY: every post-fetch evidence channel is minItems:1 (fail-closed at each hop)', () => {
  const post = [
    VERIFY_SCHEMA.properties.verified.items.properties.fact_ids,
    SYNTH_SCHEMA.properties.spine_claims.items.properties.fact_ids,
    SYNTH_SCHEMA.properties.resource_table.items.properties.fact_ids,
    ADVERSARY_SCHEMA.properties.verdicts.items.properties.facts_considered,
  ]
  post.forEach((ch, i) => assert.equal(ch.minItems, 1, `channel ${i}`))
})

test('C13 verify carries content_sha256 so a fact can be tied back to fetched bytes', () => {
  assert.ok(VERIFY_SCHEMA.properties.verified.items.required.includes('content_sha256'))
})

// ---------------------------------------------------------------------------
// GROUP D — v1 regression guards. Named causes, not speculative coverage.
// ---------------------------------------------------------------------------

test('D01 no schema reintroduces key_facts or dropped', () => {
  for (const [name, s] of Object.entries(ALL_SCHEMAS)) {
    assert.deepEqual(findV1RegressionFields(s, name), [], name)
  }
})

test('D02 the regression detector actually fires on a v1-shaped schema (guard is not a no-op)', () => {
  const v1ish = {
    type: 'object', additionalProperties: false, required: ['key_facts'],
    properties: { key_facts: { type: 'array', items: { type: 'string' } } },
  }
  assert.deepEqual(findV1RegressionFields(v1ish), ['$.key_facts'])
})

test('D03 the regression detector finds a NESTED reoccurrence', () => {
  const nested = {
    type: 'object', additionalProperties: false, required: ['rs'],
    properties: {
      rs: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['dropped'],
          properties: { dropped: { type: 'array', items: { type: 'string' } } },
        },
      },
    },
  }
  assert.ok(findV1RegressionFields(nested).some((p) => p.includes('dropped')))
})

test('D04 void_register replaces v1 dropped and is an object array (AC-3)', () => {
  assert.ok(VERIFY_SCHEMA.properties.void_register)
  assert.equal(VERIFY_SCHEMA.properties.void_register.items.type, 'object')
  assert.equal(VERIFY_SCHEMA.properties.dropped, undefined)
})

test('D05 void_register is REQUIRED on verify — void evidence cannot be silently omitted', () => {
  assert.ok(VERIFY_SCHEMA.required.includes('void_register'))
})

test('D06 V1_REGRESSION_FIELDS is frozen and non-empty', () => {
  assert.ok(Object.isFrozen(V1_REGRESSION_FIELDS) && V1_REGRESSION_FIELDS.length > 0)
})

// ---------------------------------------------------------------------------
// GROUP E — enum integrity.
// ---------------------------------------------------------------------------

test('E01 OUTCOMES is frozen', () => assert.ok(Object.isFrozen(OUTCOMES)))
test('E02 VOID_REASONS is frozen', () => assert.ok(Object.isFrozen(VOID_REASONS)))

test('E03 OUTCOMES contains exactly the four documented outcomes', () => {
  assert.deepEqual([...OUTCOMES].sort(), ['degraded', 'ok', 'partial', 'refused'])
})

test('E04 OUTCOMES has no duplicates', () => {
  assert.equal(new Set(OUTCOMES).size, OUTCOMES.length)
})

test('E05 VOID_REASONS has no duplicates', () => {
  assert.equal(new Set(VOID_REASONS).size, VOID_REASONS.length)
})

test('E06 VOID_REASONS distinguishes fabricated from unreachable (the R2 two-class ruling)', () => {
  assert.ok(VOID_REASONS.includes('fabricated'), 'integrity-failure class missing')
  assert.ok(VOID_REASONS.includes('unreachable'), 'coverage-gap class missing')
})

test('E07 VOID_REASONS carries an adjudication class so merits-rejection is expressible', () => {
  assert.ok(VOID_REASONS.includes('contradicted') || VOID_REASONS.includes('low_trust'))
})

test('E08 the void-entry enum matches the exported VOID_REASONS exactly (no drift between them)', () => {
  assert.deepEqual(VOID_ENTRY_SCHEMA.properties.reason.enum, [...VOID_REASONS])
})

test('E09 all enum members are lowercase snake_case', () => {
  for (const v of [...OUTCOMES, ...VOID_REASONS]) assert.match(v, /^[a-z][a-z_]*$/)
})

// ---------------------------------------------------------------------------
// GROUP F — determinism and serializability. Schemas cross a JSON boundary when
// handed to the Workflow tool; a non-serializable schema fails only at runtime.
// ---------------------------------------------------------------------------

test('F01 every schema JSON round-trips identically', () => {
  for (const [name, s] of Object.entries(ALL_SCHEMAS)) {
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s, name)
  }
})

test('F02 no schema contains a function or undefined value (would vanish through JSON)', () => {
  const seek = (o) => {
    for (const v of Object.values(o || {})) {
      assert.notEqual(typeof v, 'function')
      assert.notEqual(v, undefined)
      if (v && typeof v === 'object') seek(v)
    }
  }
  for (const s of Object.values(ALL_SCHEMAS)) seek(s)
})

test('F03 stringify is stable across repeated access (no getters or lazy mutation)', () => {
  for (const s of Object.values(ALL_SCHEMAS)) {
    assert.equal(JSON.stringify(s), JSON.stringify(s))
  }
})

test('F04 schemas contain no cycles (JSON.stringify would throw)', () => {
  for (const [name, s] of Object.entries(ALL_SCHEMAS)) {
    assert.doesNotThrow(() => JSON.stringify(s), name)
  }
})

// ---------------------------------------------------------------------------
// GROUP G — INTEGRATION: full realistic stage payloads through the real validator.
// Group C asserts schema SHAPE; these assert a whole payload actually transits.
// ---------------------------------------------------------------------------

test('G01 INTEGRATION full fetch payload validates', () => {
  const r = validate(FETCH_SCHEMA, { cluster: 'docs', resources: [fetchResource(), fetchResource()] })
  assert.equal(r.valid, true, r.errors.join('; '))
})

test('G02 INTEGRATION full verify payload with a void entry validates', () => {
  const r = validate(VERIFY_SCHEMA, {
    cluster: 'docs',
    verified: [verifiedResource()],
    void_register: [{ reason: 'unreachable', stage: 'verify', source_url: 'https://dead.example' }],
  })
  assert.equal(r.valid, true, r.errors.join('; '))
})

test('G03 INTEGRATION full synthesis payload validates', () => {
  const r = validate(SYNTH_SCHEMA, {
    resource_table: [{
      name: 'zellij docs', url: 'https://zellij.dev', kind: 'docs',
      role: 'primary CLI reference', clusters: ['docs'], fact_ids: ['a1b2c3d4e5f60718'],
    }],
    spine_claims: [spineClaim()],
    gaps: ['no coverage of pane-id write semantics'],
  })
  assert.equal(r.valid, true, r.errors.join('; '))
})

test('G04 INTEGRATION full adversary payload validates', () => {
  const r = validate(ADVERSARY_SCHEMA, { verdicts: [verdict(), verdict({ verdict: 'SPECULATIVE' })] })
  assert.equal(r.valid, true, r.errors.join('; '))
})

test('G05 INTEGRATION a four-stage run validates at EVERY boundary (the whole chain, one test)', () => {
  const payloads = {
    fetch: { cluster: 'docs', resources: [fetchResource()] },
    verify: { cluster: 'docs', verified: [verifiedResource()], void_register: [] },
    synthesize: {
      resource_table: [{
        name: 'n', url: 'u', kind: 'docs', role: 'r', clusters: ['docs'],
        fact_ids: ['a1b2c3d4e5f60718'],
      }],
      spine_claims: [spineClaim()],
      gaps: [],
    },
    adversary: { verdicts: [verdict()] },
  }
  for (const [stage, schema] of Object.entries(STAGE_SCHEMAS)) {
    const r = validate(schema, payloads[stage])
    assert.equal(r.valid, true, `${stage}: ${r.errors.join('; ')}`)
  }
})

test('G06 INTEGRATION a spine_claim with NO fact_ids is rejected end-to-end (AC-2 fail-closed)', () => {
  const r = validate(SYNTH_SCHEMA, {
    resource_table: [], spine_claims: [spineClaim({ fact_ids: [] })], gaps: [],
  })
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('spine_claims') && e.includes('at least 1')))
})

test('G07 INTEGRATION an adversary verdict with no facts_considered is rejected (starvation caught)', () => {
  const r = validate(ADVERSARY_SCHEMA, { verdicts: [verdict({ facts_considered: [] })] })
  assert.equal(r.valid, false)
})

test('G08 INTEGRATION a v1-shaped verify payload (key_facts, no fact_ids) is REJECTED', () => {
  const v1row = {
    name: 'n', url: 'u', kind: 'docs', what_it_is: 'w',
    reachable: true, confidence: 0.5, fetch_status: 'FULL', version_sensitive: false,
    key_facts: ['F1', 'F2'],
  }
  const r = validate(VERIFY_SCHEMA, { cluster: 'c', verified: [v1row], void_register: [] })
  assert.equal(r.valid, false)
  assert.ok(r.errors.some((e) => e.includes('fact_ids')), 'must demand fact_ids')
  assert.ok(r.errors.some((e) => e.includes('key_facts')), 'must reject the v1 field')
})

test('G09 INTEGRATION a v1-shaped dropped:string[] void register is REJECTED', () => {
  const r = validate(VERIFY_SCHEMA, {
    cluster: 'c', verified: [verifiedResource()], void_register: ['gone: 404'],
  })
  assert.equal(r.valid, false)
})

test('G10 INTEGRATION empty verified list is structurally allowed (policy, not schema, decides)', () => {
  const r = validate(VERIFY_SCHEMA, { cluster: 'c', verified: [], void_register: [] })
  assert.equal(r.valid, true, 'an all-void run must be REPRESENTABLE so it can be reported honestly')
})

test('G11 INTEGRATION void entry requires reason AND stage so it can be machine-joined', () => {
  assert.equal(validate(VOID_ENTRY_SCHEMA, { reason: 'fabricated' }).valid, false)
  assert.equal(validate(VOID_ENTRY_SCHEMA, { stage: 'synthesize' }).valid, false)
  assert.equal(validate(VOID_ENTRY_SCHEMA, { reason: 'fabricated', stage: 'synthesize' }).valid, true)
})

test('G12 INTEGRATION a fabricated-claim void entry can name both the fact_id and the claim', () => {
  const r = validate(VOID_ENTRY_SCHEMA, {
    fact_id: 'F-NONEXISTENT', claim: 'unsupported thing',
    reason: 'fabricated', stage: 'synthesize',
  })
  assert.equal(r.valid, true, r.errors.join('; '))
})

// ---------------------------------------------------------------------------
// GROUP H — AC-5 carve-out: volatile fields must not be validation-critical.
// ---------------------------------------------------------------------------

test('H01 fetched_at is NOT required on a fact (volatile carve-out, AC-5)', () => {
  assert.ok(!FACT_SCHEMA.required.includes('fetched_at'))
})

test('H02 observed_at is NOT required on a void entry (volatile carve-out)', () => {
  assert.ok(!VOID_ENTRY_SCHEMA.required.includes('observed_at'))
})

test('H03 two facts differing ONLY in fetched_at both validate (volatility is not an error)', () => {
  assert.equal(validate(FACT_SCHEMA, fact({ fetched_at: '2026-01-01T00:00:00Z' })).valid, true)
  assert.equal(validate(FACT_SCHEMA, fact({ fetched_at: '2026-07-26T00:00:00Z' })).valid, true)
})

test('H04 fact_id and content_sha256 ARE required (the stable, hashed identity)', () => {
  assert.ok(FACT_SCHEMA.required.includes('fact_id'))
  assert.ok(FACT_SCHEMA.required.includes('content_sha256'))
})

test('H05 excerpt is required — a fact without its verbatim span is not evidence', () => {
  assert.ok(FACT_SCHEMA.required.includes('excerpt'))
})

// ---------------------------------------------------------------------------
// Report. Suites must report their own count (the justfile gate derives from this,
// not from grepping the source — a source-grep is a proxy that inflates).
// ---------------------------------------------------------------------------

const total = passed + failed
console.log(`\nschemas.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) {
  console.error('\nFailures:')
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
if (total < 50) {
  console.error(`\nFAIL: ${total} tests is below the operator standard of 50 per module (SSL2-T50).`)
  process.exit(1)
}
console.log('schemas.test.mjs OK')
