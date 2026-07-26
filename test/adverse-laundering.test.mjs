/**
 * ADVERSE PROBE (adverse-laundering) — vendored from Zen, R23(d).
 *
 * ATTRIBUTION: probe body is Zen's (ssl2-zen-dcec3be-runner-laundering-adverse.mjs). Vendored so it runs under
 * test/gate-from-sha.sh on every commit. Expected-RED per R11 while open; MERGE-BLOCKING per R16.
 * Any adaptation is limited to REPORTING and is declared inline — never to a predicate.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-dcec3be-runner-laundering-adverse.mjs <extracted-root>')
const Run = await import(pathToFileURL(join(root, 'lib/run.mjs')))
const F = await import(pathToFileURL(join(root, 'lib/facts.mjs')))
const R = await import(pathToFileURL(join(root, 'lib/receipt.mjs')))
const C = await import(pathToFileURL(join(root, 'lib/canonical.mjs')))
const parent = mkdtempSync(join(tmpdir(), 'ssl2-launder-')); const upstream = join(parent, 'upstream')
const uurl = 'https://example.test/upstream', uexcerpt = 'upstream partial evidence'
const ufact = { fact_id: F.mintFactId(uurl, uexcerpt), text: 'upstream partial evidence', source_url: uurl, excerpt: uexcerpt, content_sha256: 'a'.repeat(64), trust_tier: 'primary' }
const ugates = { refusals: [], stage_failures: [{ stage: 'verify', detail: 'partial upstream' }], fabricated: [], unreachable: [], lane_breakers: [], adjudicated: [] }
const ureceipt = R.sealReceipt({ mission: 'partial upstream', evidence_sha256: C.evidenceRoot([ufact]), void_count: 0, gates: ugates }, { run_id: 'partial-upstream' }, { requireAllGates: true })
R.writeReceipt(upstream, ureceipt); writeFileSync(join(upstream, 'facts.jsonl'), `${JSON.stringify(ufact)}\n`); writeFileSync(join(upstream, 'void.jsonl'), '')
const url = 'https://example.test/downstream', excerpt = 'healthy downstream evidence'; const yes = () => ({ supports: true })
const result = await Run.runMission({ mission: 'downstream', clusters: [{ key: 'lane', queries: ['q'] }], fetchImpl: Run.offlineFetch({ [url]: { body: excerpt, content_sha256: 'b'.repeat(64) } }), judges: [yes, yes, yes], plan: [{ url, cluster: 'lane', claim: 'healthy downstream evidence', excerpt }], fromRun: upstream, outDir: join(parent, 'runs'), offline: true, runId: 'downstream', now: () => '2026-01-01T00:00:00.000Z' })
const rows = [
  { id: 'RUNNER-DOES-NOT-LAUNDER-PARTIAL-UPSTREAM-TO-OK', pass: result.outcome !== 'ok', detail: JSON.stringify({ outcome: result.outcome, gates: result.receipt.core.gates, stacked_from_evidence: result.receipt.core.stacked_from_evidence }) },
  { id: 'RUNNER-PERSISTS-UPSTREAM-OUTCOME-CAP', pass: result.receipt.core.stacked_from_outcome === 'partial' || result.receipt.core.outcome === 'partial', detail: JSON.stringify(result.receipt.core) },
]
for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((r) => !r.pass)
// Count BOUND to the adjudication moment (R22) and EMITTED, because gate-from-sha refuses a suite
// that will not state its count — my own rule, and I omitted the line when vendoring these three.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0
console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
