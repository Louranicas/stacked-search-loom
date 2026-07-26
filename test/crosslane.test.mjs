// CROSS-LANE CONFORMANCE — the defect class no single lane can see.
// facts.mjs and receipt.mjs each carry their OWN canonicalJson (I authorised the duplicate to keep
// the lanes unserialised). If they disagree by even one byte, evidence_sha256 and the receipt core
// hash are computed under different rules and AC-5 reproducibility is broken ACROSS modules while
// every module's own suite stays green.
import * as F from '../lib/facts.mjs'
import * as R from '../lib/receipt.mjs'

const cases = [
  { name: 'flat, keys reversed', a: { b: 2, a: 1 }, b: { a: 1, b: 2 } },
  { name: 'nested reorder', a: { z: { y: 1, x: 2 }, a: 3 }, b: { a: 3, z: { x: 2, y: 1 } } },
  { name: 'array order is semantic', a: { xs: [1, 2, 3] }, b: { xs: [1, 2, 3] } },
  { name: 'unicode value', a: { k: 'café é' }, b: { k: 'café é' } },
  { name: 'empty object / array', a: { o: {}, r: [] }, b: { o: {}, r: [] } },
  { name: 'null and false', a: { n: null, f: false }, b: { n: null, f: false } },
  { name: 'numeric-ish keys', a: { 10: 'a', 2: 'b' }, b: { 2: 'b', 10: 'a' } },
  { name: 'deep nesting', a: { a: { b: { c: { d: [{ f: 1, e: 2 }] } } } }, b: { a: { b: { c: { d: [{ e: 2, f: 1 }] } } } } },
]

let mismatch = 0
console.log('case                          facts.mjs === receipt.mjs ?')
console.log('-'.repeat(72))
for (const c of cases) {
  let fa, ra, ok
  try { fa = F.canonicalJson(c.a); ra = R.canonicalJson(c.a) } catch (e) { fa = `THREW ${e.message}`; ra = '' }
  ok = fa === ra
  // also assert each is key-order-independent within itself
  let selfF = false, selfR = false
  try { selfF = F.canonicalJson(c.a) === F.canonicalJson(c.b) } catch {}
  try { selfR = R.canonicalJson(c.a) === R.canonicalJson(c.b) } catch {}
  if (!ok || !selfF || !selfR) mismatch++
  console.log(`${c.name.padEnd(29)} ${ok ? 'MATCH' : 'DIVERGE'}   facts-stable=${selfF} receipt-stable=${selfR}`)
  if (!ok) { console.log(`    facts  : ${String(fa).slice(0, 90)}`); console.log(`    receipt: ${String(ra).slice(0, 90)}`) }
}
console.log('-'.repeat(72))
console.log(`SSL2-COUNT ${cases.length}`)
console.log(mismatch === 0
  ? 'CONFORMANT — the two independent implementations agree on every case.'
  : `DIVERGENT — ${mismatch} case(s). evidence_sha256 and receipt core hash are NOT computed under the same rules.`)
process.exit(mismatch === 0 ? 0 : 1)
