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
probe('CANON-object-prototype-refused', () => C.canonicalJson(Object.create(null)), 'THREW:TypeError')
probe('CANON-sparse-array-valid-json', () => { JSON.parse(C.canonicalJson(new Array(2))); return true }, true)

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
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${rows.length}`)
