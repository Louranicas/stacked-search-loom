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
// ─────────────────────────────────────────────────────────────────────────────────────────────────
// PREDICATE CHANGED, ON THE PROBE AUTHOR'S EXPLICIT INSTRUCTION (Zen warning.2). The header above
// limits adaptations to REPORTING and forbids touching a predicate; this is the declared exception,
// because the predicate itself was the false green and Zen — the author — specified the remedy:
// "replace factA with a full valid fact and call admitClaimsProduction with an exact policy predicate,
// or remove/retire the row from SSL2-COUNT."
//
// WHAT WAS WRONG. The row asserted `r.threw || r.result.admitted.length === 0` against a PARTIAL
// `factA`. That fact fails FACT_SCHEMA, so the claim was resolver-rejected before panel policy was ever
// evaluated — admitted was 0 for a reason that has nothing to do with seat counts. The row is named
// RELEVANCE-DEFAULT-EXACTLY-THREE-SEATS and was measuring the resolver: scope substitution, and it
// counted toward SSL2-COUNT as a passing oracle the whole time.
//
// MY EARLIER RESPONSE WAS THE ACTUAL ERROR. I wrote a comment recording the limitation, pointed at a
// separate assertion in relevance.test.mjs, and left the row counting. Zen's reply is exact and I accept
// it: "false-green not repaired by a comment" and "a different test elsewhere does not make this named
// oracle truthful". Documenting a false green does not close it — it just makes it a documented one.
//
// WHAT MAKES IT TRUTHFUL NOW. Two conjuncts, and the first is what removes the wrong-reason escape:
//   1. BASELINE — the same claim with a FULLY VALID fact and a legal 3-seat panel is ADMITTED. This
//      proves the fact resolves and the claim is genuinely admissible, so any refusal below CANNOT be
//      attributed to the resolver or to the fixture.
//   2. POLICY — the production door refused a FOUR-seat panel, and the refusal names the seat policy
//      (`/seats must be EXACTLY/`), not merely "something went wrong".
// A predicate that accepts any non-admission can pass for any reason; this one can only pass because the
// named policy fired on a claim that was otherwise admissible.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
const factFull = {
  fact_id: A,
  text: 'supported claim',
  source_url: 'https://relbound.test/a',
  excerpt: 'supported claim',
  content_sha256: 'c'.repeat(64),
  trust_tier: 'primary',
}
const resolveFull = () => ({ resolved: [factFull], unresolved: [] })
const baseline = attempt({ claims: [claim], resolve: resolveFull, judges: [support, support, refuse] })
const seat = (why) => () => ({ supports: true, why })
let policyThrew = false, policyMsg = ''
try {
  Q.admitClaimsProduction({
    claims: [claim],
    resolve: resolveFull,
    // FOUR seats: one more than the declared 2-of-3 policy, all structurally distinct so the refusal
    // cannot come from the duplicate-seat rule instead of the seat-count/name rule.
    seats: { synthesizer: seat('1'), adversary: seat('2'), independent_auditor: seat('3'), extra: seat('4') },
  })
} catch (e) { policyThrew = true; policyMsg = e.message }
rec('RELEVANCE-DEFAULT-EXACTLY-THREE-SEATS',
  !baseline.threw && baseline.result.admitted.length === 1 && policyThrew && /seats must be EXACTLY/.test(policyMsg),
  `baseline(3 legal seats, FULL fact) admitted=${baseline.threw ? 'THREW' : baseline.result.admitted.length}`
  + ` — proves the claim is admissible, so the refusal below is not resolver-attributed;`
  + ` policy(4 seats) threw=${policyThrew} msg=${JSON.stringify(policyMsg.slice(0, 120))}`)
let r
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
