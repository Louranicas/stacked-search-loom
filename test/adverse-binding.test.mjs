/**
 * ADVERSE PROBE (adverse-binding) — vendored from Zen, R23(d).
 *
 * ATTRIBUTION: probe body is Zen's (ssl2-zen-dcec3be-source-binding-adverse.mjs). Vendored so it runs under
 * test/gate-from-sha.sh on every commit. Expected-RED per R11 while open; MERGE-BLOCKING per R16.
 * Any adaptation is limited to REPORTING and is declared inline — never to a predicate.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-dcec3be-source-binding-adverse.mjs <extracted-root>')
const R = await import(pathToFileURL(join(root, 'lib/run.mjs')))
const url = 'https://example.test/source-binding'; const body = 'actual source body contains no claimed span'; const excerpt = 'fabricated verbatim span not present'
const claimedHash = 'a'.repeat(64); const actualHash = createHash('sha256').update(body).digest('hex')
const yes = () => ({ supports: true })
const result = await R.runMission({ mission: 'source binding', clusters: [{ key: 'lane', queries: ['q'] }], fetchImpl: R.offlineFetch({ [url]: { body, content_sha256: claimedHash } }), judges: [yes, yes, yes], plan: [{ url, cluster: 'lane', claim: 'unsupported source claim', excerpt }], outDir: mkdtempSync(join(tmpdir(), 'ssl2-source-binding-')), offline: true, runId: 'source-binding', now: () => '2026-01-01T00:00:00.000Z' })
const factsRaw = readFileSync(join(result.dir, 'facts.jsonl'), 'utf8').trim()
const fact = factsRaw ? JSON.parse(factsRaw.split('\n')[0]) : null
const rows = [
  { id: 'RUNNER-RECOMPUTES-CONTENT-HASH-FROM-FETCHED-BODY', pass: result.outcome !== 'ok' || fact?.content_sha256 === actualHash, detail: JSON.stringify({ outcome: result.outcome, stored: fact?.content_sha256, actual: actualHash }) },
  { id: 'RUNNER-REFUSES-EXCERPT-ABSENT-FROM-FETCHED-BODY', pass: result.outcome !== 'ok' || (typeof fact?.excerpt === 'string' && body.includes(fact.excerpt)), detail: JSON.stringify({ outcome: result.outcome, body, excerpt: fact?.excerpt }) },
  { id: 'RUNNER-NONOK-ON-SOURCE-BINDING-CONTRADICTION', pass: result.outcome !== 'ok', detail: JSON.stringify({ outcome: result.outcome, gates: result.receipt.core.gates, fact }) },
]
for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((r) => !r.pass)
// Count BOUND to the adjudication moment (R22) and EMITTED, because gate-from-sha refuses a suite
// that will not state its count — my own rule, and I omitted the line when vendoring these three.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0
console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
