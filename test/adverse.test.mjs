/**
 * ADVERSE PROBE — vendored from Zen's independent adversarial probe (R16 item 2).
 *
 * ATTRIBUTION: the probe body is Zen's, authored against commit bad3176 and delivered as
 * `Orchestrator/handshake/receipts/ssl2-zen-bad3176-adverse.{mjs,out}`. It is vendored here VERBATIM
 * in substance so it runs under `test/gate-from-sha.sh` on every commit rather than being a one-off
 * artifact that decays. CMD1 R16 made it MERGE-BLOCKING; R11 ratified that an unfixed adverse probe
 * may sit RED in the tree provided it is declared expected-RED and blocks the merge.
 *
 * WHY VENDOR IT RATHER THAN SUMMARISE IT: a findings list in a receipt is a claim about the past.
 * An executable probe in the gate is a claim about HEAD, re-decided on every run. Three times this
 * sprint a finding was reported against a sha and was already stale (or already fixed) by the time
 * it was read — including two of mine. This removes that failure mode for this finding set.
 *
 * IMPORTANT — this suite reports its own DEFECT COUNT and exits non-zero while any defect remains.
 * It is expected to be RED until the remaining defects are closed. A green run here is a real
 * milestone, not a formality; do NOT weaken a row to reach it. Each row is a named, independently
 * meaningful assertion — deleting one silently reduces coverage while the count still looks like
 * progress.
 *
 * Run: node test/adverse.test.mjs
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
// Resolve the repo root from THIS file so the probe works both in-tree and inside a
// `git archive` extraction (the gate-from-sha path). argv[2] still overrides.
const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
const F = await import(pathToFileURL(join(root, 'lib/facts.mjs')))
const R = await import(pathToFileURL(join(root, 'lib/receipt.mjs')))
const S = await import(pathToFileURL(join(root, 'lib/stack.mjs')))
const V = await import(pathToFileURL(join(root, 'lib/validate.mjs')))
const SC = await import(pathToFileURL(join(root, 'lib/schemas.mjs')))
const C = await import(pathToFileURL(join(root, 'lib/canonical.mjs')))
const sha = (s) => createHash('sha256').update(s).digest('hex')
const rows = []
const rec = (id, observed, expected, detail='') => rows.push({ id, observed, expected, detail, pass: Object.is(observed, expected) })
const thrown = (fn) => { try { fn(); return false } catch { return true } }
const gates = () => ({ refusals: [], stage_failures: [], fabricated: [], unreachable: [], lane_breakers: [], adjudicated: [] })
const mkFact = (excerpt='alpha beta') => { const source_url='https://example.test/a'; return { fact_id:F.mintFactId(source_url,excerpt), text:'alpha supports beta', source_url, excerpt, content_sha256:'a'.repeat(64), trust_tier:'primary' } }

rec('AC4-finalOutcome-empty-default-nonok', R.finalOutcome({}).outcome === 'ok', false, R.finalOutcome({}).reason)
rec('AC4-seal-empty-default-nonok', R.sealReceipt({mission:'m',gates:{}}).core.outcome === 'ok', false)
const ungatedDir=mkdtempSync(join(tmpdir(),'ssl2-bad-ungated-')); R.writeReceipt(ungatedDir,R.buildReceipt({mission:'m',outcome:'ok'})); rec('AC4-ungated-build-verifier-refuses',R.verifyReceipt(ungatedDir).ok,false,R.verifyReceipt(ungatedDir).reason)

const ledger=F.createLedger(), fact=mkFact(); ledger.add(fact); const evidence=F.evidenceHash(ledger)
const sealed=R.sealReceipt({mission:'m',evidence_sha256:evidence,gates:gates()},{run_id:'run-1'},{requireAllGates:true})
rec('CRIT1-sealed-can-stack',S.canStack(sealed).ok,true,S.canStack(sealed).reason)
rec('CRIT1-sealed-provenance',Boolean(S.stackProvenance(sealed).error),false,JSON.stringify(S.stackProvenance(sealed)))
rec('CRIT2-root-parity',S.evidenceLedgerHash([fact]),evidence)
rec('CRIT2-root-enforced',S.verifyEvidenceLedger({core:{evidence_sha256:evidence}},[fact]).ok,true)

const runDir=mkdtempSync(join(tmpdir(),'ssl2-bad-run-')); const adapted={...sealed,outcome:sealed.core.outcome,run_id:sealed.envelope.run_id,evidence_sha256:evidence}
writeFileSync(join(runDir,'receipt.json'),JSON.stringify(adapted)); writeFileSync(join(runDir,'facts.jsonl'),`${JSON.stringify(fact)}\n`); writeFileSync(join(runDir,'void.jsonl'),`${JSON.stringify({fact_id:fact.fact_id,reason:'contradicted',stage:'adversary',observed_at:'2026-01-01T00:00:00Z',claim:'adverse'})}\n`)
const opened=S.openUpstream(runDir,{now:()=> '2026-01-01T00:00:00Z'}); rec('CRIT3-upstream-void-propagated',opened.ok?opened.voided.length:-1,1,JSON.stringify(opened))

const nfd='cafe\u0301', nfdFact=mkFact(nfd); rec('A9-canonical-NFD-accepted',S.verifyFactAddress(nfdFact).ok,true,JSON.stringify(S.verifyFactAddress(nfdFact)))
const rawFact={...nfdFact,fact_id:sha(`${nfdFact.source_url}\n${nfd}`).slice(0,16)}; rec('A9-raw-NFD-refused',S.verifyFactAddress(rawFact).ok,false,JSON.stringify(S.verifyFactAddress(rawFact)))
const noText={...mkFact()}; delete noText.text; rec('VALIDATION-missing-text-not-inherited',S.inheritFacts([noText],{now:()=> '2026-01-01T00:00:00Z'}).facts?.length??-1,0)

const l2=F.createLedger(), f2=mkFact('void target'); l2.add(f2); rec('R2-decoy-void-id-refused',thrown(()=>l2.voidFact(f2.fact_id,{fact_id:'b'.repeat(16),reason:'contradicted',stage:'adversary',observed_at:'2026-01-01T00:00:00Z',claim:'x'})),true)
const protoFact=JSON.parse(JSON.stringify(mkFact('proto')).replace(/}$/,',"__proto__":{"x":1}}')); const pv=V.validate(SC.FACT_SCHEMA,protoFact); const pl=F.createLedger(); rec('FACT-proto-schema-refused',pv.valid,false); rec('FACT-proto-ledger-refused',thrown(()=>pl.add(protoFact)),true)
rec('OUTCOME-proto-gate-nonok',R.finalOutcome(JSON.parse('{"refusals":[],"stage_failures":[],"fabricated":[],"unreachable":[],"lane_breakers":[],"__proto__":7}')).outcome==='ok',false)
rec('OUTCOME-unknown-collapses-enum',C.worseOutcome('ok','nonsense'),'refused')
rec('CANON-Date-refused',thrown(()=>C.canonicalJson(new Date(0))),true); rec('CANON-RegExp-refused',thrown(()=>C.canonicalJson(/x/)),true); rec('CANON-sparse-refused',thrown(()=>C.canonicalJson(new Array(2))),true)

for(const r of rows) console.log(`${r.pass?'EXPECTED':'DEFECT'} ${r.id}: observed=${JSON.stringify(r.observed)} expected=${JSON.stringify(r.expected)}${r.detail?` :: ${r.detail}`:''}`)
const defects=rows.filter(r=>!r.pass)
// The reported count is BOUND to the adjudication moment (R22). Reading `rows.length` again after
// the report let a row appended LATER inflate the gate's count while never being adjudicated: the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number,
// and the gate consumes the count.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${SSL2_ADJUDICATED}`); process.exitCode=defects.length?1:0

// --- gate integration: report a machine-readable count like every other suite ---------------
console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
console.log(`adverse.test.mjs — ROWS=${SSL2_ADJUDICATED} EXPECTED=${SSL2_ADJUDICATED - defects.length} DEFECTS=${defects.length}`)
if (defects.length) {
  console.error(`\nEXPECTED-RED: ${defects.length} adverse defect(s) remain open (R11 carve-out; MERGE-BLOCKING per R16).`)
  for (const d of defects) console.error(`  - ${d.id}`)
}
