#!/usr/bin/env node
/**
 * SSL2 admission diagnostic — "why was my claim not admitted?", answered gate by gate.
 *
 * WHY THIS EXISTS
 * ---------------
 * CMD3 spent FOUR diagnostic attempts on `admitted === 0` for a fact that was schema-complete,
 * correctly minted and correctly addressed, then stopped and handed off. `lib/relevance.mjs` grew
 * `explainAdmission` in response — and that function has been sitting there unreachable, because using
 * it still meant writing a harness that imports the library, builds a resolver closure and threads a
 * judge panel. A blocked verifier could not run the thing built to unblock them.
 *
 * That is the exact defect this repo keeps finding one layer out each time: `lib/run.mjs` existed and
 * nothing called it; `bin/ssl2-run.mjs` was called and nothing tested it; `explainAdmission` was tested
 * and nothing exposed it. Each fix left the next layer open. So this is the front door for it.
 *
 * WHAT IT DOES NOT DO
 * -------------------
 * It does not judge relevance. It reports which GATE a claim stops at and why, using the same walk in
 * the same order as `admitClaims`, so its answer cannot drift from the real decision. Judges default to
 * a permissive fixture panel precisely so a `not admitted` result isolates the RESOLVER and SCHEMA
 * gates — the ones a fixture author actually gets wrong. If the input clears every gate up to the vote,
 * that is the finding: the problem is the judges, not the fact.
 *
 * Usage:
 *   ssl2-explain.mjs <input.json>        diagnose one claim
 *   ssl2-explain.mjs -                  read the same JSON from stdin
 *   ssl2-explain.mjs --self-test        run the built-in worked example
 *   ssl2-explain.mjs --help
 *
 * Input shape (facts are the ledger the resolver draws from):
 *   { "claim": {"claim": "...", "fact_ids": ["<16 hex>"]}, "facts": [ <FACT_SCHEMA object>, ... ] }
 *
 * Exit codes: 0 = the claim WOULD be admitted; 1 = it would not (the normal diagnostic result);
 * 2 = bad usage or unreadable input. A non-admission is not a tool failure, but it is a distinct exit
 * so a script can branch on it.
 */

import { readFileSync } from 'node:fs'
import { explainAdmission, FIXTURE_JUDGES, PRODUCTION_SEATS } from '../lib/relevance.mjs'
import { FACT_SCHEMA } from '../lib/schemas.mjs'
import { validate } from '../lib/validate.mjs'
import { mintFactId } from '../lib/facts.mjs'

/**
 * A deliberately PERMISSIVE panel of three distinct judges. Relevance is not what this tool
 * diagnoses — if every structural gate passes, the caller learns the fact reaches a judge and the
 * remaining question is the judges' own verdict.
 */
const DIAGNOSTIC_JUDGES = [
  () => ({ supports: true, why: 'diagnostic: permissive seat 1' }),
  () => ({ supports: true, why: 'diagnostic: permissive seat 2' }),
  () => ({ supports: true, why: 'diagnostic: permissive seat 3' }),
]

/** The worked example, used by --self-test and as the shape the help text points at. */
const EXAMPLE = (() => {
  const url = 'https://zellij.dev/documentation/cli-actions'
  const excerpt = 'The --pane-id flag addresses a pane directly'
  return {
    claim: { claim: 'zellij can address a pane by id', fact_ids: [mintFactId(url, excerpt)] },
    facts: [{
      fact_id: mintFactId(url, excerpt),
      text: 'zellij can address a pane by id',
      source_url: url,
      excerpt,
      content_sha256: 'a'.repeat(64),
      fetched_at: '2026-07-26T00:00:00Z',
      trust_tier: 'primary',
    }],
  }
})()

const HELP = `usage: ssl2-explain.mjs <input.json | -> [--json]
       ssl2-explain.mjs --self-test

Reports which admission gate a claim stops at, and why.

input JSON:
  {
    "claim": { "claim": "<text>", "fact_ids": ["<16 lowercase hex>"] },
    "facts": [ { fact_id, text, source_url, excerpt, content_sha256, trust_tier, fetched_at? } ]
  }

exit: 0 = would be admitted | 1 = would not | 2 = bad usage

THE TWO CAUSES THAT ACCOUNT FOR MOST FIXTURE FAILURES, neither of which is hash semantics:
  1. FACT_SCHEMA sets additionalProperties:false. ANY extra field on a fact — body, url, cluster,
     id, observed_at — fails validation, and the claim is then refused by the RESOLVER gate even
     though all six required fields are present. "Schema-complete" means exactly these keys, no more.
  2. trust_tier must be one of the declared TRUST_TIERS. A plausible-looking value is still a failure.

content_sha256 is checked as a 64-hex PATTERN only. Nothing verifies what it hashes, so
excerpt-hash-vs-body-hash CANNOT be the reason a claim fails to reach a judge. It is documented as the
full fetched body; that is a contract for readers, not an enforced check.

fact_id must be sha256(source_url + "\\n" + normaliseExcerpt(excerpt))[:16]. A hand-rolled sha256 that
skips normaliseExcerpt (NFC compose, collapse whitespace runs, trim) produces an id that does not
address its own content — the single most common minting error.`

function fail(msg, code = 2) {
  console.error(msg)
  process.exit(code)
}

const args = process.argv.slice(2)
const wantJson = args.includes('--json')
const positional = args.filter((a) => !a.startsWith('--'))

if (args.includes('--help') || args.includes('-h') || (positional.length === 0 && !args.includes('--self-test'))) {
  console.log(HELP)
  process.exit(args.includes('--help') || args.includes('-h') ? 0 : 2)
}

let input
if (args.includes('--self-test')) {
  input = EXAMPLE
} else {
  const src = positional[0]
  let raw
  try {
    raw = src === '-' ? readFileSync(0, 'utf8') : readFileSync(src, 'utf8')
  } catch (e) {
    fail(`cannot read ${src === '-' ? 'stdin' : src}: ${e.message}`)
  }
  try {
    input = JSON.parse(raw)
  } catch (e) {
    fail(`input is not valid JSON: ${e.message}`)
  }
}

if (input === null || typeof input !== 'object' || Array.isArray(input)) {
  fail('input must be a JSON object with `claim` and `facts`')
}
if (input.claim === null || typeof input.claim !== 'object') {
  fail('input.claim must be an object: { "claim": "<text>", "fact_ids": [...] }')
}
const facts = Array.isArray(input.facts) ? input.facts : []

// Report schema verdicts on EVERY supplied fact before the walk, not just the first failure. A caller
// fixing one field at a time re-runs once per field; a caller shown all of them fixes the fixture once.
// This is the same reason `explainAdmission` returns every check rather than short-circuiting silently.
const factReport = facts.map((f) => {
  const errors = validate(FACT_SCHEMA, f).errors
  const extra = f !== null && typeof f === 'object' && !Array.isArray(f)
    ? Object.keys(f).filter((k) => !Object.prototype.hasOwnProperty.call(FACT_SCHEMA.properties, k))
    : []
  const expectedId = typeof f?.source_url === 'string' && typeof f?.excerpt === 'string'
    ? mintFactId(f.source_url, f.excerpt)
    : null
  return {
    fact_id: f?.fact_id ?? null,
    schema_ok: errors.length === 0,
    errors,
    unknown_fields: extra,
    id_addresses_own_content: expectedId === null ? null : expectedId === f.fact_id,
    expected_fact_id: expectedId,
  }
})

// The resolver mirrors what a real runner does: return the cited facts that exist, and name the rest
// unresolved. Written here rather than taken from the caller so the diagnosis measures the FACT, not a
// resolver the caller may also have got wrong.
const byId = new Map(facts.filter((f) => typeof f?.fact_id === 'string').map((f) => [f.fact_id, f]))
const resolve = (ids) => ({
  resolved: ids.map((i) => byId.get(i)).filter((f) => f !== undefined),
  unresolved: ids.filter((i) => !byId.has(i)),
})

const result = explainAdmission({ claim: input.claim, resolve, judges: DIAGNOSTIC_JUDGES })

if (wantJson) {
  console.log(JSON.stringify({ ...result, facts: factReport, judges: 'permissive diagnostic panel of 3' }, null, 2))
  process.exit(result.admitted ? 0 : 1)
}

console.log(`ADMITTED: ${result.admitted}`)
console.log(`GATE    : ${result.gate ?? '(none — cleared every gate)'}`)
console.log(`REASON  : ${result.reason}`)
console.log('\nGATE WALK (same order as admitClaims):')
for (const c of result.checks) {
  console.log(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.step}`)
  if (!c.ok) console.log(`         ${c.detail}`)
}
console.log('\nSUPPLIED FACTS:')
if (factReport.length === 0) console.log('  (none — a claim with no facts to resolve cannot reach a judge)')
for (const f of factReport) {
  console.log(`  ${f.fact_id ?? '<no fact_id>'}  schema=${f.schema_ok ? 'OK' : 'FAIL'}`)
  if (f.unknown_fields.length > 0) {
    console.log(`    UNKNOWN FIELDS: ${f.unknown_fields.join(', ')}`)
    console.log('    FACT_SCHEMA is additionalProperties:false — an extra field fails the whole fact,')
    console.log('    and the claim is then refused by the RESOLVER gate despite all six required fields.')
  }
  for (const e of f.errors.slice(0, 5)) console.log(`    ${e}`)
  if (f.id_addresses_own_content === false) {
    console.log(`    ID MISMATCH: fact_id should be ${f.expected_fact_id}`)
    console.log('    = sha256(source_url + "\\n" + normaliseExcerpt(excerpt))[:16]. A hand-rolled sha256')
    console.log('    that skipped normaliseExcerpt is the usual cause.')
  }
}
if (result.admitted) {
  console.log(`\nThis claim reaches the judges. The panel above is PERMISSIVE, so admission here means the`)
  console.log(`structural gates are clear and any real refusal is a relevance verdict from your own seats`)
  console.log(`(${PRODUCTION_SEATS.join(', ')}), not a fixture defect.`)
}
process.exit(result.admitted ? 0 : 1)
