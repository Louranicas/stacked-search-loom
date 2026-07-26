/**
 * ADVERSE PROBE (root) — vendored from Zen, R17.
 *
 * ATTRIBUTION: probe body is Zen's (ssl2-zen-82b5f17-root-adverse.mjs), authored against 82b5f17.
 * Vendored so it runs under test/gate-from-sha.sh on every commit rather than decaying as a one-off
 * artifact. Expected-RED per R11 while its defects are open; MERGE-BLOCKING per R16/R17.
 *
 * These rows target MY OWN modules. Every one is a claim about HEAD, re-decided each run.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.argv[2] ?? new URL('..', import.meta.url).pathname
if (!root) throw new Error('usage: node ssl2-zen-82b5f17-root-adverse.mjs <extracted-root>')
const F = await import(pathToFileURL(join(root, 'lib/facts.mjs')))
const S = await import(pathToFileURL(join(root, 'lib/stack.mjs')))
const C = await import(pathToFileURL(join(root, 'lib/canonical.mjs')))

const source_url = 'https://example.test/root'
const excerpt = 'root evidence'
const fact = {
  fact_id: F.mintFactId(source_url, excerpt),
  text: 'root evidence text',
  source_url,
  excerpt,
  content_sha256: 'a'.repeat(64),
  trust_tier: 'primary',
}
const goodRoot = C.evidenceRoot([fact])
const dir = mkdtempSync(join(tmpdir(), 'ssl2-root-adverse-'))
writeFileSync(join(dir, 'facts.jsonl'), `${JSON.stringify(fact)}\n`)
writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
  outcome: 'ok',
  run_id: 'root-adverse',
  evidence_sha256: '0'.repeat(64),
}))

const opened = S.openUpstream(dir, { now: () => '2026-01-01T00:00:00Z' })
const tierVariant = { ...fact, trust_tier: 'secondary' }
const rootAB = C.evidenceRoot([fact, tierVariant])
const rootBA = C.evidenceRoot([tierVariant, fact])
const rows = [
  {
    id: 'ROOT-MISMATCH-REFUSES-OPEN',
    pass: opened.ok === false,
    detail: `openUpstream.ok=${opened.ok}; ledger_check.ok=${opened.ledger_check?.ok}; good=${goodRoot}; declared=${'0'.repeat(64)}`,
  },
  {
    id: 'ROOT-SAME-ID-TIE-ORDER-INDEPENDENT',
    pass: rootAB === rootBA,
    detail: `AB=${rootAB}; BA=${rootBA}`,
  },
  {
    id: 'ROOT-NONARRAY-REFUSED',
    pass: (() => { try { C.evidenceRoot(null); return false } catch { return true } })(),
    // VENDORING NOTE (declared, not silent): the `pass` predicate above is Zen's, UNCHANGED. Only
    // this detail string is adapted — it called evidenceRoot(null) UNGUARDED, so once the function
    // began correctly refusing, the probe crashed instead of recording its own PASS. The assertion
    // was right; its reporting could not observe the refusal it asked for.
    detail: (() => { try { return `nullRoot=${C.evidenceRoot(null)}` } catch (e) { return `REFUSED: ${e.message}` } })(),
  },
  {
    id: 'ROOT-MALFORMED-ELEMENT-REFUSED',
    pass: (() => { try { C.evidenceRoot([null]); return false } catch { return true } })(),
    // Same adaptation, same reason. Predicate unchanged.
    detail: (() => { try { return `nullElementRoot=${C.evidenceRoot([null])}` } catch (e) { return `REFUSED: ${e.message}` } })(),
  },
]
for (const row of rows) console.log(`${row.pass ? 'EXPECTED' : 'DEFECT'} ${row.id} :: ${row.detail}`)
const defects = rows.filter((row) => !row.pass)
// The reported count is BOUND to the adjudication moment (R22): reading `rows.length` again later
// let a row appended AFTER the report inflate the gate's count while never being adjudicated — the
// SUMMARY said 0/19 while the count said 20. A count read after the decision is a different number.
const SSL2_ADJUDICATED = rows.length
console.log(`SUMMARY defects=${defects.length}/${rows.length}`)
process.exitCode = defects.length ? 1 : 0

console.log(`\nSSL2-COUNT ${SSL2_ADJUDICATED}`)
console.log(`adverse-root.test.mjs — ROWS=${rows.length} DEFECTS=${rows.filter((r)=>!r.pass).length}`)
