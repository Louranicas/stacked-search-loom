/**
 * ADVERSE PROBE (adverse-voidq) — vendored from Zen/cmd3, R19 supplementary set.
 *
 * ATTRIBUTION: probe body is theirs (ssl2-zen-f92242f-void-quarantine-adverse.mjs). Vendored so it runs under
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
if (!root) throw new Error('usage: node ssl2-zen-f92242f-void-quarantine-adverse.mjs <extracted-root>')
const F = await import(pathToFileURL(join(root, 'lib/facts.mjs')))
const R = await import(pathToFileURL(join(root, 'lib/receipt.mjs')))
const S = await import(pathToFileURL(join(root, 'lib/stack.mjs')))
const C = await import(pathToFileURL(join(root, 'lib/canonical.mjs')))
const source_url = 'https://example.test/quarantine', excerpt = 'quarantine evidence'
const fact = { fact_id: F.mintFactId(source_url, excerpt), text: 'quarantine evidence', source_url, excerpt, content_sha256: 'a'.repeat(64), trust_tier: 'primary' }
const gates = { refusals: [], stage_failures: [], fabricated: [], unreachable: [], lane_breakers: [], adjudicated: [] }
const receipt = R.sealReceipt({ mission: 'q', evidence_sha256: C.evidenceRoot([fact]), void_count: 1, gates }, { run_id: 'q-run' }, { requireAllGates: true })
const make = (line) => { const d = mkdtempSync(join(tmpdir(), 'ssl2-q-')); writeFileSync(join(d, 'receipt.json'), JSON.stringify(receipt)); writeFileSync(join(d, 'facts.jsonl'), `${JSON.stringify(fact)}\n`); writeFileSync(join(d, 'void.jsonl'), `${line}\n`); return d }
const prefix = 'a'.repeat(2100)
const dx = make(`${prefix}X`), dy = make(`${prefix}Y`)
const ix = S.ingestUpstreamVoids(dx, { run_id: 'q-run' }), iy = S.ingestUpstreamVoids(dy, { run_id: 'q-run' })
const opened = S.openUpstream(dx)
const q = ix.quarantined[0]
const rows = [
  { id: 'VOID-QUARANTINE-FULL-IDENTITY', pass: typeof q?.raw_sha256 === 'string' && q.raw_sha256.length === 64 && Number.isInteger(q.raw_bytes), detail: JSON.stringify(q) },
  { id: 'VOID-QUARANTINE-DISTINGUISHES-DISTINCT-LINES', pass: JSON.stringify(ix.quarantined[0]) !== JSON.stringify(iy.quarantined[0]), detail: `x=${JSON.stringify(ix.quarantined[0])}; y=${JSON.stringify(iy.quarantined[0])}` },
  { id: 'VOID-QUARANTINE-PROPAGATES-MACHINE-RECORD', pass: Array.isArray(opened.upstream_voids?.quarantined_records) && opened.upstream_voids.quarantined_records.length === 1, detail: JSON.stringify(opened) },
]
for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((r) => !r.pass)
// The reported count is BOUND to the adjudication moment (R22): reading `rows.length` again later
// let a row appended AFTER the report inflate the gate's count while never being adjudicated — the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
