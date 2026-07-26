/**
 * ADVERSE PROBE (adverse-receipt) — vendored from Zen/cmd3, R19 supplementary set.
 *
 * ATTRIBUTION: probe body is theirs (ssl2-zen-3a5d9ed-receipt-adverse.mjs). Vendored so it runs under
 * test/gate-from-sha.sh on every commit rather than decaying as a one-off artifact. Expected-RED per
 * R11 while its defects are open; MERGE-BLOCKING per R16/R17.
 *
 * Any adaptation is limited to REPORTING (throw-safety, count emission) and is declared inline —
 * never to a predicate.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-3a5d9ed-receipt-adverse.mjs <extracted-root>')
const R = await import(pathToFileURL(join(root, 'lib/receipt.mjs')))
const rows = []
const rec = (id, pass, detail) => rows.push({ id, pass, detail })
const malformedCounts = (v) => ({ refusals: v, stage_failures: v, fabricated: v, unreachable: v, lane_breakers: v, adjudicated: 0 })
for (const v of [-1, 0.5]) {
  const result = R.finalOutcome(malformedCounts(v), { requireAllGates: true })
  rec(`RECEIPT-MALFORMED-COUNT-${String(v)}-NONOK`, result.outcome !== 'ok', JSON.stringify(result))
}
let sealRefused = false
try { R.sealReceipt({ mission: 'm', gates: malformedCounts(-1) }, {}, { requireAllGates: true }) } catch { sealRefused = true }
rec('RECEIPT-SEAL-REFUSES-MALFORMED-COUNTS', sealRefused, 'sealReceipt accepted negative counts and normalised them to zero' )
const noOutcome = R.buildReceipt({ mission: 'm' })
const dir = mkdtempSync(join(tmpdir(), 'ssl2-no-outcome-'))
R.writeReceipt(dir, noOutcome)
const verified = R.verifyReceipt(dir)
rec('RECEIPT-VERIFY-REQUIRES-OUTCOME', verified.ok === false, JSON.stringify(verified))
for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((r) => !r.pass)
// The reported count is BOUND to the adjudication moment (R22): reading `rows.length` again later
// let a row appended AFTER the report inflate the gate's count while never being adjudicated — the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
