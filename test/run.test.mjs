/**
 * THE RUNNER SUITE — W2 / T7, and the behavioural closure of AC-1.a/b/c, AC-2, AC-4, AC-5, AC-6, AC-7.
 *
 * Everything before this file proved the CONTRACT carried evidence. Only an end-to-end run proves the
 * RUNTIME threads it — cmd3's contract2 said exactly that, and it is why AC-1.c stayed PROXY until now.
 *
 * Run: node test/run.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { runMission, offlineFetch, assertGateCoverage, RUNNER_GATES, LANE_BREAKER_THRESHOLD, RUN_STAGES, MAX_FETCH_BODY_BYTES, jsonlBudgetShortfalls, FACTS_REGISTER, VOID_REGISTER } from '../lib/run.mjs'
import { FIXTURE_JUDGES } from '../lib/relevance.mjs'
import { KNOWN_GATES, verifyReceipt } from '../lib/receipt.mjs'
import { OUTCOMES } from '../lib/schemas.mjs'
import { readRunDir, canStack, PARSE_BUDGETS } from '../lib/stack.mjs'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }
const atest = async (n, fn) => { try { await fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

const U1 = 'https://zellij.dev/docs/cli'
const U2 = 'https://k8s.io/docs/requests'
const U3 = 'https://dead.example/gone'
// HONEST FIXTURES (R23). These declared a fake content_sha256 and bodies that did not contain their
// excerpts. Both are now refused: the runner computes the hash from the BODY and verifies the excerpt is
// actually present before minting. A fixture that could not survive the checks it exercises was never a
// fixture — the same lesson as the receipt fixtures claiming ok with no gates, and my partial relevance
// facts. content_sha256 is OMITTED so the runner computes it, which is also what the mint contract tells
// CMD3 to do for maximum reproducibility.
const FIX = {
  [U1]: { body: 'zellij action dump-screen accepts --pane-id terminal_N for focus-free dispatch' },
  [U2]: { body: 'kubernetes requests are used for scheduling; requests are not limits at runtime' },
}
const PANEL = () => [FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap, FIXTURE_JUDGES.tokenOverlap]
/**
 * The NAMED AC-7 panel — three STRUCTURALLY DISTINCT seats, which is what makes 2-of-3 mean anything.
 *
 * `PANEL()` above is `[tokenOverlap, tokenOverlap, tokenOverlap]`: one judge three times. It stays, but
 * only for the tests that deliberately probe the ANONYMOUS door — it was the default for this whole
 * suite, so every `ok` this suite ever asserted was produced by a one-judge panel presented as three.
 * Calibrated so the substantive judge casts the deciding vote either way: a genuine claim gets
 * tokenOverlap+alwaysSupport = 2 ⇒ admitted; an irrelevant plant gets alwaysSupport alone = 1 ⇒ rejected.
 */
const NAMED = () => ({
  synthesizer: FIXTURE_JUDGES.tokenOverlap,
  adversary: FIXTURE_JUDGES.alwaysRefuse,
  independent_auditor: FIXTURE_JUDGES.alwaysSupport,
})
/** A plant sharing no 4+-character token with any fixture excerpt, so relevance must reject it. */
const CONTROL = { claim: 'marsupial migration follows seasonal rainfall', cite: 'irrelevant' }
/**
 * A NAMED panel that refuses everything — for the R2 ruling that adversarial pruning is the machinery
 * working, not a failure. Three DISTINCT functions rather than `alwaysRefuse` three times, because the
 * strict door refuses a duplicated seat and it is right to: one judge cannot constitute a 2-of-3.
 */
const NAMED_REFUSING = () => ({
  synthesizer: () => ({ supports: false, why: 'fixture synthesizer: finds no support' }),
  adversary: () => ({ supports: false, why: 'fixture adversary: refuses' }),
  independent_auditor: () => ({ supports: false, why: 'fixture auditor: refuses' }),
})
const SUPPORTIVE = () => [FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport]
const REFUSING = () => [FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse, FIXTURE_JUDGES.alwaysRefuse]
const scratch = () => mkdtempSync(join(tmpdir(), 'ssl2-run-'))
const PLAN = [
  { url: U1, cluster: 'docs', claim: 'zellij supports paneid addressed actions', excerpt: 'dump-screen accepts --pane-id' },
  { url: U2, cluster: 'docs', claim: 'kubernetes requests do not prove utilization', excerpt: 'requests are not limits' },
]
/**
 * The DEFAULT fixture is now the SANCTIONED path: named seats + a negative control. It used to be an
 * anonymous one-judge panel and no control, so the suite's baseline was a configuration that cannot
 * satisfy AC-7 — and 82 of 85 tests passed anyway because they asserted on other things. A default
 * fixture is a statement about what normal looks like; if it cannot earn `ok`, neither can a reader.
 *
 * Overriding `judges` or `negativeControl` opts back out, which is how the door-comparison tests below
 * probe the anonymous path. `judges` and `seats` are mutually exclusive at the runner, so an explicit
 * `judges` override REMOVES the default `seats` rather than colliding with it.
 */
const mission = (over = {}) => {
  const has = (k) => Object.prototype.hasOwnProperty.call(over, k)
  const m = {
    mission: 'map zellij pane addressing',
    clusters: [{ key: 'docs', queries: ['zellij pane id'] }],
    fetchImpl: offlineFetch(FIX),
    seats: NAMED(),
    negativeControl: CONTROL,
    plan: PLAN,
    outDir: scratch(),
    offline: true,
    now: () => '2026-01-01T00:00:00.000Z',
    runId: 'R',
    ...over,
  }
  if (has('judges')) delete m.seats
  return m
}

// ═══ A. the run completes and writes a well-formed directory ═══════════════════════════════════
let base
await atest('A01 a mission runs end to end and returns ok', async () => {
  base = await runMission(mission())
  assert.equal(base.ok, true)
})
test('A02 the run directory contains exactly the expected artifacts', () => {
  // Was "all four". R23(d) added a ledger-result.json sidecar, which is present whenever a ledgerUrl was
  // supplied and absent when it was not — so the set is conditional and the assertion says which.
  // Asserting a deep-equal SET (rather than "contains") is deliberate: an unexpected extra file in a run
  // directory is exactly what readRunDir/canStack would later have to interpret.
  // The sidecar is written for EVERY run, including one with no ledgerUrl (recorded as "skipped").
  // My first version of this assertion expected it to be conditional, and the test correctly failed:
  // a conditional sidecar makes its ABSENCE ambiguous — a reader cannot distinguish "never attempted"
  // from "attempted and the sidecar write failed". Always writing it, skipped included, is what makes
  // the ledger state unambiguous for every run. Same reasoning as absent-is-not-none for void.jsonl.
  const files = readdirSync(base.dir).sort()
  assert.deepEqual(files, ['facts.jsonl', 'judge-requests.json', 'ledger-result.json', 'receipt.json', 'void.jsonl'])
})

await atest('A02b the sidecar records the ledger result VERBATIM when a url was supplied', async () => {
  const r = await runMission(mission({ runId: 'A02b', ledgerUrl: 'http://127.0.0.1:1/runs' }))
  assert.deepEqual(readdirSync(r.dir).sort(),
    ['facts.jsonl', 'judge-requests.json', 'ledger-result.json', 'receipt.json', 'void.jsonl'])
  const rec = JSON.parse(readFileSync(join(r.dir, 'ledger-result.json'), 'utf8'))
  assert.equal(rec.ledger, r.ledger, 'the sidecar must record the ledger result VERBATIM')
  assert.match(rec.ledger, /unreachable/)
})

await atest('A02d with NO ledgerUrl the sidecar still exists and records "skipped"', async () => {
  // Absence would be ambiguous; an explicit "skipped" is not.
  const rec = JSON.parse(readFileSync(join(base.dir, 'ledger-result.json'), 'utf8'))
  assert.equal(rec.ledger, 'skipped')
  assert.equal(rec.url, null)
})

await atest('A02c the ledger sidecar cannot affect the outcome or the core hash', async () => {
  const withL = await runMission(mission({ runId: 'A02c1', ledgerUrl: 'http://127.0.0.1:1/runs' }))
  const without = await runMission(mission({ runId: 'A02c2' }))
  assert.equal(withL.outcome, without.outcome)
  assert.equal(withL.core_sha256, without.core_sha256, 'a volatile sidecar must not move the hashed core')
})
test('A03 no .tmp sibling survives a successful run (atomic rename, risk 5)', () => {
  const parent = base.dir.slice(0, base.dir.lastIndexOf('/'))
  assert.equal(readdirSync(parent).some((d) => d.startsWith('.tmp')), false)
})
test('A04 the outcome is a member of the closed enum', () => assert.ok(OUTCOMES.includes(base.outcome)))
test('A05 evidence_sha256 is full 64-hex', () => assert.match(base.evidence_sha256, /^[0-9a-f]{64}$/))
test('A06 core_sha256 is full 64-hex', () => assert.match(base.core_sha256, /^[0-9a-f]{64}$/))
test('A07 facts.jsonl holds one JSON object per line, all parseable', () => {
  const lines = readFileSync(join(base.dir, 'facts.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 2)
  for (const l of lines) assert.equal(typeof JSON.parse(l).fact_id, 'string')
})
test('A08 the sealed receipt VERIFIES from disk', () => {
  const v = verifyReceipt(base.dir)
  assert.equal(v.ok, true, v.reason)
})
test('A09 readRunDir can consume the directory the runner produced', () => {
  const r = readRunDir(base.dir)
  assert.equal(r.error, undefined, r.reason)
  assert.equal(r.facts.length, 2)
})
test('A10 canStack accepts the runner-produced receipt (the two halves compose)', () => {
  const g = canStack(readRunDir(base.dir).receipt)
  assert.equal(g.ok, true, g.reason)
})
test('A11 every declared RUN_STAGE is reported in the receipt', () => {
  for (const s of RUN_STAGES) assert.ok(base.receipt.core.stages[s] !== undefined, `stage ${s} unreported`)
})
test('A12 the receipt records offline mode honestly', () => assert.equal(base.receipt.core.config.offline, true))
test('A13 lev3 is labelled `pattern`, never `live` (DESIGN_V2 §0 binding)', () => {
  assert.equal(base.receipt.core.config.lev3, 'pattern')
})

// ═══ B. risk 1 — no outcome bypasses the chokepoint ════════════════════════════════════════════
test('B01 the runner never writes core.outcome itself — it comes from the chokepoint', () => {
  const src = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  assert.equal(/core\.outcome\s*=/.test(src), false, 'run.mjs must not assign core.outcome')
  assert.equal(/outcome:\s*['"]ok['"]/.test(src), false, 'run.mjs must not hardcode an ok outcome')
})
test('B02 every RUNNER_GATE is a KNOWN_GATES key (asserted at module load, too)', () => {
  for (const g of RUNNER_GATES) assert.ok(KNOWN_GATES.includes(g), g)
})
test('B03 assertGateCoverage REFUSES an unrecognised gate', () => {
  assert.throws(() => assertGateCoverage({ stage_failures: [], invented_gate: ['x'] }), /unrecognised gate/)
})
test('B04 assertGateCoverage passes a fully recognised gate set', () => {
  assert.doesNotThrow(() => assertGateCoverage({ stage_failures: [], fabricated: [] }))
})
test('B05 the receipt carries the full gate census, not a summary', () => {
  for (const g of RUNNER_GATES) assert.ok(base.receipt.core.gates[g] !== undefined, `${g} missing from core.gates`)
})
await atest('B06 a clean run yields ok; the outcome is DERIVED not asserted', async () => {
  const r = await runMission(mission({ runId: 'B06' }))
  assert.equal(r.outcome, 'ok')
  assert.equal(verifyReceipt(r.dir).ok, true)
})

// ═══ C. risk 4 — offline diverges ONLY at the network boundary; AC-5 ═══════════════════════════
await atest('C01 AC-5 two offline reruns with DIFFERENT clocks share evidence_sha256', async () => {
  const a = await runMission(mission({ runId: 'C1a', now: () => '2026-01-01T00:00:00.000Z' }))
  const b = await runMission(mission({ runId: 'C1b', now: () => '2099-12-31T23:59:59.999Z' }))
  assert.equal(a.evidence_sha256, b.evidence_sha256)
})
await atest('C02 AC-5 they also share core_sha256 (volatile envelope excluded)', async () => {
  const a = await runMission(mission({ runId: 'C2a', now: () => '2026-01-01T00:00:00.000Z' }))
  const b = await runMission(mission({ runId: 'C2b', now: () => '2088-05-05T05:05:05.000Z' }))
  assert.equal(a.core_sha256, b.core_sha256)
})
await atest('C03 AC-5 NEGATIVE CONTROL: changing an excerpt DOES move evidence_sha256', async () => {
  // Without this the equality above could be satisfied by a hash that ignores content entirely.
  const a = await runMission(mission({ runId: 'C3a' }))
  // The mutated excerpt must ALSO be present in the body, or R23(b) voids it and we would be comparing
  // a run against a void run rather than isolating the hash change.
  const mutated = [{ ...PLAN[0], excerpt: 'accepts --pane-id terminal_N' }, PLAN[1]]
  const b = await runMission(mission({
    runId: 'C3b', plan: mutated,
    fetchImpl: offlineFetch(FIX),
  }))
  assert.notEqual(a.evidence_sha256, b.evidence_sha256)
})
await atest('C04 AC-5 run_id does NOT influence either hash', async () => {
  const a = await runMission(mission({ runId: 'AAAA' }))
  const b = await runMission(mission({ runId: 'ZZZZ' }))
  assert.equal(a.evidence_sha256, b.evidence_sha256)
  assert.equal(a.core_sha256, b.core_sha256)
})
test('C05 offline mode replaces EXACTLY ONE injected function (risk 4)', () => {
  const src = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  // `offline` may be RECORDED in the receipt, but must never branch validation/gates/judges.
  // Narrowed: my first version matched any line MENTIONING offline, including the fetchImpl guard's
  // error STRING — a false positive in the test, not a branch in the code.
  const branches = src.split('\n')
    .filter((l) => /^\s*(if|\}\s*else\s+if)\s*\(/.test(l))
    .filter((l) => /\boffline\b/.test(l.replace(/'[^']*'/g, '').replace(/`[^`]*`/g, '')))
  assert.deepEqual(branches, [], `offline must not branch behaviour: ${branches.join(' | ')}`)
})
await atest('C06 offlineFetch returns 404 for an unrecorded url rather than inventing a body', async () => {
  const f = offlineFetch(FIX)
  assert.deepEqual(await f('https://not-in-fixtures.example'), { ok: false, status: 404 })
})
await atest('C07 offlineFetch returns the recorded content hash verbatim', async () => {
  const r = await offlineFetch(FIX)(U1)
  assert.equal(r.content_sha256, FIX[U1].content_sha256)
})

// ═══ D. risk 3 — the adversary REQUEST payload; AC-1.a/b/c behavioural ════════════════════════
await atest('D01 AC-1.c judge REQUESTS are captured, not just verdicts', async () => {
  const r = await runMission(mission({ runId: 'D01' }))
  assert.ok(r.judge_requests.length > 0, 'no judge requests recorded')
})
await atest('D02 AC-1.c EVERY captured request carries at least one EXCERPT', async () => {
  const r = await runMission(mission({ runId: 'D02' }))
  for (const q of r.judge_requests) {
    assert.ok(q.facts_supplied.some((f) => typeof f.excerpt === 'string' && f.excerpt.length > 0),
      `request to ${q.judge} carried no excerpt — this is the v1 starvation defect`)
  }
})
await atest('D03 AC-1.c the captured excerpt MATCHES the fetched span byte-for-byte', async () => {
  const r = await runMission(mission({ runId: 'D03' }))
  const all = r.judge_requests.flatMap((q) => q.facts_supplied.map((f) => f.excerpt))
  assert.ok(all.includes('dump-screen accepts --pane-id'))
})
await atest('D04 AC-1.c requests are PERSISTED to the run directory as evidence', async () => {
  const r = await runMission(mission({ runId: 'D04' }))
  const onDisk = JSON.parse(readFileSync(join(r.dir, 'judge-requests.json'), 'utf8'))
  assert.equal(onDisk.length, r.judge_requests.length)
  assert.ok(onDisk[0].facts_supplied[0].excerpt)
})
await atest('D05 AC-1.c a judge that THROWS still leaves a request record', async () => {
  // Capture happens BEFORE the call, precisely so a failing judge cannot erase what it was shown.
  const r = await runMission(mission({ runId: 'D05', judges: [FIXTURE_JUDGES.throws, FIXTURE_JUDGES.throws, FIXTURE_JUDGES.throws] }))
  assert.ok(r.judge_requests.length > 0, 'a throwing judge erased the evidence of its input')
})
await atest('D06 AC-1.c the request records the CLAIM alongside the facts', async () => {
  const r = await runMission(mission({ runId: 'D06' }))
  assert.equal(typeof r.judge_requests[0].claim, 'string')
  assert.ok(r.judge_requests[0].claim.length > 0)
})
await atest('D07 AC-1.c excerpt_count is a real count, not a boolean dressed as one', async () => {
  const r = await runMission(mission({ runId: 'D07' }))
  assert.ok(Number.isInteger(r.judge_requests[0].excerpt_count))
  assert.equal(r.judge_requests[0].excerpt_count, r.judge_requests[0].facts_supplied.filter((f) => f.excerpt).length)
})
await atest('D08 AC-1.a facts survive fetch->verify with their content hash intact', async () => {
  const r = await runMission(mission({ runId: 'D08' }))
  const facts = readFileSync(join(r.dir, 'facts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  for (const f of facts) assert.match(f.content_sha256, /^[0-9a-f]{64}$/)
})
await atest('D09 AC-1.b every admitted claim is traceable to a resolvable fact id', async () => {
  const r = await runMission(mission({ runId: 'D09' }))
  const ids = new Set(r.receipt.core.fact_ids)
  assert.ok(ids.size > 0)
  for (const q of r.judge_requests) for (const f of q.facts_supplied) assert.ok(ids.has(f.fact_id), `${f.fact_id} not in the ledger`)
})

// ═══ E. AC-2 / AC-7 — fabricated vs irrelevant, and the negative control ══════════════════════
await atest('E01 AC-7 the negative control is recorded in the receipt', async () => {
  const r = await runMission(mission({ runId: 'E01', negativeControl: { claim: 'paneid writes are proven safe', cite: 'irrelevant' } }))
  assert.ok(r.receipt.core.negative_control, 'no negative_control in the receipt')
})
await atest('E02 AC-7 an IRRELEVANT-but-real citation is refused by a RELEVANCE gate', async () => {
  const r = await runMission(mission({ runId: 'E02', negativeControl: { claim: 'totally unrelated assertion about turtles', cite: 'irrelevant' } }))
  const nc = r.receipt.core.negative_control
  assert.equal(nc.rejected, true)
  assert.ok(['adversary', 'consensus', 'auditor'].includes(nc.rejected_by), `attributed to ${nc.rejected_by}`)
})
await atest('E03 AC-7 GOODHART GUARD: a FABRICATED citation is attributed to the resolver, not relevance', async () => {
  const r = await runMission(mission({ runId: 'E03', negativeControl: { claim: 'x', cite: 'fabricated' } }))
  assert.equal(r.receipt.core.negative_control.rejected_by, 'resolver',
    'a fabricated id must be caught by EXISTENCE — crediting relevance would leave the relevance gate untested')
})
await atest('E04 AC-2 a fabricated citation makes the outcome NOT ok', async () => {
  const r = await runMission(mission({
    runId: 'E04',
    plan: [...PLAN, { url: U3, cluster: 'docs', claim: 'unreachable claim', excerpt: 'gone' }],
  }))
  assert.notEqual(r.outcome, 'ok')
})
await atest('E05 AC-2 an unreachable source lands in the void register, never silently dropped', async () => {
  const r = await runMission(mission({
    runId: 'E05',
    plan: [...PLAN, { url: U3, cluster: 'docs', claim: 'unreachable claim', excerpt: 'gone' }],
  }))
  const voids = readFileSync(join(r.dir, 'void.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.ok(voids.some((v) => v.reason === 'unreachable' && v.source_url === U3))
})
await atest('E06 R2 adjudicated-only (claims pruned on the merits) still permits ok', async () => {
  // Normal adversarial pruning must NOT read as failure — the ruling that keeps the adversary usable.
  // NAMED seats: with the anonymous door this test measured R2 through a configuration that could not
  // satisfy AC-7 anyway, so `ok` was being asserted for a run that had two independent reasons not to
  // earn it. Isolating R2 requires the OTHER conditions to be satisfied.
  const r = await runMission(mission({ runId: 'E06', seats: NAMED_REFUSING() }))
  assert.ok((r.receipt.core.gates.adjudicated || 0) > 0, 'nothing was adjudicated')
  assert.equal(r.receipt.core.gates.fabricated || 0, 0)
  assert.equal(r.outcome, 'ok', `adjudication alone must not fail the run (got ${r.outcome})`)
})
await atest('E07 an adjudicated claim produces a structured void entry', async () => {
  const r = await runMission(mission({ runId: 'E07', judges: REFUSING() }))
  const voids = readFileSync(join(r.dir, 'void.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.ok(voids.some((v) => v.reason === 'contradicted' && typeof v.claim === 'string'))
})

// ═══ F. risk 2 — void_count produced AND consistent with its own register ══════════════════════
await atest('F01 void_count matches the register the run actually wrote', async () => {
  const r = await runMission(mission({
    runId: 'F01',
    plan: [...PLAN, { url: U3, cluster: 'docs', claim: 'c', excerpt: 'e' }],
  }))
  const lines = readFileSync(join(r.dir, 'void.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
  assert.equal(r.receipt.core.void_count, lines.length)
})
await atest('F02 void_count is 0 AND void.jsonl empty on a fully clean run', async () => {
  const r = await runMission(mission({ runId: 'F02' }))
  assert.equal(r.receipt.core.void_count, 0)
  assert.equal(readFileSync(join(r.dir, 'void.jsonl'), 'utf8').trim(), '')
})
await atest('F03 void_count is in the HASHED core, so it cannot be edited without detection', async () => {
  const r = await runMission(mission({ runId: 'F03' }))
  assert.ok(Object.prototype.hasOwnProperty.call(r.receipt.core, 'void_count'))
})

// ═══ G. lane breakers and bounded backoff ══════════════════════════════════════════════════════
await atest('G01 repeated lane failures OPEN the breaker and it is NAMED', async () => {
  const dead = Array.from({ length: LANE_BREAKER_THRESHOLD + 2 }, (_, i) => ({
    url: `https://dead.example/${i}`, cluster: 'lane-x', claim: `c${i}`, excerpt: `e${i}`,
  }))
  const r = await runMission(mission({ runId: 'G01', plan: dead }))
  assert.ok((r.receipt.core.gates.lane_breakers || 0) > 0, 'breaker never opened')
  assert.equal(r.receipt.core.gate_detail.lane_breakers[0].lane, 'lane-x', 'the receipt must NAME the broken lane, not just count it')
})
await atest('G02 an open breaker does NOT silently reduce coverage — outcome is not ok', async () => {
  const dead = Array.from({ length: LANE_BREAKER_THRESHOLD + 2 }, (_, i) => ({
    url: `https://dead.example/${i}`, cluster: 'lane-y', claim: `c${i}`, excerpt: `e${i}`,
  }))
  const r = await runMission(mission({ runId: 'G02', plan: dead }))
  assert.notEqual(r.outcome, 'ok')
})
await atest('G03 a healthy lane is unaffected by another lane s breaker', async () => {
  const plan = [
    ...Array.from({ length: LANE_BREAKER_THRESHOLD + 1 }, (_, i) => ({ url: `https://dead.example/${i}`, cluster: 'bad', claim: `c${i}`, excerpt: `e${i}` })),
    PLAN[0],
  ]
  const r = await runMission(mission({ runId: 'G03', plan }))
  assert.equal(r.receipt.core.fact_ids.length, 1, 'the healthy lane s fact should still be present')
})
test('G04 backoff is deterministic (no jitter) so offline replay stays stable', () => {
  const src = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  assert.equal(/Math\.random/.test(src), false, 'randomness would break offline reproducibility')
})

// ═══ H. risk 5 — atomicity and the fail-soft ledger ═══════════════════════════════════════════
await atest('H01 the ledger POST is skipped when no url is supplied', async () => {
  const r = await runMission(mission({ runId: 'H01' }))
  assert.equal(r.ledger, 'skipped')
})
await atest('H02 a DEAD ledger endpoint does not fail the run (fail-soft)', async () => {
  const r = await runMission(mission({ runId: 'H02', ledgerUrl: 'http://127.0.0.1:1/runs' }))
  assert.equal(r.ok, true)
  assert.match(String(r.ledger), /unreachable/)
})
await atest('H03 a dead ledger does not change the outcome (the ledger records, never grades)', async () => {
  const withL = await runMission(mission({ runId: 'H03a', ledgerUrl: 'http://127.0.0.1:1/runs' }))
  const without = await runMission(mission({ runId: 'H03b' }))
  assert.equal(withL.outcome, without.outcome)
  assert.equal(withL.core_sha256, without.core_sha256, 'the ledger must not touch the hashed core')
})
await atest('H04 a LIVE ledger accepting the POST also does not change the outcome', async () => {
  const seen = []
  const srv = createServer((req, res) => { seen.push(req.url); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"grade":"upgrade-to-ok"}') })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const r = await runMission(mission({ runId: 'H04', ledgerUrl: `http://127.0.0.1:${port}/runs` }))
    const plain = await runMission(mission({ runId: 'H04b' }))
    assert.equal(r.outcome, plain.outcome)
    assert.equal(r.core_sha256, plain.core_sha256)
    assert.ok(seen.some((u) => u === '/runs'), `expected a POST to /runs, saw ${JSON.stringify(seen)}`)
  } finally { srv.close() }
})
await atest('H05 receipt.json is written LAST so a torn write cannot look complete', async () => {
  const r = await runMission(mission({ runId: 'H05' }))
  // Structural: assert the ordering in source, since a torn write cannot be produced deterministically.
  const src = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  assert.ok(src.indexOf("'facts.jsonl'") < src.indexOf('writeReceipt(tmpDir'), 'facts must be flushed before the receipt')
  // indexOf('renameSync') originally matched the IMPORT line at the top of the file — a test bug, not
  // an ordering bug. Anchored to the call site instead.
  assert.ok(src.indexOf('renameSync(tmpDir') > src.indexOf('writeReceipt(tmpDir'), 'the rename must come after the receipt')
  assert.ok(existsSync(join(r.dir, 'receipt.json')))
})
await atest('H06 the run directory is created by RENAME, never written in place', async () => {
  const src = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  assert.ok(/renameSync\(tmpDir, finalDir\)/.test(src))
})

// ═══ I. AC-6 — the stacked pair, both sides through the real runner ════════════════════════════
let up, down
await atest('I01 AC-6 a downstream run consumes an upstream run directory', async () => {
  up = await runMission(mission({ runId: 'I-UP' }))
  down = await runMission(mission({ runId: 'I-DOWN', fromRun: up.dir }))
  assert.equal(down.ok, true)
})
test('I02 AC-6 the downstream cites the upstream EVIDENCE ROOT in its hashed core', () => {
  assert.equal(down.receipt.core.stacked_from_evidence, up.evidence_sha256)
})
test('I03 AC-6 the upstream run_id travels in the VOLATILE envelope, not the core', () => {
  assert.equal(down.receipt.envelope.stacked_from_run_id, 'I-UP')
  assert.equal(down.receipt.core.stacked_from_run_id, undefined,
    'a run_id in the hashed core would make the downstream hash depend on the upstream NAME')
})
test('I04 AC-6 the downstream inherited the upstream facts', () => {
  assert.ok(down.receipt.core.fact_ids.length >= up.receipt.core.fact_ids.length)
})
test('I05 AC-6 the downstream receipt verifies from disk', () => {
  assert.equal(verifyReceipt(down.dir).ok, true, verifyReceipt(down.dir).reason)
})
await atest('I06 AC-6 stacking a NON-EXISTENT upstream is refused, not ignored', async () => {
  const r = await runMission(mission({ runId: 'I06', fromRun: join(scratch(), 'nope') }))
  assert.ok((r.receipt.core.gates.refusals || 0) > 0, 'a missing upstream must be recorded as a refusal')
  assert.notEqual(r.outcome, 'ok')
})
await atest('I07 AC-6 NO LAUNDERING: stacking cannot produce a cleaner outcome than the upstream', async () => {
  const dirty = await runMission(mission({
    runId: 'I07-UP',
    plan: [...PLAN, { url: U3, cluster: 'docs', claim: 'c', excerpt: 'e' }],
  }))
  assert.notEqual(dirty.outcome, 'ok')
  const child = await runMission(mission({ runId: 'I07-DOWN', fromRun: dirty.dir }))
  assert.notEqual(child.outcome, 'ok', 'a degraded upstream must not be laundered into a clean downstream')
})
await atest('I08 AC-6 a TAMPERED upstream receipt is refused', async () => {
  const u = await runMission(mission({ runId: 'I08-UP' }))
  const p = join(u.dir, 'receipt.json')
  const rec = JSON.parse(readFileSync(p, 'utf8'))
  rec.core.mission = 'tampered-after-seal'
  writeFileSync(p, JSON.stringify(rec))
  const child = await runMission(mission({ runId: 'I08-DOWN', fromRun: u.dir }))
  assert.ok((child.receipt.core.gates.refusals || 0) > 0, 'a post-seal tamper must be caught')
})

// ═══ J. malformed input fails closed ══════════════════════════════════════════════════════════
await atest('J01 a missing mission throws rather than running anonymously', async () => {
  await assert.rejects(async () => runMission(mission({ mission: '' })), /mission is required/)
})
await atest('J02 a missing fetchImpl throws (offline mode must inject one explicitly)', async () => {
  await assert.rejects(async () => runMission(mission({ fetchImpl: undefined })), /fetchImpl is required/)
})
await atest('J03 a missing outDir throws rather than writing somewhere surprising', async () => {
  await assert.rejects(async () => runMission(mission({ outDir: '' })), /outDir is required/)
})
await atest('J04 zero clusters is recorded as a stage failure, not silently ok', async () => {
  const r = await runMission(mission({ runId: 'J04', clusters: [] }))
  assert.ok((r.receipt.core.gate_detail.stage_failures || []).some((f) => f.stage === 'decompose'))
  assert.notEqual(r.outcome, 'ok')
})
await atest('J05 an empty plan yields no facts and a NOT-ok outcome', async () => {
  const r = await runMission(mission({ runId: 'J05', plan: [] }))
  assert.equal(r.receipt.core.fact_ids.length, 0)
  assert.notEqual(r.outcome, 'ok')
})
await atest('J06 zero judges means the relevance gate did not run — NOT ok', async () => {
  const r = await runMission(mission({ runId: 'J06', judges: [] }))
  assert.notEqual(r.outcome, 'ok')
  assert.ok((r.receipt.core.gate_detail.stage_failures || []).some((f) => f.stage === 'adversary'))
})
await atest('J07 a fetchImpl that throws does not corrupt the run directory', async () => {
  await assert.rejects(async () => runMission(mission({ runId: 'J07', fetchImpl: () => { throw new Error('network exploded') } })))
})
await atest('J08 a 2-judge panel under the DEFAULT threshold is refused (unanimity != consensus)', async () => {
  await assert.rejects(
    async () => runMission(mission({ runId: 'J08', judges: [FIXTURE_JUDGES.alwaysSupport, FIXTURE_JUDGES.alwaysSupport] })),
    /UNANIMITY/,
  )
})

// ═══ K. determinism of the whole pipeline ═════════════════════════════════════════════════════
await atest('K01 the same inputs produce the same core_sha256 across three runs', async () => {
  const hs = []
  for (const id of ['K1', 'K2', 'K3']) hs.push((await runMission(mission({ runId: id }))).core_sha256)
  assert.equal(new Set(hs).size, 1, `expected one hash, got ${JSON.stringify(hs)}`)
})
await atest('K02 plan ORDER does not change evidence_sha256 (root is order-independent)', async () => {
  const a = await runMission(mission({ runId: 'K02a', plan: PLAN }))
  const b = await runMission(mission({ runId: 'K02b', plan: [...PLAN].reverse() }))
  assert.equal(a.evidence_sha256, b.evidence_sha256)
})
await atest('K03 a DIFFERENT mission string changes the core hash', async () => {
  const a = await runMission(mission({ runId: 'K03a' }))
  const b = await runMission(mission({ runId: 'K03b', mission: 'a completely different mission' }))
  assert.notEqual(a.core_sha256, b.core_sha256)
})
await atest('K04 SUPPORTIVE vs REFUSING panels produce different gate censuses', async () => {
  const s = await runMission(mission({ runId: 'K04a', judges: SUPPORTIVE() }))
  const f = await runMission(mission({ runId: 'K04b', judges: REFUSING() }))
  assert.notEqual(s.receipt.core.gates.adjudicated || 0, f.receipt.core.gates.adjudicated || 0)
})


await atest('A02e F26-3: the RECEIPT points at the ledger record (R5/F26-3 tension resolved)', async () => {
  // F26-3 asks for the fail-soft ledger result to be persisted IN THE RECEIPT; R5 forbids awaiting the
  // POST before the run directory becomes visible. receipt.json is written BEFORE the rename and the POST
  // happens AFTER, so both cannot hold literally. The receipt POINTS at the record: a reader is led
  // straight to the value without inverting the ordering.
  const r = await runMission(mission({ runId: 'A02e', ledgerUrl: 'http://127.0.0.1:1/runs' }))
  const rec = JSON.parse(readFileSync(join(r.dir, 'receipt.json'), 'utf8'))
  assert.equal(rec.envelope.ledger_result_file, 'ledger-result.json')
  const sidecar = JSON.parse(readFileSync(join(r.dir, rec.envelope.ledger_result_file), 'utf8'))
  assert.equal(sidecar.ledger, r.ledger, 'the pointer must resolve to the VERBATIM result')
  assert.equal(rec.core.ledger, undefined, 'the hashed core must never carry a ledger value')
  assert.equal(rec.core.ledger_result_file, undefined, 'not even the pointer belongs in the hashed core')
})

await atest('A02f the pointer is present even when the ledger was SKIPPED', async () => {
  const r = await runMission(mission({ runId: 'A02f' }))
  const rec = JSON.parse(readFileSync(join(r.dir, 'receipt.json'), 'utf8'))
  assert.equal(rec.envelope.ledger_result_file, 'ledger-result.json')
  assert.equal(JSON.parse(readFileSync(join(r.dir, 'ledger-result.json'), 'utf8')).ledger, 'skipped')
})

await atest('A02g CRITICAL-1 regression: an injected runId cannot escape outDir', async () => {
  // The traversal was source-confirmed and reproduced in a sandbox: runId "../VICTIM" made rmSync delete
  // OUTSIDE outDir. Every shape must be refused, and the containment check is the backstop for any shape
  // the validator does not anticipate.
  for (const bad of ['../escape', '..', '/etc', 'a/b', '.', '.tmp-x', '']) {
    await assert.rejects(async () => runMission(mission({ runId: bad })),
      (e) => /safe path segment|non-empty string|OUTSIDE outDir/.test(e.message),
      `runId ${JSON.stringify(bad)} must be refused`)
  }
})

await atest('A02h CRITICAL-1: a run directory is EVIDENCE — a colliding id refuses, never overwrites', async () => {
  const out = scratch()
  const first = await runMission(mission({ runId: 'collide', outDir: out }))
  assert.ok(existsSync(join(first.dir, 'receipt.json')))
  await assert.rejects(async () => runMission(mission({ runId: 'collide', outDir: out })), /already exists/)
  assert.ok(existsSync(join(first.dir, 'receipt.json')), 'the FIRST run must still be intact')
})

await atest('A02i CRITICAL-2 regression: a FAILED negative control cannot yield ok', async () => {
  const r = await runMission(mission({
    runId: 'A02i', judges: SUPPORTIVE(),
    negativeControl: { claim: 'marsupial migration follows seasonal rainfall', cite: 'irrelevant' },
  }))
  assert.equal(r.receipt.core.negative_control.rejected, false, 'the control must actually fail here')
  assert.notEqual(r.outcome, 'ok', 'a control proving the relevance gate is absent cannot report ok')
  assert.ok((r.receipt.core.gates.refusals || 0) > 0, 'the failure must populate a gate, not just a field')
})

await atest('A02j CRITICAL-2: a PASSING control does not penalise the run', async () => {
  const r = await runMission(mission({
    runId: 'A02j', negativeControl: { claim: 'marsupial migration follows seasonal rainfall', cite: 'irrelevant' },
  }))
  assert.equal(r.receipt.core.negative_control.rejected, true)
  assert.equal(r.outcome, 'ok', 'a working gate must not be punished for working')
})

await atest('A02k CRITICAL-3 regression: the stack decision is recorded even when the upstream is REFUSED', async () => {
  const dirty = await runMission(mission({
    runId: 'A02k-up',
    plan: [...PLAN, { url: U3, cluster: 'docs', claim: 'dead', excerpt: 'gone' }],
  }))
  assert.notEqual(dirty.outcome, 'ok')
  const child = await runMission(mission({ runId: 'A02k-down', fromRun: dirty.dir }))
  const d = child.receipt.core.stack_decision
  assert.ok(d, 'a refused upstream must still leave a stack_decision')
  assert.ok(d.refused || d.cap, 'it must say WHAT was refused or at what cap')
  assert.notEqual(child.outcome, 'ok')
})

// ═══ Z. zen.28 + R26(c) — THE STRICT ADMISSION DOOR AND THE RECORDED CONTROL ═══════════════════
// `admitClaimsProduction` existed, was tested, and NOTHING CALLED IT. The runner drove the permissive
// door, so an anonymous panel sealed `ok` while the receipt implied AC-7's 2-of-3 NAMED policy. And the
// control was optional, so a run that never tested its own relevance gate also sealed `ok`.

await atest('Z28a an ANONYMOUS panel cannot seal ok', async () => {
  const r = await runMission(mission({ runId: 'Z28a', judges: PANEL() }))
  assert.notEqual(r.outcome, 'ok', 'an undemonstrated AC-7 policy must not produce the outcome that claims it')
  assert.equal(OUTCOMES.includes(r.outcome), true, 'and the outcome must stay inside the closed enum')
})

await atest('Z28b the anonymous door is recorded in the HASHED core, not the envelope', async () => {
  // In the envelope an auditor could rewrite "anonymous" to "named_2_of_3" without breaking the seal,
  // which is the same as not recording it at all.
  const r = await runMission(mission({ runId: 'Z28b', judges: PANEL() }))
  assert.equal(r.receipt.core.admission.door, 'anonymous')
  assert.equal(r.receipt.core.admission.ac7_demonstrated, false)
  assert.equal(r.receipt.core.admission.seats, null, 'an anonymous panel has no seat names to report')
  assert.equal(r.receipt.envelope?.admission, undefined, 'the policy must not live in the tamperable region')
})

await atest('Z28c the shortfall is a GATE, so it routes through the outcome chokepoint', async () => {
  // Not an inline branch: it must be censused and appear in the receipt's own gate detail like any other.
  const r = await runMission(mission({ runId: 'Z28c', judges: PANEL() }))
  const detail = r.receipt.core.gate_detail?.stage_failures ?? []
  assert.ok(detail.some((d) => /ANONYMOUS door/.test(d.detail ?? '')), 'the shortfall must be an auditable gate entry')
  assert.ok((r.receipt.core.gates.stage_failures || 0) > 0, 'and it must be counted in the census')
})

await atest('Z28d NAMED seats seal ok and record the satisfied policy', async () => {
  const r = await runMission(mission({ runId: 'Z28d' }))
  assert.equal(r.outcome, 'ok', `the sanctioned path must be able to earn ok (got ${r.outcome})`)
  assert.equal(r.receipt.core.admission.door, 'named_2_of_3')
  assert.equal(r.receipt.core.admission.ac7_demonstrated, true)
  assert.deepEqual(r.receipt.core.admission.seats, ['synthesizer', 'adversary', 'independent_auditor'])
})

await atest('Z28e passing BOTH seats and judges is refused', async () => {
  // Two panels means the receipt cannot say which one admitted a claim.
  await assert.rejects(
    () => runMission({ ...mission({ runId: 'Z28e' }), seats: NAMED(), judges: PANEL() }),
    /EITHER `seats`.*OR `judges`/s,
  )
})

await atest('Z28f seats with the WRONG names are refused by the strict door', async () => {
  await assert.rejects(
    () => runMission(mission({ runId: 'Z28f', seats: { a: () => ({ supports: true }), b: () => ({ supports: true }), c: () => ({ supports: true }) } })),
    /seats must be EXACTLY/,
  )
})

await atest('Z28g a MISSING seat is refused (a panel of two is not 2-of-3)', async () => {
  const s = NAMED(); delete s.independent_auditor
  await assert.rejects(() => runMission(mission({ runId: 'Z28g', seats: s })), /seats must be EXACTLY/)
})

await atest('Z28h DUPLICATE seat functions are refused THROUGH the capture wrapper', async () => {
  // THE SUBTLE ONE. The runner wraps each seat to capture judge requests, and a wrapper is a fresh
  // function object — so one judge in three seats becomes three distinct functions and the independence
  // check passes on a panel of one. Verified directly: raw gives 1 distinct, wrapped gives 3. The door
  // resolves through JUDGE_IDENTITY so decoration cannot blind it.
  const one = FIXTURE_JUDGES.tokenOverlap
  await assert.rejects(
    () => runMission(mission({ runId: 'Z28h', seats: { synthesizer: one, adversary: one, independent_auditor: one } })),
    /the SAME function/,
  )
})

await atest('Z28i judge REQUESTS are still captured on the strict path (AC-1.c survives)', async () => {
  const r = await runMission(mission({ runId: 'Z28i' }))
  assert.ok(r.judge_requests.length > 0, 'the strict door must not cost the evidence capture')
  assert.ok(r.judge_requests.every((q) => q.facts_supplied.length > 0), 'every request must carry facts')
})

await atest('Z28j on the strict path requests are labelled with the SEAT NAMES', async () => {
  // `judge-0` cannot be audited against a policy expressed in seat names.
  const r = await runMission(mission({ runId: 'Z28j' }))
  const labels = new Set(r.judge_requests.map((q) => q.judge))
  for (const seat of ['synthesizer', 'adversary', 'independent_auditor']) {
    assert.ok(labels.has(seat), `no request was attributed to '${seat}' — got ${[...labels].join(', ')}`)
  }
})

await atest('Z28k rewriting admission.door in a sealed receipt BREAKS the seal', async () => {
  const r = await runMission(mission({ runId: 'Z28k', judges: PANEL() }))
  const p = join(r.dir, 'receipt.json')
  const rec = JSON.parse(readFileSync(p, 'utf8'))
  assert.equal(rec.core.admission.door, 'anonymous')
  rec.core.admission.door = 'named_2_of_3'
  rec.core.admission.ac7_demonstrated = true
  writeFileSync(p, JSON.stringify(rec))
  assert.equal(verifyReceipt(r.dir).ok, false, 'promoting the door must not be possible without detection')
})

await atest('R26c-1 an ABSENT control is recorded as an explicit fact, not a missing key', async () => {
  // `...(negative_control ? {negative_control} : {})` made "no control" indistinguishable from "the
  // record was stripped" — a reader had to interpret an absence.
  const r = await runMission(mission({ runId: 'R26c1', negativeControl: null }))
  assert.notEqual(r.receipt.core.negative_control, undefined, 'the field must ALWAYS be present')
  assert.equal(r.receipt.core.negative_control.run, false)
  assert.match(r.receipt.core.negative_control.reason, /no control was requested/)
})

await atest('R26c-2 a run that never tested its relevance gate cannot seal ok', async () => {
  const r = await runMission(mission({ runId: 'R26c2', negativeControl: null }))
  assert.notEqual(r.outcome, 'ok', 'AC-7 asks the run to DEMONSTRATE the gate; never trying is not demonstrating')
  const detail = r.receipt.core.gate_detail?.stage_failures ?? []
  assert.ok(detail.some((d) => d.stage === 'negative_control'), 'the missing control must be an auditable gate')
})

await atest('R26c-3 the skip reason distinguishes not-requested from no-judges', async () => {
  // Collapsing them would hide a CALLER'S CHOICE inside a property of the run.
  const r = await runMission(mission({ runId: 'R26c3', judges: [], negativeControl: CONTROL }))
  assert.equal(r.receipt.core.negative_control.run, false)
  assert.match(r.receipt.core.negative_control.reason, /no judges/)
})

await atest('R26c-4 a FAILED control still forces not-ok (R24 regression)', async () => {
  // The plant shares tokens with a real fact, so a supportive panel ADMITS it — proving the gate absent.
  const r = await runMission(mission({
    runId: 'R26c4',
    seats: { synthesizer: () => ({ supports: true, why: 'a' }), adversary: () => ({ supports: true, why: 'b' }), independent_auditor: () => ({ supports: true, why: 'c' }) },
    negativeControl: { claim: 'anything at all', cite: 'irrelevant' },
  }))
  assert.notEqual(r.outcome, 'ok', 'a control that proved the gate missing must fail the run')
  assert.ok((r.receipt.core.gates.refusals || 0) > 0, 'and it must land in refusals, the blocking gate')
})

await atest('R26c-5 a PASSING control is recorded with its result, not just its existence', async () => {
  const r = await runMission(mission({ runId: 'R26c5' }))
  const nc = r.receipt.core.negative_control
  assert.notEqual(nc.run, false, 'a control that ran must not be recorded as skipped')
  assert.equal(nc.rejected, true, 'the plant must have been rejected')
  assert.equal(r.outcome, 'ok', 'a working gate must not be punished for working')
})

await atest('R26c-6 with NO admitted claims an absent control does not gate', async () => {
  // There is no evidenced output whose relevance would need demonstrating, so the gate would be noise.
  const r = await runMission(mission({ runId: 'R26c6', seats: NAMED_REFUSING(), negativeControl: null }))
  const detail = r.receipt.core.gate_detail?.stage_failures ?? []
  assert.equal(detail.some((d) => d.stage === 'negative_control'), false,
    'gating a run with nothing to protect trains readers to ignore the gate')
})

// ═══ BUG cmd2-001 — the fetched body had no byte budget ════════════════════════════════════════
//
// Found in the S1010921 bug hunt and CONFIRMED by execution before any fix: a 24 MiB body ran to
// 407 MiB of heap in 932 ms, minted a fact, and sealed `outcome: ok`. Every OTHER input path in this
// codebase declares a budget (stack.mjs PARSE_BUDGETS.LINE_BYTES / MAX_FACTS, receipt.mjs
// MAX_LEDGER_BODY_BYTES) — the fetch path was the only unbounded one, and the only one whose input
// comes from an arbitrary remote server rather than local disk.
//
// These tests pin the BEHAVIOUR (refuse, honestly, without accusing the source of fabrication), not
// the constant's value. A future tuning of MAX_FETCH_BODY_BYTES must not silently delete the budget.
const oversizeMission = (over = {}) => {
  const url = 'https://huge.example/page'
  const excerpt = 'dump-screen accepts --pane-id'
  const body = `${'filler text '.repeat(Math.ceil((MAX_FETCH_BODY_BYTES + 4096) / 12))} ${excerpt}`
  return mission({
    runId: 'BUG001',
    fetchImpl: offlineFetch({ [url]: { body } }),
    plan: [{ url, cluster: 'docs', claim: 'zellij supports paneid addressed actions', excerpt }],
    ...over,
  })
}

await atest('cmd2-001a a body over MAX_FETCH_BODY_BYTES mints NO fact', async () => {
  const r = await runMission(oversizeMission())
  const facts = readFileSync(join(r.dir, 'facts.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
  assert.equal(facts.length, 0, 'an over-budget body must never reach the evidence ledger')
})

await atest('cmd2-001b it cannot seal ok — the refusal reaches the outcome chokepoint', async () => {
  const r = await runMission(oversizeMission({ runId: 'BUG001b' }))
  assert.notEqual(r.outcome, 'ok', 'a refused fetch must block ok, not be swallowed')
})

await atest('cmd2-001c the refusal is recorded as a stage_failure naming the budget', async () => {
  const r = await runMission(oversizeMission({ runId: 'BUG001c' }))
  const detail = r.receipt.core.gate_detail?.stage_failures ?? []
  const hit = detail.find((d) => d.stage === 'fetch' && /budget/.test(d.detail ?? ''))
  assert.ok(hit, 'the reason must be legible in the receipt, not inferable only from a missing fact')
  assert.match(hit.detail, /refused before hashing or normalisation/)
})

await atest('cmd2-001d the source is NOT accused of fabrication', async () => {
  // The excerpt genuinely IS in the body. Truncating instead of refusing would drop the tail and then
  // report an honest source as fabricated — a size limit must not become a false accusation.
  const r = await runMission(oversizeMission({ runId: 'BUG001d' }))
  assert.equal(r.receipt.core.gates.fabricated, 0, 'over-budget is not fabrication')
})

await atest('cmd2-001e a body just UNDER the budget is still admitted (not over-tightened)', async () => {
  const url = 'https://ok.example/page'
  const excerpt = 'dump-screen accepts --pane-id'
  const filler = 'filler text '.repeat(Math.floor((MAX_FETCH_BODY_BYTES - 8192) / 12))
  const r = await runMission(mission({
    runId: 'BUG001e',
    fetchImpl: offlineFetch({ [url]: { body: `${filler} ${excerpt}` } }),
    plan: [{ url, cluster: 'docs', claim: 'zellij supports paneid addressed actions', excerpt }],
  }))
  const facts = readFileSync(join(r.dir, 'facts.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
  assert.equal(facts.length, 1, 'a legitimate large page must still be usable — the fix is a ceiling, not a ban')
})

test('cmd2-001f the budget is a frozen constant, not environment-tunable (R8.5)', () => {
  // R8.5: a threshold readable from the environment is a channel for LOWERING a standard.
  assert.equal(typeof MAX_FETCH_BODY_BYTES, 'number')
  assert.ok(Number.isInteger(MAX_FETCH_BODY_BYTES) && MAX_FETCH_BODY_BYTES > 0)
  const src = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  const decl = src.split('\n').find((l) => l.includes('export const MAX_FETCH_BODY_BYTES'))
  assert.ok(decl, 'the constant must remain exported so this assertion cannot be voided by hiding it')
  assert.equal(/process\.env|env_var|getenv/.test(decl), false, 'the budget must not read the environment')
})

// ═══ HX-1 — A RUN MUST NOT SEAL AN ARTIFACT ITS OWN STACKING PATH REFUSES ═══════════════════════
//
// `run.mjs` wrote facts.jsonl with no ceiling while `stack.mjs:readRunDir` refuses it over MAX_FACTS
// records or FACTS_BYTES. So a large run sealed `ok` over evidence the loom could not read back.
// HX-2 was this seam on the receipt; this is the same seam on the facts, on the WRITE side.
//
// The rule is tested at its exact boundary; the WIRING is asserted structurally below. Building the
// door and not hanging it is the defect zen.28 records at run.mjs:359 — so the wiring gets its own
// assertion rather than being assumed from the predicate's existence.

// These six were written against `factsBudgetShortfalls`, a numeric façade that production never
// called — DEAD CODE kept alive solely by this suite, which also meant six tests inflating the declared
// count while exercising a shim. Retargeted onto the function the runner actually calls. Records are
// built for real rather than passing synthetic counts; that is the honest cost of testing the live path.

/** `n` minimal records — enough to cross a COUNT budget without allocating a large string. */
const rows = (n) => Array.from({ length: n }, (_, i) => ({ i }))
/** Records totalling just over `bytes`, each well under LINE_BYTES so only the TOTAL budget trips. */
const rowsOfBytes = (bytes) => {
  const chunk = 32 * 1024
  return Array.from({ length: Math.ceil(bytes / chunk) + 1 }, () => ({ p: 'x'.repeat(chunk) }))
}

test('HX1a a stackable register yields NO shortfall', () => {
  assert.deepEqual(jsonlBudgetShortfalls(FACTS_REGISTER, rows(10)), [])
})

test('HX1b the record budget is a CEILING, not a limit that trips at it', () => {
  // Exactly at budget must pass: stack.mjs refuses on `>`, so tripping on `>=` here would make the
  // writer refuse a file the reader would have accepted — an over-strict guard, the mirror defect.
  assert.deepEqual(jsonlBudgetShortfalls(FACTS_REGISTER, rows(PARSE_BUDGETS.MAX_FACTS)), [])
})

test('HX1c one record over the budget is censused, naming the count', () => {
  const s = jsonlBudgetShortfalls(FACTS_REGISTER, rows(PARSE_BUDGETS.MAX_FACTS + 1))
  assert.equal(s.length, 1)
  assert.equal(s[0].stage, 'seal')
  assert.match(s[0].detail, new RegExp(`${PARSE_BUDGETS.MAX_FACTS + 1} records`))
  assert.match(s[0].detail, /unstackable by its own loom/)
})

test('HX1d the TOTAL byte budget is censused, naming the size', () => {
  // Driven on the VOID register (8 MiB) rather than facts (32 MiB): same code path, different key, and
  // the key binding is asserted by HX5b. Stated because it is a real coverage boundary, not an implied one.
  const s = jsonlBudgetShortfalls(VOID_REGISTER, rowsOfBytes(PARSE_BUDGETS.VOID_BYTES))
  assert.equal(s.length, 1, JSON.stringify(s.map((x) => x.detail.slice(0, 60))))
  assert.match(s[0].detail, new RegExp(`over the ${PARSE_BUDGETS.VOID_BYTES}-byte`))
})

test('HX1e two breaches are reported SEPARATELY, not collapsed into one', () => {
  // Two different budgets are two different facts about the run; an auditor reading one entry would
  // not learn the other was also breached.
  const over = rows(PARSE_BUDGETS.MAX_VOIDS + 1)
  over[0] = { p: 'x'.repeat(PARSE_BUDGETS.LINE_BYTES + 10) }
  const s = jsonlBudgetShortfalls(VOID_REGISTER, over)
  assert.equal(s.length, 2, s.map((x) => x.detail.slice(0, 50)).join(' | '))
})

test('HX1f a shortfall lands on `stage_failures`, so `ok` becomes unreachable via the chokepoint', () => {
  // The remedy shape matters: not a throw (principle 1 — no outcome bypasses sealReceipt) and not a
  // truncation (truncating evidence to fit a budget turns a size limit into a false accusation).
  // `stage_failures` is in OK_REQUIRES, so a non-empty census cannot produce `ok`.
  const s = jsonlBudgetShortfalls(FACTS_REGISTER, rows(PARSE_BUDGETS.MAX_FACTS + 1))
  assert.ok(RUNNER_GATES.includes('stage_failures'), 'the gate used must be one the runner declares')
  assert.equal(s[0].stage, 'seal')
})

test('HX1g EVERY .jsonl register this runner writes is censused — no third register slips in', () => {
  // This test began as "the seal path calls factsBudgetShortfalls" and FAILED when HX-5 generalised the
  // wiring. It was right to fail: it pinned a call shape, not the invariant. Retargeted to the real one
  // — the set of registers WRITTEN must equal the set CENSUSED. That is what actually went wrong in
  // HX-5 (void.jsonl was written on the line below facts.jsonl and censused nowhere), and it is what
  // would go wrong again the day a third register is added.
  const SRC = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  const CODE = SRC.split('\n').filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//')).join('\n')
  const written = [...CODE.matchAll(/writeFileSync\(join\(tmpDir, '([^']+\.jsonl)'\)/g)].map((m) => m[1]).sort()
  const censused = [...CODE.matchAll(/file: '([^']+\.jsonl)'/g)].map((m) => m[1]).sort()
  assert.ok(written.length >= 2, `expected the jsonl registers to be found, got ${written}`)
  assert.deepEqual(written, censused, 'a register written but not censused can seal an unstackable run')
  const seal = CODE.indexOf('sealReceipt(')
  const lastCensus = CODE.lastIndexOf('jsonlBudgetShortfalls(')
  assert.ok(lastCensus > 0 && lastCensus < seal, 'every census must run BEFORE the receipt is sealed')
})

// ═══ HX-5 — THE PARITY SWEEP: void.jsonl HAD THE SAME GAP, ONE LINE AWAY ════════════════════════
//
// HX-1 censused `facts.jsonl` and shipped. The write of `void.jsonl` is on the ADJACENT line in
// run.mjs, governed by THREE read-side budgets (VOID_BYTES, MAX_VOIDS, LINE_BYTES) and none on write.
// Found by running the parity sweep the register recommended: enumerate every door for every declared
// budget. Fixing one register and not the one beside it is how this defect family propagates.

test('HX5a the void register is censused, not just the facts register', () => {
  const over = Array.from({ length: PARSE_BUDGETS.MAX_VOIDS + 1 }, () => ({ r: 'x' }))
  const s = jsonlBudgetShortfalls(VOID_REGISTER, over)
  assert.ok(s.length >= 1)
  assert.match(s[0].detail, /void\.jsonl/)
  assert.match(s[0].detail, new RegExp(`${PARSE_BUDGETS.MAX_VOIDS}-record`))
})

test('HX5b each register is held to ITS OWN budget, not the other one\'s', () => {
  // MAX_VOIDS and MAX_FACTS happen to be equal today. If a future edit moves one, a shared-constant
  // bug would be invisible unless the binding is asserted — so assert the KEY, not the value.
  assert.equal(FACTS_REGISTER.countKey, 'MAX_FACTS')
  assert.equal(FACTS_REGISTER.bytesKey, 'FACTS_BYTES')
  assert.equal(VOID_REGISTER.countKey, 'MAX_VOIDS')
  assert.equal(VOID_REGISTER.bytesKey, 'VOID_BYTES')
})

test('HX5c the PER-LINE budget is enforced — both earlier fixes missed it', () => {
  // stack.mjs:530 and :1275 both refuse a single over-long record, so a register can sit inside its
  // TOTAL budget and still be unreadable. One oversized row, nothing else.
  const rows = [{ ok: 1 }, { big: 'x'.repeat(PARSE_BUDGETS.LINE_BYTES + 100) }, { ok: 2 }]
  const s = jsonlBudgetShortfalls(FACTS_REGISTER, rows)
  assert.equal(s.length, 1, 'total and count are fine; only the line budget is breached')
  assert.match(s[0].detail, /line 2 would be \d+ bytes/)
  assert.match(s[0].detail, /per-record budget/)
})

test('HX5d a huge register reports the line breach ONCE, not once per record', () => {
  const rows = Array.from({ length: 200 }, () => ({ big: 'x'.repeat(PARSE_BUDGETS.LINE_BYTES + 10) }))
  const lineEntries = jsonlBudgetShortfalls(VOID_REGISTER, rows).filter((e) => /per-record budget/.test(e.detail))
  assert.equal(lineEntries.length, 1, 'a gate census must stay readable')
})

test('HX5e a healthy register of both kinds yields nothing', () => {
  assert.deepEqual(jsonlBudgetShortfalls(FACTS_REGISTER, [{ a: 1 }, { b: 2 }]), [])
  assert.deepEqual(jsonlBudgetShortfalls(VOID_REGISTER, []), [])
})

test('HX5f no DEAD export survives in the budget surface', () => {
  // This slot held a test asserting that a numeric façade agreed with the general form. The façade had
  // no production caller at all — dead code whose only reason to exist was that six tests referenced it,
  // and whose presence forced a dead `worstLine < 0` branch into the live function. Both are gone.
  // Asserting the property instead of the instance: every budget symbol this module exports must be
  // reachable from the runner, not merely from this suite.
  const SRC = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  const CODE = SRC.split('\n').filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//')).join('\n')
  assert.equal(/factsBudgetShortfalls/.test(CODE), false, 'the dead façade must not come back')
  for (const sym of ['jsonlBudgetShortfalls', 'FACTS_REGISTER', 'VOID_REGISTER']) {
    const uses = CODE.split(sym).length - 1
    assert.ok(uses >= 2, `${sym} is exported but never used by the runner — that is dead code`)
  }
})

test('HX5g BOTH registers are wired into the seal path, before sealReceipt', () => {
  // The HX-1 lesson applied to its own fix: a censused register that nothing calls is not censused.
  const SRC = readFileSync(new URL('../lib/run.mjs', import.meta.url), 'utf8')
  const CODE = SRC.split('\n').filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//')).join('\n')
  const facts = CODE.indexOf('jsonlBudgetShortfalls(FACTS_REGISTER')
  const voids = CODE.indexOf('jsonlBudgetShortfalls(VOID_REGISTER')
  const seal = CODE.indexOf('sealReceipt(')
  assert.ok(facts > 0 && voids > 0, 'both registers must be censused')
  assert.ok(facts < seal && voids < seal, 'both censuses must run BEFORE the receipt is sealed')
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`run.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('run.test.mjs OK — AC-1.a/b/c, AC-2, AC-4, AC-5, AC-6, AC-7 exercised END TO END')
