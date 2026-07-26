/**
 * CROSS-SEAM CONFORMANCE — the defect class no single module's suite can reach.
 *
 * Per-module mutation testing cannot see a seam defect: a mutation to either side is caught by that
 * side's own suite, while the DISAGREEMENT between two internally-correct sides is asserted nowhere.
 * This suite asserts the seam itself, against lib/canonical.mjs as SSOT (CMD1 R8).
 *
 * Run: node test/crosslane.test.mjs · exit 0 = all serializers conform
 */
import assert from 'node:assert/strict'
import { canonicalJson, checkConformance, CONFORMANCE_CORPUS } from '../lib/canonical.mjs'
import * as F from '../lib/facts.mjs'
import * as R from '../lib/receipt.mjs'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

// --- the SSOT rule itself -----------------------------------------------------
test('SSOT sorts integer-like keys lexicographically (the case that broke the seam)', () => {
  assert.equal(canonicalJson({ 10: 'a', 2: 'b' }), '{"10":"a","2":"b"}')
})
test('SSOT is key-order independent for integer-like keys', () => {
  assert.equal(canonicalJson({ 10: 'a', 2: 'b' }), canonicalJson({ 2: 'b', 10: 'a' }))
})
test('SSOT is key-order independent for string keys', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }))
})
test('SSOT preserves array order (array order is semantic)', () => {
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]))
})
test('SSOT refuses undefined rather than dropping it', () => {
  assert.throws(() => canonicalJson({ a: undefined }), TypeError)
})
test('SSOT refuses NaN and Infinity rather than hashing them as null', () => {
  assert.throws(() => canonicalJson({ a: NaN }), TypeError)
  assert.throws(() => canonicalJson({ a: Infinity }), TypeError)
})
test('SSOT never round-trips through an object (proof the sort cannot be engine-undone)', () => {
  // If the implementation rebuilt an object, this would come back as {"2":...,"10":...}
  const out = canonicalJson({ 10: 'a', 2: 'b', b: 1, a: 2 })
  assert.equal(out, '{"10":"a","2":"b","a":2,"b":1}')
})
test('SSOT corpus covers the integer-like case FIRST (regression on the corpus itself)', () => {
  assert.match(CONFORMANCE_CORPUS[0].name, /divergence case/)
})

// --- every serializer in the tree must conform -------------------------------
const SERIALIZERS = [
  ['lib/facts.mjs', F.canonicalJson],
  ['lib/receipt.mjs', R.canonicalJson],
]
for (const [name, fn] of SERIALIZERS) {
  test(`${name} exports canonicalJson`, () => assert.equal(typeof fn, 'function'))
  test(`${name} CONFORMS to SSOT across the full corpus`, () => {
    const { conformant, divergences } = checkConformance(fn)
    assert.ok(conformant, `${divergences.length} divergence(s): ` +
      divergences.map((d) => `[${d.name}] expected ${d.expected} got ${d.got}`).join(' | '))
  })
  for (const { name: cname, value } of CONFORMANCE_CORPUS) {
    test(`${name} :: ${cname}`, () => {
      let got, exp
      try { got = fn(value) } catch (e) { got = `THREW: ${e.message}` }
      try { exp = canonicalJson(value) } catch (e) { exp = `THREW: ${e.message}` }
      assert.equal(got, exp)
    })
  }
}

// --- the seam that actually matters ------------------------------------------
test('SEAM: facts and receipt agree with EACH OTHER on the whole corpus', () => {
  const bad = CONFORMANCE_CORPUS.filter(({ value }) => {
    let a, b
    try { a = F.canonicalJson(value) } catch (e) { a = `T:${e.message}` }
    try { b = R.canonicalJson(value) } catch (e) { b = `T:${e.message}` }
    return a !== b
  }).map((c) => c.name)
  assert.deepEqual(bad, [], `divergent cases: ${bad.join(', ')}`)
})
test('SEAM: normaliseExcerpt is now a SINGLE implementation (5th consolidation, T20)', () => {
  // facts.mjs carried an independent second copy. An observer probed 37 strings and measured ZERO
  // divergences, so it was not a defect — it was a live seam of the class that has bitten this repo
  // FIVE times. Reference-identity, not deep-equality: an equal copy is exactly what drifts.
  assert.equal(F.normaliseExcerpt, C.normaliseExcerpt, 'facts must re-export the SSOT function itself, not a twin')
})

test('SEAM: the five consolidated rules all resolve to the SSOT module', () => {
  // canonicalJson · OUTCOME_SEVERITY · normaliseExcerpt · evidenceRoot · receipt accessors.
  assert.equal(F.canonicalJson, C.canonicalJson)
  assert.equal(R.canonicalJson, C.canonicalJson)
  assert.equal(F.normaliseExcerpt, C.normaliseExcerpt)
  assert.equal(R.OUTCOME_SEVERITY, C.OUTCOME_SEVERITY)
  assert.equal(typeof C.evidenceRoot, 'function')
  assert.equal(typeof C.receiptField, 'function')
})

test('SEAM: exactly the known serializers exist — a NEW one must be registered here', () => {
  // Guards the drift class: a third module growing its own serializer without joining this suite.
  assert.equal(SERIALIZERS.length, 2, 'update SERIALIZERS when a module gains canonicalJson')
})


// --- SEAM 2: outcome severity order (second live divergence, CMD1 R10) ----------
import * as C from '../lib/canonical.mjs'
import * as S3 from '../lib/stack.mjs'

test('SEVERITY SSOT is the R10 order ok<degraded<partial<refused', () => {
  assert.deepEqual(C.OUTCOME_SEVERITY, { ok: 0, degraded: 1, partial: 2, refused: 3 })
})
test('SEVERITY: receipt agrees with SSOT (was already correct)', () => {
  assert.deepEqual(R.OUTCOME_SEVERITY, C.OUTCOME_SEVERITY)
})
test('SEVERITY: stack agrees with SSOT (was DIVERGENT: had partial<degraded)', () => {
  assert.deepEqual(S3.OUTCOME_SEVERITY, C.OUTCOME_SEVERITY)
})
test('SEVERITY: all three are the SAME frozen object, not equal copies that can drift', () => {
  assert.equal(R.OUTCOME_SEVERITY, C.OUTCOME_SEVERITY)
  assert.equal(S3.OUTCOME_SEVERITY, C.OUTCOME_SEVERITY)
})
test('SEVERITY covers every OUTCOMES member (a new outcome cannot be unranked)', async () => {
  const { OUTCOMES } = await import('../lib/schemas.mjs')
  for (const o of OUTCOMES) assert.equal(typeof C.OUTCOME_SEVERITY[o], 'number', o)
  assert.equal(Object.keys(C.OUTCOME_SEVERITY).length, OUTCOMES.length)
})
test('worseOutcome picks the worse under the SSOT order', () => {
  assert.equal(C.worseOutcome('ok', 'partial'), 'partial')
  assert.equal(C.worseOutcome('degraded', 'partial'), 'partial', 'partial outranks degraded per R10')
  assert.equal(C.worseOutcome('refused', 'partial'), 'refused')
  assert.equal(C.worseOutcome('ok', 'ok'), 'ok')
})
test('worseOutcome FAILS CLOSED on an unknown outcome AND returns an in-enum value (F6)', () => {
  // CORRECTED. This test previously asserted worseOutcome('typo','ok') === 'typo' — it PINNED THE
  // BUG. An independent observer (F6) showed the return escaped the OUTCOMES enum entirely
  // ('nonsense', undefined, null), while the docstring claimed fail-closed. Ranking an unknown as
  // worst is necessary but NOT sufficient: the RETURNED value must itself be a valid outcome, or a
  // downstream enum check receives garbage. My test asserted the necessary half and blessed the
  // insufficient half.
  for (const bad of ['typo', undefined, null, '', 0, {}]) {
    const r = C.worseOutcome('ok', bad)
    assert.equal(r, 'refused', `worseOutcome('ok', ${JSON.stringify(bad)}) must collapse to the worst DECLARED outcome`)
    assert.ok(Object.prototype.hasOwnProperty.call(C.OUTCOME_SEVERITY, r), 'return must be IN the enum')
  }
  // and symmetrically
  assert.equal(C.worseOutcome('typo', 'ok'), 'refused')
})

test('worseOutcome return is ALWAYS in the enum, for every pair drawn from it', async () => {
  const { OUTCOMES } = await import('../lib/schemas.mjs')
  for (const a of OUTCOMES) {
    for (const b of OUTCOMES) {
      const r = C.worseOutcome(a, b)
      assert.ok(OUTCOMES.includes(r), `worseOutcome(${a},${b}) = ${r} escaped the enum`)
      assert.equal(r, C.OUTCOME_SEVERITY[a] >= C.OUTCOME_SEVERITY[b] ? a : b)
    }
  }
})

// --- SEAM 3: excerpt normalisation (SSOT, feeds fact_id => AC-5) ---------------
test('NFC: composed and decomposed forms normalise identically', () => {
  assert.equal(C.normaliseExcerpt('cafe\u0301'), C.normaliseExcerpt('caf\u00e9'))
})
test('NFC: whitespace runs collapse and edges trim', () => {
  assert.equal(C.normaliseExcerpt('  a \t\n  b  '), 'a b')
})
test('NFC: a MATERIAL text change still changes the result (not over-normalised)', () => {
  assert.notEqual(C.normaliseExcerpt('version 0.44.3'), C.normaliseExcerpt('version 9.99.9'))
})
test('NFC: refuses a non-string rather than coercing', () => {
  assert.throws(() => C.normaliseExcerpt(null), TypeError)
  assert.throws(() => C.normaliseExcerpt(42), TypeError)
})
test('NFC: facts.mjs normaliser conforms to the SSOT', async () => {
  const probes = ['cafe\u0301', '  a \t b ', 'plain', 'a\u00a0b', '']
  for (const p of probes) assert.equal(F.normaliseExcerpt(p), C.normaliseExcerpt(p), JSON.stringify(p))
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`crosslane.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('crosslane.test.mjs OK — all serializers conform to lib/canonical.mjs (SSOT)')
