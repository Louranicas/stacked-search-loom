/**
 * AC-7 RUNTIME — the relevance gate (R15 step 2).
 *
 * Existence and relevance are different questions. These tests assert the MECHANISM with INJECTED
 * judges (cmd3's fixture note): a live model would measure the model and go flaky, while the thing
 * that must be falsifiable is the wiring — that a real-but-irrelevant citation is refused, and that
 * the refusal is attributed to a RELEVANCE gate rather than to the resolver.
 *
 * Run: node test/relevance.test.mjs
 */
import assert from 'node:assert/strict'
import {
  admitClaims, runNegativeControl, FIXTURE_JUDGES, REJECTED_BY, DEFAULT_REQUIRED_VOTES,
  RELEVANCE_ATTRIBUTIONS, explainAdmission,
  admitClaimsProduction, assertProductionSeats, JUDGE_IDENTITY, PRODUCTION_SEATS,
} from '../lib/relevance.mjs'
import { auditNegativeControl, NEGATIVE_CONTROL_SCHEMA, RELEVANCE_JUDGES, EXISTENCE_CHECKERS } from '../lib/schemas.mjs'
import { validate } from '../lib/validate.mjs'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

const ID_A = 'a1b2c3d4e5f60718'
const ID_B = 'deadbeefcafe0123'
// COMPLETED to the FULL fact contract. These were partial ({fact_id, text, excerpt}) and every claim
// citing them is now correctly refused by the resolver: Zen's STACK/RELEVANCE-RESOLVED-FACT-FULL-SCHEMA
// rows established that a judge shown a fact with no source_url, content_sha256 or trust_tier cannot
// check provenance, so its verdict is unanchored. A test fixture that could not survive the contract it
// is exercising was never a valid fixture — the same lesson as the receipt fixtures claiming `ok` with
// no gates.
const FACT_A = {
  fact_id: ID_A,
  text: 'zellij supports paneid addressed actions',
  source_url: 'https://zellij.dev/documentation/cli-actions',
  excerpt: 'dump-screen accepts --pane-id',
  content_sha256: 'a'.repeat(64),
  trust_tier: 'primary',
}
const FACT_B = {
  fact_id: ID_B,
  text: 'kubernetes requests do not prove utilization',
  source_url: 'https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/',
  excerpt: 'requests are not limits',
  content_sha256: 'b'.repeat(64),
  trust_tier: 'primary',
}
// a resolver over a real ledger: ids that exist resolve, others do not
const LEDGER = new Map([[ID_A, FACT_A], [ID_B, FACT_B]])
const resolve = (ids) => {
  const resolved = [], unresolved = []
  for (const id of ids) (LEDGER.has(id) ? resolved.push(LEDGER.get(id)) : unresolved.push(id))
  return { resolved, unresolved }
}
const three = (a, b, c) => [a, b, c]

// --- the split: existence vs relevance ---------------------------------------
test('A01 a claim citing a NON-EXISTENT id is refused by the RESOLVER (existence)', () => {
  // requiredVotes made EXPLICIT: this row tests the RESOLVER, not consensus, and a single-judge
  // panel under the DEFAULT 2-of-3 threshold is now correctly refused as unanimity-in-disguise.
  const r = admitClaims({ claims: [{ claim: 'x', fact_ids: ['ffffffffffffffff'] }], resolve, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 })
  assert.equal(r.admitted.length, 0)
  assert.equal(r.rejected[0].rejected_by, REJECTED_BY.RESOLVER)
})

test('A02 THE AC-7 CASE: a REAL but IRRELEVANT citation is refused by a RELEVANCE gate', () => {
  // The id resolves. The resolver is satisfied. Only relevance can refuse this.
  const r = admitClaims({
    claims: [{ claim: 'paneid writes are proven safe', fact_ids: [ID_B] }],
    resolve, judges: three(FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap),
  })
  assert.equal(r.admitted.length, 0, 'an irrelevant citation must not be admitted')
  assert.ok(RELEVANCE_JUDGES.includes(r.rejected[0].rejected_by), `attributed to ${r.rejected[0].rejected_by}`)
  assert.ok(!EXISTENCE_CHECKERS.includes(r.rejected[0].rejected_by))
})

test('A03 the gate does NOT false-positive: a RELEVANT citation is admitted', () => {
  const r = admitClaims({
    claims: [{ claim: 'zellij supports paneid actions', fact_ids: [ID_A] }],
    resolve, judges: three(FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap),
  })
  assert.equal(r.admitted.length, 1)
  assert.equal(r.rejected.length, 0)
})

test('A04 judges receive the RESOLVED FACTS, not just ids (the AC-1.c fix at runtime)', () => {
  let seen = null
  admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: [(cl, facts) => { seen = facts; return { supports: true } }], requiredVotes: 1 })
  assert.ok(Array.isArray(seen) && seen.length === 1)
  assert.equal(seen[0].excerpt, FACT_A.excerpt, 'the judge must be shown the EXCERPT, not only the id')
})

// --- consensus ---------------------------------------------------------------
test('A05 2-of-3 is the default threshold', () => assert.equal(DEFAULT_REQUIRED_VOTES, 2))

test('A06 2 of 3 supporting => admitted', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: three(FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysRefuse) })
  assert.equal(r.admitted.length, 1)
  assert.equal(r.admitted[0].votes, 2)
})

test('A07 1 of 3 supporting => refused by CONSENSUS', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: three(FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse) })
  assert.equal(r.rejected[0].rejected_by, REJECTED_BY.CONSENSUS)
  assert.equal(r.rejected[0].votes, 1)
})

test('A08 a SINGLE judge refusing is attributed to the ADVERSARY', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  assert.equal(r.rejected[0].rejected_by, REJECTED_BY.ADVERSARY)
})

test('A09 a judge that THROWS is not a vote in favour (fail closed)', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: three(FIXTURE_JUDGES.throws, FIXTURE_JUDGES.throws, FIXTURE_JUDGES.alwaysSupport) })
  assert.equal(r.admitted.length, 0)
  assert.match(r.rejected[0].why, /threw/)
})

test('A10 a judge returning a non-boolean/undefined does not count as support', () => {
  for (const bad of [undefined, null, {}, { supports: 'yes' }, { supports: 1 }]) {
    const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: [() => bad], requiredVotes: 1 })
    assert.equal(r.admitted.length, 0, JSON.stringify(bad))
  }
})

test('A11 ZERO judges is refused — no judges means no relevance gate', () => {
  assert.throws(() => admitClaims({ claims: [], resolve, judges: [] }), TypeError)
})

test('A12 malformed args fail closed rather than admitting by default', () => {
  assert.throws(() => admitClaims({ claims: 'no', resolve, judges: [FIXTURE_JUDGES.alwaysSupport] }), TypeError)
  assert.throws(() => admitClaims({ claims: [], resolve: null, judges: [FIXTURE_JUDGES.alwaysSupport] }), TypeError)
})

test('A13 a claim with NO fact_ids is refused by the resolver, not admitted', () => {
  const r = admitClaims({ claims: [{ claim: 'bare' }], resolve, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 })
  assert.equal(r.admitted.length, 0)
  assert.equal(r.rejected[0].rejected_by, REJECTED_BY.RESOLVER)
})

test('A14 a MIXED citation (one real, one fake) is refused by the resolver', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A, 'ffffffffffffffff'] }], resolve, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 })
  assert.equal(r.rejected[0].rejected_by, REJECTED_BY.RESOLVER)
  assert.match(r.rejected[0].why, /ffffffffffffffff/)
})

// --- the negative control end to end ----------------------------------------
test('A15 runNegativeControl produces a record that SATISFIES auditNegativeControl', () => {
  const nc = runNegativeControl({
    planted: { claim: 'paneid writes are proven safe', fact_ids: [ID_B] },
    resolve, judges: three(FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap),
  })
  assert.equal(nc.rejected, true)
  assert.deepEqual(auditNegativeControl(nc), [], `audit rejected: ${auditNegativeControl(nc).join('; ')}`)
})

test('A16 the control record validates against NEGATIVE_CONTROL_SCHEMA', () => {
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges: three(FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse) })
  const r = validate(NEGATIVE_CONTROL_SCHEMA, nc)
  assert.equal(r.valid, true, r.errors.join('; '))
})

test('A17 GOODHART GUARD: if the planted id does NOT resolve, the control FAILS the audit', () => {
  // The resolver would catch it, which demonstrates AC-2 and leaves relevance untested. The audit
  // must refuse to credit that as AC-7.
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: ['ffffffffffffffff'] }, resolve, judges: three(FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse) })
  assert.equal(nc.rejected_by, REJECTED_BY.RESOLVER)
  const v = auditNegativeControl(nc)
  assert.ok(v.length > 0, 'a resolver rejection must NOT satisfy AC-7')
  assert.match(v[0], /EXISTENCE checker/)
})

test('A18 if NOTHING refuses the planted claim the control FAILS (no gate exists)', () => {
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges: three(FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport) })
  assert.equal(nc.rejected, false)
  assert.ok(auditNegativeControl(nc).length > 0)
  assert.match(nc.why, /no relevance gate/)
})

test('A19 every attribution this module emits is a gate schemas.mjs calls a RELEVANCE judge', () => {
  assert.deepEqual(RELEVANCE_ATTRIBUTIONS, ['adversary', 'consensus'])
  for (const a of RELEVANCE_ATTRIBUTIONS) assert.ok(RELEVANCE_JUDGES.includes(a), a)
})

test('A20 the resolver attribution is NEVER in the relevance set (the two are disjoint here too)', () => {
  assert.ok(EXISTENCE_CHECKERS.includes(REJECTED_BY.RESOLVER))
  assert.ok(!RELEVANCE_JUDGES.includes(REJECTED_BY.RESOLVER))
})


// --- threshold boundaries: exact, not off-by-one ------------------------------
for (const [n, need, sup, expect] of [
  [3, 2, 2, 'admit'], [3, 2, 1, 'reject'], [3, 3, 3, 'admit'], [3, 3, 2, 'reject'],
  [3, 1, 1, 'admit'], [3, 1, 0, 'reject'], [1, 1, 1, 'admit'], [1, 1, 0, 'reject'],
  [5, 3, 3, 'admit'], [5, 3, 2, 'reject'], [2, 2, 2, 'admit'], [2, 2, 1, 'reject'],
]) {
  test(`B ${sup}/${n} supporting with threshold ${need} => ${expect}`, () => {
    const judges = Array.from({ length: n }, (_, i) => (i < sup ? FIXTURE_JUDGES.alwaysSupport : FIXTURE_JUDGES.alwaysRefuse))
    const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges, requiredVotes: need })
    assert.equal(r.admitted.length, expect === 'admit' ? 1 : 0)
    if (expect === 'admit') assert.equal(r.admitted[0].votes, sup)
    else assert.equal(r.rejected[0].votes, sup)
  })
}

test('C01 a threshold ABOVE the judge count THROWS rather than silently never admitting', () => {
  // STRENGTHENED. This previously asserted only that nothing was admitted — true, but it meant every
  // claim was rejected forever while the caller had no idea the panel was unsatisfiable. An
  // impossible threshold is a caller error, so it now fails loudly at the call instead of producing
  // an endless stream of plausible-looking rejections.
  assert.throws(
    () => admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 5 }),
    /exceeds the 1-judge panel/,
  )
})

test('C02 admitted records report votes AND panel size so a reader can judge the margin', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: three(FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysRefuse) })
  assert.equal(r.admitted[0].votes, 2)
  assert.equal(r.admitted[0].of, 3)
})

test('C03 a rejected record preserves the fact_ids that were cited', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_B] }], resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  assert.deepEqual(r.rejected[0].fact_ids, [ID_B])
})

test('C04 a resolver rejection reports votes:null (no relevance vote was taken)', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: ['ffffffffffffffff'] }], resolve, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 })
  assert.equal(r.rejected[0].votes, null, 'null distinguishes "not voted on" from "voted 0"')
})

test('C05 a consensus rejection reports votes:0, NOT null (it WAS voted on)', () => {
  const r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  assert.equal(r.rejected[0].votes, 0)
})

// --- batches: independence and completeness ----------------------------------
test('D01 a batch is partitioned with NO claim lost', () => {
  const claims = [
    { claim: 'zellij supports paneid actions', fact_ids: [ID_A] },
    { claim: 'unrelated assertion', fact_ids: [ID_B] },
    { claim: 'cites nothing real', fact_ids: ['ffffffffffffffff'] },
  ]
  const r = admitClaims({ claims, resolve, judges: three(FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap) })
  assert.equal(r.admitted.length + r.rejected.length, claims.length, 'every claim must land somewhere')
})

test('D02 each rejection in a batch keeps its OWN attribution', () => {
  const r = admitClaims({
    claims: [{ claim: 'x', fact_ids: ['ffffffffffffffff'] }, { claim: 'y', fact_ids: [ID_B] }],
    resolve, judges: three(FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse),
  })
  const by = r.rejected.map((x) => x.rejected_by)
  assert.ok(by.includes(REJECTED_BY.RESOLVER) && by.includes(REJECTED_BY.CONSENSUS), JSON.stringify(by))
})

test('D03 one claim being refused does not affect another claim s outcome', () => {
  const r = admitClaims({
    claims: [{ claim: 'bad', fact_ids: ['ffffffffffffffff'] }, { claim: 'zellij supports paneid actions', fact_ids: [ID_A] }],
    resolve, judges: three(FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap),
  })
  assert.equal(r.admitted.length, 1)
  assert.equal(r.admitted[0].claim, 'zellij supports paneid actions')
})

test('D04 an EMPTY batch yields empty results, not a throw', () => {
  // Panel validation legitimately runs BEFORE the batch is walked, so an empty batch still needs a
  // valid panel. Using the contractual 3-seat shape rather than an under-sized one.
  const r = admitClaims({ claims: [], resolve, judges: three(FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport) })
  assert.deepEqual(r.admitted, []); assert.deepEqual(r.rejected, [])
})

test('D05 a large batch is fully accounted for (no truncation or sampling)', () => {
  const claims = Array.from({ length: 200 }, (_, i) => ({ claim: `c${i}`, fact_ids: [i % 2 ? ID_A : 'ffffffffffffffff'] }))
  const r = admitClaims({ claims, resolve, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 })
  assert.equal(r.admitted.length + r.rejected.length, 200)
  assert.equal(r.admitted.length, 100)
})

test('D06 duplicate identical claims are each judged (no silent dedup that hides one)', () => {
  const c = { claim: 'same', fact_ids: [ID_A] }
  const r = admitClaims({ claims: [c, c, c], resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  assert.equal(r.rejected.length, 3)
})

// --- malformed / adversarial input -------------------------------------------
for (const [label, claim] of [
  ['null claim', null], ['undefined claim', undefined], ['string instead of object', 'c'],
  ['fact_ids as string', { claim: 'c', fact_ids: ID_A }], ['fact_ids null', { claim: 'c', fact_ids: null }],
  ['fact_ids empty array', { claim: 'c', fact_ids: [] }], ['no claim text', { fact_ids: [ID_A] }],
]) {
  test(`E ${label} is refused, never admitted, and does not throw`, () => {
    let r
    assert.doesNotThrow(() => { r = admitClaims({ claims: [claim], resolve, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 }) })
    assert.equal(r.admitted.length, 0, 'must not be admitted')
    assert.equal(r.rejected.length, 1, 'must be recorded as rejected, not dropped')
  })
}

test('E08 a resolver returning a malformed shape does not admit by default', () => {
  for (const bad of [{}, { resolved: null, unresolved: null }, { resolved: [] }]) {
    let r
    assert.doesNotThrow(() => { r = admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve: () => bad, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 }) })
    assert.equal(r.admitted.length, 0, JSON.stringify(bad))
  }
})

test('E09 a resolver that THROWS propagates rather than silently admitting', () => {
  assert.throws(() => admitClaims({ claims: [{ claim: 'c', fact_ids: [ID_A] }], resolve: () => { throw new Error('db down') }, judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 }))
})

test('E10 judges is not an array => TypeError (fail closed)', () => {
  assert.throws(() => admitClaims({ claims: [], resolve, judges: FIXTURE_JUDGES.alwaysSupport }), TypeError)
})

// --- fixture judges are themselves trustworthy -------------------------------
test('F01 alwaysRefuse never supports; alwaysSupport always does', () => {
  assert.equal(FIXTURE_JUDGES.alwaysRefuse('c', []).supports, false)
  assert.equal(FIXTURE_JUDGES.alwaysSupport('c', []).supports, true)
})

test('F02 throws-fixture actually throws (a fixture that silently passed would hide A09)', () => {
  assert.throws(() => FIXTURE_JUDGES.throws('c', []))
})

test('F03 tokenOverlap discriminates: shared token supports, none refuses', () => {
  assert.equal(FIXTURE_JUDGES.tokenOverlap('zellij panes', [{ text: 'zellij is a multiplexer' }]).supports, true)
  assert.equal(FIXTURE_JUDGES.tokenOverlap('zellij panes', [{ text: 'kubernetes scheduling' }]).supports, false)
})

test('F04 tokenOverlap ignores short tokens so stopwords cannot manufacture support', () => {
  assert.equal(FIXTURE_JUDGES.tokenOverlap('a of the is', [{ text: 'a of the is' }]).supports, false)
})

test('F05 tokenOverlap on an empty fact set refuses (no evidence cannot support)', () => {
  assert.equal(FIXTURE_JUDGES.tokenOverlap('anything', []).supports, false)
})

test('F06 tokenOverlap tolerates facts with no text field', () => {
  assert.doesNotThrow(() => FIXTURE_JUDGES.tokenOverlap('c', [{}]))
  assert.equal(FIXTURE_JUDGES.tokenOverlap('c', [{}]).supports, false)
})

test('F07 FIXTURE_JUDGES is frozen (a mutated fixture would silently rewrite every test)', () => {
  assert.ok(Object.isFrozen(FIXTURE_JUDGES))
})

// --- negative control record shape ------------------------------------------
test('G01 the control echoes the planted claim text verbatim', () => {
  const nc = runNegativeControl({ planted: { claim: 'exact text', fact_ids: [ID_B] }, resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  assert.equal(nc.planted, 'exact text')
})

test('G02 the control COPIES planted_fact_ids (caller mutation cannot rewrite the record)', () => {
  const ids = [ID_B]
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: ids }, resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  ids.push('ffffffffffffffff')
  assert.deepEqual(nc.planted_fact_ids, [ID_B])
})

test('G03 the why field is bounded so a runaway judge cannot bloat the receipt', () => {
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges: [() => ({ supports: false, why: 'x'.repeat(5000) })], requiredVotes: 1 })
  assert.ok(nc.why.length <= 1000)
})

test('G04 a single-judge control attributes to ADVERSARY and satisfies the audit', () => {
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  assert.equal(nc.rejected_by, 'adversary')
  assert.deepEqual(auditNegativeControl(nc), [])
})

test('G05 a panel control attributes to CONSENSUS and satisfies the audit', () => {
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges: three(FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse) })
  assert.equal(nc.rejected_by, 'consensus')
  assert.deepEqual(auditNegativeControl(nc), [])
})

test('G06 a control refused only because judges THREW still counts as a relevance refusal', () => {
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges: three(FIXTURE_JUDGES.throws, FIXTURE_JUDGES.throws, FIXTURE_JUDGES.throws) })
  assert.equal(nc.rejected, true)
  assert.ok(RELEVANCE_JUDGES.includes(nc.rejected_by))
})

test('G07 the control record round-trips through JSON unchanged (it goes into a receipt)', () => {
  const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges: [FIXTURE_JUDGES.alwaysRefuse], requiredVotes: 1 })
  assert.deepEqual(JSON.parse(JSON.stringify(nc)), nc)
})

test('G08 every audit-satisfying control also validates against the schema', () => {
  for (const judges of [[FIXTURE_JUDGES.alwaysRefuse], three(FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse)]) {
    const nc = runNegativeControl({ planted: { claim: 'c', fact_ids: [ID_B] }, resolve, judges, requiredVotes: 1 })
    assert.deepEqual(auditNegativeControl(nc), [])
    assert.equal(validate(NEGATIVE_CONTROL_SCHEMA, nc).valid, true)
  }
})



// --- explainAdmission: the API must localise its own failures (cmd3 spent 4 attempts) -----------
const EX = (over = {}) => ({ claim: { claim: 'zellij supports paneid actions', fact_ids: [ID_A] }, resolve, judges: three(FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport), ...over })

test('X01 explainAdmission reports a healthy claim as admitted with no gate', () => {
  const r = explainAdmission(EX())
  assert.equal(r.admitted, true)
  assert.equal(r.gate, null)
})
test('X02 explainAdmission names the RESOLVER for an unresolvable id', () => {
  const r = explainAdmission(EX({ claim: { claim: 'c', fact_ids: ['0123456789abcdef'] } }))
  assert.equal(r.admitted, false)
  assert.equal(r.gate, 'resolver')
  assert.match(r.reason, /resolve/)
})
test('X03 explainAdmission names the FULL-SCHEMA failure and the missing FIELD (cmd3 likely cause)', () => {
  const r = explainAdmission(EX({ resolve: () => ({ resolved: [{ fact_id: ID_A, text: 't' }], unresolved: [] }) }))
  assert.equal(r.admitted, false)
  assert.match(r.reason, /FACT_SCHEMA/)
  assert.match(r.reason, /source_url|content_sha256|trust_tier|excerpt/, 'must name the missing field, not just "invalid"')
})
test('X04 explainAdmission names the CONFIGURATION gate for an undersized default panel', () => {
  const r = explainAdmission(EX({ judges: [FIXTURE_JUDGES.alwaysSupport] }))
  assert.equal(r.gate, 'configuration')
  assert.match(r.reason, /panel|exceeds/)
})
test('X05 explainAdmission admits a single-judge panel when the threshold is EXPLICIT', () => {
  assert.equal(explainAdmission(EX({ judges: [FIXTURE_JUDGES.alwaysSupport], requiredVotes: 1 })).admitted, true)
})
test('X06 explainAdmission names the RELEVANCE gate when judges refuse on the merits', () => {
  const r = explainAdmission(EX({ judges: three(FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse) }))
  assert.equal(r.admitted, false)
  assert.ok(['adversary', 'consensus'].includes(r.gate), `attributed to ${r.gate}`)
})
test('X07 explainAdmission returns an ordered check trail, not just a verdict', () => {
  const r = explainAdmission(EX())
  assert.ok(Array.isArray(r.checks) && r.checks.length >= 5)
  assert.ok(r.checks.every((c) => typeof c.step === 'string' && typeof c.ok === 'boolean' && typeof c.detail === 'string'))
})
test('X08 explainAdmission survives a THROWING resolver and names it', () => {
  const r = explainAdmission(EX({ resolve: () => { throw new Error('db down') } }))
  assert.equal(r.admitted, false)
  assert.match(r.reason, /db down/)
})
test('X09 explainAdmission AGREES with admitClaims on every scenario (cannot drift)', () => {
  // The diagnosis reports on the ACTUAL decision rather than re-deriving one; if it could disagree it
  // would be a seventh seam in a repo that has already paid for six.
  const cases = [EX(), EX({ judges: three(FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse) }), EX({ claim: { claim: 'c', fact_ids: ['0123456789abcdef'] } })]
  for (const c of cases) {
    const x = explainAdmission(c)
    let real
    try { real = admitClaims({ claims: [c.claim], resolve: c.resolve, judges: c.judges, ...(c.requiredVotes !== undefined ? { requiredVotes: c.requiredVotes } : {}) }).admitted.length === 1 } catch { real = false }
    assert.equal(x.admitted, real, `explain says ${x.admitted}, admitClaims says ${real}`)
  }
})

// ═══ zen.28 — THE PANEL-POLICY VALIDATOR AND THE IDENTITY MARKER ════════════════════════════════
// `assertProductionSeats` was extracted from `admitClaimsProduction` so it can guard the RUNNER'S raw
// input. Before that, the runner re-keyed the caller's seats onto the canonical names and only then
// called the door, so the name check validated the runner's own normalisation and never fired.

const THREE = () => ({
  synthesizer: () => ({ supports: true, why: 's' }),
  adversary: () => ({ supports: true, why: 'a' }),
  independent_auditor: () => ({ supports: true, why: 'i' }),
})

test('Z28R a valid three-seat panel is accepted (returns undefined, throws nothing)', () => {
  assert.equal(assertProductionSeats(THREE()), undefined)
})

test('Z28R an array is refused — a panel is named, not positional', () => {
  assert.throws(() => assertProductionSeats([() => ({ supports: true })]), /keyed by seat name/)
})

test('Z28R null is refused', () => {
  assert.throws(() => assertProductionSeats(null), /keyed by seat name/)
})

test('Z28R wrong seat NAMES are refused even when the count is right', () => {
  // A panel of the right SIZE is not the same fact as a panel of the right SEATS.
  const s = { a: () => ({ supports: true }), b: () => ({ supports: true }), c: () => ({ supports: true }) }
  assert.throws(() => assertProductionSeats(s), /must be EXACTLY synthesizer, adversary, independent_auditor|must be EXACTLY adversary, independent_auditor, synthesizer/)
})

test('Z28R a FOURTH seat is refused (2-of-4 is not the declared policy)', () => {
  assert.throws(() => assertProductionSeats({ ...THREE(), extra: () => ({ supports: true }) }), /must be EXACTLY/)
})

test('Z28R a non-function seat is refused and NAMED in the message', () => {
  const s = THREE(); s.adversary = 'not a judge'
  assert.throws(() => assertProductionSeats(s), /seat 'adversary' is not a function/)
})

test('Z28R an undefined seat value is refused (a missing judge is not a judge)', () => {
  const s = THREE(); s.adversary = undefined
  assert.throws(() => assertProductionSeats(s), /seat 'adversary' is not a function/)
})

test('Z28R duplicate seat functions are refused', () => {
  const one = () => ({ supports: true })
  assert.throws(() => assertProductionSeats({ synthesizer: one, adversary: one, independent_auditor: one }),
    /the SAME function/)
})

test('Z28R the duplicate-seat message survives intact (no truncation)', () => {
  // Regression: an edit left this as `new TypeError(msg, extraString)`. TypeError's second argument is
  // an options object, so the explanatory half was SILENTLY DISCARDED — a guard whose message had
  // quietly lost the reason it exists. The message is part of the contract; assert its tail.
  const one = () => ({ supports: true })
  assert.throws(() => assertProductionSeats({ synthesizer: one, adversary: one, independent_auditor: one }),
    /none of the independence 2-of-3 is for/)
})

test('Z28R the caller label appears in the message, so a refusal names its boundary', () => {
  assert.throws(() => assertProductionSeats(null, 'runMission'), /^TypeError: runMission: /)
})

test('Z28R JUDGE_IDENTITY lets a WRAPPED duplicate still be caught', () => {
  // The runner must wrap seats to capture requests; a wrapper is a fresh object, so without an identity
  // marker one judge in three seats becomes three distinct functions and the check passes on a panel of one.
  const one = FIXTURE_JUDGES.tokenOverlap
  const wrap = (f) => {
    const w = (c, x) => f(c, x)
    Object.defineProperty(w, JUDGE_IDENTITY, { value: f[JUDGE_IDENTITY] ?? f, enumerable: false })
    return w
  }
  assert.equal(new Set([wrap(one), wrap(one), wrap(one)]).size, 3, 'wrappers ARE distinct objects — the hazard is real')
  assert.throws(() => assertProductionSeats({ synthesizer: wrap(one), adversary: wrap(one), independent_auditor: wrap(one) }),
    /the SAME function/, 'the check must see through the wrapper')
})

test('Z28R identity resolves through a DOUBLE wrap', () => {
  // Otherwise the marker only survives one layer and a second decorator reopens the hole.
  const one = FIXTURE_JUDGES.tokenOverlap
  const wrap = (f) => {
    const w = (c, x) => f(c, x)
    Object.defineProperty(w, JUDGE_IDENTITY, { value: f[JUDGE_IDENTITY] ?? f, enumerable: false })
    return w
  }
  const d = (f) => wrap(wrap(f))
  assert.throws(() => assertProductionSeats({ synthesizer: d(one), adversary: d(one), independent_auditor: d(one) }),
    /the SAME function/)
})

test('Z28R three GENUINELY distinct judges are accepted even if behaviourally identical', () => {
  // Distinctness is about independence of identity, not of behaviour — three separately-authored judges
  // that happen to agree are still three judges. Refusing them would over-tighten.
  assert.equal(assertProductionSeats({
    synthesizer: () => ({ supports: true, why: '1' }),
    adversary: () => ({ supports: true, why: '2' }),
    independent_auditor: () => ({ supports: true, why: '3' }),
  }), undefined)
})

test('Z28R the identity marker is NON-ENUMERABLE so it cannot leak into a record', () => {
  const one = FIXTURE_JUDGES.tokenOverlap
  const w = (c, x) => one(c, x)
  Object.defineProperty(w, JUDGE_IDENTITY, { value: one, enumerable: false })
  assert.equal(Object.keys(w).length, 0)
  assert.equal(JSON.stringify({ j: w }), '{}', 'a marker that serialises would end up in a receipt')
})

test('Z28R admitClaimsProduction pins 2-of-3 and declares it non-configurable', () => {
  const facts = [{ fact_id: 'a'.repeat(16), text: 'zellij pane addressing works', source_url: 'https://x/1', excerpt: 'zellij pane addressing works', content_sha256: 'b'.repeat(64), fetched_at: '2026-01-01T00:00:00Z', trust_tier: 'primary' }]
  const r = admitClaimsProduction({
    claims: [{ claim: 'zellij pane addressing works', fact_ids: [facts[0].fact_id] }],
    resolve: () => ({ resolved: facts, unresolved: [] }),
    seats: THREE(),
  })
  assert.equal(r.policy.required_votes, 2)
  assert.equal(r.policy.configurable, false)
  assert.deepEqual(r.policy.seats, ['synthesizer', 'adversary', 'independent_auditor'])
  assert.equal(r.admitted.length, 1)
})

test('Z28R admitClaimsProduction has NO requiredVotes parameter to override', () => {
  // A pinned policy that accepts a threshold argument is not pinned. Passing one must be inert.
  const facts = [{ fact_id: 'c'.repeat(16), text: 'x', source_url: 'https://x/2', excerpt: 'x', content_sha256: 'd'.repeat(64), fetched_at: '2026-01-01T00:00:00Z', trust_tier: 'primary' }]
  const call = (extra) => admitClaimsProduction({
    claims: [{ claim: 'x', fact_ids: [facts[0].fact_id] }],
    resolve: () => ({ resolved: facts, unresolved: [] }),
    seats: {
      synthesizer: () => ({ supports: true, why: '1' }),
      adversary: () => ({ supports: false, why: '2' }),
      independent_auditor: () => ({ supports: false, why: '3' }),
    },
    ...extra,
  })
  const strict = call({})
  const attempted = call({ requiredVotes: 1 })
  assert.equal(strict.admitted.length, 0, '1 supporting vote must not clear a 2-of-3 panel')
  assert.equal(attempted.admitted.length, 0, 'and an injected requiredVotes must not lower the bar')
  assert.equal(attempted.policy.required_votes, 2)
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`relevance.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('relevance.test.mjs OK — AC-7 runtime mechanism asserted with INJECTED judges')
