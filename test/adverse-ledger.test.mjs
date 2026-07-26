/**
 * ADVERSE PROBE (adverse-ledger) — vendored from Zen, R23(d).
 *
 * ATTRIBUTION: probe body is Zen's (ssl2-zen-dcec3be-ledger-record-adverse.mjs). Vendored so it runs under
 * test/gate-from-sha.sh on every commit. Expected-RED per R11 while open; MERGE-BLOCKING per R16.
 * Any adaptation is limited to REPORTING and is declared inline — never to a predicate.
 */
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-dcec3be-ledger-record-adverse.mjs <extracted-root>')
const R = await import(pathToFileURL(join(root, 'lib/run.mjs')))
const url = 'https://example.test/ledger', excerpt = 'ledger result evidence'
const fixtures = { [url]: { body: 'body', content_sha256: 'a'.repeat(64) } }
const yes = () => ({ supports: true })
const outDir = mkdtempSync(join(tmpdir(), 'ssl2-ledger-record-'))
const result = await R.runMission({ mission: 'ledger result record', clusters: [{ key: 'lane', queries: ['q'] }], fetchImpl: R.offlineFetch(fixtures), judges: [yes, yes, yes], plan: [{ url, cluster: 'lane', claim: 'ledger result evidence', excerpt }], outDir, offline: true, runId: 'ledger-record', now: () => '2026-01-01T00:00:00.000Z', ledgerUrl: 'not-a-valid-url' })
const disk = JSON.parse(readFileSync(join(result.dir, 'receipt.json'), 'utf8'))
const sidecar = join(result.dir, 'ledger-result.json')
const recorded = disk.envelope?.ledger ?? (existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, 'utf8')).ledger : undefined)
const rows = [{ id: 'RUNNER-PERSISTS-WFE2-FAILSOFT-RESULT-VERBATIM', pass: recorded === result.ledger, detail: JSON.stringify({ returned: result.ledger, persisted: recorded, envelope: disk.envelope, sidecar_exists: existsSync(sidecar) }) }]
for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((r) => !r.pass)
// Count BOUND to the adjudication moment (R22) and EMITTED, because gate-from-sha refuses a suite
// that will not state its count — my own rule, and I omitted the line when vendoring these three.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0
console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
