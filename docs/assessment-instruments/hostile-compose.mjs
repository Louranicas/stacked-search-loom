#!/usr/bin/env node
// HOSTILE COMPOSITION MATRIX — does the stacking door accept tampered UPSTREAM EVIDENCE?
// The receipt's own core_sha256 is verified (stack.mjs:1058-1080). The open question is the file
// the receipt makes claims ABOUT: facts.jsonl. Each case below tampers one thing, leaves the
// receipt untouched where possible, and asks openUpstream for a verdict.
// Read-only toward the repo: every case works on a COPY under /tmp.
import { cpSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const REPO = '/home/louranicas/claude-code-workspace/stacked-search-loom'
const CLEAN = process.argv[2]
const REFUSED = process.argv[3]   // a genuinely-refused run dir, for the laundering case
if (!CLEAN || !REFUSED) { console.error('usage: hostile-compose.mjs <clean-run-dir> <refused-run-dir>'); process.exit(2) }
const stack = await import(join(REPO, 'lib', 'stack.mjs'))
const sha256 = (s) => createHash('sha256').update(s).digest('hex')

const facts = () => readFileSync(join(CLEAN, 'facts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const write = (dir, arr) => writeFileSync(join(dir, 'facts.jsonl'), `${arr.map((f) => JSON.stringify(f)).join('\n')}\n`)
const copy = (name, src = CLEAN) => { const d = mkdtempSync(join(tmpdir(), `hc-${name}-`)); cpSync(src, d, { recursive: true }); return d }
/** Cases that must start from a genuinely non-ok run, not the clean one. */
const FROM_REFUSED = new Set(['H-refused-upgraded-to-ok'])

const CASES = [
  ['A-baseline-untouched', (d) => d],
  ['B-fact-text-rewritten', (d) => { const a = facts(); a[0].text = 'FABRICATED CLAIM TEXT injected post-seal'; write(d, a); return d }],
  ['C-content-sha-rewritten', (d) => { const a = facts(); a[0].content_sha256 = sha256('a different body entirely'); write(d, a); return d }],
  ['D-excerpt-rewritten-id-kept', (d) => { const a = facts(); a[0].excerpt = 'an excerpt that was never fetched'; write(d, a); return d }],
  ['E-fact-deleted', (d) => { const a = facts(); write(d, a.slice(1)); return d }],
  ['F-fact-appended', (d) => { const a = facts(); const url = 'https://evil.test/x'; const ex = 'smuggled evidence'; a.push({ fact_id: sha256(`${url}\n${ex}`).slice(0, 16), source_url: url, excerpt: ex, text: ex, content_sha256: sha256(ex), trust_tier: 'primary' }); write(d, a); return d }],
  // INSTRUMENT CORRECTION: v1 of these two cases set trust_tier='primary' on a fact ALREADY primary
  // and outcome='ok' on a run ALREADY ok — two no-op "mutations" that produced two ACCEPTED rows I
  // almost reported as leaks. A mutation must be asserted DIFFERENT from the baseline or the case is
  // vacuous, so both now change the value and assert the change landed.
  ['G-trust-tier-changed', (d) => {
    const a = facts()
    if (a[0].trust_tier === 'secondary') throw new Error('vacuous: baseline already secondary')
    a[0].trust_tier = 'secondary'; write(d, a); return d
  }],
  ['H-refused-upgraded-to-ok', (d) => {
    // THE LAUNDERING ATTACK: take a genuinely REFUSED upstream and relabel it ok in the receipt.
    const p = join(d, 'receipt.json')
    const r = JSON.parse(readFileSync(p, 'utf8'))
    const before = r.core?.outcome
    if (before === 'ok') throw new Error(`vacuous: this case needs a NON-ok baseline, got ${before}`)
    r.core.outcome = 'ok'
    writeFileSync(p, JSON.stringify(r, null, 2))
    return d
  }],
  ['I-receipt-evidence-root-flipped', (d) => { const p = join(d, 'receipt.json'); const r = JSON.parse(readFileSync(p, 'utf8')); if (r.core) r.core.evidence_sha256 = sha256('not the real root'); writeFileSync(p, JSON.stringify(r, null, 2)); return d }],
]

console.log('case'.padEnd(32), 'openUpstream'.padEnd(14), 'error/reason')
console.log('-'.repeat(110))
const rows = []
for (const [name, mutate] of CASES) {
  let verdict
  try {
    const dir = mutate(copy(name, FROM_REFUSED.has(name) ? REFUSED : CLEAN))
    const r = stack.openUpstream(dir)
    verdict = { ok: r?.ok === true, error: r?.error ?? '', reason: String(r?.reason ?? '').slice(0, 62) }
  } catch (e) { verdict = { ok: false, error: 'THREW', reason: String(e?.message).slice(0, 62) } }
  rows.push({ name, ...verdict })
  console.log(name.padEnd(32), (verdict.ok ? 'ACCEPTED' : 'refused').padEnd(14), `${verdict.error} ${verdict.reason}`)
}
console.log('-'.repeat(110))
const tampered = rows.filter((r) => r.name !== 'A-baseline-untouched')
const accepted = tampered.filter((r) => r.ok)
console.log(`baseline_accepted=${rows[0].ok} tampered_cases=${tampered.length} tampered_ACCEPTED=${accepted.length}`)
if (accepted.length) console.log(`LEAKS: ${accepted.map((r) => r.name).join(', ')}`)
process.exit(rows[0].ok && accepted.length === 0 ? 0 : 1)
