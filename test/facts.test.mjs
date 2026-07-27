/**
 * SSL2 fact-ledger tests — lib/facts.mjs.
 *
 * Run:  node test/facts.test.mjs        Exit: 0 = all pass, 1 = any failure.
 * No test framework, no dependencies: `node:assert/strict` + a 30-line harness.
 *
 * WHAT THIS SUITE IS FOR. facts.mjs is the code-side integrity gate that a schema cannot be:
 * schemas can require a non-empty `fact_ids` array but cannot require the ids to EXIST. So the
 * tests that matter are the ones that try to get invented evidence PAST the gate — a forged id, a
 * cross-forged id, a resurrected void, a laundered fabrication, a same-id content substitution —
 * plus the reproducibility properties AC-5 pins. Nine unit groups, then an INTEGRATION group that
 * exercises the whole mint → add → resolve → classify → hash chain on realistic multi-source
 * ledgers, then a boundary/adversarial group.
 *
 * Zen F4 (token SSL2-R4) is covered in GROUP 8 (the canonical-JSON substrate), GROUP 9 (the root
 * binds content; a forced-same-id mutation moves it; the pre-F4 id-only root provably did not),
 * GROUP 4 (same-id-different-core is a hard COLLISION and a malformed id is rejected as such), and
 * GROUP 10 (the same properties at 12-fact run scale).
 *
 * DISCIPLINE. No test is fitted to the implementation: every hash/id assertion recomputes the
 * documented formula independently in the test rather than comparing the module to itself, and
 * every reproducibility claim is asserted as an EQUALITY BETWEEN TWO INDEPENDENTLY BUILT LEDGERS
 * rather than a snapshot literal (a frozen literal would only prove the value has not changed,
 * not that the property holds).
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {
  LIMITS, STAGES, TRUST_TIERS, VOID_ENTRY_SCHEMA, VOID_REASONS,
} from '../lib/schemas.mjs'
import {
  FACT_ID_LENGTH,
  canonicalJson,
  classifyUnresolved,
  createLedger,
  evidenceHash,
  factCore,
  isFactIdShaped,
  mintFact,
  mintFactId,
  normaliseExcerpt,
  resolveFactIds,
  validateFact,
} from '../lib/facts.mjs'

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let passed = 0
const failures = []
let n = 0

function test(name, fn) {
  n += 1
  const label = String(n).padStart(3, '0')
  try {
    fn()
    passed += 1
    console.log(`  ok   ${label}  ${name}`)
  } catch (err) {
    failures.push({ label, name, err })
    console.log(`  FAIL ${label}  ${name}`)
    console.log(`         ${err.message.split('\n')[0]}`)
  }
}

function group(title) {
  console.log(`\n${title}`)
}

// ---------------------------------------------------------------------------
// Fixtures — independent of the module under test wherever it matters
// ---------------------------------------------------------------------------

/** Independent sha256 helper: the tests must not borrow the module's own hashing path. */
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex')

/** The documented fact_id formula, recomputed here from first principles. */
const expectId = (url, normalisedExcerpt) => sha256(`${url}\n${normalisedExcerpt}`).slice(0, 16)

/**
 * Build a schema-valid fact. `over` is applied AFTER the id is minted, so a test that overrides
 * `fact_id` produces a deliberately forged fact and a test that overrides `excerpt` produces a
 * deliberately desynchronised one — both are shapes this suite needs.
 */
function makeFact(url, excerpt, over = {}) {
  return {
    fact_id: mintFactId(url, excerpt),
    text: `claim supported by ${url}`,
    source_url: url,
    excerpt,
    content_sha256: sha256(`body-of ${url}`),
    trust_tier: 'primary',
    ...over,
  }
}

/**
 * A schema-valid void-entry option bag. `observed_at` is REQUIRED by VOID_ENTRY_SCHEMA and the
 * ledger refuses to invent it (no wall-clock read in a reproducibility-critical module), so every
 * void call site must supply one — this keeps that explicit without obscuring each test's intent.
 */
const VOID = (over = {}) => ({
  reason: 'unreachable',
  stage: 'verify',
  observed_at: '2026-07-26T12:00:00Z',
  ...over,
})

const U1 = 'https://docs.example.org/guide'
const U2 = 'https://github.com/example/repo'
const U3 = 'https://blog.example.net/2026/07/post'
const U4 = 'https://standards.example.io/spec/v3'

// ---------------------------------------------------------------------------
group('GROUP 1 — normaliseExcerpt: the answer to CMD3 excerpt-stability challenge')
// ---------------------------------------------------------------------------

test('collapses an internal run of spaces to exactly one', () => {
  assert.equal(normaliseExcerpt('alpha    beta'), 'alpha beta')
})

test('trims leading and trailing whitespace', () => {
  assert.equal(normaliseExcerpt('\n\t  alpha beta \n '), 'alpha beta')
})

test('collapses newlines and tabs (HTML re-render / line-wrap drift)', () => {
  assert.equal(normaliseExcerpt('alpha\n\tbeta\r\ngamma'), 'alpha beta gamma')
})

test('NFC-composes a decomposed grapheme so NFD and NFC agree', () => {
  const nfd = 'café' // cafe + combining acute
  const nfc = 'café'
  assert.notEqual(nfd, nfc, 'fixture must actually differ byte-wise or the test proves nothing')
  assert.equal(normaliseExcerpt(nfd), normaliseExcerpt(nfc))
  assert.equal(normaliseExcerpt(nfd), nfc)
})

test('collapses NBSP (U+00A0) — the &nbsp; leakage case from HTML extraction', () => {
  assert.equal(normaliseExcerpt('alpha beta'), 'alpha beta')
})

test('collapses the Unicode space family (em space, thin space)', () => {
  assert.equal(normaliseExcerpt('a b c'), 'a b c')
})

test('a whitespace-only excerpt normalises to the empty string', () => {
  assert.equal(normaliseExcerpt(' \n\t  '), '')
})

test('does NOT case-fold or strip punctuation — those are semantic differences', () => {
  assert.equal(normaliseExcerpt('The API, v3.'), 'The API, v3.')
})

test('is idempotent: normalising twice equals normalising once', () => {
  const raw = '  Mixed \n whitespace\t\tand café  '
  assert.equal(normaliseExcerpt(normaliseExcerpt(raw)), normaliseExcerpt(raw))
})

test('throws TypeError on a non-string excerpt instead of addressing "undefined"', () => {
  assert.throws(() => normaliseExcerpt(undefined), TypeError)
  assert.throws(() => normaliseExcerpt(42), TypeError)
  assert.throws(() => normaliseExcerpt(null), TypeError)
})

// ---------------------------------------------------------------------------
group('GROUP 2 — mintFactId: content addressing')
// ---------------------------------------------------------------------------

test('FACT_ID_LENGTH and LIMITS.SHORT are PINNED to literals (anti-tautology, T18)', () => {
  // Both were used ONLY as `FACT_ID_LENGTH` / `LIMITS.SHORT + 1` in assertions — expectations DERIVED
  // from the constants under test, with no literal pin anywhere in the suite. Change FACT_ID_LENGTH to
  // 8 and every id-length assertion still passed; change LIMITS.SHORT and the boundary case moved with
  // it. Those assertions proved nothing. A change to either bound must now break this test and force a
  // deliberate decision, which is the entire purpose of declaring a bound.
  assert.equal(FACT_ID_LENGTH, 16, 'fact_id length changed — was that deliberate?')
  assert.equal(LIMITS.SHORT, 512, 'LIMITS.SHORT changed — was that deliberate?')
})

test('an id is exactly 16 hex chars — asserted against the LITERAL, not the constant', () => {
  const id = mintFactId(U1, 'anchor excerpt')
  assert.equal(id.length, 16)
  assert.match(id, /^[0-9a-f]{16}$/)
})

test(`returns exactly ${FACT_ID_LENGTH} lowercase hex characters`, () => {
  const id = mintFactId(U1, 'a verbatim span')
  assert.equal(id.length, FACT_ID_LENGTH)
  assert.match(id, /^[0-9a-f]+$/)
  assert.ok(isFactIdShaped(id))
})

test('matches the documented formula recomputed independently in the test', () => {
  assert.equal(mintFactId(U1, '  the   quoted\n span  '), expectId(U1, 'the quoted span'))
})

test('is deterministic across repeated calls', () => {
  const a = mintFactId(U2, 'same input')
  const b = mintFactId(U2, 'same input')
  assert.equal(a, b)
})

test('the SAME excerpt from DIFFERENT source_urls mints different ids', () => {
  assert.notEqual(mintFactId(U1, 'identical span'), mintFactId(U2, 'identical span'))
})

test('the SAME source_url with DIFFERENT excerpts mints different ids', () => {
  assert.notEqual(mintFactId(U1, 'first span'), mintFactId(U1, 'second span'))
})

test('source_url is byte-significant: a trailing slash is a different resource', () => {
  assert.notEqual(mintFactId('https://x.test/a', 'span'), mintFactId('https://x.test/a/', 'span'))
})

test('STABLE across whitespace-run variants of one logical excerpt', () => {
  const base = mintFactId(U1, 'the loom verifies citations')
  assert.equal(mintFactId(U1, 'the  loom   verifies\tcitations'), base)
  assert.equal(mintFactId(U1, '\n the loom verifies citations \n'), base)
})

test('STABLE across NBSP vs plain space', () => {
  assert.equal(mintFactId(U1, 'rate limit'), mintFactId(U1, 'rate limit'))
})

test('STABLE across NFD vs NFC composition', () => {
  assert.equal(mintFactId(U1, 'exposé'), mintFactId(U1, 'exposé'))
})

test('STABLE across CRLF vs LF line endings', () => {
  assert.equal(mintFactId(U1, 'line one\r\nline two'), mintFactId(U1, 'line one\nline two'))
})

test('the "\\n" delimiter cannot be forged by an excerpt containing a newline', () => {
  // Collapse happens BEFORE the join, so no excerpt can inject the delimiter.
  assert.notEqual(mintFactId('https://x.test/a', 'b\nc'), mintFactId('https://x.test/a\nb', 'c'))
})

test('throws TypeError on a non-string source_url', () => {
  assert.throws(() => mintFactId(undefined, 'span'), TypeError)
  assert.throws(() => mintFactId({ url: U1 }, 'span'), TypeError)
})

test('throws TypeError on a non-string excerpt (propagated from normaliseExcerpt)', () => {
  assert.throws(() => mintFactId(U1, undefined), TypeError)
})

test('is pure arithmetic with no policy: an empty excerpt still mints, equal to whitespace-only', () => {
  assert.equal(mintFactId(U1, ''), mintFactId(U1, '   \n '))
  assert.equal(mintFactId(U1, ''), expectId(U1, ''))
})

test('handles a >100KB excerpt and stays whitespace-stable at that size', () => {
  const long = 'lorem ipsum dolor sit amet '.repeat(4200) // ~113 KB
  assert.ok(long.length > 100_000, `fixture too small: ${long.length}`)
  const variant = long.replace(/ /g, '\n \t')
  const id = mintFactId(U3, long)
  assert.ok(isFactIdShaped(id))
  assert.equal(mintFactId(U3, variant), id)
})

// ---------------------------------------------------------------------------
group('GROUP 3 — ledger.add: the forgery gate and FACT_SCHEMA shape')
// ---------------------------------------------------------------------------

test('accepts a valid fact, which then resolves via has/get', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a verified span')
  const { fact, added } = l.add(f)
  assert.equal(added, true)
  assert.equal(l.size(), 1)
  assert.ok(l.has(f.fact_id))
  assert.equal(l.get(f.fact_id).excerpt, 'a verified span')
  assert.equal(fact.fact_id, f.fact_id)
})

test('REJECTS a forged fact_id — an agent cannot assert an id', () => {
  const l = createLedger()
  const forged = makeFact(U1, 'real span', { fact_id: 'deadbeefdeadbeef' })
  assert.throws(() => l.add(forged), /forged fact_id/)
  assert.equal(l.size(), 0, 'a rejected fact must not be half-admitted')
  assert.equal(l.mintedCount(), 0, 'a rejected fact must not enter the minted set')
})

test('REJECTS cross-forgery: claiming another real fact id for a different excerpt', () => {
  const l = createLedger()
  const real = makeFact(U1, 'the genuine span')
  l.add(real)
  const impostor = makeFact(U1, 'a different span entirely', { fact_id: real.fact_id })
  assert.throws(() => l.add(impostor), /forged fact_id/)
  assert.equal(l.get(real.fact_id).excerpt, 'the genuine span', 'the real fact must be untouched')
})

test('rejects a fact missing a FACT_SCHEMA required field', () => {
  const l = createLedger()
  const f = makeFact(U1, 'span')
  delete f.trust_tier
  assert.throws(() => l.add(f), /missing required field "trust_tier"/)
})

test('rejects an unknown property (additionalProperties:false is preserved)', () => {
  const l = createLedger()
  assert.throws(() => l.add(makeFact(U1, 'span', { confidence: 0.9 })), /unknown field "confidence"/)
})

test('rejects a mistyped field (content_sha256 as a number)', () => {
  const l = createLedger()
  assert.throws(() => l.add(makeFact(U1, 'span', { content_sha256: 12345 })), /must be string/)
})

test('rejects a non-object fact (array, string, null)', () => {
  const l = createLedger()
  assert.throws(() => l.add([makeFact(U1, 'span')]), TypeError)
  assert.throws(() => l.add('a fact'), TypeError)
  assert.throws(() => l.add(null), TypeError)
})

test('rejects a literally empty excerpt (FACT_SCHEMA minLength catches this one)', () => {
  const l = createLedger()
  assert.throws(() => l.add(makeFact(U1, '')), /at least 1 character/)
  assert.equal(l.size(), 0)
})

test('rejects a WHITESPACE-ONLY excerpt — the case minLength cannot express', () => {
  // length > 0 so the schema's minLength is satisfied, yet it normalises to empty, so it is not a
  // quotation. This is exactly why the ledger keeps its own normalisation-aware gate on top of the
  // schema: the SSOT cannot express "non-empty AFTER canonicalisation".
  const l = createLedger()
  assert.throws(() => l.add(makeFact(U1, ' \n\t ')), /not evidence/)
  assert.throws(() => l.add(makeFact(U1, '\u00a0\u2003')), /not evidence/)
  assert.equal(l.size(), 0)
})

test('rejects a blank source_url — a fact must be locatable', () => {
  const l = createLedger()
  assert.throws(() => l.add(makeFact('   ', 'a span')), /source_url is blank/)
})

test('accepts a fact WITHOUT the optional fetched_at field', () => {
  const l = createLedger()
  const f = makeFact(U1, 'span without a timestamp')
  assert.equal('fetched_at' in f, false)
  assert.equal(l.add(f).added, true)
  assert.equal(l.size(), 1)
})

test('the stored fact is frozen and decoupled from the caller object', () => {
  const l = createLedger()
  const input = makeFact(U1, 'immutable span')
  const { fact } = l.add(input)
  assert.throws(() => { fact.text = 'rewritten' }, TypeError)
  input.text = 'mutated after add'
  assert.notEqual(l.get(input.fact_id).text, 'mutated after add')
})

// ---------------------------------------------------------------------------
group('GROUP 4 — append-only semantics and idempotence')
// ---------------------------------------------------------------------------

test('re-adding an identical fact is idempotent, not an error', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  assert.equal(l.add(f).added, true)
  const second = l.add({ ...f })
  assert.equal(second.added, false)
  assert.equal(l.size(), 1)
  assert.equal(l.voidRegister().length, 0)
})

test('a re-add differing ONLY in fetched_at is idempotent and keeps the FIRST observation', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span', { fetched_at: '2026-07-26T10:00:00Z' })
  l.add(f)
  const again = l.add({ ...f, fetched_at: '2026-07-26T23:59:59Z' })
  assert.equal(again.added, false)
  assert.equal(l.get(f.fact_id).fetched_at, '2026-07-26T10:00:00Z')
  assert.equal(l.size(), 1)
})

test('F4: a same-id fact with a different text is a hard COLLISION, not a dedup', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  assert.throws(() => l.add({ ...f, text: 'a different claim' }), /COLLISION/)
  assert.equal(l.get(f.fact_id).text, f.text, 'the original must survive the rejected rewrite')
  assert.equal(l.size(), 1)
})

test('F4: a same-id fact with a different trust_tier or content_sha256 also COLLIDES', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  assert.throws(() => l.add({ ...f, trust_tier: 'unverified' }), /COLLISION/)
  assert.throws(() => l.add({ ...f, content_sha256: sha256('other body') }), /COLLISION/)
  assert.equal(l.size(), 1)
})

test('F4: a byte-identical core under the same id IS the idempotent case (the only one)', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  const identical = l.add(JSON.parse(JSON.stringify(f)))
  assert.equal(identical.added, false)
  assert.equal(l.size(), 1)
  // ...and the collision path is one field away, proving the check is not vacuous.
  assert.throws(() => l.add({ ...f, text: `${f.text}.` }), /COLLISION/)
})

test('F4: a fact_id outside ^[0-9a-f]{16}$ is rejected as MALFORMED before any comparison', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  for (const bad of [f.fact_id.toUpperCase(), f.fact_id.slice(0, 15), `${f.fact_id}0`, `${f.fact_id.slice(0, 15)}z`]) {
    // Either gate may attribute it: FACT_SCHEMA now carries PATTERNS.FACT_ID and runs first, and
    // the ledger keeps its own shape guard behind it. The assertion is that the rejection is
    // attributed to the fact_id SHAPE, by whichever gate reaches it.
    assert.throws(
      () => l.add({ ...f, fact_id: bad }),
      /malformed fact_id|fact_id must match/,
      `expected shape rejection: ${bad}`,
    )
  }
  assert.equal(l.size(), 0)
})

test('key ORDER in the submitted object does not make an identical fact look different', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  const reordered = {
    trust_tier: f.trust_tier,
    excerpt: f.excerpt,
    content_sha256: f.content_sha256,
    source_url: f.source_url,
    text: f.text,
    fact_id: f.fact_id,
  }
  assert.equal(l.add(reordered).added, false)
})

test('a VOIDED id cannot be resurrected by re-adding it', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span that later dies')
  l.add(f)
  l.voidFact(f.fact_id, VOID())
  assert.throws(() => l.add({ ...f }), /VOIDED/)
  assert.equal(l.has(f.fact_id), false)
})

test('the ledger handle is frozen — no caller can replace a gate', () => {
  const l = createLedger()
  assert.throws(() => { l.add = () => ({ added: true }) }, TypeError)
})

test('factIds()/facts()/voidRegister() return copies, not live internals', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  const ids = l.factIds()
  ids.push('cafecafecafecafe')
  ids.length = 0
  assert.equal(l.factIds().length, 1)
  const facts = l.facts()
  facts.pop()
  assert.equal(l.facts().length, 1)
})

// ---------------------------------------------------------------------------
group('GROUP 5 — void register: structured (AC-3) and non-launderable (R2)')
// ---------------------------------------------------------------------------

test('voidFact removes a fact from the LIVE set while keeping it MINTED', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span that goes stale')
  l.add(f)
  l.voidFact(f.fact_id, VOID())
  assert.equal(l.has(f.fact_id), false)
  assert.equal(l.wasMinted(f.fact_id), true)
  assert.equal(l.size(), 0)
  assert.equal(l.mintedCount(), 1)
})

test('voidFact REFUSES a never-minted id — fabrication cannot be laundered', () => {
  const l = createLedger()
  assert.throws(
    () => l.voidFact('0123456789abcdef', VOID()),
    /never minted/,
  )
  assert.equal(l.wasMinted('0123456789abcdef'), false, 'a refused void must not create mint history')
  assert.equal(l.voidRegister().length, 0)
})

test('voidFact refuses a double-void (a void reason is never rewritten)', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  l.voidFact(f.fact_id, VOID())
  assert.throws(
    () => l.voidFact(f.fact_id, VOID({ reason: 'contradicted', stage: 'adversary' })),
    /already voided/,
  )
  assert.equal(l.voidRegister().length, 1)
  assert.equal(l.voidEntry(f.fact_id).reason, 'unreachable')
})

test('voidFact rejects a reason outside the VOID_REASONS enum', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  assert.throws(() => l.voidFact(f.fact_id, VOID({ reason: 'meh' })), /must be one of/)
  assert.equal(l.has(f.fact_id), true, 'a rejected void must not half-remove the fact')
})

test('voidFact rejects a missing stage (VOID_ENTRY_SCHEMA required field)', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  assert.throws(() => l.voidFact(f.fact_id, { reason: 'low_trust', observed_at: '2026-07-26T12:00:00Z' }), /missing required field "stage"/)
})

test('voidFact rejects an unknown field on the void entry', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  assert.throws(
    () => l.voidFact(f.fact_id, VOID({ reason: 'low_trust', severity: 'high' })),
    /unknown field "severity"/,
  )
})

test('every void entry is a STRUCTURED object conforming to VOID_ENTRY_SCHEMA, never a string', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a contradicted span')
  l.add(f)
  l.voidFact(f.fact_id, VOID({ reason: 'contradicted', stage: 'adversary', claim: 'X is true' }))
  l.recordVoid({ source_url: U2, excerpt: 'a span we could not re-fetch', ...VOID({ stage: 'fetch' }) })
  const reg = l.voidRegister()
  assert.equal(reg.length, 2)
  for (const e of reg) {
    assert.equal(typeof e, 'object')
    for (const key of VOID_ENTRY_SCHEMA.required) assert.ok(key in e, `entry missing ${key}`)
    assert.ok(VOID_REASONS.includes(e.reason))
    assert.ok(isFactIdShaped(e.fact_id), 'a void entry must join to a fact_id, not free text')
    for (const key of Object.keys(e)) assert.ok(key in VOID_ENTRY_SCHEMA.properties, `stray key ${key}`)
  }
  assert.equal(reg[0].claim, 'X is true')
})

test('recordVoid mints-and-voids in one step: minted, not live, no retained body', () => {
  const l = createLedger()
  const { fact_id } = l.recordVoid({
    source_url: U2, excerpt: 'a span from a dead source', ...VOID({ stage: 'fetch' }),
  })
  assert.equal(fact_id, mintFactId(U2, 'a span from a dead source'))
  assert.equal(l.wasMinted(fact_id), true)
  assert.equal(l.has(fact_id), false)
  assert.equal(l.voidedFact(fact_id), null)
  assert.equal(l.size(), 0)
  assert.equal(l.mintedCount(), 1)
})

test('recordVoid refuses to shadow a LIVE fact', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a live span')
  l.add(f)
  assert.throws(
    () => l.recordVoid({ source_url: U1, excerpt: 'a live span', ...VOID({ stage: 'fetch' }) }),
    /is LIVE/,
  )
  assert.equal(l.has(f.fact_id), true)
})

test('recordVoid refuses to re-void an already voided id', () => {
  const l = createLedger()
  const args = { source_url: U2, excerpt: 'dead span', ...VOID({ stage: 'fetch' }) }
  l.recordVoid(args)
  assert.throws(() => l.recordVoid({ ...args, reason: 'low_trust' }), /already voided/)
  assert.equal(l.voidRegister().length, 1)
})

test('voidedFact retains the body of a live-then-voided fact; undefined when never voided', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span with a body')
  l.add(f)
  const other = makeFact(U2, 'another span')
  l.add(other)
  l.voidFact(f.fact_id, VOID({ reason: 'superseded', stage: 'synthesize' }))
  assert.equal(l.voidedFact(f.fact_id).excerpt, 'a span with a body')
  assert.equal(l.voidedFact(other.fact_id), undefined)
  assert.equal(l.voidedFact('ffffffffffffffff'), undefined)
})

test('the void register preserves observation order', () => {
  const l = createLedger()
  for (const [i, url] of [U1, U2, U3].entries()) {
    l.recordVoid({ source_url: url, excerpt: `dead span ${i}`, ...VOID({ stage: 'fetch' }) })
  }
  assert.deepEqual(l.voidRegister().map((e) => e.source_url), [U1, U2, U3])
})

// ---------------------------------------------------------------------------
group('GROUP 6 — resolveFactIds: total, never throws on unresolved')
// ---------------------------------------------------------------------------

test('resolves a set of all-known ids, preserving citation order', () => {
  const l = createLedger()
  const a = makeFact(U1, 'span a'); const b = makeFact(U2, 'span b')
  l.add(a); l.add(b)
  const { resolved, unresolved } = resolveFactIds(l, [b.fact_id, a.fact_id])
  assert.equal(unresolved.length, 0)
  assert.deepEqual(resolved.map((f) => f.excerpt), ['span b', 'span a'])
})

test('reports an unknown id as unresolved WITHOUT throwing (policy is the caller)', () => {
  const l = createLedger()
  const out = resolveFactIds(l, ['F-NONEXISTENT'])
  assert.deepEqual(out.unresolved, ['F-NONEXISTENT'])
  assert.equal(out.resolved.length, 0)
})

test('partitions a mixed set correctly', () => {
  const l = createLedger()
  const a = makeFact(U1, 'span a')
  l.add(a)
  const { resolved, unresolved } = resolveFactIds(l, [a.fact_id, 'aaaabbbbccccdddd'])
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].fact_id, a.fact_id)
  assert.deepEqual(unresolved, ['aaaabbbbccccdddd'])
})

test('a repeated known id cannot inflate a claim evidence count', () => {
  const l = createLedger()
  const a = makeFact(U1, 'span a')
  l.add(a)
  const { resolved } = resolveFactIds(l, [a.fact_id, a.fact_id, a.fact_id])
  assert.equal(resolved.length, 1)
})

test('a repeated unknown id is reported once', () => {
  const l = createLedger()
  const { unresolved } = resolveFactIds(l, ['nope', 'nope'])
  assert.deepEqual(unresolved, ['nope'])
})

test('an empty id list yields two empty lists', () => {
  const out = resolveFactIds(createLedger(), [])
  assert.deepEqual(out, { resolved: [], unresolved: [] })
})

test('non-string entries fail CLOSED into unresolved rather than crashing the run', () => {
  const l = createLedger()
  const { resolved, unresolved } = resolveFactIds(l, [null, 42, undefined])
  assert.equal(resolved.length, 0)
  assert.deepEqual(unresolved, ['null', '42', 'undefined'])
})

test('throws TypeError when ids is not an array (a runner bug, not agent data)', () => {
  assert.throws(() => resolveFactIds(createLedger(), 'abc'), TypeError)
  assert.throws(() => resolveFactIds(createLedger(), null), TypeError)
})

test('throws TypeError when handed something that is not a ledger', () => {
  assert.throws(() => resolveFactIds({}, []), TypeError)
  assert.throws(() => resolveFactIds(null, []), TypeError)
})

test('a voided id stops resolving — it becomes unresolved, not silently live', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  assert.equal(resolveFactIds(l, [f.fact_id]).resolved.length, 1)
  l.voidFact(f.fact_id, VOID({ reason: 'contradicted', stage: 'adversary' }))
  const after = resolveFactIds(l, [f.fact_id])
  assert.equal(after.resolved.length, 0)
  assert.deepEqual(after.unresolved, [f.fact_id])
})

// ---------------------------------------------------------------------------
group('GROUP 7 — classifyUnresolved: THE R2 RULING, decided from state')
// ---------------------------------------------------------------------------

test('a never-minted id is FABRICATED (an agent invented evidence)', () => {
  assert.equal(classifyUnresolved(createLedger(), 'F-NONEXISTENT'), 'fabricated')
})

test('a minted-then-voided id is UNREACHABLE (a coverage gap)', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span whose source died')
  l.add(f)
  l.voidFact(f.fact_id, VOID())
  assert.equal(classifyUnresolved(l, f.fact_id), 'unreachable')
})

test('an id minted straight into the void register is UNREACHABLE', () => {
  const l = createLedger()
  const { fact_id } = l.recordVoid({
    source_url: U3, excerpt: 'a span we saw once', ...VOID({ stage: 'fetch' }),
  })
  assert.equal(classifyUnresolved(l, fact_id), 'unreachable')
})

test('the void REASON does not change the classification — mint history does', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a contradicted span')
  l.add(f)
  l.voidFact(f.fact_id, VOID({ reason: 'contradicted', stage: 'adversary' }))
  assert.equal(classifyUnresolved(l, f.fact_id), 'unreachable')
})

test('throws RangeError when asked to classify a LIVE id (caller bug, not a guess)', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a live span')
  l.add(f)
  assert.throws(() => classifyUnresolved(l, f.fact_id), RangeError)
})

test('throws TypeError on a non-string id or a non-ledger', () => {
  assert.throws(() => classifyUnresolved(createLedger(), 42), TypeError)
  assert.throws(() => classifyUnresolved({}, 'abc'), TypeError)
})

test('R2 DECIDABILITY: one id string, two ledgers, two verdicts — from state alone', () => {
  const f = makeFact(U1, 'a span that exists in one world only')
  const withHistory = createLedger()
  withHistory.add(f)
  withHistory.voidFact(f.fact_id, VOID())
  const withoutHistory = createLedger()
  assert.equal(classifyUnresolved(withHistory, f.fact_id), 'unreachable')
  assert.equal(classifyUnresolved(withoutHistory, f.fact_id), 'fabricated')
  // The whole point: no model judgement, no heuristic on the id string itself.
  assert.notEqual(
    classifyUnresolved(withHistory, f.fact_id),
    classifyUnresolved(withoutHistory, f.fact_id),
  )
})

// ---------------------------------------------------------------------------
group('GROUP 8 — canonicalJson / factCore: the F4 hash substrate')
// ---------------------------------------------------------------------------

test('canonicalJson sorts object keys, so insertion order cannot change the bytes', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}')
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }))
})

test('canonicalJson sorts keys at EVERY depth, not just the top level', () => {
  const x = { outer: { z: 1, a: { y: 2, b: 3 } } }
  const y = { outer: { a: { b: 3, y: 2 }, z: 1 } }
  assert.equal(canonicalJson(x), canonicalJson(y))
  assert.equal(canonicalJson(x), '{"outer":{"a":{"b":3,"y":2},"z":1}}')
})

test('canonicalJson preserves ARRAY order (arrays are sequences, not sets)', () => {
  assert.equal(canonicalJson([3, 1, 2]), '[3,1,2]')
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]))
})

test('canonicalJson emits no insignificant whitespace and escapes strings deterministically', () => {
  assert.equal(canonicalJson({ a: 'x\ny', b: 'q"q' }), '{"a":"x\\ny","b":"q\\"q"}')
})

test('canonicalJson REFUSES undefined instead of silently dropping it like JSON.stringify', () => {
  assert.equal(JSON.stringify({ a: undefined, b: 1 }), '{"b":1}', 'baseline: stringify drops it')
  assert.throws(() => canonicalJson({ a: undefined, b: 1 }), TypeError)
  assert.throws(() => canonicalJson(undefined), TypeError)
})

test('canonicalJson REFUSES NaN/Infinity instead of corrupting them to null', () => {
  assert.equal(JSON.stringify({ a: NaN }), '{"a":null}', 'baseline: stringify corrupts it')
  assert.throws(() => canonicalJson({ a: NaN }), TypeError)
  assert.throws(() => canonicalJson(Infinity), TypeError)
})

test('canonicalJson handles null, booleans and nested empties', () => {
  assert.equal(canonicalJson({ a: null, b: false, c: [], d: {} }), '{"a":null,"b":false,"c":[],"d":{}}')
})

test('factCore drops the volatile fetched_at and keeps every stable field', () => {
  const f = makeFact(U1, 'a span', { fetched_at: '2026-07-26T00:00:00Z' })
  const core = factCore(f)
  assert.equal('fetched_at' in core, false)
  assert.deepEqual(
    Object.keys(core).sort(),
    ['content_sha256', 'excerpt', 'fact_id', 'source_url', 'text', 'trust_tier'],
  )
})

test('factCore normalises the excerpt so fetch whitespace drift cannot move the root', () => {
  const a = factCore(makeFact(U1, 'the  rate\tlimit is 60'))
  const b = factCore(makeFact(U1, 'the rate limit is 60'))
  assert.equal(a.excerpt, 'the rate limit is 60')
  assert.equal(canonicalJson(a), canonicalJson(b))
})

test('factCore does not mutate the fact it is given (raw excerpt preserved)', () => {
  const raw = 'the  raw\tspan'
  const f = makeFact(U1, raw)
  factCore(f)
  assert.equal(f.excerpt, raw, 'the verbatim excerpt must survive in the fact itself')
})

// ---------------------------------------------------------------------------
group('GROUP 9 — evidenceHash: AC-5 reproducibility + F4 content binding')
// ---------------------------------------------------------------------------

test('returns exactly 64 lowercase hex characters — the root is never truncated', () => {
  const l = createLedger()
  l.add(makeFact(U1, 'a span'))
  const root = evidenceHash(l)
  assert.equal(root.length, 64)
  assert.match(root, /^[0-9a-f]{64}$/)
})

test('the empty ledger hashes "[]" — defined and comparable, not a special case', () => {
  assert.equal(evidenceHash(createLedger()), sha256('[]'))
})

test('matches the documented formula recomputed independently (canonical cores, id-ordered)', () => {
  const l = createLedger()
  const facts = [makeFact(U1, 'span a'), makeFact(U2, 'span  b'), makeFact(U3, 'span c')]
  for (const f of facts) l.add(f)
  // Hand-built canonical form: keys in alphabetical order, excerpt normalised, facts id-ordered.
  const core = (f) => '{'
    + `"content_sha256":${JSON.stringify(f.content_sha256)},`
    + `"excerpt":${JSON.stringify(f.excerpt.replace(/\s+/g, ' ').trim())},`
    + `"fact_id":${JSON.stringify(f.fact_id)},`
    + `"source_url":${JSON.stringify(f.source_url)},`
    + `"text":${JSON.stringify(f.text)},`
    + `"trust_tier":${JSON.stringify(f.trust_tier)}`
    + '}'
  const ordered = [...facts].sort((a, b) => (a.fact_id < b.fact_id ? -1 : 1))
  assert.equal(evidenceHash(l), sha256(`[${ordered.map(core).join(',')}]`))
})

test('F4 REGRESSION: the root CHANGES when an excerpt changes under a FORCED-identical fact_id', () => {
  // The ledger's own gate makes such a fact unadmittable (id would not recompute), so the property
  // is asserted directly on the root construction — which is where F4 said the defect lived.
  const base = makeFact(U1, 'the limit is 60 requests per minute')
  const mutated = { ...base, excerpt: 'the limit is 6000 requests per minute' } // id NOT changed
  assert.equal(mutated.fact_id, base.fact_id, 'fixture must force the id to stay identical')

  const rootOf = (f) => sha256(canonicalJson([factCore(f)]))
  assert.notEqual(rootOf(mutated), rootOf(base), 'a content mutation MUST move the root')

  // ...and the pre-F4 construction (ids only) would NOT have noticed:
  assert.equal(sha256([base.fact_id].join('\n')), sha256([mutated.fact_id].join('\n')))

  // The gate independently refuses the mutated fact, so both layers hold.
  assert.throws(() => createLedger().add(mutated), /forged fact_id/)
})

test('F4: the root also binds text, content_sha256 and trust_tier under a forced-same id', () => {
  const base = makeFact(U1, 'a span')
  const rootOf = (f) => sha256(canonicalJson([factCore(f)]))
  for (const over of [
    { text: 'a different claim' },
    { content_sha256: sha256('a different body') },
    { trust_tier: 'unverified' },
  ]) {
    const variant = { ...base, ...over }
    assert.equal(variant.fact_id, base.fact_id)
    assert.notEqual(rootOf(variant), rootOf(base), `root must bind ${Object.keys(over)[0]}`)
  }
})

test('F4: the root is identical when facts are built with different object KEY orders', () => {
  const f = makeFact(U1, 'a span')
  const g = makeFact(U2, 'another span')
  const a = createLedger(); a.add(f); a.add(g)
  const b = createLedger()
  for (const src of [g, f]) {
    b.add({
      trust_tier: src.trust_tier,
      text: src.text,
      source_url: src.source_url,
      fact_id: src.fact_id,
      excerpt: src.excerpt,
      content_sha256: src.content_sha256,
    })
  }
  assert.equal(evidenceHash(b), evidenceHash(a))
})

test('changes when a fact is added (the hash actually tracks evidence)', () => {
  const l = createLedger()
  l.add(makeFact(U1, 'span a'))
  const before = evidenceHash(l)
  l.add(makeFact(U2, 'span b'))
  assert.notEqual(evidenceHash(l), before)
})

test('UNCHANGED when only fetched_at differs — the AC-5 carve-out', () => {
  const build = (ts) => {
    const l = createLedger()
    l.add(makeFact(U1, 'span a', { fetched_at: ts }))
    l.add(makeFact(U2, 'span b', { fetched_at: ts }))
    return l
  }
  assert.equal(
    evidenceHash(build('2026-07-26T00:00:00Z')),
    evidenceHash(build('2027-01-01T12:34:56Z')),
  )
})

test('order-independent: reversed insertion yields an identical hash', () => {
  const facts = [makeFact(U1, 'span a'), makeFact(U2, 'span b'), makeFact(U3, 'span c')]
  const fwd = createLedger(); for (const f of facts) fwd.add(f)
  const rev = createLedger(); for (const f of [...facts].reverse()) rev.add(f)
  assert.equal(evidenceHash(fwd), evidenceHash(rev))
  assert.deepEqual(fwd.factIds(), rev.factIds())
})

test('voiding a fact CHANGES the hash (adverse evidence leaves the evidence root)', () => {
  const l = createLedger()
  const a = makeFact(U1, 'span a'); const b = makeFact(U2, 'span b')
  l.add(a); l.add(b)
  const before = evidenceHash(l)
  l.voidFact(b.fact_id, VOID({ reason: 'contradicted', stage: 'adversary' }))
  assert.notEqual(evidenceHash(l), before)
})

test('after voiding, the hash EQUALS a ledger that never held the voided fact', () => {
  const a = makeFact(U1, 'span a'); const b = makeFact(U2, 'span b')
  const voidedLedger = createLedger()
  voidedLedger.add(a); voidedLedger.add(b)
  voidedLedger.voidFact(b.fact_id, VOID())
  const cleanLedger = createLedger()
  cleanLedger.add(a)
  assert.equal(evidenceHash(voidedLedger), evidenceHash(cleanLedger))
})

test('void-register volatility cannot reach the hash (different observed_at, same root)', () => {
  const build = (observed) => {
    const l = createLedger()
    l.add(makeFact(U1, 'span a'))
    l.recordVoid({
      source_url: U2, excerpt: 'dead span', ...VOID({ stage: 'fetch', observed_at: observed }),
    })
    return l
  }
  assert.equal(evidenceHash(build('2026-07-26T00:00:00Z')), evidenceHash(build('2030-01-01T00:00:00Z')))
})

test('throws TypeError when handed something that is not a ledger', () => {
  assert.throws(() => evidenceHash({ factIds: [] }), TypeError)
  assert.throws(() => evidenceHash(undefined), TypeError)
})

// ---------------------------------------------------------------------------
group('GROUP 10 — INTEGRATION: the whole chain on realistic ledgers')
// ---------------------------------------------------------------------------

/** 12 facts across 4 sources, as a real multi-cluster run would produce. */
function realisticCorpus() {
  const corpus = []
  const spans = {
    [U1]: ['the resolver runs after schema validation', 'ids are content-addressed', 'offline mode replays fixtures'],
    [U2]: ['the ledger is append-only', 'agents return ids only', 'the runner owns the id map'],
    [U3]: ['whitespace collapses before hashing', 'NFC is applied first', 'NBSP is treated as space'],
    [U4]: ['fetched_at is excluded from the id', 'the root sorts ids lexicographically', 'ok requires every gate'],
  }
  for (const [url, list] of Object.entries(spans)) {
    for (const span of list) corpus.push(makeFact(url, span))
  }
  return corpus
}

test('INTEGRATION full chain: mint -> add -> resolve -> classify -> hash (12 facts, 4 sources)', () => {
  const corpus = realisticCorpus()
  assert.equal(corpus.length, 12)
  const l = createLedger()
  for (const f of corpus) assert.equal(l.add(f).added, true)
  assert.equal(l.size(), 12)
  assert.equal(new Set(l.factIds()).size, 12, 'no id collisions across 4 sources')

  // A synthesis stage cites a narrowed subset plus one invention.
  const cited = [corpus[0].fact_id, corpus[5].fact_id, corpus[11].fact_id, 'ffffffffffffffff']
  const { resolved, unresolved } = resolveFactIds(l, cited)
  assert.equal(resolved.length, 3)
  assert.deepEqual(unresolved, ['ffffffffffffffff'])
  assert.equal(classifyUnresolved(l, unresolved[0]), 'fabricated')

  // Every resolved fact carries its excerpt through to the adversary (AC-1.c shape).
  for (const f of resolved) assert.ok(f.excerpt.length > 0 && f.source_url.startsWith('https://'))
  assert.match(evidenceHash(l), /^[0-9a-f]{64}$/)
})

test('INTEGRATION order-independence end-to-end: 3 insertion orders, one evidenceHash', () => {
  const corpus = realisticCorpus()
  const orders = [
    corpus,
    [...corpus].reverse(),
    // deterministic shuffle: interleave halves, so no reliance on Math.random
    corpus.slice(6).flatMap((f, i) => [f, corpus[i]]),
  ]
  const hashes = orders.map((order) => {
    const l = createLedger()
    for (const f of order) l.add(f)
    assert.equal(l.size(), 12)
    return evidenceHash(l)
  })
  assert.equal(hashes[0], hashes[1])
  assert.equal(hashes[0], hashes[2])
})

test('INTEGRATION agent-fabrication flow: 2 real + 1 never-minted splits correctly', () => {
  const l = createLedger()
  const real1 = makeFact(U1, 'a genuinely fetched span')
  const real2 = makeFact(U2, 'a second genuinely fetched span')
  l.add(real1); l.add(real2)

  const claimCitations = [real1.fact_id, 'beefbeefbeefbeef', real2.fact_id]
  const { resolved, unresolved } = resolveFactIds(l, claimCitations)
  assert.equal(resolved.length, 2)
  assert.deepEqual(resolved.map((f) => f.fact_id).sort(), [real1.fact_id, real2.fact_id].sort())
  assert.equal(unresolved.length, 1)
  assert.equal(classifyUnresolved(l, unresolved[0]), 'fabricated')
  // The gate must not have polluted the ledger while catching the invention.
  assert.equal(l.size(), 2)
  assert.equal(l.mintedCount(), 2)
})

test('INTEGRATION R2: unreachable and fabricated ids in ONE resolve call classify DIFFERENTLY', () => {
  const l = createLedger()
  const kept = makeFact(U1, 'a span that survived')
  const lost = makeFact(U2, 'a span whose source went away')
  l.add(kept); l.add(lost)
  l.voidFact(lost.fact_id, VOID({ claim: 'the lost claim' }))

  const invented = mintFactId('https://never-fetched.test/x', 'a span nobody ever fetched')
  const { resolved, unresolved } = resolveFactIds(l, [kept.fact_id, lost.fact_id, invented])

  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].fact_id, kept.fact_id)
  assert.equal(unresolved.length, 2)

  const verdicts = Object.fromEntries(unresolved.map((id) => [id, classifyUnresolved(l, id)]))
  assert.equal(verdicts[lost.fact_id], 'unreachable', 'minted-then-voided must be a coverage gap')
  assert.equal(verdicts[invented], 'fabricated', 'never-minted must be an integrity failure')
  assert.equal(new Set(Object.values(verdicts)).size, 2, 'the two states must be distinguishable')
})

test('INTEGRATION unicode/whitespace: 4 fetch variants of one span collapse to ONE ledger entry', () => {
  const logical = 'the café rate limit is 60 req/min'
  const variants = [
    logical,
    'the café rate  limit  is\t60 req/min',        // collapsed runs
    'the café rate limit is 60 req/min',      // NBSP leakage
    '  the café rate\nlimit is 60 req/min ', // NFD + newline + padding
  ]
  const l = createLedger()
  const ids = new Set()
  for (const [i, v] of variants.entries()) {
    const f = makeFact(U3, v, { fetched_at: `2026-07-2${i}T00:00:00Z` })
    ids.add(f.fact_id)
    const { added } = l.add(f)
    assert.equal(added, i === 0, `variant ${i} should ${i === 0 ? 'insert' : 'be idempotent'}`)
  }
  assert.equal(ids.size, 1, 'all four fetch variants must mint ONE id')
  assert.equal(l.size(), 1)
  assert.equal(l.get([...ids][0]).fetched_at, '2026-07-20T00:00:00Z', 'first observation retained')

  const clean = createLedger()
  clean.add(makeFact(U3, logical))
  assert.equal(evidenceHash(l), evidenceHash(clean), 'the evidence root must be variant-proof')
})

test('INTEGRATION persistence: JSONL serialise -> rebuild reproduces evidenceHash byte-identically', () => {
  const l = createLedger()
  for (const [i, f] of realisticCorpus().entries()) {
    l.add({ ...f, fetched_at: `2026-07-26T00:00:${String(i).padStart(2, '0')}Z` })
  }
  const before = evidenceHash(l)

  const jsonl = l.facts().map((f) => JSON.stringify(f)).join('\n')
  const rebuilt = createLedger()
  for (const line of jsonl.split('\n')) rebuilt.add(JSON.parse(line))

  assert.equal(rebuilt.size(), l.size())
  assert.equal(evidenceHash(rebuilt), before)
  assert.deepEqual(rebuilt.factIds(), l.factIds())
})

test('INTEGRATION persistence: rebuild with fetched_at STRIPPED still reproduces the hash (AC-5)', () => {
  const l = createLedger()
  for (const f of realisticCorpus()) l.add({ ...f, fetched_at: '2026-07-26T09:00:00Z' })
  const before = evidenceHash(l)

  const rebuilt = createLedger()
  for (const line of l.facts().map((f) => JSON.stringify(f))) {
    const parsed = JSON.parse(line)
    delete parsed.fetched_at
    rebuilt.add(parsed)
  }
  assert.equal(evidenceHash(rebuilt), before)
  assert.equal('fetched_at' in rebuilt.facts()[0], false)
})

test('INTEGRATION persistence: a JSONL line tampered in transit is rejected on rebuild', () => {
  const l = createLedger()
  const f = makeFact(U1, 'the authentic span')
  l.add(f)
  const tampered = JSON.parse(JSON.stringify(l.facts()[0]))
  tampered.excerpt = 'a span substituted after the fact'   // id no longer matches
  const rebuilt = createLedger()
  assert.throws(() => rebuilt.add(tampered), /forged fact_id/)
  assert.equal(rebuilt.size(), 0)
})

test('INTEGRATION partial run: void register + evidence root coexist and stay consistent', () => {
  const l = createLedger()
  const corpus = realisticCorpus()
  for (const f of corpus) l.add(f)

  // One lane fails entirely: void its three facts, and record two never-live attempts.
  const lane = corpus.filter((f) => f.source_url === U4)
  assert.equal(lane.length, 3)
  for (const f of lane) l.voidFact(f.fact_id, VOID({ stage: 'fetch' }))
  l.recordVoid({ source_url: U4, excerpt: 'an attempted span', ...VOID({ stage: 'fetch' }) })
  l.recordVoid({ source_url: U4, excerpt: 'another attempted span', ...VOID({ reason: 'low_trust' }) })

  assert.equal(l.size(), 9)
  assert.equal(l.mintedCount(), 14)
  assert.equal(l.voidRegister().length, 5)

  const survivors = createLedger()
  for (const f of corpus.filter((c) => c.source_url !== U4)) survivors.add(f)
  assert.equal(evidenceHash(l), evidenceHash(survivors), 'the root reflects surviving evidence only')

  // Every voided id classifies as a coverage gap, never as fabrication.
  for (const e of l.voidRegister()) assert.equal(classifyUnresolved(l, e.fact_id), 'unreachable')
})

test('INTEGRATION two independent ledgers built from the same corpus agree on every output', () => {
  const corpus = realisticCorpus()
  const a = createLedger(); const b = createLedger()
  for (const f of corpus) a.add({ ...f, fetched_at: '2026-01-01T00:00:00Z' })
  for (const f of [...corpus].reverse()) b.add({ ...f, fetched_at: '2026-12-31T23:59:59Z' })
  assert.equal(evidenceHash(a), evidenceHash(b))
  assert.deepEqual(a.factIds(), b.factIds())
  assert.equal(a.size(), b.size())
  const probe = corpus[7].fact_id
  assert.equal(resolveFactIds(a, [probe]).resolved[0].excerpt, resolveFactIds(b, [probe]).resolved[0].excerpt)
})

test('INTEGRATION F4 end-to-end: identical id SETS, different content, DIFFERENT roots', () => {
  // This is the F4 defect at run scale: both ledgers hold the same 12 (source_url, excerpt) pairs,
  // so their fact_id sets are byte-identical and the pre-amendment root would have MATCHED. One
  // ledger reports a different `text` for a single fact. The root must separate them.
  const corpus = realisticCorpus()
  const honest = createLedger()
  const altered = createLedger()
  for (const f of corpus) honest.add(f)
  for (const [i, f] of corpus.entries()) {
    altered.add(i === 4 ? { ...f, text: 'a claim the source does not make' } : f)
  }
  assert.deepEqual(altered.factIds(), honest.factIds(), 'the id sets must be identical or the test is trivial')
  assert.equal(sha256(honest.factIds().join('\n')), sha256(altered.factIds().join('\n')), 'pre-F4 roots collide')
  assert.notEqual(evidenceHash(altered), evidenceHash(honest), 'the F4 root MUST separate them')
})

test('INTEGRATION F4: a collision attempt mid-run leaves the ledger and root unchanged', () => {
  const corpus = realisticCorpus()
  const l = createLedger()
  for (const f of corpus) l.add(f)
  const rootBefore = evidenceHash(l)
  assert.throws(() => l.add({ ...corpus[3], text: 'a substituted claim' }), /COLLISION/)
  assert.throws(() => l.add({ ...corpus[3], content_sha256: sha256('substituted body') }), /COLLISION/)
  assert.equal(l.size(), 12)
  assert.equal(evidenceHash(l), rootBefore, 'a rejected collision must not perturb the root')
})

// ---------------------------------------------------------------------------
group('GROUP 11 — boundary / adversarial')
// ---------------------------------------------------------------------------

test('an excerpt over LIMITS.EXCERPT is REJECTED at the boundary, never absorbed (Zen F3)', () => {
  const long = `${'the specification states that '.repeat(4000)}end.` // ~120 KB
  assert.ok(long.length > 100_000)
  const l = createLedger()
  // mintFactId is pure arithmetic and still handles it — the BOUND is a ledger-admission policy.
  assert.ok(isFactIdShaped(mintFactId(U4, long)))
  assert.throws(() => l.add(makeFact(U4, long)), /exceeds maxLength/)
  assert.equal(l.size(), 0, 'an oversized excerpt must not reach the minted set')
  assert.equal(evidenceHash(l), sha256('[]'), 'and must not perturb the evidence root')
})

test('the excerpt bound is exact: LIMITS.EXCERPT is admitted, one character more is not', () => {
  const l = createLedger()
  const atBound = 'x'.repeat(LIMITS.EXCERPT)
  const overBound = 'x'.repeat(LIMITS.EXCERPT + 1)
  assert.equal(l.add(makeFact(U1, atBound)).added, true)
  assert.throws(() => l.add(makeFact(U1, overBound)), /exceeds maxLength/)
  assert.equal(l.size(), 1)
})

test('a long but IN-BOUND excerpt whose whitespace was re-flowed is the SAME fact', () => {
  const long = 'clause one clause two '.repeat(900) // ~19.8 KB, under LIMITS.EXCERPT
  assert.ok(long.length < LIMITS.EXCERPT)
  const reflowed = long.replace(/ /g, '\n')
  const l = createLedger()
  l.add(makeFact(U4, long))
  assert.equal(l.add(makeFact(U4, reflowed)).added, false)
  assert.equal(l.size(), 1)
})

test('the same source_url with many different excerpts yields distinct facts', () => {
  const l = createLedger()
  for (let i = 0; i < 25; i += 1) l.add(makeFact(U1, `span number ${i}`))
  assert.equal(l.size(), 25)
  assert.equal(new Set(l.factIds()).size, 25)
})

test('the same excerpt from many different source_urls yields distinct facts', () => {
  const l = createLedger()
  const excerpt = 'an identical sentence appearing on many sites'
  for (let i = 0; i < 10; i += 1) l.add(makeFact(`https://mirror-${i}.test/page`, excerpt))
  assert.equal(l.size(), 10)
  assert.equal(new Set(l.factIds()).size, 10, 'mirrors must not collapse into one fact')
})

test('an excerpt that is a single character is valid evidence', () => {
  const l = createLedger()
  const f = makeFact(U1, '7')
  assert.equal(l.add(f).added, true)
  assert.equal(l.get(f.fact_id).excerpt, '7')
})

test('an excerpt of only zero-width characters is NOT whitespace and is admitted', () => {
  // U+200B is not matched by \s: it survives normalisation, so it is a (degenerate) span.
  const l = createLedger()
  const f = makeFact(U1, '​')
  assert.equal(l.add(f).added, true)
})

test('emoji and astral-plane excerpts round-trip through mint and resolve', () => {
  const l = createLedger()
  const f = makeFact(U2, 'the release is tagged \u{1F680} v3')
  l.add(f)
  assert.equal(resolveFactIds(l, [f.fact_id]).resolved[0].excerpt, 'the release is tagged \u{1F680} v3')
  assert.equal(f.fact_id, expectId(U2, 'the release is tagged \u{1F680} v3'))
})

test('a fact_id of the right shape but wrong value is still rejected (shape != provenance)', () => {
  const l = createLedger()
  const bogus = 'a'.repeat(16)
  assert.ok(isFactIdShaped(bogus), 'fixture must be shape-valid to make the point')
  assert.throws(() => l.add(makeFact(U1, 'a span', { fact_id: bogus })), /forged fact_id/)
  assert.equal(classifyUnresolved(l, bogus), 'fabricated')
})

test('isFactIdShaped rejects wrong length, uppercase hex, and non-strings', () => {
  assert.equal(isFactIdShaped('abc'), false)
  assert.equal(isFactIdShaped('A'.repeat(16)), false)
  assert.equal(isFactIdShaped(`${'a'.repeat(16)}0`), false)
  assert.equal(isFactIdShaped(null), false)
})

test('a WELL-FORMED but wrong content_sha256 is still admitted — body integrity is not this gate', () => {
  // Stated as a test so the boundary is explicit rather than assumed: facts.mjs verifies the
  // ID<->(url,excerpt) binding and the SSOT's shape rules. Verifying content_sha256 against a
  // fetched BODY belongs to the fetch stage, which owns the body. An independent reader should not
  // infer coverage this module does not have.
  const l = createLedger()
  const f = makeFact(U1, 'a span', { content_sha256: sha256('a body this fact never came from') })
  assert.equal(l.add(f).added, true)
})

test('a MALFORMED content_sha256 is rejected — shape IS this gate (PATTERNS.SHA256)', () => {
  const l = createLedger()
  assert.throws(() => l.add(makeFact(U1, 'a span', { content_sha256: 'not-a-real-sha' })), /must match/)
  assert.throws(() => l.add(makeFact(U1, 'a span', { content_sha256: sha256('b').toUpperCase() })), /must match/)
  assert.equal(l.size(), 0)
})

test('two ledgers do not share state (no module-level singleton leak)', () => {
  const a = createLedger(); const b = createLedger()
  const f = makeFact(U1, 'a span')
  a.add(f)
  assert.equal(b.has(f.fact_id), false)
  assert.equal(b.size(), 0)
  assert.equal(classifyUnresolved(b, f.fact_id), 'fabricated')
})

// ---------------------------------------------------------------------------
group('GROUP 12 — SSOT constraint conformance (Zen F2/F3 hardening)')
// ---------------------------------------------------------------------------

test('every TRUST_TIERS value is admitted, and anything outside the enum is rejected', () => {
  const l = createLedger()
  for (const [i, tier] of TRUST_TIERS.entries()) {
    assert.equal(l.add(makeFact(U1, `span for ${tier} ${i}`, { trust_tier: tier })).added, true)
  }
  assert.equal(l.size(), TRUST_TIERS.length)
  assert.throws(() => l.add(makeFact(U1, 'a span', { trust_tier: 'gold' })), /must be one of/)
  assert.throws(() => l.add(makeFact(U1, 'a span', { trust_tier: 'Primary' })), /must be one of/)
})

test('every STAGES value is a valid void stage, and anything outside the enum is rejected', () => {
  const l = createLedger()
  for (const [i, stage] of STAGES.entries()) {
    l.recordVoid({ source_url: U2, excerpt: `dead span ${i}`, ...VOID({ stage }) })
  }
  assert.equal(l.voidRegister().length, STAGES.length)
  assert.throws(
    () => l.recordVoid({ source_url: U2, excerpt: 'x', ...VOID({ stage: 'postprocess' }) }),
    /must be one of/,
  )
})

test('a void entry without observed_at is rejected — the ledger will not invent a timestamp', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  assert.throws(
    () => l.voidFact(f.fact_id, { reason: 'unreachable', stage: 'verify' }),
    /missing required field "observed_at"/,
  )
  assert.equal(l.has(f.fact_id), true, 'a rejected void must leave the fact live')
  assert.equal(l.voidRegister().length, 0)
})

test('every emitted void entry satisfies the anyOf identity contract (AC-3 auditability)', () => {
  const l = createLedger()
  const f = makeFact(U1, 'a span')
  l.add(f)
  l.voidFact(f.fact_id, VOID())
  l.recordVoid({ source_url: U3, excerpt: 'dead span', ...VOID({ stage: 'fetch' }) })
  for (const e of l.voidRegister()) {
    const ok = VOID_ENTRY_SCHEMA.anyOf.some((b) => b.required.every((k) => k in e))
    assert.ok(ok, `entry identifies nothing: ${JSON.stringify(e)}`)
  }
})

test('reason "fabricated" without a claim is rejected — an integrity failure must name its claim', () => {
  const l = createLedger()
  assert.throws(
    () => l.recordVoid({ source_url: U2, excerpt: 'a span', ...VOID({ reason: 'fabricated', stage: 'synthesize' }) }),
    /requires a claim/,
  )
  assert.equal(l.voidRegister().length, 0)
  // ...and with a claim it is accepted.
  const { entry } = l.recordVoid({
    source_url: U2,
    excerpt: 'a span',
    ...VOID({ reason: 'fabricated', stage: 'synthesize', claim: 'the invented finding' }),
  })
  assert.equal(entry.reason, 'fabricated')
  assert.equal(entry.claim, 'the invented finding')
})

test('a text field over LIMITS.TEXT is rejected at the boundary', () => {
  const l = createLedger()
  assert.throws(() => l.add(makeFact(U1, 'a span', { text: 'x'.repeat(LIMITS.TEXT + 1) })), /exceeds maxLength/)
  assert.equal(l.add(makeFact(U1, 'a span', { text: 'x'.repeat(LIMITS.TEXT) })).added, true)
})

test('a source_url over LIMITS.URL is rejected at the boundary', () => {
  const l = createLedger()
  const longUrl = `https://x.test/${'p'.repeat(LIMITS.URL)}`
  assert.throws(() => l.add(makeFact(longUrl, 'a span')), /exceeds maxLength/)
  assert.equal(l.size(), 0)
})

test('an observed_at over LIMITS.SHORT is rejected at the boundary', () => {
  const l = createLedger()
  assert.throws(
    () => l.recordVoid({ source_url: U2, excerpt: 'x', ...VOID({ observed_at: 't'.repeat(LIMITS.SHORT + 1) }) }),
    /exceeds maxLength/,
  )
})

test('a void entry fact_id that is not hex-shaped is rejected (PATTERNS.FACT_ID on the entry)', () => {
  // Reached via voidFact's never-minted guard for a malformed handle: either way it cannot land.
  const l = createLedger()
  assert.throws(() => l.voidFact('NOT-A-HEX-ID', VOID()), /never minted|must match/)
  assert.equal(l.voidRegister().length, 0)
})

// ---------------------------------------------------------------------------
group('GROUP 13 — the published mint contract (mintFact / validateFact) — S1010921 audit close')
// ---------------------------------------------------------------------------
// The AUTHORITATIVE MINT CONTRACT was published for peers (SSL2-UB1) and had ZERO coverage: the
// one helper whose entire purpose is "one rule, one place" was itself unguarded. Per suite
// discipline every address below is recomputed from the documented formula, never from the module.

test('mintFact mints the documented address: sha256(url + "\\n" + normalised excerpt).slice(0, 16)', () => {
  const url = 'https://example.test/mint'
  const raw = '  a   published\tcontract span  '
  const f = mintFact({ source_url: url, excerpt: raw, text: 'the claim', content_sha256: 'a'.repeat(64) })
  // independent recompute: NFC compose -> collapse whitespace runs -> trim (the documented rule)
  const norm = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
  const want = createHash('sha256').update(`${url}\n${norm}`).digest('hex').slice(0, FACT_ID_LENGTH)
  assert.equal(f.fact_id, want)
  assert.equal(f.excerpt, raw, 'the verbatim excerpt is carried; only the ADDRESS normalises')
})

test('a minted fact satisfies FACT_SCHEMA, validateFact agrees, and the ledger admits it', () => {
  const f = mintFact({ source_url: U1, excerpt: 'contract span', text: 'claim', content_sha256: 'b'.repeat(64) })
  const { valid, errors } = validateFact(f)
  assert.equal(valid, true)
  assert.deepEqual(errors, [])
  assert.equal(createLedger().add(f).added, true, 'parity: what the mint door produces, the add door admits')
})

test('fetched_at is volatile: never in the address, absent when omitted, excluded from the core (AC-5)', () => {
  const args = { source_url: U1, excerpt: 'volatile span', text: 'claim', content_sha256: 'c'.repeat(64) }
  const bare = mintFact(args)
  const dated = mintFact({ ...args, fetched_at: '2026-01-01T00:00:00.000Z' })
  const redated = mintFact({ ...args, fetched_at: '2026-07-28T00:00:00.000Z' })
  assert.equal('fetched_at' in bare, false, 'omitted means ABSENT, not undefined-valued')
  assert.equal(bare.fact_id, dated.fact_id)
  assert.equal(dated.fact_id, redated.fact_id)
  assert.notDeepEqual(dated, redated, 'the field itself IS carried when given')
  assert.deepEqual(factCore(dated), factCore(redated), '...but excluded from the hashed core')
})

test('trust_tier defaults to primary and an explicit tier is carried verbatim', () => {
  const f = mintFact({ source_url: U1, excerpt: 'tier span', text: 'claim', content_sha256: 'd'.repeat(64) })
  assert.equal(f.trust_tier, 'primary')
  const s = mintFact({ source_url: U1, excerpt: 'tier span', text: 'claim', content_sha256: 'd'.repeat(64), trust_tier: 'secondary' })
  assert.equal(s.trust_tier, 'secondary')
})

test('mintFact refuses a fact that cannot pass its own schema (malformed content_sha256)', () => {
  assert.throws(
    () => mintFact({ source_url: U1, excerpt: 'refused span', text: 'claim', content_sha256: 'not-a-hash' }),
    /does not satisfy FACT_SCHEMA/,
  )
})

test('PARITY (HD-1 class, 4th door): mintFact refuses an excerpt that normalises to empty', () => {
  // Pre-fix behaviour (probed 2026-07-28): mintFact MINTED a whitespace-only fact addressing
  // sha256(url + "\n" + "") — an address for emptiness — which ledger.add then refused. The
  // published contract must not hand a peer a guaranteed-refusable artifact.
  assert.throws(
    () => mintFact({ source_url: U1, excerpt: '   ', text: 'claim', content_sha256: 'e'.repeat(64) }),
    /normalises to empty/,
  )
  assert.throws(
    () => mintFact({ source_url: U1, excerpt: '', text: 'claim', content_sha256: 'e'.repeat(64) }),
    /normalises to empty/,
  )
})

test('validateFact standalone rejects a forged shape (wrong-length fact_id) with named errors', () => {
  const good = mintFact({ source_url: U1, excerpt: 'shape span', text: 'claim', content_sha256: 'f'.repeat(64) })
  const { valid, errors } = validateFact({ ...good, fact_id: 'abc123' })
  assert.equal(valid, false)
  assert.ok(errors.length > 0)
})

// ---------------------------------------------------------------------------

console.log(`\n${'─'.repeat(78)}`)
if (failures.length) {
  console.log(`FAIL — ${failures.length} of ${n} tests failed:\n`)
  for (const f of failures) console.log(`  ${f.label}  ${f.name}\n        ${f.err.message}`)
  process.exit(1)
}
console.log(`SSL2-COUNT ${n}`)
console.log(`PASS — ${passed}/${n} tests passed (lib/facts.mjs)`)
process.exit(0)
