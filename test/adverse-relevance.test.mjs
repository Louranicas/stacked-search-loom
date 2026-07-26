/**
 * ADVERSE PROBE (relevance) — vendored from Zen, R17.
 *
 * ATTRIBUTION: probe body is Zen's (ssl2-zen-82b5f17-relevance-adverse.mjs), authored against 82b5f17.
 * Vendored so it runs under test/gate-from-sha.sh on every commit rather than decaying as a one-off
 * artifact. Expected-RED per R11 while its defects are open; MERGE-BLOCKING per R16/R17.
 *
 * These rows target MY OWN modules. Every one is a claim about HEAD, re-decided each run.
 */
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-82b5f17-relevance-adverse.mjs <extracted-root>')
const Q = await import(pathToFileURL(join(root, 'lib/relevance.mjs')))
const ids = ['aaaaaaaaaaaaaaaa']
const fact = { fact_id: 'bbbbbbbbbbbbbbbb', text: 'supporting text', excerpt: 'supporting text' }
const claim = { claim: 'supporting claim', fact_ids: ids }
const support = Q.FIXTURE_JUDGES.alwaysSupport
const refuse = Q.FIXTURE_JUDGES.alwaysRefuse
// VENDORING NOTE (declared, not silent): this helper is Zen's, adapted ONLY to be throw-safe.
// Every row asserts `defect: admitted(...)` — i.e. the defect exists IF the claim was admitted. Once
// admitClaims began correctly REFUSING these configurations by throwing, the unguarded call crashed
// the probe instead of recording its own PASS. A throw is not an admission, so it is `false` here:
// the assertion's meaning is preserved exactly, only its ability to observe a refusal is repaired.
const admitted = (args) => { try { return Q.admitClaims(args).admitted.length === 1 } catch { return false } }
const rows = [
  {
    id: 'RELEVANCE-ZERO-THRESHOLD-REFUSES',
    defect: admitted({ claims: [claim], resolve: () => ({ resolved: [fact], unresolved: [] }), judges: [refuse, refuse, refuse], requiredVotes: 0 }),
    detail: '0/3 refusing judges admitted at requiredVotes=0',
  },
  {
    id: 'RELEVANCE-NULL-THRESHOLD-REFUSES',
    defect: admitted({ claims: [claim], resolve: () => ({ resolved: [fact], unresolved: [] }), judges: [refuse, refuse, refuse], requiredVotes: null }),
    detail: '0/3 refusing judges admitted at requiredVotes=null',
  },
  {
    id: 'RELEVANCE-REQUIRES-THREE-SEATS',
    defect: admitted({ claims: [claim], resolve: () => ({ resolved: [fact], unresolved: [] }), judges: [support, support] }),
    detail: '2/2 panel admitted despite binding 2-of-3 synthesizer/adversary/independent-auditor contract',
  },
  {
    id: 'RELEVANCE-RESOLVER-ID-CORRESPONDENCE',
    defect: admitted({ claims: [claim], resolve: () => ({ resolved: [fact], unresolved: [] }), judges: [support, support, refuse] }),
    detail: `claim cites ${ids[0]} but resolver returned ${fact.fact_id}; admission did not verify correspondence`,
  },
  {
    id: 'RELEVANCE-RESOLVED-FACT-SHAPE',
    defect: admitted({ claims: [claim], resolve: () => ({ resolved: [{}], unresolved: [] }), judges: [support, support, refuse] }),
    detail: 'schema-empty resolved object admitted as evidence when injected judges supported it',
  },
]
for (const row of rows) console.log(`${row.defect ? 'DEFECT' : 'EXPECTED'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((row) => row.defect)
// The reported count is BOUND to the adjudication moment (R22): reading `rows.length` again later
// let a row appended AFTER the report inflate the gate's count while never being adjudicated — the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
// DERIVED FROM THE SAME ARRAY THAT SETS THE EXIT CODE.
// This line read `rows.filter((r) => !r.pass).length`. These rows carry `defect:` and have NO `pass`
// field, so `!r.pass` was ALWAYS true and the line ALWAYS printed DEFECTS=rows.length — a defect
// counter that structurally could not report zero. It sat beside a correct `SUMMARY defects=0/5` and
// rc=0, so the GATE read the right number while a human read `DEFECTS=5 GREEN` and could not tell
// which to believe. Found while executing the re-probe cmd1.zen.ruling.9 ordered.
// Same class as the printed-vs-gating mismatch R25(1) was about: a number nobody derives from the
// decision is decoration, and decoration next to a verdict is worse than no number at all.
console.log(`adverse-relevance.test.mjs — ROWS=${rows.length} DEFECTS=${defects.length}`)
