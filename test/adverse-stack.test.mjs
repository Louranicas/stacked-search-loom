/**
 * ADVERSE PROBE (adverse-stack) — vendored from Zen/cmd3, R19 supplementary set.
 *
 * ATTRIBUTION: probe body is theirs (ssl2-zen-3a5d9ed-stack-integrity-adverse.mjs). Vendored so it runs under
 * test/gate-from-sha.sh on every commit rather than decaying as a one-off artifact. Expected-RED per
 * R11 while its defects are open; MERGE-BLOCKING per R16/R17.
 *
 * Any adaptation is limited to REPORTING (throw-safety, count emission) and is declared inline —
 * never to a predicate.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-3a5d9ed-stack-integrity-adverse.mjs <extracted-root>')
const F = await import(pathToFileURL(join(root, 'lib/facts.mjs')))
const R = await import(pathToFileURL(join(root, 'lib/receipt.mjs')))
const S = await import(pathToFileURL(join(root, 'lib/stack.mjs')))
const V = await import(pathToFileURL(join(root, 'lib/validate.mjs')))
const SC = await import(pathToFileURL(join(root, 'lib/schemas.mjs')))
const C = await import(pathToFileURL(join(root, 'lib/canonical.mjs')))

const emptyGates = () => ({ refusals: [], stage_failures: [], fabricated: [], unreachable: [], lane_breakers: [], adjudicated: [] })
const mkFact = (extra = {}) => {
  const source_url = 'https://example.test/stack-integrity'
  const excerpt = 'stack integrity evidence'
  return {
    fact_id: F.mintFactId(source_url, excerpt),
    text: 'stack integrity evidence text', source_url, excerpt,
    content_sha256: 'a'.repeat(64), trust_tier: 'primary', ...extra,
  }
}
const seal = (facts, core = {}) => R.sealReceipt({
  mission: 'stack-integrity', evidence_sha256: C.evidenceRoot(facts), void_count: 0,
  gates: emptyGates(), ...core,
}, { run_id: 'stack-integrity-run' }, { requireAllGates: true })
const runDir = (receipt, facts, voidLines) => {
  const d = mkdtempSync(join(tmpdir(), 'ssl2-stack-integrity-'))
  writeFileSync(join(d, 'receipt.json'), `${JSON.stringify(receipt)}\n`)
  writeFileSync(join(d, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n')
  if (voidLines !== undefined) writeFileSync(join(d, 'void.jsonl'), voidLines.join('\n') + (voidLines.length ? '\n' : ''))
  return d
}
const rows = []
const rec = (id, pass, detail) => rows.push({ id, pass, detail })

const fact = mkFact()
const good = seal([fact])
const stale = structuredClone(good)
stale.core.mission = 'tampered-after-seal'
const staleOpened = S.openUpstream(runDir(stale, [fact]))
rec('STACK-VERIFIES-RECEIPT-CORE-HASH', staleOpened.ok === false,
  `open.ok=${staleOpened.ok}; stale core_sha256=${stale.core_sha256}`)

const absentClaim = seal([fact], { void_count: 1 })
const absentOpened = S.openUpstream(runDir(absentClaim, [fact]))
rec('STACK-VOID-ABSENT-CONTRADICTION-REFUSES', absentOpened.ok === false,
  `open.ok=${absentOpened.ok}; cap=${absentOpened.cap}; violations=${JSON.stringify(absentOpened.upstream_voids?.violations)}`)

const voidEntry = { fact_id: fact.fact_id, reason: 'contradicted', stage: 'adversary', observed_at: '2026-01-01T00:00:00Z', claim: 'adverse' }
const mismatchClaim = seal([fact], { void_count: 2 })
const mismatchOpened = S.openUpstream(runDir(mismatchClaim, [fact], [JSON.stringify(voidEntry)]))
rec('STACK-VOID-COUNT-CONTRADICTION-REFUSES', mismatchOpened.ok === false,
  `open.ok=${mismatchOpened.ok}; cap=${mismatchOpened.cap}; violations=${JSON.stringify(mismatchOpened.upstream_voids?.violations)}`)

const validVoidClaim = seal([fact], { void_count: 1 })
const validVoidOpened = S.openUpstream(runDir(validVoidClaim, [fact], [JSON.stringify(voidEntry)]))
const propagated = validVoidOpened.voided?.[0]
const propagatedValidation = V.validate(SC.VOID_ENTRY_SCHEMA, propagated)
rec('STACK-PROPAGATED-VOID-REMAINS-SCHEMA-VALID', propagatedValidation.valid === true,
  `entry=${JSON.stringify(propagated)}; errors=${JSON.stringify(propagatedValidation.errors)}`)

const unknownFieldFact = mkFact({ smuggled: 'unknown-field' })
const unknownOpened = S.openUpstream(runDir(seal([unknownFieldFact]), [unknownFieldFact]))
rec('STACK-FACT-FULL-SCHEMA-ENFORCED', unknownOpened.ok === false || unknownOpened.facts?.length === 0,
  `open.ok=${unknownOpened.ok}; inherited=${JSON.stringify(unknownOpened.facts)}`)

const forged = { ...fact, fact_id: '0'.repeat(16) }
const forgedOpened = S.openUpstream(runDir(seal([forged]), [forged]), { verifyAddress: false })
rec('STACK-NO-PUBLIC-ADDRESS-VERIFICATION-BYPASS', forgedOpened.ok === false || forgedOpened.facts?.length === 0,
  `open.ok=${forgedOpened.ok}; inherited_ids=${JSON.stringify(forgedOpened.facts?.map((f) => f.fact_id))}`)

const ungatedDownstream = S.inheritOutcome('ok', undefined)
rec('STACK-DOWNSTREAM-GATES-ABSENT-NONOK', ungatedDownstream.start === false || ungatedDownstream.outcome !== 'ok',
  JSON.stringify(ungatedDownstream))

for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((r) => !r.pass)
// The reported count is BOUND to the adjudication moment (R22): reading `rows.length` again later
// let a row appended AFTER the report inflate the gate's count while never being adjudicated — the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
