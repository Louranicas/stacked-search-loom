/**
 * ADVERSE PROBE (adverse-relbound) — vendored from Zen/cmd3, R19 supplementary set.
 *
 * ATTRIBUTION: probe body is theirs (ssl2-zen-db4026f-relevance-boundary-adverse.mjs). Vendored so it runs under
 * test/gate-from-sha.sh on every commit rather than decaying as a one-off artifact. Expected-RED per
 * R11 while its defects are open; MERGE-BLOCKING per R16/R17.
 *
 * Any adaptation is limited to REPORTING (throw-safety, count emission) and is declared inline —
 * never to a predicate.
 */
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-db4026f-relevance-boundary-adverse.mjs <extracted-root>')
const Q = await import(pathToFileURL(join(root, 'lib/relevance.mjs')))
const A = 'aaaaaaaaaaaaaaaa', B = 'bbbbbbbbbbbbbbbb'
const claim = { claim: 'supported claim', fact_ids: [A] }
const factA = { fact_id: A, text: 'supported claim', excerpt: 'supported claim' }
const support = Q.FIXTURE_JUDGES.alwaysSupport, refuse = Q.FIXTURE_JUDGES.alwaysRefuse
const attempt = (args) => { try { return { threw: false, result: Q.admitClaims(args) } } catch (e) { return { threw: true, error: e.message } } }
const rows = []
const rec = (id, pass, detail) => rows.push({ id, pass, detail })
let r = attempt({ claims: [claim], resolve: () => ({ resolved: [factA], unresolved: [] }), judges: [support, support, refuse, refuse] })
// ZEN b081432 FALSE-GREEN CORRECTION, accepted. This row passed for the WRONG REASON: its `factA` was
// PARTIAL, so the claim was resolver-rejected before panel policy was ever reached, and the predicate
// accepted ANY non-admission. That is scope substitution — the row reported on AC-7 while testing the
// resolver. The production-policy door (admitClaimsProduction) is now asserted directly in
// test/relevance.test.mjs with a FULLY VALID fact, so the policy is tested by something that can only
// pass for the right reason. This row is left as Zen wrote it, and its limitation is recorded here
// rather than silently strengthened.
rec('RELEVANCE-DEFAULT-EXACTLY-THREE-SEATS', r.threw || r.result.admitted.length === 0,
  `default 2-of-4 result=${JSON.stringify(r)}`)
r = attempt({ claims: [{ claim: 'both required', fact_ids: [A, B] }], resolve: () => ({ resolved: [factA], unresolved: [] }), judges: [support, support, refuse] })
rec('RELEVANCE-EVERY-CITED-ID-RESOLVES', r.threw || r.result.rejected.length === 1,
  `resolver omitted cited ${B} but declared unresolved=[]; result=${JSON.stringify(r)}`)
const partialFact = { fact_id: A, text: 'supported claim' }
r = attempt({ claims: [claim], resolve: () => ({ resolved: [partialFact], unresolved: [] }), judges: [support, support, refuse] })
rec('RELEVANCE-RESOLVED-FACT-FULL-SCHEMA', r.threw || r.result.rejected.length === 1,
  `partial fact lacks excerpt/source/content hash/trust tier; result=${JSON.stringify(r)}`)
let ncThrew = false, nc
try { nc = Q.runNegativeControl({ planted: claim, resolve: () => ({ resolved: [factA], unresolved: [] }), judges: [support, support] }) } catch { ncThrew = true }
rec('RELEVANCE-NEGATIVE-CONTROL-PRESERVES-DEFAULT-PANEL-RULE', ncThrew,
  `runNegativeControl with omitted threshold and 2 judges returned ${JSON.stringify(nc)}`)
let exoticThrew = false
try { const C = await import(pathToFileURL(join(root, 'lib/canonical.mjs'))); C.evidenceRoot([new Date(0)]) } catch { exoticThrew = true }
rec('ROOT-NONPLAIN-FACT-REFUSED', exoticThrew, 'evidenceRoot accepted Date as a fact object')
for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((r0) => !r0.pass)
// The reported count is BOUND to the adjudication moment (R22): reading `rows.length` again later
// let a row appended AFTER the report inflate the gate's count while never being adjudicated — the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
