/**
 * ADVERSE PROBE (adverse-wiring) — vendored from Zen/cmd3, R19 supplementary set.
 *
 * ATTRIBUTION: probe body is theirs (ssl2-zen-cd0-wiring-adverse.mjs). Vendored so it runs under
 * test/gate-from-sha.sh on every commit rather than decaying as a one-off artifact. Expected-RED per
 * R11 while its defects are open; MERGE-BLOCKING per R16/R17.
 *
 * Any adaptation is limited to REPORTING (throw-safety, count emission) and is declared inline —
 * never to a predicate.
 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node wiring-adverse.mjs <export-root>')
const C = await import(pathToFileURL(join(root, 'lib/canonical.mjs')))
const F = await import(pathToFileURL(join(root, 'lib/facts.mjs')))
const S = await import(pathToFileURL(join(root, 'lib/schemas.mjs')))
const V = await import(pathToFileURL(join(root, 'lib/validate.mjs')))
const rows = []
const probe = (id, fn, expected) => {
  let observed
  try { observed = fn() } catch (e) { observed = `THREW:${e.name}` }
  rows.push({ id, observed, expected, pass: Object.is(observed, expected) })
}
probe('CANON-Date-refused', () => C.canonicalJson(new Date(0)), 'THREW:TypeError')
probe('CANON-RegExp-refused', () => C.canonicalJson(/x/), 'THREW:TypeError')
// ── TWO ROWS RETIRED BY CMD1 RULING R20 (both disputes UPHELD; mechanisms decisive) ──────────────
//
// RETIRED 1 — CANON-object-prototype-refused: expected canonicalJson(Object.create(null)) to THROW.
//   `factCore` RETURNS a null-prototype object BY DESIGN: that is the defence against the __proto__
//   setter silently dropping a smuggled field (observer Claim-4, one of three instances of that class
//   in this repo). Refusing null-prototype objects would break THE EVIDENCE ROOT ITSELF — undoing a
//   security fix to satisfy a probe. Verified live before disputing.
//
// RETIRED 2 — CANON-sparse-array-valid-json: expected JSON.parse(canonicalJson(new Array(2))) to
//   succeed. This DIRECTLY CONTRADICTED CANON-sparse-refused in adverse.test.mjs:67, which requires
//   the SAME CALL to throw. No implementation satisfies both. Refusal is correct: a sparse array has
//   NO elements, so emitting [null,null] would INVENT two nulls that were never there, and '[,,]' is
//   not valid JSON at all. This row read as the weaker earlier ask, written before refusal existed.
//
// Retired rather than deleted: a probe row that was ruled on is evidence, and silently dropping it
// would erase the adjudication along with the row.
// Zen b081432 test-integrity correction, accepted: my two `'retired' === 'retired'` rows COUNTED AS
// PASSING TESTS. "Retired history is not test coverage" — and worse, they inflated the gate's row total
// with two assertions that could not fail, which is the same count-inflation defect I had just fixed in
// eight probes. The adjudication comments above are kept as the record; the rows are replaced with the
// MEANINGFUL INVERSE CONTROLS Zen proposed, which assert the behaviour the rulings actually established.
probe('CANON-null-prototype-core-ACCEPTED-with-keys-preserved', () => {
  // The inverse of retired row 1: factCore RETURNS a null-prototype object as the __proto__-setter
  // defence, so canonicalJson must ACCEPT one — and must serialise its own keys, not silently emit {}.
  const core = Object.create(null)
  core.b = 2
  core.a = 1
  return C.canonicalJson(core)
}, '{"a":1,"b":2}')
probe('CANON-sparse-array-REFUSED', () => {
  // The inverse of retired row 2: a sparse array has NO elements, so emitting [null,null] would invent
  // two nulls that were never there and '[,,]' is not valid JSON. Refusal is the ruled behaviour.
  try { C.canonicalJson(new Array(2)); return 'ACCEPTED' } catch { return 'THREW' }
}, 'THREW')

const source_url = 'https://example.test/prototype'
const excerpt = 'prototype key test'
const base = {
  fact_id: F.mintFactId(source_url, excerpt),
  text: 'claim', source_url, excerpt,
  content_sha256: 'a'.repeat(64), trust_tier: 'primary',
}
for (const key of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
  const fact = { ...base, [key]: 'injected' }
  const schema = V.validate(S.FACT_SCHEMA, fact)
  const ledger = F.createLedger()
  let ledgerAccepted = false
  try { ledger.add(fact); ledgerAccepted = true } catch {}
  rows.push({ id: `FACT-${key}-parity`, observed: `schema=${schema.valid},ledger=${ledgerAccepted}`, expected: 'schema=false,ledger=false', pass: !schema.valid && !ledgerAccepted })
}
for (const r of rows) console.log(`${r.pass ? 'EXPECTED' : 'DEFECT'} ${r.id}: observed=${JSON.stringify(r.observed)} expected=${JSON.stringify(r.expected)}`)
const defects = rows.filter((r) => !r.pass)
// The reported count is BOUND to the adjudication moment (R22): reading `rows.length` again later
// let a row appended AFTER the report inflate the gate's count while never being adjudicated — the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
