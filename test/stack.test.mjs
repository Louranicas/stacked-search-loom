/**
 * SSL2 stacking tests — the composition contract under adversarial input.
 *
 * Run:  node test/stack.test.mjs      Exit: 0 = all pass, 1 = any failure.
 * No framework, no dependencies. Fixture run directories are built in `os.tmpdir()` and removed on
 * exit — nothing is ever written inside the repo.
 *
 * WHAT THIS SUITE IS TRYING TO CATCH
 * ---------------------------------
 * The failure mode of a stacking layer is not a crash, it is a LAUNDERED RESULT: a downstream run
 * that reports `ok` on top of evidence that was incomplete, refused, or unattributable. That failure
 * is invisible to a happy-path test, so the suite is built around three shapes:
 *
 * 1. STRUCTURAL assertions over `LAUNDERING_FORBIDDEN` / `OUTCOMES` — a behavioural test only covers
 *    the fixtures someone thought of. If a fifth outcome is added to the enum tomorrow and no cap is
 *    declared for it, `outcomes-coverage` fails immediately rather than silently admitting it.
 * 2. REAL FILESYSTEM INTEGRATION — run directories are written to disk and consumed through
 *    `openUpstream`, because AC-6 says "loom B runs to a receipt WITHOUT hand-editing A's output".
 *    Passing object literals straight into the functions would prove nothing about that.
 * 3. MULTI-HOP — degradation must not wash out with distance. A single-hop test cannot see the
 *    laundering that matters most: A `partial` -> B -> C where B and C both have clean local gates.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { mintFactId, createLedger } from '../lib/facts.mjs'
import { evidenceRoot as ssotEvidenceRoot } from '../lib/canonical.mjs'
import { sealReceipt } from '../lib/receipt.mjs'
import { join } from 'node:path'

import {
  FACT_SCHEMA,
  LIMITS,
  OUTCOMES,
  PATTERNS,
  STAGES,
  TRUST_TIERS,
  VOID_ENTRY_SCHEMA,
  VOID_REASONS,
  auditVoidEntryRules,
} from '../lib/schemas.mjs'
import { validate } from '../lib/validate.mjs'
import {
  FACT_KEYS,
  STACK_STAGE,
  LAUNDERING_FORBIDDEN,
  NON_STACKABLE_OUTCOMES,
  OUTCOME_SEVERITY,
  PROVENANCE_KEYS,
  STACKABLE_OUTCOMES,
  STACK_VOID_REASONS,
  canStack,
  downstreamCandidate,
  evidenceLedgerHash,
  inheritFacts,
  inheritOutcome,
  openUpstream,
  readRunDir,
  stackProvenance,
  verifyEvidenceLedger,
  verifyFactAddress,
  worseOutcome, ingestUpstreamVoids, auditVoidIngestion, VOID_FILE,
  PARSE_BUDGETS, hashFileBounded,
} from '../lib/stack.mjs'

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let passed = 0
const failed = []
let section = ''

const describe = (name) => {
  section = name
  console.log(`\n── ${name} ${'─'.repeat(Math.max(0, 74 - name.length))}`)
}

function test(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ok   ${name}`)
  } catch (e) {
    failed.push({ section, name, message: e.message })
    console.log(`  FAIL ${name}\n         ${String(e.message).split('\n')[0]}`)
  }
}

// ---------------------------------------------------------------------------
// Fixtures — real run directories on disk
// ---------------------------------------------------------------------------

const ROOT = mkdtempSync(join(tmpdir(), 'ssl2-stack-'))
process.on('exit', () => rmSync(ROOT, { recursive: true, force: true }))

const sha256 = (s) => createHash('sha256').update(s).digest('hex')

/** A pinned clock, so a void register's VOLATILE `observed_at` cannot make a test non-deterministic. */
const CLOCK = () => '2026-07-26T09:30:00.000Z'

/** Build a schema-shaped FACT with a genuine content address (DESIGN_V2 §2). */
function mkFact(url, excerpt, text, trust_tier = 'primary') {
  return {
    fact_id: sha256(`${url}\n${excerpt}`).slice(0, 16),
    text,
    source_url: url,
    excerpt,
    content_sha256: sha256(`BODY-OF:${url}`),
    fetched_at: '2026-07-26T09:00:00Z',
    trust_tier,
  }
}

/** Write a run directory. `factsRaw` bypasses serialisation so malformed ledgers can be forged. */
function writeRun(name, { outcome, facts = [], receipt = {}, factsRaw, omitReceipt, omitFacts, receiptRaw } = {}) {
  const dir = join(ROOT, name)
  mkdirSync(dir, { recursive: true })
  if (!omitReceipt) {
    const body =
      receiptRaw !== undefined
        ? receiptRaw
        : JSON.stringify(
            {
              run_id: `run-${name}`,
              mission: `fixture ${name}`,
              outcome,
              evidence_sha256: evidenceLedgerHash(facts),
              ledger: 'unreachable:offline',
              lev3: 'pattern',
              ...receipt,
            },
            null,
            2,
          )
    writeFileSync(join(dir, 'receipt.json'), body)
  }
  if (!omitFacts) {
    writeFileSync(
      join(dir, 'facts.jsonl'),
      factsRaw !== undefined ? factsRaw : facts.map((f) => JSON.stringify(f)).join('\n') + (facts.length ? '\n' : ''),
    )
  }
  return dir
}

/**
 * A minimal downstream loom, used as the integration driver.
 *
 * It writes a receipt ONLY if the gate admitted the upstream AND `inheritOutcome` said start — which
 * is what lets a test assert "a refused upstream produces no receipt at all", rather than the much
 * weaker "the receipt it produced was not ok".
 */
function runDownstream(upstreamDir, { name, gates = [true], ownFacts = [] }) {
  const dir = join(ROOT, name)
  const up = openUpstream(upstreamDir)
  if (!up.ok) return { started: false, dir, refusal: up }
  const decision = inheritOutcome(up.upstream_outcome, gates)
  if (!decision.start) return { started: false, dir, refusal: decision, provenance: up.provenance }

  const facts = [...up.facts, ...ownFacts]
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + '\n')
  writeFileSync(
    join(dir, 'receipt.json'),
    JSON.stringify(
      {
        run_id: `run-${name}`,
        outcome: decision.outcome,
        evidence_sha256: evidenceLedgerHash(facts),
        stacked_from: up.provenance,
        inherited_cap: decision.cap,
        capped: decision.capped,
        void_register: up.voided,
      },
      null,
      2,
    ),
  )
  return { started: true, dir, decision, provenance: up.provenance, facts, upstream: up }
}

const F1 = mkFact('https://a.example/doc', 'the loom refuses on unresolvable citations', 'fail-closed on citations')
const F2 = mkFact('https://b.example/spec', 'outcome is a closed enum of four values', 'outcome enum is closed')
const TEN = Array.from({ length: 10 }, (_, i) =>
  mkFact(`https://src${i}.example/p${i}`, `verbatim span number ${i} — kept byte-for-byte`, `claim ${i}`),
)

// ---------------------------------------------------------------------------
describe('readRunDir — happy path and ledger parsing')

test('valid run dir yields receipt + facts and no error', () => {
  const dir = writeRun('ok-basic', { outcome: 'ok', facts: [F1, F2] })
  const r = readRunDir(dir)
  assert.equal(r.error, undefined)
  assert.equal(r.receipt.outcome, 'ok')
  assert.equal(r.facts.length, 2)
  assert.equal(r.dir, dir)
})

test('facts are returned in file order', () => {
  const r = readRunDir(join(ROOT, 'ok-basic'))
  assert.deepEqual(
    r.facts.map((f) => f.fact_id),
    [F1.fact_id, F2.fact_id],
  )
})

test('blank lines and a trailing newline in facts.jsonl are tolerated', () => {
  const dir = writeRun('ok-blanks', {
    outcome: 'ok',
    factsRaw: `\n${JSON.stringify(F1)}\n\n   \n${JSON.stringify(F2)}\n\n`,
  })
  const r = readRunDir(dir)
  assert.equal(r.error, undefined)
  assert.equal(r.facts.length, 2)
})

test('empty facts.jsonl is resolvable and yields an empty ledger', () => {
  const dir = writeRun('ok-emptyledger', { outcome: 'ok', facts: [] })
  const r = readRunDir(dir)
  assert.equal(r.error, undefined)
  assert.deepEqual(r.facts, [])
})

test('a fact carrying unknown extra fields is read verbatim (readRunDir parses, it does not validate)', () => {
  const dir = writeRun('ok-extrafield', { outcome: 'ok', facts: [{ ...F1, cluster: 'c1' }] })
  const r = readRunDir(dir)
  assert.equal(r.error, undefined)
  assert.equal(r.facts[0].cluster, 'c1')
})

// ---------------------------------------------------------------------------
describe('readRunDir — adversarial corpus (every path returns a structured error, never throws)')

test('missing directory → E_NO_RUN_DIR', () => {
  const r = readRunDir(join(ROOT, 'does-not-exist'))
  assert.equal(r.error, 'E_NO_RUN_DIR')
  assert.match(r.reason, /ENOENT/)
})

test('a file where a directory was expected → E_NOT_A_DIR', () => {
  const p = join(ROOT, 'a-file')
  writeFileSync(p, 'not a dir')
  assert.equal(readRunDir(p).error, 'E_NOT_A_DIR')
})

test('empty directory → E_NO_RECEIPT', () => {
  const dir = join(ROOT, 'empty-dir')
  mkdirSync(dir, { recursive: true })
  const r = readRunDir(dir)
  assert.equal(r.error, 'E_NO_RECEIPT')
  assert.match(r.reason, /receipt\.json/)
})

test('receipt present but no facts.jsonl → E_NO_FACTS (ledger unresolvable)', () => {
  const dir = writeRun('no-facts', { outcome: 'ok', omitFacts: true })
  const r = readRunDir(dir)
  assert.equal(r.error, 'E_NO_FACTS')
  assert.match(r.reason, /unresolvable/)
})

test('malformed receipt JSON → E_RECEIPT_MALFORMED, no throw', () => {
  const dir = writeRun('bad-receipt', { receiptRaw: '{"outcome": "ok", ', facts: [F1] })
  const r = readRunDir(dir)
  assert.equal(r.error, 'E_RECEIPT_MALFORMED')
})

test('receipt that is valid JSON but an ARRAY → E_RECEIPT_NOT_OBJECT', () => {
  const dir = writeRun('receipt-array', { receiptRaw: '[{"outcome":"ok"}]', facts: [F1] })
  const r = readRunDir(dir)
  assert.equal(r.error, 'E_RECEIPT_NOT_OBJECT')
  assert.match(r.reason, /got array/)
})

test('receipt that is valid JSON but a string → E_RECEIPT_NOT_OBJECT', () => {
  const dir = writeRun('receipt-string', { receiptRaw: '"ok"', facts: [F1] })
  assert.equal(readRunDir(dir).error, 'E_RECEIPT_NOT_OBJECT')
})

test('receipt that is valid JSON null → E_RECEIPT_NOT_OBJECT', () => {
  const dir = writeRun('receipt-null', { receiptRaw: 'null', facts: [F1] })
  assert.equal(readRunDir(dir).error, 'E_RECEIPT_NOT_OBJECT')
})

test('facts.jsonl truncated mid-line → E_FACTS_MALFORMED naming the exact line', () => {
  const dir = writeRun('trunc-facts', {
    outcome: 'ok',
    factsRaw: `${JSON.stringify(F1)}\n{"fact_id":"deadbeef","exce`,
  })
  const r = readRunDir(dir)
  assert.equal(r.error, 'E_FACTS_MALFORMED')
  assert.match(r.reason, /line 2/)
})

test('facts.jsonl line that is a JSON array → E_FACTS_MALFORMED', () => {
  const dir = writeRun('facts-array-line', { outcome: 'ok', factsRaw: `[${JSON.stringify(F1)}]\n` })
  const r = readRunDir(dir)
  assert.equal(r.error, 'E_FACTS_MALFORMED')
  assert.match(r.reason, /got array/)
})

test('duplicate fact_id with IDENTICAL content is not a read error (append-only re-emission)', () => {
  const dir = writeRun('dup-identical', { outcome: 'ok', facts: [F1, F1, F2] })
  const r = readRunDir(dir)
  assert.equal(r.error, undefined)
  assert.equal(r.facts.length, 3)
})

test('duplicate fact_id bound to DIFFERENT content → E_FACTS_CONFLICT naming the prior line', () => {
  const impostor = { ...F2, fact_id: F1.fact_id }
  const dir = writeRun('dup-conflict', { outcome: 'ok', facts: [F1, impostor] })
  const r = readRunDir(dir)
  assert.equal(r.error, 'E_FACTS_CONFLICT')
  assert.match(r.reason, /line 1/)
  assert.match(r.reason, /ambiguous/)
})

test('non-string dir arguments → E_BAD_ARG and never a throw', () => {
  for (const bad of [null, undefined, 42, {}, [], '']) {
    const r = readRunDir(bad)
    assert.equal(r.error, 'E_BAD_ARG', `input ${JSON.stringify(bad ?? null)}`)
  }
})

// ---------------------------------------------------------------------------
describe('canStack — the admission gate, fail-closed in four directions')

test('outcome ok is stackable', () => {
  const g = canStack({ outcome: 'ok' })
  assert.equal(g.ok, true)
  assert.equal(g.cap, 'ok')
})

test('outcome partial is stackable but the reason names the cap', () => {
  const g = canStack({ outcome: 'partial' })
  assert.equal(g.ok, true)
  assert.equal(g.cap, 'partial')
  assert.match(g.reason, /no cleaner than "partial"/)
})

test('outcome refused is NOT stackable and exposes its cap', () => {
  const g = canStack({ outcome: 'refused' })
  assert.equal(g.ok, false)
  assert.equal(g.cap, 'refused')
  assert.match(g.reason, /E_NOT_STACKABLE/)
})

test('outcome degraded is NOT stackable', () => {
  const g = canStack({ outcome: 'degraded' })
  assert.equal(g.ok, false)
  assert.match(g.reason, /E_NOT_STACKABLE/)
})

test('missing outcome → E_NO_OUTCOME (absence is never read as health)', () => {
  assert.match(canStack({ run_id: 'x' }).reason, /E_NO_OUTCOME/)
})

test('outcome "OK" (wrong case) is refused — the enum is case-sensitive', () => {
  const g = canStack({ outcome: 'OK' })
  assert.equal(g.ok, false)
  assert.match(g.reason, /E_UNKNOWN_OUTCOME/)
})

test('foreign vocabulary ("success") is refused rather than guessed', () => {
  assert.match(canStack({ outcome: 'success' }).reason, /E_UNKNOWN_OUTCOME/)
})

test('non-object receipts (null, array, string, number) → E_RECEIPT_INVALID, no throw', () => {
  for (const bad of [null, undefined, [], 'ok', 7]) {
    const g = canStack(bad)
    assert.equal(g.ok, false)
    assert.match(g.reason, /E_RECEIPT_INVALID/)
  }
})

test('every OUTCOMES value gets a decision from canStack (no unhandled enum member)', () => {
  for (const o of OUTCOMES) {
    const g = canStack({ outcome: o })
    assert.equal(typeof g.ok, 'boolean', o)
    assert.equal(g.ok, STACKABLE_OUTCOMES.includes(o), o)
  }
})

// ---------------------------------------------------------------------------
describe('inheritFacts — provenance survives, and only trust_tier changes')

test('every inherited fact is tagged trust_tier: inherited', () => {
  const { facts } = inheritFacts({ facts: [F1, F2] })
  assert.equal(facts.length, 2)
  for (const f of facts) assert.equal(f.trust_tier, 'inherited')
})

test('all four PROVENANCE_KEYS are byte-identical to upstream', () => {
  const { facts } = inheritFacts({ facts: TEN })
  facts.forEach((f, i) => {
    for (const k of PROVENANCE_KEYS) assert.equal(f[k], TEN[i][k], `${k} drifted on fact ${i}`)
  })
})

test('fact_id is NOT re-hashed even though trust_tier changed', () => {
  const { facts } = inheritFacts({ facts: [F1] })
  assert.equal(facts[0].fact_id, F1.fact_id)
  assert.equal(facts[0].fact_id, sha256(`${F1.source_url}\n${F1.excerpt}`).slice(0, 16))
})

test('non-provenance fields (text, fetched_at) also survive verbatim', () => {
  const { facts } = inheritFacts({ facts: [F1] })
  assert.equal(facts[0].text, F1.text)
  assert.equal(facts[0].fetched_at, F1.fetched_at)
})

test('exactly one field differs from upstream: trust_tier', () => {
  const { facts } = inheritFacts({ facts: [F1] })
  const diff = Object.keys(F1).filter((k) => facts[0][k] !== F1[k])
  assert.deepEqual(diff, ['trust_tier'])
})

test('the upstream fact objects are not mutated', () => {
  const before = JSON.stringify(F1)
  inheritFacts({ facts: [F1] })
  assert.equal(F1.trust_tier, 'primary')
  assert.equal(JSON.stringify(F1), before)
})

test('no field is added that FACT_SCHEMA (additionalProperties:false) would reject', () => {
  const { facts } = inheritFacts({ facts: [F1] })
  const extra = Object.keys(facts[0]).filter((k) => !FACT_KEYS.includes(k))
  assert.deepEqual(extra, [], 'inherited fact smuggled a field the schema forbids')
  assert.deepEqual(FACT_KEYS, Object.keys(FACT_SCHEMA.properties))
})

test('inheriting an already-inherited ledger is idempotent (multi-hop safety)', () => {
  const once = inheritFacts({ facts: [F1, F2] }).facts
  const twice = inheritFacts({ facts: once }).facts
  assert.deepEqual(twice, once)
})

test('a bare fact array is accepted as well as a readRunDir result', () => {
  assert.equal(inheritFacts([F1]).facts.length, 1)
})

test('non-object / non-array upstream → E_BAD_UPSTREAM', () => {
  for (const bad of [null, undefined, 'facts', 3, { receipt: {} }]) {
    assert.equal(inheritFacts(bad).error, 'E_BAD_UPSTREAM', JSON.stringify(bad ?? null))
  }
})

test('a fact missing provenance is VOIDED, not silently dropped, and the rest still inherit', () => {
  const noExcerpt = { ...F2, excerpt: undefined }
  const r = inheritFacts([F1, noExcerpt])
  assert.equal(r.facts.length, 1)
  assert.equal(r.voided.length, 1)
  assert.equal(r.voided[0].reason, 'low_trust')
  assert.equal(r.voided[0].stage, 'stack')
  assert.match(r.notes[0], /missing provenance excerpt/)
})

test('void entries VALIDATE against the live VOID_ENTRY_SCHEMA (not against a local idea of one)', () => {
  const r = inheritFacts([{ ...F1, content_sha256: undefined }], { now: CLOCK })
  assert.equal(r.voided.length, 1)
  const v = validate(VOID_ENTRY_SCHEMA, r.voided[0])
  assert.deepEqual(v.errors, [])
  for (const req of VOID_ENTRY_SCHEMA.required) assert.ok(req in r.voided[0], `void entry missing ${req}`)
  assert.ok(VOID_REASONS.includes(r.voided[0].reason))
  assert.ok(STACK_VOID_REASONS.includes(r.voided[0].reason))
})

test('a fabricated void satisfies auditVoidEntryRules (the conditional the schema cannot express)', () => {
  const forged = { ...F1, fact_id: '0'.repeat(16) }
  const r = inheritFacts([forged], { verifyAddress: true, now: CLOCK })
  assert.equal(r.voided[0].reason, 'fabricated')
  assert.ok(r.voided[0].claim, 'a fabricated void must name the claim it came from')
  assert.deepEqual(auditVoidEntryRules(r.voided[0]), [])
  assert.deepEqual(validate(VOID_ENTRY_SCHEMA, r.voided[0]).errors, [])
})

test('every void is dated (observed_at REQUIRED) and the clock is injectable for reproducibility', () => {
  const pinned = inheritFacts([{ ...F1, excerpt: undefined }], { now: CLOCK })
  assert.equal(pinned.voided[0].observed_at, '2026-07-26T09:30:00.000Z')
  const live = inheritFacts([{ ...F1, excerpt: undefined }])
  assert.match(live.voided[0].observed_at, /^\d{4}-\d{2}-\d{2}T/)
})

test('a void entry always carries an identity (schema anyOf: fact_id OR source_url)', () => {
  const r = inheritFacts([{ ...F1, excerpt: undefined }, { source_url: 'https://only-url.example' }], { now: CLOCK })
  assert.equal(r.voided.length, 2)
  for (const v of r.voided) {
    assert.ok(v.fact_id !== undefined || v.source_url !== undefined, 'void entry identifies nothing')
    assert.deepEqual(validate(VOID_ENTRY_SCHEMA, v).errors, [])
  }
})

test('an entry identifying NOTHING fails the stack closed instead of emitting an unauditable void', () => {
  const r = inheritFacts(['not-a-fact'], { now: CLOCK })
  assert.equal(r.error, 'E_UNIDENTIFIABLE_ENTRY')
  assert.match(r.reason, /unauditable/)
  assert.equal(inheritFacts([{ text: 'no identity at all' }], { now: CLOCK }).error, 'E_UNIDENTIFIABLE_ENTRY')
})

test('a non-hex fact_id is not used as identity (PATTERNS.FACT_ID) — source_url carries it instead', () => {
  const r = inheritFacts([{ ...F1, fact_id: 'NOT-HEX', excerpt: undefined }], { now: CLOCK })
  assert.equal(r.voided[0].fact_id, undefined)
  assert.equal(r.voided[0].source_url, F1.source_url)
  assert.deepEqual(validate(VOID_ENTRY_SCHEMA, r.voided[0]).errors, [])
})

test('an over-long claim is clipped to LIMITS.TEXT so the entry stays schema-valid', () => {
  const huge = { ...F1, text: 'x'.repeat(LIMITS.TEXT + 500), content_sha256: undefined }
  const r = inheritFacts([huge], { now: CLOCK })
  assert.equal(r.voided[0].claim.length, LIMITS.TEXT)
  assert.deepEqual(validate(VOID_ENTRY_SCHEMA, r.voided[0]).errors, [])
})

test('STACK_STAGE is a member of the closed STAGES enum', () => {
  assert.ok(STAGES.includes(STACK_STAGE), `${STACK_STAGE} is not a declared stage`)
})

test('inherited facts still VALIDATE against FACT_SCHEMA (re-tagging keeps them contract-legal)', () => {
  const { facts } = inheritFacts({ facts: TEN })
  assert.equal(facts.length, 10)
  for (const f of facts) assert.deepEqual(validate(FACT_SCHEMA, f).errors, [])
})

test('the inherited trust tier is a member of the closed TRUST_TIERS enum', () => {
  assert.ok(TRUST_TIERS.includes('inherited'))
  assert.equal(inheritFacts([F1]).facts[0].trust_tier, 'inherited')
})

test('a duplicate id with identical content is collapsed and the collapse is recorded', () => {
  const r = inheritFacts([F1, F1, F2])
  assert.equal(r.facts.length, 2)
  assert.equal(r.voided.length, 0)
  assert.equal(r.notes.length, 1)
  assert.match(r.notes[0], /collapsed/)
})

test('a duplicate id rebound to different content is voided (address check now runs by default)', () => {
  // With verifyAddress defaulting ON (R8.3) the rebound fact is caught as unaddressed BEFORE the
  // duplicate-id comparison can classify it as contradicted. Either reason is a correct refusal;
  // what must hold is that the bad fact does NOT survive and a void entry names it.
  const r = inheritFacts([F1, { ...F2, fact_id: F1.fact_id }])
  assert.equal(r.facts.length, 1, 'the rebound fact must not be inherited')
  assert.equal(r.voided.length, 1, 'and it must appear in the void register')
  assert.ok(['contradicted', 'fabricated'].includes(r.voided[0].reason), `unexpected reason ${r.voided[0].reason}`)
})

test('R8.3: BY DEFAULT a fact whose id does not address its content is REFUSED (tolerance removed)', () => {
  // INVERTED by CMD1 R8.3 + R10. This test previously asserted the OPPOSITE — that such a fact was
  // "still inherited (documented tolerance)". That tolerance existed only because schemas.mjs said
  // "normalised excerpt" without defining the normalisation (A-9): an undefined spec was forcing a
  // fail-closed gate to run lenient while reporting green. R10 made canonical.mjs:normaliseExcerpt
  // the SSOT, so the reason for the leniency is gone and silence now means CHECK.
  const forged = { ...F1, fact_id: '0000000000000000' }
  const r = inheritFacts([forged])
  assert.equal(r.facts.length, 0, 'an unaddressed fact must NOT be inherited by default')
  assert.equal(r.voided.length, 1, 'it must be recorded as void, never silently dropped')
  assert.equal(r.voided[0].reason, 'fabricated')
})

test('R8.3: the gate does NOT fire on healthy input (both directions, per cmd3 contract2)', () => {
  // A gate needs one test proving it FIRES and one proving it does not false-positive.
  const r = inheritFacts([F1, F2])
  assert.equal(r.facts.length, 2, 'correctly-addressed facts must pass the default check')
  assert.equal(r.voided.length, 0, 'and produce no void entries')
})

test('Zen b081432: NO string key on an exported path can bypass address verification', () => {
  // STRENGTHENED. My R19 fix renamed the opt-out to `__unsafeSkipAddressVerification` and this test
  // asserted that renamed key still worked for the internal path. Zen's correction is exact: "NON-OBVIOUS
  // IS NOT INTERNAL." A caller-constructible string key on an exported function is a public bypass
  // whatever it is called, so the escape hatch is now a module-private Symbol — which this test cannot
  // reach, and that is the proof: if a test outside the module could reach it, so could an attacker.
  const forged = { ...F1, fact_id: '0000000000000000' }
  for (const key of ['verifyAddress', '__unsafeSkipAddressVerification', '__proto__', 'skipAddressVerification']) {
    const r = inheritFacts([forged], { [key]: true })
    assert.equal(r.facts.length, 0, `key '${key}' must not bypass the address check`)
  }
  const legit = inheritFacts([forged], {})
  assert.equal(legit.facts.length, 0)
  assert.equal(legit.voided[0].reason, 'fabricated')
})

test('with verifyAddress:true the same forged fact is voided as fabricated', () => {
  const forged = { ...F1, fact_id: '0000000000000000' }
  const r = inheritFacts([forged, F2], { verifyAddress: true })
  assert.equal(r.facts.length, 1)
  assert.equal(r.facts[0].fact_id, F2.fact_id)
  assert.equal(r.voided[0].reason, 'fabricated')
  assert.match(r.notes[0], /does not address its own/)
})

test('verifyAddress:true accepts a whitespace-collapsed excerpt variant (declared tolerance)', () => {
  const url = 'https://ws.example/x'
  const excerpt = 'two   spaced\nwords'
  const f = {
    ...mkFact(url, excerpt, 'ws claim'),
    fact_id: sha256(`${url}\n${excerpt.replace(/\s+/g, ' ').trim()}`).slice(0, 16),
  }
  const r = inheritFacts([f], { verifyAddress: true })
  assert.equal(r.facts.length, 1, 'normalised-excerpt address was rejected')
})

test('an empty ledger inherits to an empty ledger with no voids', () => {
  const r = inheritFacts([])
  assert.deepEqual(r.facts, [])
  assert.deepEqual(r.voided, [])
})

// ---------------------------------------------------------------------------
describe('stackProvenance — what the downstream receipt must cite (AC-6)')

test('returns exactly {run_id, evidence_sha256}', () => {
  const p = stackProvenance({ run_id: 'A', evidence_sha256: 'abc', mission: 'noise', outcome: 'ok' })
  assert.deepEqual(Object.keys(p).sort(), ['evidence_sha256', 'run_id'])
  assert.equal(p.run_id, 'A')
  assert.equal(p.evidence_sha256, 'abc')
})

test('accepts a readRunDir result as well as a bare receipt', () => {
  const dir = writeRun('prov-run', { outcome: 'ok', facts: [F1] })
  const p = stackProvenance(readRunDir(dir))
  assert.equal(p.run_id, 'run-prov-run')
  assert.equal(p.evidence_sha256, evidenceLedgerHash([F1]))
})

test('falls back to a nested stable core (AC-5 hashed-core / volatile-envelope split)', () => {
  const p = stackProvenance({ core: { run_id: 'C', evidence_sha256: 'deadbeef' } })
  assert.deepEqual(p, { run_id: 'C', evidence_sha256: 'deadbeef' })
})

test('CRIT-1 precedence: CORE wins for AUTHORITATIVE fields (this test previously asserted the opposite)', () => {
  // INVERTED, and the inversion is a security fix. This asserted that a TOP-LEVEL value wins over
  // `core` — which would let a tamperer ADD a flat `outcome`/`evidence_sha256` to SHADOW the hashed
  // one while leaving core_sha256 intact and verifying. `core` is the only region a verifier can
  // vouch for, so `core` must win. Precedence here is a security property, not a convenience.
  const p = stackProvenance({
    run_id: 'r1', evidence_sha256: 'flat-shadow', core: { evidence_sha256: 'hashed-truth' },
  })
  assert.equal(p.error, undefined, `provenance failed: ${p.reason}`)
  assert.equal(p.evidence_sha256, 'hashed-truth', 'a flat field must NOT shadow the hashed one')
})

test('CRIT-1 precedence: a flat field IS read when the receipt has no core (legacy shape)', () => {
  const p = stackProvenance({ run_id: 'r1', evidence_sha256: 'flat-only' })
  assert.equal(p.evidence_sha256, 'flat-only')
  assert.equal(p.run_id, 'r1')
})

test('CRIT-1 precedence: run_id is VOLATILE so envelope is a legitimate home', () => {
  // sealReceipt writes run_id to envelope. Reading it there is what makes a SEALED receipt
  // stackable at all — previously stackProvenance never looked and returned E_NO_RUN_ID on every
  // receipt the chokepoint produced.
  const p = stackProvenance({ core: { evidence_sha256: 'e' }, envelope: { run_id: 'from-envelope' } })
  assert.equal(p.run_id, 'from-envelope')
})

test('CRIT-1 a SEALED receipt is now readable end-to-end by both halves', () => {
  // The composition that was broken: canStack + stackProvenance against a real sealReceipt output.
  const sealed = sealReceipt(
    { mission: 'm', evidence_sha256: 'a'.repeat(64), gates: { stage_failures: [], fabricated: [], unreachable: [], lane_breakers: [], refusals: [] } },
    { run_id: 'run-x' },
  )
  assert.equal(canStack(sealed).ok, true, `canStack refused a sealed receipt: ${canStack(sealed).reason}`)
  const p = stackProvenance(sealed)
  assert.equal(p.error, undefined, `stackProvenance failed: ${p.reason}`)
  assert.equal(p.run_id, 'run-x')
})

test('missing run_id → E_NO_RUN_ID (never synthesised)', () => {
  assert.equal(stackProvenance({ evidence_sha256: 'abc' }).error, 'E_NO_RUN_ID')
})

test('missing evidence_sha256 → E_NO_EVIDENCE_SHA (a fabricated citation is worse than a refusal)', () => {
  assert.equal(stackProvenance({ run_id: 'A' }).error, 'E_NO_EVIDENCE_SHA')
})

test('empty-string provenance values are treated as absent', () => {
  assert.equal(stackProvenance({ run_id: '', evidence_sha256: 'abc' }).error, 'E_NO_RUN_ID')
})

test('non-object upstream → E_BAD_UPSTREAM, no throw', () => {
  for (const bad of [null, undefined, 'A', []]) assert.equal(stackProvenance(bad).error, 'E_BAD_UPSTREAM')
})

// ---------------------------------------------------------------------------
describe('LAUNDERING_FORBIDDEN — the structural anti-laundering assertions')

test('the map is frozen and cannot be widened at runtime', () => {
  assert.equal(Object.isFrozen(LAUNDERING_FORBIDDEN), true)
  assert.throws(() => {
    LAUNDERING_FORBIDDEN.partial = 'ok'
  }, TypeError)
  assert.equal(LAUNDERING_FORBIDDEN.partial, 'partial')
})

test('outcomes-coverage: the map has a key for EVERY value in the OUTCOMES enum', () => {
  assert.deepEqual([...Object.keys(LAUNDERING_FORBIDDEN)].sort(), [...OUTCOMES].sort())
})

test('no key maps outside the OUTCOMES enum', () => {
  for (const v of Object.values(LAUNDERING_FORBIDDEN)) assert.ok(OUTCOMES.includes(v), `${v} escapes the enum`)
})

test('STRUCTURAL: no upstream outcome admits a CLEANER downstream outcome', () => {
  for (const u of OUTCOMES) {
    const cap = LAUNDERING_FORBIDDEN[u]
    assert.ok(
      OUTCOME_SEVERITY[cap] >= OUTCOME_SEVERITY[u],
      `${u} -> ${cap} would launder (severity ${OUTCOME_SEVERITY[cap]} < ${OUTCOME_SEVERITY[u]})`,
    )
  }
})

test('STRUCTURAL: only ok maps to ok — nothing degraded can be cleaned to ok', () => {
  for (const u of OUTCOMES) {
    if (LAUNDERING_FORBIDDEN[u] === 'ok') assert.equal(u, 'ok')
  }
})

test('OUTCOME_SEVERITY ranks every enum value with a distinct rank (a total order)', () => {
  const ranks = OUTCOMES.map((o) => OUTCOME_SEVERITY[o])
  for (const r of ranks) assert.equal(typeof r, 'number')
  assert.equal(new Set(ranks).size, OUTCOMES.length)
})

test('STACKABLE and NON_STACKABLE partition OUTCOMES exactly', () => {
  assert.deepEqual([...STACKABLE_OUTCOMES, ...NON_STACKABLE_OUTCOMES].sort(), [...OUTCOMES].sort())
  assert.equal(STACKABLE_OUTCOMES.some((o) => NON_STACKABLE_OUTCOMES.includes(o)), false)
})

test('the only stackable outcomes are ok and partial (DESIGN_V2 §6 verbatim)', () => {
  assert.deepEqual([...STACKABLE_OUTCOMES], ['ok', 'partial'])
})

test('worseOutcome is total over the enum and fails closed on unknowns', () => {
  for (const a of OUTCOMES) {
    for (const b of OUTCOMES) {
      const w = worseOutcome(a, b)
      assert.ok(OUTCOME_SEVERITY[w] >= Math.max(OUTCOME_SEVERITY[a], OUTCOME_SEVERITY[b]))
    }
  }
  assert.equal(worseOutcome('ok', 'nonsense'), 'refused')
})

// ---------------------------------------------------------------------------
describe('inheritOutcome — the gate itself')

test('ok upstream + all gates green → ok, started, not capped', () => {
  const d = inheritOutcome('ok', [true, true])
  assert.equal(d.start, true)
  assert.equal(d.outcome, 'ok')
  assert.equal(d.capped, false)
})

test('partial upstream + all gates green → partial, and capped is FLAGGED', () => {
  const d = inheritOutcome('partial', [true, true, true])
  assert.equal(d.start, true)
  assert.equal(d.outcome, 'partial')
  assert.equal(d.downstream_candidate, 'ok')
  assert.equal(d.capped, true)
  assert.match(d.reason, /caps it at "partial"/)
})

test('partial upstream can NEVER emit ok, whatever the gates say', () => {
  for (const gates of [[true], [], undefined, null, 'ok', { a: true, b: true }]) {
    assert.notEqual(inheritOutcome('partial', gates).outcome, 'ok')
  }
})

test('partial upstream + a failing gate stays partial (cap and candidate agree)', () => {
  const d = inheritOutcome('partial', [true, false])
  assert.equal(d.outcome, 'partial')
  assert.equal(d.capped, false)
})

test('a fatal downstream gate lands WORSE than the cap (the cap is a floor, not a ceiling)', () => {
  const d = inheritOutcome('partial', [{ passed: false, fatal: true }])
  assert.equal(d.outcome, 'refused')
})

test('refused upstream → downstream refuses to START', () => {
  const d = inheritOutcome('refused', [true])
  assert.equal(d.start, false)
  assert.equal(d.outcome, 'refused')
  assert.match(d.reason, /not stackable/)
})

test('degraded upstream → downstream refuses to START', () => {
  const d = inheritOutcome('degraded', [true])
  assert.equal(d.start, false)
  assert.equal(d.outcome, 'degraded')
})

test('an unknown upstream outcome fails closed to refused', () => {
  for (const bad of ['OK', 'success', '', null, undefined, 7, {}]) {
    const d = inheritOutcome(bad, [true])
    assert.equal(d.start, false, JSON.stringify(bad ?? null))
    assert.equal(d.outcome, 'refused')
    assert.match(d.reason, /E_UNKNOWN_UPSTREAM_OUTCOME/)
  }
})

test('a pre-computed outcome string is honoured as the downstream candidate', () => {
  assert.equal(inheritOutcome('ok', 'partial').outcome, 'partial')
  assert.equal(inheritOutcome('ok', 'degraded').outcome, 'degraded')
})

test('a named gate map (object of booleans) is reduced correctly', () => {
  assert.equal(inheritOutcome('ok', { fetch: true, verify: true }).outcome, 'ok')
  assert.equal(inheritOutcome('ok', { fetch: true, verify: false }).outcome, 'partial')
})

test('gate objects using passed / ok / pass are all accepted', () => {
  assert.equal(inheritOutcome('ok', [{ passed: true }, { ok: true }, { pass: true }]).outcome, 'ok')
  assert.equal(inheritOutcome('ok', [{ passed: true }, { ok: false }]).outcome, 'partial')
})

test('Zen R19: NO declared downstream gates => REFUSE (an uncomputed gate is not a passed gate)', () => {
  // INVERTED. This asserted that absent downstream gates yielded a candidate of `ok` — so a downstream
  // that computed NOTHING inherited a clean outcome purely because the upstream was clean, and
  // composition could manufacture an `ok` no gate anywhere had justified. R16 item 3 established the
  // rule for finalOutcome; it was simply missing at the stacking seam.
  const r = inheritOutcome('ok', undefined)
  assert.equal(r.start, false)
  assert.notEqual(r.outcome, 'ok')
  assert.match(r.reason, /E_NO_DOWNSTREAM_GATES/)
})

test('an unrecognised gate shape fails closed to refused instead of being coerced to pass', () => {
  for (const bad of [[42], [{ nope: 1 }], ['GREEN'], [null]]) {
    const d = inheritOutcome('ok', bad)
    assert.equal(d.start, false, JSON.stringify(bad))
    assert.equal(d.outcome, 'refused')
    assert.match(d.reason, /E_BAD_GATE/)
  }
})

test('downstreamCandidate reports gate errors structurally rather than throwing', () => {
  assert.equal(downstreamCandidate(['GREEN']).error, 'E_BAD_GATE')
  assert.equal(downstreamCandidate({ outcome: 'partial' }).outcome, 'partial')
  assert.equal(downstreamCandidate([]).outcome, 'ok')
})

test('EXHAUSTIVE: for every upstream outcome with perfect gates, the result is never cleaner', () => {
  for (const u of OUTCOMES) {
    const d = inheritOutcome(u, [true, true])
    assert.ok(
      OUTCOME_SEVERITY[d.outcome] >= OUTCOME_SEVERITY[u],
      `upstream ${u} laundered into ${d.outcome} despite green gates`,
    )
  }
})

test('EXHAUSTIVE: every non-stackable upstream outcome blocks the start', () => {
  for (const u of NON_STACKABLE_OUTCOMES) assert.equal(inheritOutcome(u, [true]).start, false, u)
})

test('the decision always names its upstream and cap (a receipt writer cannot omit them by accident)', () => {
  const d = inheritOutcome('partial', [true])
  assert.equal(d.upstream, 'partial')
  assert.equal(d.cap, 'partial')
  assert.equal(typeof d.reason, 'string')
})

// ---------------------------------------------------------------------------
describe('evidence-ledger and content-address helpers (advisory)')

test('evidenceLedgerHash is order-independent', () => {
  assert.equal(evidenceLedgerHash([F1, F2]), evidenceLedgerHash([F2, F1]))
})

test('evidenceLedgerHash de-duplicates IDENTICAL facts (same id AND same core)', () => {
  // Note the narrowed claim: the pre-F4 root hashed ids alone, so it deduplicated by id regardless
  // of content. The SSOT root hashes CORES, so two facts sharing an id but differing in content no
  // longer collapse — which is the F4 property (the root BINDS CONTENT), not a regression.
  assert.equal(evidenceLedgerHash([F1, F1, F2]), evidenceLedgerHash([F1, F2]))
})

test('CRIT-2: evidenceLedgerHash IS the SSOT evidenceRoot (one algorithm, not two)', () => {
  // REPLACES a test that re-implemented the OLD algorithm as its own expected value:
  //     sha256([F1.fact_id, F2.fact_id].sort().join('\n'))
  // That is the PRE-F4 ids-only root. The test passed because BOTH the code and its expectation
  // carried the superseded rule — so it pinned the defect and actively defended it against the fix.
  // It also could never have detected the divergence from facts.evidenceHash, because it never
  // referred to it. The expectation is now the SSOT itself.
  assert.equal(evidenceLedgerHash([F1, F2]), ssotEvidenceRoot([F1, F2]))
  assert.equal(evidenceLedgerHash([F1]), ssotEvidenceRoot([F1]))
  assert.equal(evidenceLedgerHash([]), ssotEvidenceRoot([]))
})

test('CRIT-2: the root BINDS CONTENT — mutating text moves it even with the id held', () => {
  // The property the pre-F4 ids-only root did NOT have, and the reason F4 was raised.
  const tampered = { ...F1, text: `${F1.text} MUTATED` }
  assert.notEqual(evidenceLedgerHash([tampered]), evidenceLedgerHash([F1]))
})

test('CRIT-2: the root is 64 hex chars and never truncated', () => {
  assert.match(evidenceLedgerHash([F1, F2]), /^[0-9a-f]{64}$/)
})

test('CRIT-2: a volatile-only difference does NOT move the root (AC-5 carve-out holds)', () => {
  assert.equal(evidenceLedgerHash([{ ...F1, fetched_at: 'T1' }]), evidenceLedgerHash([{ ...F1, fetched_at: 'T2' }]))
})

test('CRIT-2: an in-memory fact and its JSON round-trip produce the SAME root', () => {
  // Why factCore omits undefined-valued keys: after a round-trip they are simply absent, so a fact
  // held in memory and the same fact read from facts.jsonl must agree. AC-5 depends on it.
  const withUndef = { ...F1, note: undefined }
  assert.equal(evidenceLedgerHash([withUndef]), evidenceLedgerHash([JSON.parse(JSON.stringify(withUndef))]))
})

test('evidenceLedgerHash changes when the fact set changes', () => {
  assert.notEqual(evidenceLedgerHash([F1]), evidenceLedgerHash([F1, F2]))
})

test('verifyEvidenceLedger confirms a matching declaration and flags a tampered one', () => {
  const good = verifyEvidenceLedger({ evidence_sha256: evidenceLedgerHash([F1]) }, [F1])
  assert.equal(good.ok, true)
  const bad = verifyEvidenceLedger({ evidence_sha256: 'f'.repeat(64) }, [F1])
  assert.equal(bad.ok, false)
  assert.match(bad.reason, /disagree/)
  assert.equal(verifyEvidenceLedger({}, [F1]).ok, false)
})

test('verifyFactAddress accepts a genuine content address and rejects a forged one', () => {
  assert.equal(verifyFactAddress(F1).ok, true)
  const forged = verifyFactAddress({ ...F1, fact_id: 'a'.repeat(16) })
  assert.equal(forged.ok, false)
  assert.match(forged.reason, /does not address/)
})

test('verifyFactAddress names a non-address-shaped id and never throws on junk', () => {
  assert.match(verifyFactAddress({ ...F1, fact_id: 'abc' }).reason, new RegExp('does not match'))
  assert.equal(verifyFactAddress(null).ok, false)
  assert.equal(verifyFactAddress({ fact_id: 'x' }).ok, false)
  assert.equal(verifyFactAddress({ ...F1, fact_id: F1.fact_id.toUpperCase() }).ok, false, 'uppercase hex is not schema-shaped')
})

test('verifyFactAddress REJECTS the full 64-char digest because PATTERNS.FACT_ID forbids it', () => {
  const full = { ...F1, fact_id: sha256(`${F1.source_url}\n${F1.excerpt}`) }
  const r = verifyFactAddress(full)
  assert.equal(r.ok, false)
  assert.match(r.reason, new RegExp('does not match'))
  assert.equal(new RegExp(PATTERNS.FACT_ID).test(full.fact_id), false)
})

// ---------------------------------------------------------------------------
describe('INTEGRATION — real run directories, consumed from disk')

test('openUpstream reads an ok run and returns inherited facts + provenance', () => {
  const dir = writeRun('int-ok', { outcome: 'ok', facts: [F1, F2] })
  const up = openUpstream(dir)
  assert.equal(up.ok, true)
  assert.equal(up.upstream_outcome, 'ok')
  assert.equal(up.cap, 'ok')
  assert.equal(up.facts.length, 2)
  assert.equal(up.facts[0].trust_tier, 'inherited')
  assert.equal(up.provenance.run_id, 'run-int-ok')
  assert.equal(up.provenance.evidence_sha256, evidenceLedgerHash([F1, F2]))
  assert.equal(up.ledger_check.ok, true)
})

test('openUpstream on a refused run leaks NO facts at all', () => {
  const dir = writeRun('int-refused', { outcome: 'refused', facts: [F1, F2] })
  const up = openUpstream(dir)
  assert.equal(up.ok, false)
  assert.equal(up.error, 'E_NOT_STACKABLE')
  assert.equal('facts' in up, false, 'a refused upstream leaked evidence downstream')
  assert.equal(up.upstream_outcome, 'refused')
})

test('openUpstream propagates a read error rather than a bare exception', () => {
  const dir = writeRun('int-nofacts', { outcome: 'ok', omitFacts: true })
  const up = openUpstream(dir)
  assert.equal(up.ok, false)
  assert.equal(up.error, 'E_NO_FACTS')
})

test('openUpstream refuses a run whose receipt cannot cite provenance', () => {
  const dir = writeRun('int-noprov', { outcome: 'ok', facts: [F1], receipt: { run_id: undefined } })
  const up = openUpstream(dir)
  assert.equal(up.ok, false)
  assert.equal(up.error, 'E_NO_RUN_ID')
})

test('a SYMLINKED run directory is consumed identically to the real one', () => {
  const real = writeRun('int-symtarget', { outcome: 'ok', facts: [F1] })
  const link = join(ROOT, 'int-symlink')
  symlinkSync(real, link, 'dir')
  const a = openUpstream(real)
  const b = openUpstream(link)
  assert.equal(b.ok, true)
  assert.deepEqual(b.facts, a.facts)
  assert.deepEqual(b.provenance, a.provenance)
})

test('AC-6: loom B consumes A from disk with NO hand-editing — B cites A run_id + evidence hash', () => {
  const a = writeRun('chain-a-ok', { outcome: 'ok', facts: [F1, F2] })
  const b = runDownstream(a, { name: 'chain-b-ok', ownFacts: [mkFact('https://b-own.example', 'b span', 'b claim')] })
  assert.equal(b.started, true)
  const bReceipt = JSON.parse(readFileSync(join(b.dir, 'receipt.json'), 'utf8'))
  assert.equal(bReceipt.stacked_from.run_id, 'run-chain-a-ok')
  assert.equal(bReceipt.stacked_from.evidence_sha256, evidenceLedgerHash([F1, F2]))
  assert.equal(bReceipt.outcome, 'ok')
})

test('consuming A never writes to A (its receipt and ledger are byte-identical afterwards)', () => {
  const a = writeRun('chain-a-immutable', { outcome: 'ok', facts: TEN })
  const before = {
    receipt: readFileSync(join(a, 'receipt.json')),
    facts: readFileSync(join(a, 'facts.jsonl')),
  }
  runDownstream(a, { name: 'chain-b-immutable' })
  assert.deepEqual(readFileSync(join(a, 'receipt.json')), before.receipt)
  assert.deepEqual(readFileSync(join(a, 'facts.jsonl')), before.facts)
})

test('A partial ⇒ B is capped below ok even though B had clean local gates', () => {
  const a = writeRun('cap-a-partial', { outcome: 'partial', facts: [F1] })
  const b = runDownstream(a, { name: 'cap-b', gates: [true, true, true] })
  assert.equal(b.started, true)
  assert.equal(b.decision.downstream_candidate, 'ok')
  assert.equal(b.decision.outcome, 'partial')
  const bReceipt = JSON.parse(readFileSync(join(b.dir, 'receipt.json'), 'utf8'))
  assert.equal(bReceipt.outcome, 'partial')
  assert.equal(bReceipt.capped, true)
  assert.equal(bReceipt.inherited_cap, 'partial')
})

test("THREE-LEVEL: A partial ⇒ B ⇒ C — degradation does not wash out over distance", () => {
  const a = writeRun('l3-a', { outcome: 'partial', facts: TEN.slice(0, 4) })
  const b = runDownstream(a, { name: 'l3-b', gates: [true, true], ownFacts: [mkFact('https://b3.example', 'b3', 'b3')] })
  assert.equal(b.started, true)
  assert.equal(b.decision.outcome, 'partial')
  const c = runDownstream(b.dir, { name: 'l3-c', gates: [true, true, true] })
  assert.equal(c.started, true)
  assert.equal(c.decision.upstream, 'partial')
  assert.equal(c.decision.downstream_candidate, 'ok', "C's own gates were clean")
  assert.equal(c.decision.outcome, 'partial', "A's partial failed to cap C two hops away")
  assert.equal(c.decision.capped, true)
  const cReceipt = JSON.parse(readFileSync(join(c.dir, 'receipt.json'), 'utf8'))
  assert.notEqual(cReceipt.outcome, 'ok')
})

test('THREE-LEVEL: all 10 of A\'s facts reach C byte-identical on the provenance keys', () => {
  const a = writeRun('l3p-a', { outcome: 'partial', facts: TEN })
  const b = runDownstream(a, { name: 'l3p-b' })
  const c = runDownstream(b.dir, { name: 'l3p-c' })
  assert.equal(c.started, true)
  const onDiskA = readRunDir(a).facts
  assert.equal(onDiskA.length, 10)
  const cFacts = readRunDir(c.dir).facts
  for (const src of onDiskA) {
    const got = cFacts.find((f) => f.fact_id === src.fact_id)
    assert.ok(got, `fact ${src.fact_id} lost between A and C`)
    for (const k of PROVENANCE_KEYS) assert.equal(got[k], src[k], `${k} drifted two hops from A`)
    assert.equal(got.excerpt, src.excerpt)
    assert.equal(got.trust_tier, 'inherited')
  }
})

test('THREE-LEVEL: C can name A transitively through B\'s recorded provenance', () => {
  const bReceipt = JSON.parse(readFileSync(join(ROOT, 'l3p-b', 'receipt.json'), 'utf8'))
  const cReceipt = JSON.parse(readFileSync(join(ROOT, 'l3p-c', 'receipt.json'), 'utf8'))
  assert.equal(cReceipt.stacked_from.run_id, 'run-l3p-b')
  assert.equal(bReceipt.stacked_from.run_id, 'run-l3p-a')
  assert.equal(bReceipt.stacked_from.evidence_sha256, evidenceLedgerHash(TEN))
})

test('B\'s ledger grows while A\'s ids survive inside it (evidence added, provenance intact)', () => {
  const a = writeRun('grow-a', { outcome: 'ok', facts: [F1, F2] })
  const own = mkFact('https://grow-b.example', 'b-only span', 'b-only claim')
  const b = runDownstream(a, { name: 'grow-b', ownFacts: [own] })
  const bFacts = readRunDir(b.dir).facts
  assert.equal(bFacts.length, 3)
  assert.notEqual(evidenceLedgerHash(bFacts), evidenceLedgerHash([F1, F2]))
  for (const src of [F1, F2]) assert.ok(bFacts.some((f) => f.fact_id === src.fact_id))
})

test('REFUSAL PROPAGATION: A refused ⇒ B never starts and writes NO receipt at all', () => {
  const a = writeRun('ref-a', { outcome: 'refused', facts: [F1] })
  const b = runDownstream(a, { name: 'ref-b', gates: [true] })
  assert.equal(b.started, false)
  assert.equal(existsSync(b.dir), false, 'B created a run directory for a refused upstream')
  assert.equal(existsSync(join(b.dir, 'receipt.json')), false)
  assert.equal(b.refusal.error, 'E_NOT_STACKABLE')
})

test('REFUSAL PROPAGATION: A degraded ⇒ B never starts', () => {
  const a = writeRun('degr-a', { outcome: 'degraded', facts: [F1] })
  const b = runDownstream(a, { name: 'degr-b' })
  assert.equal(b.started, false)
  assert.equal(existsSync(b.dir), false)
})

test('REFUSAL PROPAGATION: an out-of-enum upstream outcome ⇒ B never starts', () => {
  const a = writeRun('enum-a', { outcome: 'SUCCESS', facts: [F1] })
  const b = runDownstream(a, { name: 'enum-b' })
  assert.equal(b.started, false)
  assert.equal(existsSync(b.dir), false)
  assert.match(b.refusal.reason, /E_UNKNOWN_OUTCOME/)
})

test('REFUSAL PROPAGATION: a conflicting ledger blocks the stack before any downstream write', () => {
  const a = writeRun('conf-a', { outcome: 'ok', facts: [F1, { ...F2, fact_id: F1.fact_id }] })
  const b = runDownstream(a, { name: 'conf-b' })
  assert.equal(b.started, false)
  assert.equal(b.refusal.error, 'E_FACTS_CONFLICT')
  assert.equal(existsSync(b.dir), false)
})

test('a chain cannot be repaired by re-stacking: B refused ⇒ C refused', () => {
  const a = writeRun('deadend-a', { outcome: 'refused', facts: [F1] })
  const b = runDownstream(a, { name: 'deadend-b' })
  assert.equal(b.started, false)
  const c = runDownstream(b.dir, { name: 'deadend-c' })
  assert.equal(c.started, false)
  assert.equal(c.refusal.error, 'E_NO_RUN_DIR', 'C found a run dir that should never have been written')
})

test('a downstream that fails its OWN gates lands worse than a clean upstream', () => {
  const a = writeRun('owngate-a', { outcome: 'ok', facts: [F1] })
  const b = runDownstream(a, { name: 'owngate-b', gates: [true, { passed: false, fatal: true }] })
  assert.equal(b.started, true)
  assert.equal(b.decision.outcome, 'refused')
  assert.equal(JSON.parse(readFileSync(join(b.dir, 'receipt.json'), 'utf8')).outcome, 'refused')
})

test('the whole enum is exercised end-to-end on disk: only ok/partial ever produce a downstream run', () => {
  for (const o of OUTCOMES) {
    const a = writeRun(`enum-e2e-${o}`, { outcome: o, facts: [F1] })
    const b = runDownstream(a, { name: `enum-e2e-${o}-b`, gates: [true] })
    assert.equal(b.started, STACKABLE_OUTCOMES.includes(o), `upstream ${o}`)
    if (b.started) {
      const rec = JSON.parse(readFileSync(join(b.dir, 'receipt.json'), 'utf8'))
      assert.ok(OUTCOME_SEVERITY[rec.outcome] >= OUTCOME_SEVERITY[o], `upstream ${o} laundered to ${rec.outcome}`)
    } else {
      assert.equal(existsSync(b.dir), false, `upstream ${o} still produced a run dir`)
    }
  }
})

test('a downstream receipt carries the upstream void register forward (adverse evidence survives)', () => {
  const broken = { ...F2, content_sha256: undefined }
  const a = writeRun('void-a', { outcome: 'partial', facts: [F1, broken] })
  const b = runDownstream(a, { name: 'void-b' })
  assert.equal(b.started, true)
  const rec = JSON.parse(readFileSync(join(b.dir, 'receipt.json'), 'utf8'))
  assert.equal(rec.void_register.length, 1)
  assert.equal(rec.void_register[0].reason, 'low_trust')
  assert.equal(rec.void_register[0].stage, 'stack')
  assert.equal(readRunDir(b.dir).facts.length, 1, 'an unattributable fact was inherited anyway')
})

// ---------------------------------------------------------------------------

console.log(`\n${'═'.repeat(80)}`)

// ---------------------------------------------------------------------------
// CRIT-3 · upstream void ingestion. Before this, NOTHING read void.jsonl, so composing
// two looms discarded the upstream's entire adverse-evidence channel.
// ---------------------------------------------------------------------------

function voidRunDir(lines) {
  const d = mkdtempSync(join(tmpdir(), 'ssl2-void-'))
  if (lines !== null) writeFileSync(join(d, VOID_FILE), lines.join('\n') + (lines.length ? '\n' : ''))
  return d
}
const V_OK = { fact_id: 'a1b2c3d4e5f60718', reason: 'unreachable', stage: 'verify', observed_at: '2026-07-26T00:00:00Z' }
const V_FAB = { fact_id: 'deadbeefcafe0123', reason: 'fabricated', stage: 'synthesize', observed_at: '2026-07-26T00:00:00Z', claim: 'X causes Y' }

test('CRIT-3 a valid upstream void entry is ingested', () => {
  const d = voidRunDir([JSON.stringify(V_OK)])
  const r = ingestUpstreamVoids(d, { run_id: 'UP' })
  assert.equal(r.present, true)
  assert.equal(r.ingested.length, 1)
  assert.equal(r.ingested[0].entry.reason, 'unreachable')
  rmSync(d, { recursive: true })
})

test('CRIT-3 NOTHING IS LOST: ingested + quarantined always equals the line count', () => {
  const d = voidRunDir([
    JSON.stringify(V_OK), JSON.stringify(V_FAB), '{broken',
    JSON.stringify({ ...V_FAB, claim: undefined }), JSON.stringify({ reason: 'unreachable', stage: 'verify', observed_at: 'T' }),
  ])
  const r = ingestUpstreamVoids(d)
  assert.equal(r.ingested.length + r.quarantined.length, r.lines, 'a line must never vanish')
  assert.equal(r.lines, 5)
  rmSync(d, { recursive: true })
})

test('CRIT-3 an UNPARSEABLE line is QUARANTINED with its raw text, never dropped', () => {
  const d = voidRunDir(['{not json at all'])
  const r = ingestUpstreamVoids(d)
  assert.equal(r.ingested.length, 0)
  assert.equal(r.quarantined.length, 1)
  assert.match(r.quarantined[0].reason, /unparseable/)
  assert.match(r.quarantined[0].raw, /not json/, 'the raw line must be preserved for the auditor')
  rmSync(d, { recursive: true })
})

test('CRIT-3 a SCHEMA-INVALID entry is quarantined, not silently skipped', () => {
  const d = voidRunDir([JSON.stringify({ reason: 'unreachable', stage: 'verify', observed_at: 'T' })])
  const r = ingestUpstreamVoids(d)
  assert.equal(r.quarantined.length, 1)
  assert.match(r.quarantined[0].reason, /anyOf/, 'must name the identity failure')
  rmSync(d, { recursive: true })
})

test('CRIT-3 a RULE-invalid entry (fabricated without claim) is quarantined', () => {
  const d = voidRunDir([JSON.stringify({ fact_id: 'deadbeefcafe0123', reason: 'fabricated', stage: 'synthesize', observed_at: 'T' })])
  const r = ingestUpstreamVoids(d)
  assert.equal(r.quarantined.length, 1)
  assert.match(r.quarantined[0].reason, /requires 'claim'/)
  rmSync(d, { recursive: true })
})

test('CRIT-3 quarantine names the LINE so an auditor can find it', () => {
  const d = voidRunDir([JSON.stringify(V_OK), '{broken'])
  const r = ingestUpstreamVoids(d)
  assert.equal(r.quarantined[0].at, `${VOID_FILE}:2`)
  rmSync(d, { recursive: true })
})

test('CRIT-3 ABSENT is not the same as NONE', () => {
  const empty = voidRunDir([])
  const missing = mkdtempSync(join(tmpdir(), 'ssl2-novoid-'))
  assert.equal(ingestUpstreamVoids(empty).present, true, 'an empty file IS present')
  assert.equal(ingestUpstreamVoids(missing).present, false, 'a missing file is ABSENT')
  rmSync(empty, { recursive: true }); rmSync(missing, { recursive: true })
})

test('CRIT-3 receipt claims voids + file ABSENT => hard contradiction', () => {
  const missing = mkdtempSync(join(tmpdir(), 'ssl2-novoid2-'))
  const v = auditVoidIngestion(ingestUpstreamVoids(missing), { core: { void_count: 2 } })
  assert.ok(v.some((x) => /ABSENT/.test(x)))
  rmSync(missing, { recursive: true })
})

test('CRIT-3 receipt claims ZERO voids + file absent => NO violation (does not false-positive)', () => {
  const missing = mkdtempSync(join(tmpdir(), 'ssl2-novoid3-'))
  assert.deepEqual(auditVoidIngestion(ingestUpstreamVoids(missing), { core: { void_count: 0 } }), [])
  rmSync(missing, { recursive: true })
})

test('CRIT-3 a COUNT MISMATCH between receipt and register is a violation', () => {
  const d = voidRunDir([JSON.stringify(V_OK)])
  const v = auditVoidIngestion(ingestUpstreamVoids(d), { core: { void_count: 4 } })
  assert.ok(v.some((x) => /registers disagree/.test(x)))
  rmSync(d, { recursive: true })
})

test('CRIT-3 quarantined entries force a NOT-ok downstream (uninterpretable void is unresolved)', () => {
  const d = voidRunDir(['{broken'])
  const v = auditVoidIngestion(ingestUpstreamVoids(d), { core: { void_count: 1 } })
  assert.ok(v.some((x) => /must not\s+emit `ok`/.test(x) || /QUARANTINED/.test(x)))
  rmSync(d, { recursive: true })
})

test('CRIT-3 provenance is carried in a WRAPPER so the entry still validates', () => {
  const d = voidRunDir([JSON.stringify(V_OK)])
  const r = ingestUpstreamVoids(d, { run_id: 'UP-9' })
  assert.equal(r.ingested[0].inherited_from, 'UP-9')
  // the entry itself must be untouched — adding fields would break additionalProperties:false
  assert.deepEqual(r.ingested[0].entry, V_OK)
  rmSync(d, { recursive: true })
})

test('CRIT-3 blank lines are ignored without being counted as lost', () => {
  const d = voidRunDir([JSON.stringify(V_OK), '', '   ', JSON.stringify(V_FAB)])
  const r = ingestUpstreamVoids(d)
  assert.equal(r.lines, 2)
  assert.equal(r.ingested.length, 2)
  assert.equal(r.quarantined.length, 0)
  rmSync(d, { recursive: true })
})

test('CRIT-3 a non-string / empty dir is handled without throwing', () => {
  for (const bad of ['', null, undefined, 42]) {
    const r = ingestUpstreamVoids(bad)
    assert.equal(r.present, false)
    assert.equal(r.ingested.length, 0)
  }
})

test('CRIT-3 auditVoidIngestion tolerates a missing receipt (no claim to compare)', () => {
  const d = voidRunDir([JSON.stringify(V_OK)])
  assert.deepEqual(auditVoidIngestion(ingestUpstreamVoids(d), undefined), [])
  rmSync(d, { recursive: true })
})

console.log('Scope: composition contract only. AC-6 end-to-end with the real runner needs lib/receipt.mjs (not mine).')


test('A-9 INVERSION regression: only the SSOT-normalised address is accepted (Zen/R16)', () => {
  // This gate was INVERTED IN BOTH DIRECTIONS: it compared against the raw excerpt and a LOCAL
  // whitespace-only collapse, while facts.mjs mints from the SSOT normaliseExcerpt (NFC + collapse +
  // trim). So a correctly-minted fact from an NFD excerpt was REFUSED and a raw-NFD id the SSOT would
  // never mint was ACCEPTED. It was a regression from my own A-9 fix: I flipped the gate ON and
  // propagated R10 into the schemas.mjs prose but never into this comparison. Prose is not propagation.
  // Codepoints are explicit — a composed literal can be normalised in transit through an editor or a
  // shell, which is exactly how my first verification of this fooled me into reporting it unfixed.
  const url = 'https://x.example/a'
  const NFD = 'cafe\u0301 latte'
  const NFC = 'caf\u00e9 latte'
  assert.notEqual(NFD, NFC, 'the forms must be distinct bytes or this test means nothing')
  assert.equal(NFD.normalize('NFC'), NFC)

  const ssotId = mintFactId(url, NFD)
  assert.equal(ssotId, mintFactId(url, NFC), 'both forms must mint the SAME id')
  assert.equal(verifyFactAddress({ fact_id: ssotId, source_url: url, excerpt: NFD }).ok, true,
    'the SSOT-minted id must be ACCEPTED for the NFD excerpt')
  assert.equal(verifyFactAddress({ fact_id: ssotId, source_url: url, excerpt: NFC }).ok, true,
    'and for the NFC excerpt')

  const rawId = createHash('sha256').update(`${url}\n${NFD}`).digest('hex').slice(0, 16)
  assert.notEqual(rawId, ssotId)
  assert.equal(verifyFactAddress({ fact_id: rawId, source_url: url, excerpt: NFD }).ok, false,
    'a raw-NFD id the SSOT would never mint must be REFUSED')
})

test('A-9 the DECLARED whitespace normalisation is honoured (not over-tightened)', () => {
  const url = 'https://x.example/w'
  const id = mintFactId(url, 'two   spaced\nwords')
  assert.equal(verifyFactAddress({ fact_id: id, source_url: url, excerpt: 'two spaced words' }).ok, true)
})

test('A-9 a forged all-zero id is still refused', () => {
  assert.equal(verifyFactAddress({ fact_id: '0'.repeat(16), source_url: 'https://x.example/a', excerpt: 'e' }).ok, false)
})

// ---------------------------------------------------------------------------
// zen.27 · PARSE BUDGET FAIL-OPENS. Four separate ways an unbounded or unbound-able input got past
// the budget layer. Grouped because they share one root shape: a limit that was DECLARED, or a hash
// that was NAMED, without the runtime behaviour the declaration implies.
// ---------------------------------------------------------------------------
describe('zen.27 · parse budgets')

const OVER_LINE = 'x'.repeat(PARSE_BUDGETS.LINE_BYTES + 1)

test('Z27a facts.jsonl over MAX_FACTS records is refused before parse', () => {
  // A byte budget is not a record-count budget: tiny records slip millions of objects under it.
  const raw = Array.from({ length: PARSE_BUDGETS.MAX_FACTS + 1 }, (_, i) => `{"n":${i}}`).join('\n') + '\n'
  const d = writeRun('z27a-over', { outcome: 'ok', factsRaw: raw })
  const r = readRunDir(d)
  assert.equal(r.error, 'E_BUDGET_EXCEEDED', `expected a budget refusal, got ${r.error ?? 'success'}`)
  assert.match(r.reason, /fact records exceeds/)
  assert.match(r.reason, /byte budget does not bound record count/)
})

test('Z27a exactly MAX_FACTS records is ACCEPTED (the bound is not off-by-one)', () => {
  // A guard tested only from the failing side can be one record too tight and no test would know.
  const raw = Array.from({ length: PARSE_BUDGETS.MAX_FACTS }, (_, i) => `{"n":${i}}`).join('\n') + '\n'
  const d = writeRun('z27a-at', { outcome: 'ok', factsRaw: raw })
  const r = readRunDir(d)
  assert.equal(r.error, undefined, `at-limit must be accepted, got ${r.error}: ${r.reason}`)
  assert.equal(r.facts.length, PARSE_BUDGETS.MAX_FACTS)
})

test('Z27a a trailing newline does not consume a record of budget', () => {
  const raw = Array.from({ length: PARSE_BUDGETS.MAX_FACTS }, (_, i) => `{"n":${i}}`).join('\n') + '\n\n\n'
  const d = writeRun('z27a-blank', { outcome: 'ok', factsRaw: raw })
  assert.equal(readRunDir(d).error, undefined, 'blank lines must not count as records')
})

test('Z27b a single over-LINE_BYTES fact line is refused before JSON.parse', () => {
  // Under the byte budget (one line, ~64 KiB) and only ONE record — so both other gates pass and the
  // unbounded allocation happens anyway. A bound on one of two parallel read paths bounds neither.
  const d = writeRun('z27b-over', { outcome: 'ok', factsRaw: `{"t":"${OVER_LINE}"}\n` })
  const r = readRunDir(d)
  assert.equal(r.error, 'E_BUDGET_EXCEEDED', `expected a per-record budget refusal, got ${r.error ?? 'success'}`)
  assert.match(r.reason, /per-record budget/)
})

test('Z27b a fact line at exactly LINE_BYTES is accepted', () => {
  const pad = 'y'.repeat(PARSE_BUDGETS.LINE_BYTES - '{"t":""}'.length)
  const line = `{"t":"${pad}"}`
  assert.equal(Buffer.byteLength(line, 'utf8'), PARSE_BUDGETS.LINE_BYTES, 'fixture must sit exactly ON the bound')
  const d = writeRun('z27b-at', { outcome: 'ok', factsRaw: `${line}\n` })
  assert.equal(readRunDir(d).error, undefined, 'at-limit line must be accepted')
})

test('Z27b the refusal names the offending line number', () => {
  const d = writeRun('z27b-line3', { outcome: 'ok', factsRaw: `{"a":1}\n{"b":2}\n{"t":"${OVER_LINE}"}\n` })
  assert.match(readRunDir(d).reason, /line 3:/, 'a budget refusal a reader cannot locate is a number, not a finding')
})

test('Z27c two overlong void lines sharing a 2000-byte prefix hash DIFFERENTLY', () => {
  // THE DEFECT: the call site passed `line.slice(0, 2000)`, so raw_sha256 was a digest of the PREFIX.
  // Any two hostile lines with a common opening produced one hash — the record bound bytes it never saw.
  const pre = 'P'.repeat(PARSE_BUDGETS.LINE_BYTES + 1)
  const a = voidRunDir([`${pre}AAAA`])
  const b = voidRunDir([`${pre}BBBB`])
  const qa = ingestUpstreamVoids(a, {}).quarantined[0]
  const qb = ingestUpstreamVoids(b, {}).quarantined[0]
  assert.ok(qa && qb, 'both overlong lines must be quarantined')
  assert.notEqual(qa.raw_sha256, qb.raw_sha256, 'two different refused lines must not share one hash')
  rmSync(a, { recursive: true }); rmSync(b, { recursive: true })
})

test('Z27c raw_bytes reports the TRUE line length, not the truncation width', () => {
  const line = 'Q'.repeat(PARSE_BUDGETS.LINE_BYTES + 500)
  const d = voidRunDir([line])
  const q = ingestUpstreamVoids(d, {}).quarantined[0]
  assert.equal(q.raw_bytes, Buffer.byteLength(line, 'utf8'), 'the record understated the size by ~30x')
  assert.notEqual(q.raw_bytes, 2000, 'raw_bytes must not be the display cap')
  rmSync(d, { recursive: true })
})

test('Z27c the DISPLAY field stays truncated (hash full, show a prefix)', () => {
  const d = voidRunDir(['R'.repeat(PARSE_BUDGETS.LINE_BYTES + 500)])
  const q = ingestUpstreamVoids(d, {}).quarantined[0]
  assert.ok(q.raw.length <= 2000, 'fixing the hash must not start inlining 64 KiB of hostile input')
  rmSync(d, { recursive: true })
})

test('Z27c the full-line hash matches an independent sha256 of the whole line', () => {
  const line = 'S'.repeat(PARSE_BUDGETS.LINE_BYTES + 7)
  const d = voidRunDir([line])
  const q = ingestUpstreamVoids(d, {}).quarantined[0]
  assert.equal(q.raw_sha256, sha256(line), 'the digest must be of the line, computed the obvious way')
  rmSync(d, { recursive: true })
})

test('Z27d an over-BUDGET void file is not recorded with the empty-string hash', () => {
  // THE DEFECT: quarantineRecord(at, '', reason) hashed '' -> e3b0c442... for EVERY over-budget file,
  // with raw_bytes 0. An empty hash is worse than no hash: it looks like evidence and binds nothing.
  const d = mkdtempSync(join(tmpdir(), 'ssl2-void-big-'))
  writeFileSync(join(d, VOID_FILE), 'z'.repeat(PARSE_BUDGETS.VOID_BYTES + 1))
  const q = ingestUpstreamVoids(d, {}).quarantined[0]
  assert.ok(q, 'an over-budget register must still be quarantined')
  assert.notEqual(q.raw_sha256, sha256(''), 'the empty-string digest binds nothing')
  assert.equal(q.raw_bytes, PARSE_BUDGETS.VOID_BYTES + 1, 'raw_bytes must be the real file size, not 0')
  assert.equal(q.hash_complete, true, 'an 8 MiB file is under the hash ceiling, so coverage is complete')
  rmSync(d, { recursive: true })
})

test('Z27d two DIFFERENT over-budget void files get different hashes', () => {
  const mk = (fill) => {
    const d = mkdtempSync(join(tmpdir(), 'ssl2-void-big-'))
    writeFileSync(join(d, VOID_FILE), fill.repeat(PARSE_BUDGETS.VOID_BYTES + 1))
    return d
  }
  const a = mk('a'); const b = mk('b')
  const qa = ingestUpstreamVoids(a, {}).quarantined[0]
  const qb = ingestUpstreamVoids(b, {}).quarantined[0]
  assert.notEqual(qa.raw_sha256, qb.raw_sha256, 'an auditor comparing two runs saw identical hashes')
  rmSync(a, { recursive: true }); rmSync(b, { recursive: true })
})

test('Z27d an over-COUNT void register also binds its real content', () => {
  const lines = Array.from({ length: PARSE_BUDGETS.MAX_VOIDS + 1 }, () => JSON.stringify(V_OK))
  const d = voidRunDir(lines)
  const q = ingestUpstreamVoids(d, {}).quarantined[0]
  assert.match(q.reason, /exceeds the .* budget/)
  assert.notEqual(q.raw_sha256, sha256(''), 'the over-count path had the same empty-hash defect')
  assert.ok(q.raw_bytes > 0, 'a register with 50001 entries is not 0 bytes')
  rmSync(d, { recursive: true })
})

test('Z27d a PARTIAL hash is named prefix_sha256 and raw_sha256 is ABSENT', () => {
  // COVERAGE IS PART OF THE CLAIM. Putting a prefix digest in a field meaning "the hash of the content"
  // is exactly the Z27c defect; repeating it in the fix for Z27c would be self-defeating.
  const d = mkdtempSync(join(tmpdir(), 'ssl2-ceil-'))
  const p = join(d, 'big.bin')
  writeFileSync(p, 'w'.repeat(4096))
  const partial = hashFileBounded(p, 1024)
  assert.equal(partial.complete, false)
  assert.equal(partial.hashed_bytes, 1024)
  assert.equal(partial.file_bytes, 4096)
  assert.equal(partial.raw_sha256, undefined, 'a prefix digest must NEVER occupy the full-content field')
  assert.equal(partial.prefix_sha256, sha256('w'.repeat(1024)), 'and it must be an honest prefix digest')
  rmSync(d, { recursive: true })
})

test('Z27d a COMPLETE hash is named raw_sha256 and prefix_sha256 is ABSENT', () => {
  const d = mkdtempSync(join(tmpdir(), 'ssl2-ceil-'))
  const p = join(d, 'small.bin')
  writeFileSync(p, 'v'.repeat(64))
  const full = hashFileBounded(p, 1 << 20)
  assert.equal(full.complete, true)
  assert.equal(full.raw_sha256, sha256('v'.repeat(64)))
  assert.equal(full.prefix_sha256, undefined, 'a complete digest must not also advertise partiality')
  rmSync(d, { recursive: true })
})

test('Z27d hashing a refused file uses CONSTANT memory (chunked, not slurped)', () => {
  // The budget exists so a hostile size cannot exhaust memory. If the refusal path itself slurped the
  // file to hash it, the fix would reintroduce the very exhaustion the budget prevents.
  const d = mkdtempSync(join(tmpdir(), 'ssl2-ceil-'))
  const p = join(d, 'chunky.bin')
  const size = PARSE_BUDGETS.HASH_CHUNK_BYTES * 3 + 17
  writeFileSync(p, Buffer.alloc(size, 0x41))
  const before = process.memoryUsage().heapUsed
  const r = hashFileBounded(p)
  const grew = process.memoryUsage().heapUsed - before
  assert.equal(r.complete, true)
  assert.equal(r.hashed_bytes, size)
  assert.ok(grew < size, `heap grew ${grew} for a ${size}-byte file — the read was not chunked`)
  rmSync(d, { recursive: true })
})

test('Z27d an unreadable refused file records hash_error rather than a fake digest', () => {
  const r = hashFileBounded(join(tmpdir(), 'ssl2-definitely-absent-9e7f1a'))
  assert.equal(r.raw_sha256, undefined, 'no digest may be invented for a file that could not be read')
  assert.ok(typeof r.hash_error === 'string' && r.hash_error.length > 0, 'the failure must be stated')
})


if (failed.length > 0) {
  console.error(`FAIL — ${failed.length} of ${passed + failed.length} tests failed:`)
  for (const f of failed) console.error(`  [${f.section}] ${f.name}\n      ${f.message}`)
  process.exit(1)
}
// The previous line read `${passed}/${passed}` — an unconditional perfect ratio that could never
// show a shortfall. Every count this suite ever printed was a tautology rather than a measurement.
// ═══ HD-1 — a whitespace-only excerpt LAUNDERED across the stacking seam ═══════════════════════
//
// Raised by CMD1 (HUNTER-D), re-derived here by execution before any fix. `ledger.add` has always
// refused an excerpt that normalises to empty ("an empty span is not evidence"), but `inheritFacts`
// validated FACT_SCHEMA only — and `minLength` counts whitespace. So a fact the ledger would reject
// at mint time crossed the seam and arrived downstream as inherited evidence backing nothing.
//
// Pinned as PARITY between the two doors, not as a new rule: whatever `ledger.add` refuses on these
// two fields, inheritance must refuse identically.
const HD1 = (excerpt, source_url = 'https://hd1.example/a') => ({
  fact_id: mintFactId(source_url, excerpt),
  text: 'a real claim',
  source_url,
  excerpt,
  content_sha256: '0'.repeat(64),
  trust_tier: 'primary',
  fetched_at: '2026-01-01T00:00:00.000Z',
})

test('HD-1a a whitespace-only excerpt is NOT inherited', () => {
  const r = inheritFacts([HD1('  ')], { verifyAddress: false })
  assert.equal(r.facts.length, 0, 'a span that normalises to nothing is not evidence')
  assert.equal(r.voided.length, 1)
  assert.equal(r.voided[0].reason, 'low_trust')
})

test('HD-1b the void note names the NORMALISATION, not a schema violation', () => {
  // A schema \S band-aid would shadow this semantic message with a contract error, and is weaker
  // than what normalisation actually sees. The message is the difference between a reader learning
  // "this span was empty" and "this object failed a rule".
  const r = inheritFacts([HD1('\t\n  ')], { verifyAddress: false })
  assert.match(r.notes.join(' '), /excerpt normalises to empty/)
})

test('HD-1c inheritance and ledger.add agree on every excerpt shape (parity is the fix)', () => {
  for (const ex of ['  ', '\t', '\n\n', '   ']) {
    let ledgerRefused = false
    // A BARE `catch` made this test VACUOUS on its first draft: `createLedger` was not imported, the
    // ReferenceError was swallowed, `ledgerRefused` was unconditionally true, and the assertion
    // passed without the ledger ever being called. Re-throwing the wiring errors is what makes the
    // comparison real. A check that cannot fail is not a check.
    try { createLedger().add(HD1(ex)) } catch (e) {
      if (e instanceof ReferenceError) throw e
      ledgerRefused = true
    }
    const inherited = inheritFacts([HD1(ex)], { verifyAddress: false }).facts.length
    assert.equal(ledgerRefused, inherited === 0,
      `doors disagree on ${JSON.stringify(ex)}: ledger refused=${ledgerRefused}, inherited=${inherited}`)
  }
})

test('HD-1d a blank source_url is not inherited — a fact must be locatable', () => {
  const r = inheritFacts([HD1('a real span', '   ')], { verifyAddress: false })
  assert.equal(r.facts.length, 0)
  assert.match(r.notes.join(' '), /source_url is blank/)
})

test('HD-1e an HONEST fact still crosses the seam (the guard is not over-tightened)', () => {
  const r = inheritFacts([HD1('a genuinely quoted span')], { verifyAddress: false })
  assert.equal(r.facts.length, 1, 'over-tightening this guard would break legitimate stacking')
  assert.equal(r.voided.length, 0)
})

console.log(`SSL2-COUNT ${passed + failed}`)
console.log(`PASS — ${passed}/${passed + failed} tests green (lib/stack.mjs)`)
