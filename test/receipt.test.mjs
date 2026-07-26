/**
 * SSL2 — tests for lib/receipt.mjs (the outcome chokepoint + receipt writer + ledger).
 *
 * Run:  node test/receipt.test.mjs      Exit: 0 = all pass, 1 = any failure.
 * No framework, no dependencies, `node:assert/strict` only.
 *
 * WHAT THESE TESTS ARE FOR
 * -----------------------
 * Three groups carry the load; the rest are boundaries.
 *
 * 1. THE R2 TWO-CLASS RULE (AC-4). `fabricated` non-empty must NEVER yield `ok`; `adjudicated`
 *    non-empty with everything else clean MUST still yield `ok`. Both are asserted directly AND
 *    swept exhaustively over the full 2^6 power set of KNOWN_GATES, so the sweep covers gate
 *    combinations nobody enumerated by hand.
 * 2. THE STRUCTURAL GUARD (AC-4, "structural not merely behavioural"). The sweep derives its
 *    expectation from `OK_REQUIRES` itself, and a dedicated test proves every key DECLARED in
 *    `OK_REQUIRES` is actually CONSULTED — a declared-but-unread key is invisible to behavioural
 *    tests and is exactly the hole AC-4 warns about.
 * 3. THE AC-5 CARVE-OUT, END TO END ON DISK. Write a receipt, mutate a `core` field on disk =>
 *    verify must FAIL with expected-vs-got; mutate an `envelope` field on disk => verify must still
 *    PASS. That pair is the whole hashed-core/volatile-envelope split, proven rather than asserted.
 *
 * Filesystem writes go to a fresh directory under `os.tmpdir()` — never into the repo.
 * Network: a throwaway `node:http` server on an ephemeral loopback port, started and stopped by the
 * test itself. No habitat service is contacted.
 */

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ADJUDICATED_GATE,
  DEFAULT_LEDGER_URL,
  GATE_OUTCOME,
  KNOWN_GATES,
  LEDGER_PATH,
  OK_REQUIRES,
  OUTCOME_SEVERITY,
  RECEIPT_FILENAME,
  RECEIPT_VOLATILE_KEYS,
  UNKNOWN_GATE_OUTCOME,
  buildReceipt,
  canonicalJson,
  finalOutcome,
  gateSize,
  ledgerRow,
  postLedger,
  postLedgerVerbose,
  receiptHash,
  sealReceipt,
  sha256,
  verifyReceipt,
  writeReceipt,
} from '../lib/receipt.mjs'
import { OUTCOMES, RECEIPT_BYTES } from '../lib/schemas.mjs'
import { PARSE_BUDGETS, readRunDir } from '../lib/stack.mjs'

// ---------------------------------------------------------------------------
// harness
// ---------------------------------------------------------------------------

const TESTS = []
/** @param {string} name @param {() => unknown} fn */
const test = (name, fn) => { TESTS.push([name, fn]) }

const ROOT = mkdtempSync(join(tmpdir(), 'ssl2-receipt-'))
let dirSeq = 0
/** Fresh scratch directory per test. @returns {string} */
const scratch = () => join(ROOT, `run-${String(++dirSeq).padStart(3, '0')}`)

/**
 * Start a throwaway loopback HTTP server, run `fn` against its origin, always tear it down.
 * @param {(req: any, res: any, seen: any[]) => void} handler
 * @param {(origin: string, seen: any[]) => Promise<void>} fn
 */
async function withServer(handler, fn) {
  const seen = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body })
      handler(req, res, seen)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`, seen)
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    await new Promise((resolve) => server.close(() => resolve(undefined)))
  }
}

/** An ephemeral port that is guaranteed closed — for the connection-refused branch. */
async function closedPort() {
  const server = createServer(() => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(() => resolve(undefined)))
  return port
}

/** Every subset of `keys` as an array of key-arrays (2^n). */
function powerSet(keys) {
  const out = []
  for (let mask = 0; mask < (1 << keys.length); mask++) {
    const subset = []
    for (let i = 0; i < keys.length; i++) if (mask & (1 << i)) subset.push(keys[i])
    out.push(subset)
  }
  return out
}

/** A realistic gate object where exactly `nonEmpty` keys carry entries. */
function gatesWith(nonEmpty) {
  /** @type {Record<string, unknown[]>} */
  const gates = {}
  for (const key of KNOWN_GATES) gates[key] = []
  for (const key of nonEmpty) {
    gates[key] = [{ gate: key, detail: `synthetic ${key} entry`, cluster: 'c1' }]
  }
  return gates
}

/** A realistic, volatile-free core. */
const coreFixture = (over = {}) => ({
  mission: 'map the rust async runtime landscape',
  config: { clusters: 3, mode: 'full', offline: true, maxSourcesPerCluster: 6 },
  stages: {
    decompose: 'ok',
    fetch: 'ok',
    verify: 'ok',
    synthesize: 'ok',
    adversary: 'ok',
  },
  evidence_sha256: sha256('a1b2c3\nd4e5f6'),
  fact_ids: ['a1b2c3d4e5f60718', 'd4e5f60718a1b2c3'],
  // GATES ADDED. This fixture declared `outcome: 'ok'` with NO gates at all, and that was invisible
  // because verifyReceipt skipped its own AC-4 cross-check whenever gates were absent — the absence
  // of the evidence for a claim was treated as permission to stop checking the claim (Zen
  // 'ungated-build-verifier-refuses'). With the check now unconditional, a fixture claiming `ok` must
  // be able to JUSTIFY `ok`, so it carries a full clean gate census. A test receipt that could not
  // survive its own verifier was never a valid fixture.
  gates: { refusals: 0, stage_failures: 0, fabricated: 0, unreachable: 0, lane_breakers: 0, adjudicated: 0 },
  outcome: 'ok',
  ...over,
})

const envelopeFixture = (over = {}) => ({
  run_id: '20260726T101112Z-map-the-rust-async',
  started_at: '2026-07-26T10:11:12.000Z',
  finished_at: '2026-07-26T10:13:44.500Z',
  duration_ms: 152500,
  agent_ids: ['scout-1', 'scout-2', 'adversary-1'],
  ledger: 'unreachable:ECONNREFUSED',
  ...over,
})

// ===========================================================================
// GROUP A — finalOutcome: the R2 two-class rule
// ===========================================================================

test('A01 all gates empty => ok', () => {
  const r = finalOutcome(gatesWith([]))
  assert.equal(r.outcome, 'ok')
  assert.ok(r.reason.length > 0, 'reason must always be populated')
})

test('A02 R2: adjudicated non-empty with everything else clean => ok IS returned', () => {
  const r = finalOutcome(gatesWith([ADJUDICATED_GATE]))
  assert.equal(r.outcome, 'ok', 'consensus-rejected claims are the machinery working, not a failure')
})

test('A03 R2: adjudicated is RECORDED even though it does not block ok', () => {
  const r = finalOutcome(gatesWith([ADJUDICATED_GATE]))
  const entry = r.triggered.find((t) => t.gate === ADJUDICATED_GATE)
  assert.ok(entry, 'adjudicated must appear in triggered — dissent is the product, not noise')
  assert.equal(entry.ok_blocking, false)
  assert.equal(entry.count, 1)
})

test('A04 R2: an ok reason NAMES the adjudicated count so the reader sees the pruning', () => {
  const r = finalOutcome(gatesWith([ADJUDICATED_GATE]))
  assert.match(r.reason, /adjudicated=1/)
})

test('A05 R2: fabricated non-empty => NOT ok, even with everything else clean', () => {
  const r = finalOutcome(gatesWith(['fabricated']))
  assert.notEqual(r.outcome, 'ok')
  assert.equal(r.outcome, 'partial')
})

test('A06 R2: fabricated reason names the gate and its count (integrity failure is visible)', () => {
  const r = finalOutcome({ ...gatesWith([]), fabricated: ['F-NONEXISTENT', 'F-ALSO-FAKE'] })
  assert.equal(r.outcome, 'partial')
  assert.match(r.reason, /fabricated=2/)
})

test('A07 R2: fabricated + adjudicated together => NOT ok (fabrication is not adjudication)', () => {
  const r = finalOutcome(gatesWith(['fabricated', ADJUDICATED_GATE]))
  assert.notEqual(r.outcome, 'ok')
})

test('A08 stage_failures alone => partial with a populated reason', () => {
  const r = finalOutcome(gatesWith(['stage_failures']))
  assert.equal(r.outcome, 'partial')
  assert.match(r.reason, /^partial: .*stage_failures=1/)
})

test('A09 lane_breakers alone => partial and named (DESIGN_V2 §5: a dead lane never silently reduces coverage)', () => {
  const r = finalOutcome(gatesWith(['lane_breakers']))
  assert.equal(r.outcome, 'partial')
  assert.match(r.reason, /lane_breakers=1/)
})

test('A10 unreachable alone => degraded, never ok', () => {
  const r = finalOutcome(gatesWith(['unreachable']))
  assert.equal(r.outcome, 'degraded')
})

test('A11 refusals reachable through the SAME chokepoint => refused', () => {
  const r = finalOutcome({ ...gatesWith([]), refusals: ['no mission supplied'] })
  assert.equal(r.outcome, 'refused')
  assert.match(r.reason, /refusals=1/)
})

test('A12 severity precedence: refusals dominates every other gate', () => {
  const r = finalOutcome(gatesWith(KNOWN_GATES))
  assert.equal(r.outcome, 'refused')
})

test('A13 severity precedence: partial outranks degraded when both are triggered', () => {
  const r = finalOutcome(gatesWith(['unreachable', 'stage_failures']))
  assert.equal(r.outcome, 'partial')
})

test('A14 every triggered ok-blocking gate is named in the reason (no silent gate)', () => {
  const r = finalOutcome(gatesWith(['fabricated', 'unreachable', 'lane_breakers']))
  for (const key of ['fabricated', 'unreachable', 'lane_breakers']) {
    assert.match(r.reason, new RegExp(`${key}=1`), `${key} must be named in the reason`)
  }
})

// ===========================================================================
// GROUP B — finalOutcome: exhaustive + structural (AC-4 "structural, not merely behavioural")
// ===========================================================================

test('B01 EXHAUSTIVE SWEEP: over all 2^6 gate combinations, ok iff every OK_REQUIRES gate is empty', () => {
  const subsets = powerSet([...KNOWN_GATES])
  assert.equal(subsets.length, 64, 'sweep must cover the full power set of KNOWN_GATES')
  let okCount = 0
  for (const subset of subsets) {
    const r = finalOutcome(gatesWith(subset))
    const blocking = subset.filter((k) => OK_REQUIRES.includes(k))
    if (blocking.length === 0) {
      assert.equal(r.outcome, 'ok', `expected ok for non-blocking subset [${subset.join(',')}]`)
      okCount++
    } else {
      assert.notEqual(r.outcome, 'ok', `ok LEAKED for blocking subset [${subset.join(',')}]`)
    }
  }
  assert.equal(okCount, 2, 'exactly two subsets may be ok: {} and {adjudicated}')
})

test('B02 EXHAUSTIVE SWEEP: every outcome returned is a member of the closed OUTCOMES enum', () => {
  for (const subset of powerSet([...KNOWN_GATES])) {
    const r = finalOutcome(gatesWith(subset))
    assert.ok(OUTCOMES.includes(r.outcome), `${r.outcome} is outside [${OUTCOMES.join('|')}]`)
  }
})

test('B03 EXHAUSTIVE SWEEP: reason is always a non-empty string (AC-4 "with a populated reason")', () => {
  for (const subset of powerSet([...KNOWN_GATES])) {
    const r = finalOutcome(gatesWith(subset))
    assert.equal(typeof r.reason, 'string')
    assert.ok(r.reason.trim().length > 0, `empty reason for subset [${subset.join(',')}]`)
  }
})

test('B04a THE GATE->OUTCOME TABLE IS PINNED TO LITERALS (anti-tautology, observer T18)', () => {
  // B04 below reduces its expectation over GATE_OUTCOME and OUTCOME_SEVERITY — the EXACT two tables
  // finalOutcome reads. It therefore cannot detect a wrong severity MAPPING, only an inconsistent
  // application of whatever mapping exists. Observer 1 proved it: mutating
  // GATE_OUTCOME.fabricated 'partial'->'degraded' left B04 PASSING (it was killed only by other,
  // behavioural tests). The mapping itself needs a literal pin, so a change to it must break a test.
  assert.deepEqual({ ...GATE_OUTCOME }, {
    stage_failures: 'partial',
    fabricated: 'partial',
    unreachable: 'degraded',
    lane_breakers: 'partial',
    refusals: 'refused',
    adjudicated: 'ok',
  }, 'a gate->outcome mapping changed — was that deliberate?')
  assert.deepEqual({ ...OUTCOME_SEVERITY }, { ok: 0, degraded: 1, partial: 2, refused: 3 })
  assert.equal(UNKNOWN_GATE_OUTCOME, 'partial', 'the fail-closed default for an unknown gate changed')
})

test('B04 EXHAUSTIVE SWEEP: the returned outcome equals the most severe triggered gate outcome', () => {
  // Retained as a CONSISTENCY sweep: it proves finalOutcome applies its tables uniformly across all
  // 2^n subsets. B04a above supplies the independent pin for WHAT those tables say, which is the half
  // this sweep structurally cannot check.
  for (const subset of powerSet([...KNOWN_GATES])) {
    const r = finalOutcome(gatesWith(subset))
    const expected = subset.reduce(
      (worst, k) => (OUTCOME_SEVERITY[GATE_OUTCOME[k]] > OUTCOME_SEVERITY[worst] ? GATE_OUTCOME[k] : worst),
      'ok',
    )
    assert.equal(r.outcome, expected, `subset [${subset.join(',')}]`)
  }
})

test('B05 STRUCTURAL: every key declared in OK_REQUIRES is actually CONSULTED by finalOutcome', () => {
  for (const key of OK_REQUIRES) {
    const r = finalOutcome(gatesWith([key]))
    assert.notEqual(r.outcome, 'ok', `OK_REQUIRES declares "${key}" but finalOutcome ignores it`)
    assert.ok(
      r.triggered.some((t) => t.gate === key && t.ok_blocking === true),
      `"${key}" must appear as an ok-blocking trigger`,
    )
  }
})

test('B06 STRUCTURAL: OK_REQUIRES is frozen (the guard cannot be widened at runtime)', () => {
  assert.ok(Object.isFrozen(OK_REQUIRES))
  assert.throws(() => { OK_REQUIRES.push('anything') })
})

test('B07 STRUCTURAL: OK_REQUIRES excludes adjudicated — the R2 carve-out is declarative', () => {
  assert.ok(!OK_REQUIRES.includes(ADJUDICATED_GATE))
  assert.equal(GATE_OUTCOME[ADJUDICATED_GATE], 'ok')
  assert.equal(OUTCOME_SEVERITY[GATE_OUTCOME[ADJUDICATED_GATE]], 0)
})

test('B08 STRUCTURAL: KNOWN_GATES is exactly OK_REQUIRES + adjudicated, no strays', () => {
  assert.deepEqual([...KNOWN_GATES].sort(), [...OK_REQUIRES, ADJUDICATED_GATE].sort())
  assert.equal(new Set(KNOWN_GATES).size, KNOWN_GATES.length, 'no duplicate gate keys')
})

test('B09 STRUCTURAL: GATE_OUTCOME maps every known gate into the closed OUTCOMES enum', () => {
  for (const key of KNOWN_GATES) {
    assert.ok(key in GATE_OUTCOME, `${key} has no declared outcome`)
    assert.ok(OUTCOMES.includes(GATE_OUTCOME[key]), `${key} maps outside OUTCOMES`)
    assert.ok(GATE_OUTCOME[key] in OUTCOME_SEVERITY, `${key} maps outside OUTCOME_SEVERITY`)
  }
  // Pinned to a LITERAL, not read from the constant: observer 1's survivor mutation M3 changed
  // UNKNOWN_GATE_OUTCOME 'partial'->'degraded' and all 114 tests still passed, because every assertion
  // about it derived its expectation from it. The SEVERITY of the fail-closed default was unpinned.
  assert.equal(UNKNOWN_GATE_OUTCOME, 'partial')
  assert.ok(OUTCOMES.includes(UNKNOWN_GATE_OUTCOME))
})

test('B10 STRUCTURAL: every OK_REQUIRES gate maps to a strictly non-ok outcome', () => {
  for (const key of OK_REQUIRES) {
    assert.ok(OUTCOME_SEVERITY[GATE_OUTCOME[key]] > 0, `${key} is in OK_REQUIRES but maps to a zero-severity outcome`)
  }
})

test('B11 FAIL-CLOSED: an UNKNOWN non-empty gate key => not ok, named as unknown_gate', () => {
  const r = finalOutcome({ ...gatesWith([]), newly_invented_gate: ['boom'] })
  assert.notEqual(r.outcome, 'ok', 'a gate nobody registered must not be silently ignored')
  assert.equal(r.outcome, 'partial', 'an unknown gate must map to partial — pinned, not derived')
  assert.match(r.reason, /unknown_gate:newly_invented_gate=1/)
})

test('B12 FAIL-CLOSED: an unknown but EMPTY gate key does not false-trip', () => {
  const r = finalOutcome({ ...gatesWith([]), newly_invented_gate: [] })
  assert.equal(r.outcome, 'ok')
})

test('B13 FAIL-CLOSED: a typo on the exempt key is treated as unknown, not as adjudicated', () => {
  const r = finalOutcome({ ...gatesWith([]), adjudicated_claims: [{ claim: 'x' }] })
  assert.notEqual(r.outcome, 'ok', 'a near-miss key must not inherit the adjudicated carve-out')
})

test('B14 FAIL-CLOSED: a non-object gates argument => refused, never ok', () => {
  for (const bad of [null, undefined, 'stage_failures', 42, ['fabricated'], true]) {
    const r = finalOutcome(bad)
    assert.equal(r.outcome, 'refused', `finalOutcome(${JSON.stringify(bad) ?? 'undefined'}) must refuse`)
    assert.ok(r.reason.includes('fail-closed'))
  }
})

test('B15 gateSize normalises every plausible gate representation', () => {
  assert.equal(gateSize([]), 0)
  assert.equal(gateSize(['a', 'b', 'c']), 3)
  assert.equal(gateSize(undefined), 0)
  assert.equal(gateSize(null), 0)
  assert.equal(gateSize(0), 0)
  assert.equal(gateSize(7), 7)
  // F4: -3 previously collapsed to 0, i.e. "no failures". A NEGATIVE count is not an empty gate, it
  // is a value this function cannot interpret — and the fail-closed rule exists for exactly that.
  assert.equal(gateSize(-3), 1)
  assert.equal(gateSize(''), 0)
  assert.equal(gateSize('one failure'), 1)
  assert.equal(gateSize({}), 0)
  assert.equal(gateSize({ a: 1, b: 2 }), 2)
  assert.equal(gateSize(false), 0)
  assert.equal(gateSize(true), 1)
  assert.equal(gateSize(new Set(['x', 'y'])), 2)
  assert.equal(gateSize(new Map([['x', 1]])), 1)
})

test('B16 gateSize FAILS CLOSED on an unreadable representation (counts as present)', () => {
  // THIS TEST'S NAME AND ITS BODY WERE OPPOSITES. It is called "FAILS CLOSED ... counts as present"
  // and it asserted `gateSize(NaN) === 0` — i.e. ABSENT. The name stated the invariant; the assertion
  // pinned the violation, so the fail-open survived behind a test that read as though it guarded
  // against it. That is a distinct and nastier shape than a tautology: not an assertion that cannot
  // fail, but one that actively certifies the opposite of its stated purpose.
  //
  // Every value below is a representation gateSize cannot interpret, so every one must count as
  // PRESENT and never unlock `ok`.
  assert.equal(gateSize(NaN), 1, 'NaN is not a count of zero')
  assert.equal(gateSize(Infinity), 1)
  assert.equal(gateSize(-1), 1, 'a negative count is not an empty gate')
  assert.equal(gateSize(0.5), 1, 'a fractional count is uninterpretable')
  assert.equal(gateSize(() => []), 1, 'a function is not an empty gate')
  assert.equal(gateSize(Symbol('s')), 1)
  assert.equal(gateSize(10n), 1)
  assert.equal(gateSize(new Date()), 1, 'a Date has 0 own keys but is not an empty gate')
  assert.equal(gateSize(/re/), 1)
  assert.equal(gateSize(new Error('boom')), 1)
  assert.equal(gateSize(new Proxy({ a: 1 }, { ownKeys: () => [] })), 1, 'a proxy may LIE about its keys')
  assert.equal(gateSize((function* () { yield 'pending' }())), 1, 'a generator holding a failure')
  assert.equal(gateSize(new (class { #p = 1; m() { return this.#p } })()), 1, 'private fields are not own keys')
  // and the genuinely-empty cases must still read as empty, or the fix would be useless
  assert.equal(gateSize({}), 0)
  assert.equal(gateSize([]), 0)
  assert.equal(gateSize(0), 0)
  assert.equal(gateSize(null), 0)
})

test('B17 a gate supplied as a COUNT behaves identically to the list it counts', () => {
  const asList = finalOutcome({ ...gatesWith([]), fabricated: ['a', 'b', 'c'] })
  const asCount = finalOutcome({ ...gatesWith([]), fabricated: 3 })
  assert.equal(asCount.outcome, asList.outcome)
  assert.equal(asCount.counts.fabricated, 3)
})

test('B18 counts is self-describing: every KNOWN_GATE present even when the caller omitted it', () => {
  const r = finalOutcome({ fabricated: ['x'] })
  for (const key of KNOWN_GATES) assert.ok(key in r.counts, `${key} missing from counts`)
  assert.equal(r.counts.stage_failures, 0)
  assert.equal(r.counts.fabricated, 1)
})

test('B19 missing[] reports the OK_REQUIRES gates the caller never computed', () => {
  const r = finalOutcome({ fabricated: [], adjudicated: [] })
  assert.deepEqual([...r.missing].sort(), ['lane_breakers', 'refusals', 'stage_failures', 'unreachable'].sort())
  // R16 item 3: an uncomputed gate now blocks `ok` UNCONDITIONALLY, so this lands on the non-ok
  // reason path and the ungated gates are named there. This test previously asserted the `ok`-path
  // phrasing ('gates not supplied'), which was only reachable while absence was tolerated.
  assert.notEqual(r.outcome, 'ok', 'partial coverage must not be ok')
  assert.match(r.reason, /ungated:/)
  for (const g of r.missing) assert.match(r.reason, new RegExp(g), `reason must name ${g}`)
})

test('B19a R16: EVERY uncomputed-gate representation is NON-ok (F3 closed)', () => {
  // Presence used hasOwnProperty while emptiness used gateSize, so `null` — the canonical JSON
  // encoding of "not computed" — read as present AND empty and yielded ok. An uncomputed gate is
  // not a passed gate.
  const all = (v) => ({ stage_failures: v, fabricated: v, unreachable: v, lane_breakers: v, refusals: v })
  for (const [label, gates] of [
    ['nothing at all', {}],
    ['null', all(null)],
    ['undefined', all(undefined)],
    ['NaN', all(NaN)],
    ['empty string', all('')],
    ['plain object', all({})],
  ]) {
    const r = finalOutcome(gates)
    assert.notEqual(r.outcome, 'ok', `${label} must NOT be ok`)
    assert.equal(r.missing.length, 5, `${label} must report all 5 as uncomputed`)
  }
})

test('B19b R16: a GENUINELY COMPUTED clean gate set is still ok (no false positive)', () => {
  // The rule must distinguish "computed and clean" from "not computed". Both array and number
  // representations are interpretable results — numbers because a sealed receipt stores counts and
  // must round-trip back through this same chokepoint.
  const arrays = finalOutcome({ stage_failures: [], fabricated: [], unreachable: [], lane_breakers: [], refusals: [] })
  assert.equal(arrays.outcome, 'ok')
  assert.deepEqual([...arrays.missing], [])
  const counts = finalOutcome({ stage_failures: 0, fabricated: 0, unreachable: 0, lane_breakers: 0, refusals: 0 })
  assert.equal(counts.outcome, 'ok', 'a sealed counts map must still verify as ok')
  const sets = finalOutcome({ stage_failures: new Set(), fabricated: new Set(), unreachable: new Set(), lane_breakers: new Set(), refusals: new Set() })
  assert.equal(sets.outcome, 'ok', 'a Set is a legitimate live representation')
})

test('B19c R16: requireAllGates:false can NO LONGER relax the outcome', () => {
  // F2 showed gate_policy sits INSIDE the tamperable region, so a rule switchable by editing the
  // artifact it governs was never a gate. The flag now only widens the report.
  const partial = { fabricated: [] }
  const strict = finalOutcome(partial, { requireAllGates: true })
  const lax = finalOutcome(partial, { requireAllGates: false })
  assert.notEqual(strict.outcome, 'ok')
  assert.notEqual(lax.outcome, 'ok', 'flipping the policy must not buy an ok')
  assert.equal(strict.outcome, lax.outcome, 'the policy flag must not change the OUTCOME at all')
})

test('B19d R16: R2 is preserved — adjudicated-only with full clean coverage is still ok', () => {
  const r = finalOutcome({
    stage_failures: [], fabricated: [], unreachable: [], lane_breakers: [], refusals: [],
    adjudicated: ['claim rejected on the merits'],
  })
  assert.equal(r.outcome, 'ok', 'normal adversarial pruning must not read as failure')
})

test('B20 requireAllGates:true refuses ok when a gate was never computed', () => {
  const r = finalOutcome({ fabricated: [] }, { requireAllGates: true })
  assert.notEqual(r.outcome, 'ok')
  assert.match(r.reason, /ungated:/)
})

test('B21 requireAllGates:true returns ok when all gates are present and empty', () => {
  const r = finalOutcome(gatesWith([]), { requireAllGates: true })
  assert.equal(r.outcome, 'ok')
  assert.deepEqual([...r.missing], [])
})

test('B22 the result is frozen — an outcome cannot be edited to ok after the fact', () => {
  const r = finalOutcome(gatesWith(['fabricated']))
  assert.ok(Object.isFrozen(r))
  assert.throws(() => { r.outcome = 'ok' })
  assert.throws(() => { r.counts.fabricated = 0 })
  assert.equal(r.outcome, 'partial')
})

test('B23 finalOutcome does not mutate the gates object it is given', () => {
  const gates = gatesWith(['unreachable'])
  const before = canonicalJson(gates)
  finalOutcome(gates)
  assert.equal(canonicalJson(gates), before)
})

test('B24 BOUNDARY: a very large failure list is counted exactly, not truncated or sampled', () => {
  const big = Array.from({ length: 10000 }, (_, i) => `stage-${i}`)
  const r = finalOutcome({ ...gatesWith([]), stage_failures: big })
  assert.equal(r.counts.stage_failures, 10000)
  assert.equal(r.outcome, 'partial')
  assert.match(r.reason, /stage_failures=10000/)
})

test('B25 BOUNDARY: adjudicated at scale still permits ok (pruning is not punished)', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ claim: `c${i}`, votes: '1-of-3' }))
  const r = finalOutcome({ ...gatesWith([]), adjudicated: many })
  assert.equal(r.outcome, 'ok')
  assert.match(r.reason, /adjudicated=500/)
})

test('B26 STRUCTURAL: ok_blocking is decided by OK_REQUIRES MEMBERSHIP for every known gate', () => {
  // OK_REQUIRES must be the single authority, not a parallel declaration that could drift from the
  // logic: a mutation that removes a key from the list has to change observable behaviour.
  for (const key of KNOWN_GATES) {
    const r = finalOutcome(gatesWith([key]))
    const entry = r.triggered.find((t) => t.gate === key)
    assert.ok(entry, `${key} must be reported as triggered`)
    assert.equal(entry.ok_blocking, OK_REQUIRES.includes(key), `${key}: ok_blocking must track OK_REQUIRES membership`)
    assert.equal(r.outcome === 'ok', !OK_REQUIRES.includes(key), `${key}: ok must track OK_REQUIRES membership`)
  }
})

// ===========================================================================
// GROUP C — canonical hashing
// ===========================================================================

test('C01 canonicalJson is key-order independent at the top level', () => {
  const a = { mission: 'm', config: { x: 1 }, outcome: 'ok' }
  const b = { outcome: 'ok', config: { x: 1 }, mission: 'm' }
  assert.equal(canonicalJson(a), canonicalJson(b))
  assert.notEqual(JSON.stringify(a), JSON.stringify(b), 'plain stringify differs — the canonicaliser is doing real work')
})

test('C02 canonicalJson is key-order independent at depth', () => {
  const a = { core: { s: { fetch: 'ok', verify: 'ok' }, n: [1, 2] } }
  const b = { core: { n: [1, 2], s: { verify: 'ok', fetch: 'ok' } } }
  assert.equal(canonicalJson(a), canonicalJson(b))
})

test('C03 canonicalJson PRESERVES array order — arrays are ordered data, not sets', () => {
  assert.notEqual(canonicalJson({ fact_ids: ['a', 'b'] }), canonicalJson({ fact_ids: ['b', 'a'] }))
})

test('C04 canonicalJson REFUSES undefined-valued keys (policy changed by CMD1 R8 consolidation)', () => {
  // ORIGINALLY this module DROPPED undefined values so "presence cannot wobble the hash". R8 ruled
  // ONE shared hash implementation, which forced a choice between that tolerance and facts.mjs's
  // fail-closed refusal. REFUSAL wins: dropping means {a:1} and {a:1,b:undefined} hash IDENTICALLY,
  // so a field whose value silently failed to compute disappears from the hash undetected — the
  // exact silent-swallow class this sprint exists to remove. A caller that means "absent" must OMIT
  // the key rather than set it to undefined.
  assert.throws(() => canonicalJson({ a: 1, b: undefined }), /not representable/)
  // omitting the key is the supported way to express absence, and it hashes as the narrower object
  assert.equal(canonicalJson({ a: 1 }), '{"a":1}')
})

test('C05 canonicalJson REJECTS non-finite numbers instead of silently serialising null', () => {
  assert.throws(() => canonicalJson({ confidence: NaN }), /non-finite number/)
  assert.throws(() => canonicalJson({ confidence: Infinity }), /non-finite number/)
})

test('C06 BOUNDARY: non-ASCII content hashes stably and distinctly', () => {
  const a = { mission: 'kartographie der forschungsläufe — 日本語 ✓' }
  const b = { mission: 'kartographie der forschungslaufe — 日本語 ✓' }
  assert.equal(sha256(canonicalJson(a)), sha256(canonicalJson(a)))
  assert.notEqual(sha256(canonicalJson(a)), sha256(canonicalJson(b)))
  assert.equal(sha256(canonicalJson(a)).length, 64)
})

test('C07 sha256 is the real digest, not a placeholder', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

// ===========================================================================
// GROUP D — receiptHash / buildReceipt / sealReceipt
// ===========================================================================

test('D01 receiptHash hashes ONLY core: changing the envelope leaves the hash unchanged', () => {
  const core = coreFixture()
  const h1 = receiptHash({ core, envelope: envelopeFixture() })
  const h2 = receiptHash({ core, envelope: envelopeFixture({ run_id: 'other', duration_ms: 1 }) })
  assert.equal(h1, h2)
})

test('D02 receiptHash changes when ANY core field changes by one character', () => {
  const h1 = receiptHash({ core: coreFixture() })
  const h2 = receiptHash({ core: coreFixture({ mission: 'map the rust async runtime landscapes' }) })
  assert.notEqual(h1, h2)
})

test('D03 receiptHash changes when a nested stage outcome changes', () => {
  const h1 = receiptHash({ core: coreFixture() })
  const bent = coreFixture()
  bent.stages.adversary = 'failed'
  assert.notEqual(h1, receiptHash({ core: bent }))
})

test('D04 receiptHash ignores a sibling core_sha256 — the hash is not self-referential', () => {
  const core = coreFixture()
  const h1 = receiptHash({ core })
  const h2 = receiptHash({ core, core_sha256: 'deadbeef', envelope: {} })
  assert.equal(h1, h2)
})

test('D05 receiptHash refuses a receipt with no core', () => {
  assert.throws(() => receiptHash({ envelope: {} }), /no `core`/)
  assert.throws(() => receiptHash(null), /receipt object/)
  assert.throws(() => receiptHash([{ core: {} }]), /receipt object/)
})

test('D06 buildReceipt REFUSES a volatile field in core (AC-5 enforced at construction)', () => {
  assert.throws(
    () => buildReceipt({ ...coreFixture(), run_id: 'x' }),
    /VOLATILE field\(s\) \[core\.run_id\]/,
  )
})

test('D07 buildReceipt refuses a volatile field NESTED in core, naming its path', () => {
  assert.throws(
    () => buildReceipt({ ...coreFixture(), config: { clusters: 3, timestamp: '2026-07-26' } }),
    /core\.config\.timestamp/,
  )
})

test('D08 buildReceipt refuses a volatile field inside an array in core', () => {
  assert.throws(
    () => buildReceipt({ ...coreFixture(), lanes: [{ id: 'c1' }, { id: 'c2', duration_ms: 12 }] }),
    /core\.lanes\[1\]\.duration_ms/,
  )
})

test('D09 buildReceipt ALLOWS the same volatile keys in the envelope', () => {
  const r = buildReceipt(coreFixture(), envelopeFixture())
  assert.equal(typeof r.core_sha256, 'string')
  assert.equal(r.envelope.run_id, '20260726T101112Z-map-the-rust-async')
})

test('D10 every RECEIPT_VOLATILE_KEYS entry is genuinely rejected from core (no decorative entries)', () => {
  for (const key of RECEIPT_VOLATILE_KEYS) {
    assert.throws(
      () => buildReceipt({ ...coreFixture(), [key]: 'volatile' }),
      new RegExp(`core\\.${key}`),
      `${key} is listed volatile but is not enforced`,
    )
  }
})

test('D11 buildReceipt rejects an outcome outside the closed OUTCOMES enum', () => {
  assert.throws(() => buildReceipt(coreFixture({ outcome: 'green' })), /outside the closed enum/)
  assert.throws(() => buildReceipt(coreFixture({ outcome: 'OK' })), /outside the closed enum/)
})

test('D12 buildReceipt stamps core_sha256 equal to receiptHash', () => {
  const r = buildReceipt(coreFixture(), envelopeFixture())
  assert.equal(r.core_sha256, receiptHash(r))
})

test('D13 sealReceipt DERIVES the outcome through finalOutcome and refuses a supplied one', () => {
  assert.throws(
    () => sealReceipt({ mission: 'm', gates: gatesWith([]), outcome: 'ok' }),
    /refuses a caller-supplied `outcome`/,
  )
})

test('D14 sealReceipt refuses to seal without gates (an outcome with no evidence is unauditable)', () => {
  assert.throws(() => sealReceipt({ mission: 'm' }), /requires `gates`/)
})

test('D15 sealReceipt of a fabricated-citation run cannot produce ok (AC-2 third bullet)', () => {
  const r = sealReceipt(
    { mission: 'm', config: {}, evidence_sha256: sha256('x'), fact_ids: ['a'], gates: { ...gatesWith([]), fabricated: ['F-NONEXISTENT'] } },
    envelopeFixture(),
  )
  assert.notEqual(r.core.outcome, 'ok')
  assert.equal(r.core.outcome, 'partial')
  assert.match(r.core.outcome_reason, /fabricated=1/)
})

test('D16 sealReceipt of an adjudicated-only run DOES produce ok (R2 ruling end to end)', () => {
  const r = sealReceipt(
    { mission: 'm', config: {}, gates: { ...gatesWith([]), adjudicated: [{ claim: 'c', votes: '1-of-3' }] } },
    envelopeFixture(),
  )
  assert.equal(r.core.outcome, 'ok')
  assert.match(r.core.outcome_reason, /adjudicated=1/)
})

test('D17 sealReceipt stores gates as counts, keeping the core free of volatile void-entry fields', () => {
  const r = sealReceipt({
    mission: 'm',
    gates: { ...gatesWith([]), unreachable: [{ source_url: 'https://x', reason: 'unreachable', observed_at: '2026-07-26T00:00:00Z' }] },
  })
  assert.equal(r.core.gates.unreachable, 1)
  assert.equal(canonicalJson(r.core).includes('observed_at'), false, 'a volatile void-entry field must not reach the hashed core')
  assert.equal(r.core.outcome, 'degraded')
})

test('D18 sealReceipt records the gate policy so verification re-derives under the same rule', () => {
  const r = sealReceipt({ mission: 'm', gates: gatesWith([]) }, {}, { requireAllGates: true })
  assert.equal(r.core.gate_policy.requireAllGates, true)
  assert.equal(r.core.outcome, 'ok')
})

// ===========================================================================
// GROUP R4 — canonical-JSON binding for the hashed region (ruling SSL2-R4)
//
// The failure this group exists to prevent: `writeReceipt` hashes an object built in code, while
// `verifyReceipt` hashes an object rebuilt by `JSON.parse` off disk. Same data, possibly different
// key order. With default `JSON.stringify` those two hash DIFFERENTLY, so verify would report
// tampering on an untouched file — AC-5 failing permanently for the wrong reason, and the tempting
// "fix" would be to weaken the check.
// ===========================================================================

test('R01 SSL2-R4: identical core data in DIFFERENT literal key orders => identical receiptHash', () => {
  const a = { mission: 'm', config: { mode: 'full' }, outcome: 'ok', evidence_sha256: sha256('e') }
  const b = { evidence_sha256: sha256('e'), outcome: 'ok', config: { mode: 'full' }, mission: 'm' }
  assert.notEqual(JSON.stringify(a), JSON.stringify(b), 'default stringify must differ, or this test proves nothing')
  assert.equal(receiptHash({ core: a }), receiptHash({ core: b }))
})

test('R02 SSL2-R4: NESTED objects inside core are also key-order independent', () => {
  const a = { stages: { fetch: { status: 'ok', n: 3 }, verify: { status: 'ok', n: 2 } } }
  const b = { stages: { verify: { n: 2, status: 'ok' }, fetch: { n: 3, status: 'ok' } } }
  assert.notEqual(JSON.stringify(a), JSON.stringify(b))
  assert.equal(receiptHash({ core: a }), receiptHash({ core: b }))
})

test('R03 SSL2-R4: ARRAY order inside core IS semantic — reordering an array DOES change the hash', () => {
  const h1 = receiptHash({ core: coreFixture({ fact_ids: ['a1b2c3d4e5f60718', 'd4e5f60718a1b2c3'] }) })
  const h2 = receiptHash({ core: coreFixture({ fact_ids: ['d4e5f60718a1b2c3', 'a1b2c3d4e5f60718'] }) })
  assert.notEqual(h1, h2, 'only OBJECT keys are sorted; array order must be preserved')
})

test('R04 SSL2-R4: the hash is exactly 64 lowercase hex characters, never truncated', () => {
  for (const core of [coreFixture(), {}, { mission: 'x' }, coreFixture({ mission: '日本語' })]) {
    const h = receiptHash({ core })
    assert.equal(h.length, 64, 'full sha256, no truncation')
    assert.match(h, /^[0-9a-f]{64}$/)
  }
})

test('R05 SSL2-R4 INTEGRATION: write -> JSON.parse from disk -> rehash gives the SAME hash (the round trip default stringify breaks)', () => {
  const dir = scratch()
  const built = buildReceipt(coreFixture(), envelopeFixture())
  const written = writeReceipt(dir, built)
  const fromDisk = JSON.parse(readFileSync(written.path, 'utf8'))

  // Rebuild the parsed core with keys in reverse order — a legal JSON.parse outcome.
  const shuffled = {}
  for (const key of Object.keys(fromDisk.core).reverse()) shuffled[key] = fromDisk.core[key]

  assert.equal(receiptHash({ core: fromDisk.core }), built.core_sha256)
  assert.equal(receiptHash({ core: shuffled }), built.core_sha256)
  assert.equal(verifyReceipt(dir).ok, true)
})

test('R06 SSL2-R4: unicode KEYS and VALUES survive the round trip and hash stably', () => {
  const dir = scratch()
  // gates added: this case is about UNICODE HASHING, but its core also STATES an outcome, and the
  // AC-4 cross-check is now unconditional — a receipt that claims `ok` must justify it regardless of
  // what the test is really probing.
  const core = { mission: 'ünïcødé ✓ 日本語', 'clé_configuration': { 'größe': 3, '深さ': 'ok' }, outcome: 'ok', gates: { refusals: 0, stage_failures: 0, fabricated: 0, unreachable: 0, lane_breakers: 0, adjudicated: 0 } }
  const written = writeReceipt(dir, buildReceipt(core, envelopeFixture()))
  const fromDisk = JSON.parse(readFileSync(written.path, 'utf8'))
  assert.equal(receiptHash({ core: fromDisk.core }), written.core_sha256)
  assert.equal(fromDisk.core['clé_configuration']['深さ'], 'ok')
  assert.equal(verifyReceipt(dir).ok, true)
  // and key order still does not matter with unicode keys present
  const reordered = { gates: { refusals: 0, stage_failures: 0, fabricated: 0, unreachable: 0, lane_breakers: 0, adjudicated: 0 }, outcome: 'ok', 'clé_configuration': { '深さ': 'ok', 'größe': 3 }, mission: 'ünïcødé ✓ 日本語' }
  assert.equal(receiptHash({ core: reordered }), written.core_sha256)
})

test('R07 SSL2-R4: canonicalJson emits no insignificant whitespace', () => {
  const s = canonicalJson({ b: 1, a: { d: 2, c: [1, 2] } })
  assert.equal(s, '{"a":{"c":[1,2],"d":2},"b":1}')
})

test('R08 SSL2-R8: canonicalJson comes from the SSOT module, and facts.mjs is still not imported', () => {
  // AMENDED by CMD1 R8. The original rule ("canonicalJson must be LOCAL, no cross-module dep") was
  // MY OWN instruction to this lane, given so the lanes would not serialise on a shared file. It did
  // its job, and then it caused the seam defect: two local implementations that each passed their own
  // suite while disagreeing on integer-like keys. R8 mandates ONE shared implementation, so
  // './canonical.mjs' is now a REQUIRED dependency rather than a forbidden one.
  // The original intent survives intact: receipt must still not depend on the FACTS lane directly.
  const src = readFileSync(new URL('../lib/receipt.mjs', import.meta.url), 'utf8')
  assert.equal(/from '\.\/facts\.mjs'/.test(src), false, 'receipt.mjs must not import the other lane\'s facts module')
  assert.ok(/from '\.\/canonical\.mjs'/.test(src), 'receipt.mjs MUST import the SSOT serializer (R8)')
  const imports = [...src.matchAll(/^import .*? from '([^']+)'$/gm)].map((m) => m[1])
  for (const spec of imports) {
    assert.ok(
      spec.startsWith('node:') || spec === './schemas.mjs' || spec === './canonical.mjs',
      `unexpected dependency ${spec} — Node built-ins + schemas.mjs + canonical.mjs (SSOT, R8) only`,
    )
  }
})

// ===========================================================================
// GROUP E — write / verify integration on disk
// ===========================================================================

test('E01 INTEGRATION write -> read -> verify round trip returns ok', () => {
  const dir = scratch()
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  const written = writeReceipt(dir, receipt)
  assert.ok(existsSync(written.path))
  assert.equal(written.core_sha256, receipt.core_sha256)
  const v = verifyReceipt(dir)
  assert.equal(v.ok, true, v.reason)
  assert.equal(v.expected, v.got)
  assert.equal(v.expected, receipt.core_sha256)
})

test('E02 writeReceipt creates nested directories and reports honest byte size', () => {
  const dir = join(scratch(), 'nested', 'deeper')
  const written = writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))
  assert.equal(written.path, join(dir, RECEIPT_FILENAME))
  assert.equal(written.bytes, Buffer.byteLength(readFileSync(written.path, 'utf8'), 'utf8'))
})

test('E03 the written file has the core/envelope split and the hash OUTSIDE both regions', () => {
  const dir = scratch()
  writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))
  const onDisk = JSON.parse(readFileSync(join(dir, RECEIPT_FILENAME), 'utf8'))
  assert.deepEqual(Object.keys(onDisk).sort(), ['core', 'core_sha256', 'envelope'])
  assert.ok(!('core_sha256' in onDisk.core))
  assert.ok(!('core_sha256' in onDisk.envelope))
  assert.ok('run_id' in onDisk.envelope && !('run_id' in onDisk.core))
})

test('E04 INTEGRATION TAMPER: mutating a CORE field on disk => verify FAILS with expected vs got', () => {
  const dir = scratch()
  const written = writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))
  const before = verifyReceipt(dir)
  assert.equal(before.ok, true, before.reason)

  const parsed = JSON.parse(readFileSync(written.path, 'utf8'))
  parsed.core.mission = 'a different mission entirely'
  writeFileSync(written.path, JSON.stringify(parsed, null, 2), 'utf8')

  const after = verifyReceipt(dir)
  assert.equal(after.ok, false, 'core tampering must be detected')
  assert.match(after.reason, /core_hash_mismatch/)
  assert.equal(after.expected, written.core_sha256)
  assert.notEqual(after.got, after.expected)
  assert.equal(after.got.length, 64)
})

test('E05 INTEGRATION CARVE-OUT: mutating an ENVELOPE field on disk => verify still PASSES (AC-5)', () => {
  const dir = scratch()
  const written = writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))

  const parsed = JSON.parse(readFileSync(written.path, 'utf8'))
  parsed.envelope.run_id = 'completely-different-run-id'
  parsed.envelope.duration_ms = 999999
  parsed.envelope.agent_ids = ['someone-else']
  parsed.envelope.ledger = 'posted:200'
  writeFileSync(written.path, JSON.stringify(parsed, null, 2), 'utf8')

  const after = verifyReceipt(dir)
  assert.equal(after.ok, true, `envelope must be excluded from the hashed region: ${after.reason}`)
  assert.equal(after.expected, written.core_sha256)
  assert.equal(after.got, written.core_sha256)
})

test('E06 INTEGRATION: adding a brand-new envelope key does not disturb the core hash', () => {
  const dir = scratch()
  const written = writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))
  const parsed = JSON.parse(readFileSync(written.path, 'utf8'))
  parsed.envelope.observed_by = 'cmd3-independent-verifier'
  writeFileSync(written.path, JSON.stringify(parsed), 'utf8')
  assert.equal(verifyReceipt(dir).ok, true)
})

test('E07 INTEGRATION: reformatting the file (minify) keeps it valid — hash is over canonical content', () => {
  const dir = scratch()
  const written = writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))
  const parsed = JSON.parse(readFileSync(written.path, 'utf8'))
  writeFileSync(written.path, JSON.stringify(parsed), 'utf8')
  assert.equal(verifyReceipt(dir).ok, true)
})

test('E08 INTEGRATION: reordering CORE keys on disk keeps it valid — hash is key-order independent', () => {
  const dir = scratch()
  const written = writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))
  const parsed = JSON.parse(readFileSync(written.path, 'utf8'))
  const reversed = {}
  for (const key of Object.keys(parsed.core).reverse()) reversed[key] = parsed.core[key]
  parsed.core = reversed
  writeFileSync(written.path, JSON.stringify(parsed, null, 2), 'utf8')
  const v = verifyReceipt(dir)
  assert.equal(v.ok, true, v.reason)
})

test('E09 INTEGRATION AC-5: the same logical run twice with different run_id/timestamps/durations => byte-identical core hash', () => {
  const dirA = scratch()
  const dirB = scratch()
  const logicalCore = () => coreFixture() // identical content, fresh object each time

  const a = writeReceipt(dirA, buildReceipt(logicalCore(), envelopeFixture({
    run_id: 'run-A', started_at: '2026-07-26T10:00:00.000Z', finished_at: '2026-07-26T10:02:00.000Z', duration_ms: 120000, agent_ids: ['a1'],
  })))
  const b = writeReceipt(dirB, buildReceipt(logicalCore(), envelopeFixture({
    run_id: 'run-B', started_at: '2026-07-27T23:59:59.999Z', finished_at: '2026-07-28T00:31:00.000Z', duration_ms: 1860001, agent_ids: ['z9', 'z8'],
  })))

  assert.equal(a.core_sha256, b.core_sha256, 'AC-5: an offline rerun must reproduce the core hash byte-identically')
  const fileA = JSON.parse(readFileSync(a.path, 'utf8'))
  const fileB = JSON.parse(readFileSync(b.path, 'utf8'))
  assert.notDeepEqual(fileA.envelope, fileB.envelope, 'the envelopes MUST differ or this test proves nothing')
  assert.equal(canonicalJson(fileA.core), canonicalJson(fileB.core))
  assert.equal(verifyReceipt(dirA).ok, true)
  assert.equal(verifyReceipt(dirB).ok, true)
})

test('E10 INTEGRATION AC-5 negative control: a changed core field DOES move the hash across runs', () => {
  const dirA = scratch()
  const dirB = scratch()
  const a = writeReceipt(dirA, buildReceipt(coreFixture(), envelopeFixture()))
  const b = writeReceipt(dirB, buildReceipt(coreFixture({ evidence_sha256: sha256('different ledger root') }), envelopeFixture()))
  assert.notEqual(a.core_sha256, b.core_sha256, 'hash stability must not be achieved by hashing nothing')
})

test('E11 INTEGRATION AC-4 at rest: a re-hashed hand-edited outcome is still caught by re-derivation', () => {
  const dir = scratch()
  const sealed = sealReceipt({ mission: 'm', config: {}, gates: { ...gatesWith([]), fabricated: ['F-FAKE'] } }, envelopeFixture())
  const written = writeReceipt(dir, sealed)
  assert.equal(verifyReceipt(dir).ok, true)

  // Forge it properly: flip the outcome AND recompute the hash so the hash check alone would pass.
  const parsed = JSON.parse(readFileSync(written.path, 'utf8'))
  parsed.core.outcome = 'ok'
  parsed.core_sha256 = receiptHash(parsed)
  writeFileSync(written.path, JSON.stringify(parsed, null, 2), 'utf8')

  const v = verifyReceipt(dir)
  assert.equal(v.expected, v.got, 'the forged hash is internally consistent — only derivation can catch this')
  assert.equal(v.ok, false)
  assert.match(v.reason, /outcome_not_derived_from_gates/)
})

test('E12 INTEGRATION: a sealed receipt whose gates are consistent verifies for every outcome class', () => {
  for (const subset of [[], [ADJUDICATED_GATE], ['fabricated'], ['unreachable'], ['refusals'], ['stage_failures', 'lane_breakers']]) {
    const dir = scratch()
    const sealed = sealReceipt({ mission: `m-${subset.join('+') || 'clean'}`, gates: gatesWith(subset) }, envelopeFixture())
    writeReceipt(dir, sealed)
    const v = verifyReceipt(dir)
    assert.equal(v.ok, true, `${subset.join('+') || 'clean'}: ${v.reason}`)
    assert.ok(OUTCOMES.includes(sealed.core.outcome))
  }
})

test('E13 verifyReceipt accepts a direct path to receipt.json as well as a directory', () => {
  const dir = scratch()
  const written = writeReceipt(dir, buildReceipt(coreFixture(), envelopeFixture()))
  assert.equal(verifyReceipt(written.path).ok, true)
  assert.equal(verifyReceipt(dir).ok, true)
})

test('E14 verifyReceipt on a missing file reports unreadable and does not throw', () => {
  const v = verifyReceipt(join(ROOT, 'no-such-run-directory'))
  assert.equal(v.ok, false)
  assert.match(v.reason, /^unreadable:ENOENT/)
  assert.equal(v.expected, null)
  assert.equal(v.got, null)
})

test('E15 verifyReceipt on unparseable JSON reports unparseable and does not throw', () => {
  const dir = scratch()
  writeReceipt(dir, buildReceipt(coreFixture()))
  writeFileSync(join(dir, RECEIPT_FILENAME), '{ this is not json', 'utf8')
  const v = verifyReceipt(dir)
  assert.equal(v.ok, false)
  assert.match(v.reason, /^unparseable/)
})

test('E16 BOUNDARY: an empty JSON object receipt fails closed with a named reason', () => {
  const dir = scratch()
  writeReceipt(dir, buildReceipt(coreFixture()))
  writeFileSync(join(dir, RECEIPT_FILENAME), '{}', 'utf8')
  const v = verifyReceipt(dir)
  assert.equal(v.ok, false)
  assert.match(v.reason, /missing core/)
})

test('E17 BOUNDARY: a receipt with core but no core_sha256 makes no verifiable claim => fail', () => {
  const dir = scratch()
  writeReceipt(dir, buildReceipt(coreFixture()))
  writeFileSync(join(dir, RECEIPT_FILENAME), JSON.stringify({ core: coreFixture(), envelope: {} }), 'utf8')
  const v = verifyReceipt(dir)
  assert.equal(v.ok, false)
  assert.match(v.reason, /missing core_sha256/)
})

test('E18 BOUNDARY: a JSON array or scalar receipt is rejected, not coerced', () => {
  const dir = scratch()
  writeReceipt(dir, buildReceipt(coreFixture()))
  for (const junk of ['[]', '"a string"', '42', 'null']) {
    writeFileSync(join(dir, RECEIPT_FILENAME), junk, 'utf8')
    const v = verifyReceipt(dir)
    assert.equal(v.ok, false, `${junk} must not verify`)
  }
})

test('E19 BOUNDARY: verifyReceipt rejects an empty path instead of guessing', () => {
  const v = verifyReceipt('')
  assert.equal(v.ok, false)
  assert.match(v.reason, /non-empty path/)
})

test('E20 BOUNDARY: non-ASCII mission survives the disk round trip and still verifies', () => {
  const dir = scratch()
  const core = coreFixture({ mission: 'カルトグラフィー — mapa de recursos ✓ ünïcødé' })
  const written = writeReceipt(dir, buildReceipt(core, envelopeFixture()))
  const v = verifyReceipt(dir)
  assert.equal(v.ok, true, v.reason)
  assert.equal(JSON.parse(readFileSync(written.path, 'utf8')).core.mission, core.mission)
})

test('E21 BOUNDARY: a 10k-entry gate list seals, writes and verifies without loss of the count', () => {
  const dir = scratch()
  const sealed = sealReceipt({
    mission: 'stress',
    gates: { ...gatesWith([]), stage_failures: Array.from({ length: 10000 }, (_, i) => `s${i}`) },
  }, envelopeFixture())
  writeReceipt(dir, sealed)
  const v = verifyReceipt(dir)
  assert.equal(v.ok, true, v.reason)
  assert.equal(JSON.parse(readFileSync(join(dir, RECEIPT_FILENAME), 'utf8')).core.gates.stage_failures, 10000)
})

// ===========================================================================
// GROUP F — postLedger: real loopback server, fail-soft, never grades
// ===========================================================================

/** Snapshot the whole receipt so "did the ledger touch anything" is byte-checkable. */
const snapshot = (receipt) => canonicalJson({ core: receipt.core, envelope: receipt.envelope, core_sha256: receipt.core_sha256 })

test('F01 LEDGER_PATH is /runs and the default origin is loopback', () => {
  assert.equal(LEDGER_PATH, '/runs')
  assert.equal(DEFAULT_LEDGER_URL, 'http://127.0.0.1:8143')
})

test('F02 ledgerRow is DERIVED from the receipt — no invented fields, outcome copied verbatim', () => {
  const r = sealReceipt({ mission: 'm', config: {}, evidence_sha256: sha256('e'), gates: { ...gatesWith([]), fabricated: ['F'] } }, envelopeFixture())
  const row = ledgerRow(r)
  assert.equal(row.outcome, r.core.outcome)
  assert.equal(row.outcome, 'partial')
  assert.equal(row.mission, 'm')
  assert.equal(row.core_sha256, r.core_sha256)
  assert.equal(row.evidence_sha256, r.core.evidence_sha256)
  assert.equal(row.run_id, r.envelope.run_id)
})

test('F03 ledgerRow returns null for a receipt too incomplete to describe honestly', () => {
  assert.equal(ledgerRow(null), null)
  assert.equal(ledgerRow({}), null)
  assert.equal(ledgerRow({ core: {} }), null, 'no outcome => nothing honest to post')
  assert.equal(ledgerRow({ core: 'not an object', core_sha256: 'x' }), null)
})

test('F04 INTEGRATION 2xx: postLedger returns posted:200 and leaves the receipt byte-identical', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  const before = snapshot(receipt)
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"accepted":true,"sequence":1}')
  }, async (origin) => {
    const label = await postLedger(receipt, { url: origin })
    assert.equal(label, 'posted:200')
  })
  assert.equal(snapshot(receipt), before, 'the ledger records; it must never mutate the receipt')
})

test('F05 INTEGRATION 2xx: the server sees POST /runs with a JSON body carrying the receipt outcome', async () => {
  const receipt = sealReceipt({ mission: 'ledger wire test', config: {}, gates: gatesWith([]) }, envelopeFixture())
  await withServer((req, res) => { res.writeHead(201); res.end('{"ok":1}') }, async (origin, seen) => {
    const label = await postLedger(receipt, { url: origin })
    assert.equal(label, 'posted:201')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].method, 'POST')
    assert.equal(seen[0].url, '/runs')
    assert.equal(seen[0].headers['content-type'], 'application/json')
    const row = JSON.parse(seen[0].body)
    assert.equal(row.outcome, receipt.core.outcome)
    assert.equal(row.core_sha256, receipt.core_sha256)
    assert.equal(row.source, 'stacked-search-loom')
  })
})

test('F06 INTEGRATION: a supplied /api/runs path is DISCARDED — the known-404 endpoint is unreachable by construction', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  await withServer((req, res) => { res.writeHead(200); res.end('{}') }, async (origin, seen) => {
    await postLedger(receipt, { url: `${origin}/api/runs` })
    assert.equal(seen[0].url, '/runs', '/api/runs is 404 on WFE-v2 and must never be dialled')
  })
})

test('F07 INTEGRATION 500: returns unreachable:500, never throws, receipt untouched', async () => {
  const receipt = sealReceipt({ mission: 'm', gates: gatesWith([]) }, envelopeFixture())
  const before = snapshot(receipt)
  await withServer((req, res) => { res.writeHead(500); res.end('boom') }, async (origin) => {
    const label = await postLedger(receipt, { url: origin })
    assert.equal(label, 'unreachable:500')
  })
  assert.equal(snapshot(receipt), before)
  assert.equal(receipt.core.outcome, 'ok', 'a ledger failure must not DOWNGRADE the outcome either')
})

test('F08 INTEGRATION 404: returns unreachable:404 and keeps the body verbatim', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  await withServer((req, res) => { res.writeHead(404); res.end('no such route') }, async (origin) => {
    const v = await postLedgerVerbose(receipt, { url: origin })
    assert.equal(v.label, 'unreachable:404')
    assert.equal(v.status, 'unreachable')
    assert.equal(v.code, 404)
    assert.equal(v.body, 'no such route')
  })
})

test('F09 INTEGRATION 2xx: postLedgerVerbose records the response body VERBATIM (DESIGN §4)', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  const payload = '{"ack":{"sequence":42,"store_integrity_ok":true}}'
  await withServer((req, res) => { res.writeHead(200); res.end(payload) }, async (origin) => {
    const v = await postLedgerVerbose(receipt, { url: origin })
    assert.equal(v.body, payload)
    assert.equal(v.endpoint.endsWith('/runs'), true)
    assert.deepEqual(v.row.outcome, receipt.core.outcome)
  })
})

test('F10 INTEGRATION connection refused: unreachable:ECONNREFUSED, no throw, outcome preserved', async () => {
  const receipt = sealReceipt({ mission: 'm', gates: { ...gatesWith([]), unreachable: ['https://dead.example'] } }, envelopeFixture())
  const before = snapshot(receipt)
  const port = await closedPort()
  const label = await postLedger(receipt, { url: `http://127.0.0.1:${port}`, timeoutMs: 1500 })
  assert.equal(label, 'unreachable:ECONNREFUSED')
  assert.equal(snapshot(receipt), before)
  assert.equal(receipt.core.outcome, 'degraded', 'the ledger neither upgrades nor rewrites the outcome')
})

test('F11 INTEGRATION timeout: a server that never answers yields unreachable:ETIMEDOUT', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  await withServer(() => { /* deliberately never responds */ }, async (origin) => {
    const label = await postLedger(receipt, { url: origin, timeoutMs: 250 })
    assert.equal(label, 'unreachable:ETIMEDOUT')
  })
})

test('F12 INTEGRATION: a 2xx ledger post does not invalidate the on-disk receipt hash', async () => {
  const dir = scratch()
  const receipt = sealReceipt({ mission: 'm', config: {}, gates: gatesWith([]) }, envelopeFixture())
  writeReceipt(dir, receipt)
  await withServer((req, res) => { res.writeHead(200); res.end('{}') }, async (origin) => {
    assert.equal(await postLedger(receipt, { url: origin }), 'posted:200')
  })
  // The label belongs in the envelope, which is outside the hashed region.
  const parsed = JSON.parse(readFileSync(join(dir, RECEIPT_FILENAME), 'utf8'))
  parsed.envelope.ledger = 'posted:200'
  writeFileSync(join(dir, RECEIPT_FILENAME), JSON.stringify(parsed, null, 2), 'utf8')
  const v = verifyReceipt(dir)
  assert.equal(v.ok, true, v.reason)
})

test('F13 a malformed URL fails soft as unreachable:bad_url', async () => {
  const label = await postLedger(buildReceipt(coreFixture()), { url: 'not a url at all' })
  assert.equal(label, 'unreachable:bad_url')
})

test('F14 an https URL is refused rather than silently downgraded (node:http only)', async () => {
  const label = await postLedger(buildReceipt(coreFixture()), { url: 'https://wfe2.example:8143' })
  assert.equal(label, 'unreachable:unsupported_protocol')
})

test('F15 an unpostable receipt is REFUSED before any socket is opened (never fabricate a row)', async () => {
  let dialled = 0
  const label = await postLedger({ core: { mission: 'no outcome here' } }, {
    url: 'http://127.0.0.1:1',
    request: () => { dialled++; throw new Error('should not be reached') },
  })
  assert.equal(label, 'unreachable:invalid_receipt')
  assert.equal(dialled, 0, 'a receipt with no outcome must not produce a ledger row at all')
})

test('F16 a transport that throws synchronously fails soft, never propagates', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  const label = await postLedger(receipt, {
    url: 'http://127.0.0.1:9',
    request: () => { const e = new Error('nope'); e.code = 'EPIPE'; throw e },
  })
  assert.equal(label, 'unreachable:EPIPE')
})

test('F17 a transport that emits an error event fails soft with that error code', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  const label = await postLedger(receipt, {
    url: 'http://127.0.0.1:9',
    request: () => {
      const handlers = {}
      return {
        on(event, fn) { handlers[event] = fn; return this },
        end() { const e = new Error('dns'); e.code = 'ENOTFOUND'; setImmediate(() => handlers.error?.(e)) },
        destroy() {},
      }
    },
  })
  assert.equal(label, 'unreachable:ENOTFOUND')
})

test('F18 postLedgerVerbose always resolves a frozen result with a receipt-ready label', async () => {
  const v = await postLedgerVerbose(buildReceipt(coreFixture()), { url: 'not-a-url' })
  assert.ok(Object.isFrozen(v))
  assert.match(v.label, /^(posted|unreachable):/)
})

test('F19 INTEGRATION: back-to-back posts of the same receipt produce identical labels and no drift', async () => {
  const receipt = sealReceipt({ mission: 'm', config: {}, gates: gatesWith([]) }, envelopeFixture())
  const before = snapshot(receipt)
  await withServer((req, res) => { res.writeHead(202); res.end('{"queued":true}') }, async (origin, seen) => {
    const l1 = await postLedger(receipt, { url: origin })
    const l2 = await postLedger(receipt, { url: origin })
    assert.equal(l1, 'posted:202')
    assert.equal(l2, l1)
    assert.equal(seen.length, 2)
    const [r1, r2] = seen.map((s) => JSON.parse(s.body))
    assert.equal(r1.core_sha256, r2.core_sha256, 'the same receipt must describe itself identically each time')
  })
  assert.equal(snapshot(receipt), before)
})

test('F20 INTEGRATION: a large 2xx body is retained but capped, and still labelled posted', async () => {
  const receipt = buildReceipt(coreFixture(), envelopeFixture())
  const big = 'x'.repeat(200 * 1024)
  await withServer((req, res) => { res.writeHead(200); res.end(big) }, async (origin) => {
    const v = await postLedgerVerbose(receipt, { url: origin })
    assert.equal(v.label, 'posted:200')
    assert.ok(v.body.length > 0)
    assert.ok(v.body.length < big.length, 'an unbounded ledger body must not be swallowed whole')
  })
})

// ===========================================================================
// runner
// ===========================================================================

console.log(`SSL2 receipt tests — scratch ${ROOT}`)
console.log('─'.repeat(110))

let passed = 0
const failures = []
test('F5a OBSERVER F5: an HONEST strict receipt with partial coverage VERIFIES from disk', () => {
  // sealReceipt used to persist finalOutcome's SEEDED census (every KNOWN_GATES key at 0), so the
  // record of which gates were never computed was destroyed BY THE ACT OF SEALING. At rest every gate
  // read as computed-and-clean, the verifier re-derived `ok`, and a receipt that had honestly sealed as
  // `partial` FAILED ITS OWN VERIFIER — while the only way to make it verify was to tamper the outcome
  // to `ok`. A verifier that punishes honesty and rewards laundering is as inverted as this codebase got.
  const dir = scratch()
  const sealed = sealReceipt({ mission: 'm', gates: { fabricated: [] } }, envelopeFixture(), { requireAllGates: true })
  assert.notEqual(sealed.core.outcome, 'ok', 'partial coverage must not seal as ok')
  writeReceipt(dir, sealed)
  const v = verifyReceipt(dir)
  assert.equal(v.ok, true, `an honest receipt must verify: ${v.reason}`)
})

test('F5b the persisted gate map contains ONLY the gates actually supplied', () => {
  const sealed = sealReceipt({ mission: 'm', gates: { fabricated: [] } }, envelopeFixture())
  assert.deepEqual(Object.keys(sealed.core.gates), ['fabricated'],
    'an absent gate must stay absent at rest, or R16 s uncomputed-gate rule cannot reach the same verdict on both sides')
})

test('F5c a genuinely CLEAN full-coverage receipt still verifies as ok (no false positive)', () => {
  const dir = scratch()
  const clean = sealReceipt({ mission: 'm', gates: gatesWith([]) }, envelopeFixture())
  assert.equal(clean.core.outcome, 'ok')
  writeReceipt(dir, clean)
  assert.equal(verifyReceipt(dir).ok, true)
})

test('F5d a LAUNDERED receipt (outcome forced to ok, re-hashed) is still REFUSED', () => {
  // The other half of the inversion: fixing the honest case must not make the dishonest one pass.
  const dir = scratch()
  writeReceipt(dir, sealReceipt({ mission: 'm', gates: { fabricated: [] } }, envelopeFixture(), { requireAllGates: true }))
  const p = join(dir, 'receipt.json')
  const t = JSON.parse(readFileSync(p, 'utf8'))
  t.core.outcome = 'ok'
  t.core_sha256 = receiptHash({ core: t.core })
  writeFileSync(p, JSON.stringify(t))
  const v = verifyReceipt(dir)
  assert.equal(v.ok, false, 'a laundered outcome must be caught')
  assert.match(v.reason, /outcome_not_derived_from_gates/)
})

// ═══ HX-2 — THE RECEIPT BUDGET IS ONE RULE ACROSS BOTH DOORS ════════════════════════════════════
//
// `stack.mjs:readRunDir` refused an over-budget receipt (E_BUDGET_EXCEEDED) while this module's
// `verifyReceipt` read the same file with an unbounded readFileSync and returned ok:true. Proven with a
// 2 MB receipt before the fix: STACKING REFUSED IT AND THE VERIFIER BLESSED IT. HD-1 one layer up —
// parity is only real when both doors read the SAME constant, so the constant moved to schemas.mjs.

/** A receipt inflated OUTSIDE the hashed core: the hash claim stays valid, only the file grows. */
function oversizeReceipt(bytes) {
  const dir = scratch()
  writeReceipt(dir, sealReceipt({ mission: 'm', gates: { fabricated: [] } }, envelopeFixture(), {}))
  const p = join(dir, 'receipt.json')
  const t = JSON.parse(readFileSync(p, 'utf8'))
  t.padding_note = 'x'.repeat(bytes)
  writeFileSync(p, JSON.stringify(t))
  return dir
}

test('HX2a an over-budget receipt is REFUSED instead of read unbounded', () => {
  const v = verifyReceipt(oversizeReceipt(2 * 1024 * 1024))
  assert.equal(v.ok, false)
  assert.match(v.reason, /oversize: \d+ bytes exceeds the \d+-byte receipt budget/)
})

test('HX2b the refusal is marked UNVERIFIABLE — "too big to check" is not "the hash failed"', () => {
  // CMD3 fixed this exact conflation in their own harness this sprint (A3: UNRUNNABLE counted as red).
  // A consumer reading .ok still fails closed; an auditor can tell a refusal from a verdict.
  const v = verifyReceipt(oversizeReceipt(2 * 1024 * 1024))
  assert.equal(v.unverifiable, true)
  assert.equal(v.expected, null, 'no hash claim may be reported for a file that was never read')
  assert.equal(v.got, null)
})

test('HX2c BOTH DOORS now agree on the same artifact (the defect was the disagreement)', () => {
  const dir = oversizeReceipt(2 * 1024 * 1024)
  assert.equal(verifyReceipt(dir).ok, false)
  assert.equal(readRunDir(dir).error, 'E_BUDGET_EXCEEDED',
    'if these two ever diverge again, an artifact the loom refuses to stack is being called verified')
})

test('HX2d a NORMAL receipt still verifies — the bound must not over-refuse', () => {
  // The mirror every fix in this hunt carries: an over-strict guard is a different defect, same face.
  const dir = scratch()
  writeReceipt(dir, sealReceipt({ mission: 'm', gates: { fabricated: [] } }, envelopeFixture(), {}))
  const v = verifyReceipt(dir)
  assert.equal(v.ok, true, v.reason)
  assert.equal(v.unverifiable, undefined, 'a receipt within budget carries no refusal marker')
})

test('HX2e an ABSENT receipt still reports unreadable:ENOENT, not oversize', () => {
  // The bound added a statSync BEFORE the read, so ENOENT now originates there. Distinguishing absent
  // from unreadable is load-bearing elsewhere in the codebase (readWithinBudget says so explicitly);
  // a fix that silently reclassified missing files would be a regression nobody was looking for.
  const v = verifyReceipt(join(scratch(), 'nope'))
  assert.equal(v.ok, false)
  assert.match(v.reason, /unreadable:ENOENT/)
  assert.equal(v.unverifiable, undefined)
})

test('HX2f the two doors read ONE constant, not two copies that agree today', () => {
  // The parity assertion itself. A duplicated budget is not one rule — it is two rules that drift the
  // first time one is edited, which is precisely how this defect existed at all.
  assert.equal(PARSE_BUDGETS.RECEIPT_BYTES, RECEIPT_BYTES)
  assert.equal(typeof RECEIPT_BYTES, 'number')
  assert.ok(RECEIPT_BYTES > 0)
})

for (const [name, fn] of TESTS) {
  try {
    await fn()
    passed++
    console.log(`PASS  ${name}`)
  } catch (err) {
    failures.push([name, err])
    console.log(`FAIL  ${name}\n        ${err && err.message ? String(err.message).split('\n')[0] : err}`)
  }
}

console.log('─'.repeat(110))
try {
  rmSync(ROOT, { recursive: true, force: true })
} catch (err) {
  console.log(`WARN  scratch cleanup failed: ${err.message}`)
}

// MECHANISM, not vigilance (R22). Four F5 tests were REGISTERED after the runner loop had already
// executed: they inflated TESTS.length from 119 to 123 and NEVER RAN, so the reported count grew while
// nothing was proven — and I read the +4 as proof and committed a "verified" claim on it. THE COUNT WAS
// THE PROXY. This is the third time I have landed tests after a report block, so it needs a guard
// rather than more care: executed must EQUAL registered, or the suite fails naming the gap.
const executed = passed + failures.length
if (executed !== TESTS.length) {
  console.error(`\nFAIL — ${TESTS.length} tests REGISTERED but only ${executed} EXECUTED.`)
  console.error('  A test registered after the runner loop never runs while still inflating the count.')
  console.error(`  Unexecuted: ${TESTS.slice(executed).map(([n]) => n).join(', ') || '(unknown)'}`)
  process.exit(1)
}

if (failures.length > 0) {
  console.error(`\nFAIL — ${failures.length}/${TESTS.length} tests failed, ${passed} passed.`)
  for (const [name, err] of failures) console.error(`  ${name}: ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n    ') : err}`)
  process.exit(1)
}


// THE COUNT REPORTS WHAT EXECUTED, NOT WHAT REGISTERED (R22). It was `TESTS.length`, so four tests
// registered after the runner loop inflated it 119->123 while never running — and I read the +4 as
// proof they ran. My first guard compared executed to registered, but it runs BEFORE a late
// registration can happen, so it could not see one either: a guard placed in the same stream it
// guards has the same blind spot. Reporting the EXECUTED count removes the blind spot entirely,
// because a test that never ran cannot contribute to it.
console.log(`SSL2-COUNT ${passed + failures.length}`)
console.log(`\nPASS — ${passed}/${TESTS.length} tests passed (lib/receipt.mjs).`)
console.log('Scope: finalOutcome chokepoint (R2 two-class + exhaustive 2^6 sweep + structural OK_REQUIRES guard),')
console.log('       core/envelope hash split proven on disk (tamper FAIL / envelope-mutation PASS), fail-soft /runs ledger.')
process.exit(0)
