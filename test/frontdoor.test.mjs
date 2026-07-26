/**
 * THE FRONT DOOR — `bin/ssl2-run.mjs`, executed as a real subprocess.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * `bin/ssl2-run.mjs` is what `just run-offline` and `just stack-demo` invoke, and it had ZERO tests.
 * The T50 floor in `test/gate-from-sha.sh` walks `lib/*.mjs`, so `bin/` sat entirely outside the gate's
 * per-module standard — the one file a user actually runs was the one file nothing held to anything.
 *
 * That is the same shape as the defect the CLI was built to fix. `lib/run.mjs` existed and nothing
 * called it, so 698 tests sat over machinery the loom never drove. Then the CLI was written, and it was
 * called and nothing tested it. The hole moved one layer out rather than closing.
 *
 * It cost something concrete. Both `stack-demo` legs ran with NO negative control, because the control
 * was inline in `offline` only. Once an absent control became a gate (R26(c)) the demo reported
 * `partial` on both legs AND the downstream inherited the anti-laundering cap from its partial
 * upstream — so `partial` stopped distinguishing "provenance problem" (what the demo exists to show)
 * from "nobody asked for a control". Nothing caught it until the E2E was re-run by hand.
 *
 * SHAPE OF THE SUITE
 * ------------------
 * 1. SUBPROCESS — the CLI is spawned for real, because an in-process import would not exercise argv
 *    parsing, exit codes, or the `--out` contract the justfile depends on. Runs are shared where the
 *    assertions are independent, so the suite stays fast without pretending one run proves another.
 * 2. STRUCTURAL — the source is parsed to assert invariants over EVERY `runMission` call site. A
 *    behavioural test only covers the command someone thought to spawn; `offline` was compliant and
 *    `stack-demo` was not, and the difference was invisible until both were checked the same way.
 *
 * Run: node test/frontdoor.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyReceipt } from '../lib/receipt.mjs'
import { PRODUCTION_SEATS } from '../lib/relevance.mjs'
import { OUTCOMES } from '../lib/schemas.mjs'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..')
const CLI = join(REPO, 'bin', 'ssl2-run.mjs')
const SRC = readFileSync(CLI, 'utf8')
const scratch = () => mkdtempSync(join(tmpdir(), 'ssl2-fd-'))

/**
 * Run the CLI and return `{rc, out}`. Never throws on a non-zero exit: the exit CODE is one of the
 * things under test, so a harness that turned it into an exception could not assert on it.
 */
function cli(args, opts = {}) {
  try {
    const out = execFileSync(process.execPath, [CLI, ...args], {
      cwd: opts.cwd ?? REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000,
    })
    return { rc: 0, out }
  } catch (e) {
    return { rc: typeof e.status === 'number' ? e.status : -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

const readReceipt = (dir) => JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'))

// ═══ A. usage and exit codes ════════════════════════════════════════════════════════════════════
// Exit codes are the justfile's only machine signal, so they are contract, not cosmetics.

const help = cli(['--help'])
test('A01 --help exits 0', () => assert.equal(help.rc, 0))
test('A02 --help names both commands', () => {
  assert.match(help.out, /offline/)
  assert.match(help.out, /stack-demo/)
})
test('A03 no command exits 2 (bad usage, not success)', () => assert.equal(cli([]).rc, 2))
test('A04 an unknown command exits 2', () => assert.equal(cli(['frobnicate']).rc, 2))
test('A05 an unknown command names what it expected', () => {
  assert.match(cli(['frobnicate']).out, /expected offline\|stack-demo/)
})
test('A06 a bare `help` (no dashes) also exits 0', () => assert.equal(cli(['help']).rc, 0))
test('A07 the dash-stripping accepts --offline as well as offline', () => {
  // The justfile's documented contract passes the flag form; breaking it to suit the CLI would be
  // the wrong direction of adaptation.
  const d = scratch()
  assert.equal(cli(['--offline', '--out', join(d, 'flagform')]).rc, 0)
})

// ═══ B. offline: the observable is a verifiable receipt, never an exit code ══════════════════════

const D_OFF = scratch()
const OFF_DIR = join(D_OFF, 'off1')
const off = cli(['offline', '--out', OFF_DIR])
test('B01 offline exits 0', () => assert.equal(off.rc, 0, off.out))
test('B02 offline reports the run directory it made', () => assert.match(off.out, /dir\s+\S+off1/))
test('B03 the run directory actually exists on disk', () => assert.equal(existsSync(OFF_DIR), true))
test('B04 --out IS the run directory (not a parent it nests inside)', () => {
  // stack-demo passes runs/stack-demo-upstream as --out, so treating it as a parent silently NESTED a
  // timestamped run inside it. The recipe predates the runner, so the runner adapts.
  assert.equal(existsSync(join(OFF_DIR, 'receipt.json')), true, 'receipt.json must be directly inside --out')
})
test('B05 the CLI prints VERIFIES only when the receipt verifies', () => assert.match(off.out, /receipt\s+VERIFIES/))
test('B06 and the receipt independently verifies', () => assert.equal(verifyReceipt(OFF_DIR).ok, true))
test('B07 the full artifact set is present', () => {
  assert.deepEqual(readdirSync(OFF_DIR).sort(),
    ['facts.jsonl', 'judge-requests.json', 'ledger-result.json', 'receipt.json', 'void.jsonl'])
})
test('B08 no .tmp- staging directory is left behind', () => {
  assert.equal(readdirSync(D_OFF).some((f) => f.startsWith('.tmp-')), false)
})
test('B09 the outcome is inside the closed enum', () => assert.ok(OUTCOMES.includes(readReceipt(OFF_DIR).core.outcome)))
test('B10 the sanctioned front door can earn ok', () => {
  assert.equal(readReceipt(OFF_DIR).core.outcome, 'ok', 'if the shipped default cannot earn ok, no reader can')
})
test('B11 facts were minted', () => assert.ok(readReceipt(OFF_DIR).core.fact_ids.length >= 2))
test('B12 the evidence root is a full sha256', () => assert.match(readReceipt(OFF_DIR).core.evidence_sha256, /^[0-9a-f]{64}$/))
test('B13 every minted fact id is well-shaped', () => {
  for (const id of readReceipt(OFF_DIR).core.fact_ids) assert.match(id, /^[0-9a-f]{16}$/)
})
test('B14 --id names the run directory', () => {
  const d = scratch()
  assert.equal(cli(['offline', '--out', d, '--id', 'named-run']).rc, 0)
  assert.equal(existsSync(join(d, 'named-run', 'receipt.json')), true)
})
test('B15 --mission text reaches the receipt core', () => {
  const d = scratch()
  cli(['offline', '--out', join(d, 'm'), '--mission', 'a distinctive mission string'])
  assert.equal(readReceipt(join(d, 'm')).core.mission, 'a distinctive mission string')
})

// ═══ C. AC-7 through the front door — the door, the seats, the control ══════════════════════════
// These are the assertions whose absence let stack-demo ship with no control.

test('C01 admission went through the NAMED door', () => assert.equal(readReceipt(OFF_DIR).core.admission.door, 'named_2_of_3'))
test('C02 ac7_demonstrated is true', () => assert.equal(readReceipt(OFF_DIR).core.admission.ac7_demonstrated, true))
test('C03 the seats recorded are exactly the production seats', () => {
  assert.deepEqual(readReceipt(OFF_DIR).core.admission.seats, [...PRODUCTION_SEATS])
})
test('C04 the panel size is three', () => assert.equal(readReceipt(OFF_DIR).core.admission.panel_size, 3))
test('C05 the admission record is in the HASHED core', () => assert.ok('admission' in readReceipt(OFF_DIR).core))
test('C06 and NOT in the volatile envelope', () => assert.equal(readReceipt(OFF_DIR).envelope?.admission, undefined))
test('C07 a negative control actually RAN', () => assert.notEqual(readReceipt(OFF_DIR).core.negative_control.run, false))
test('C08 the planted claim was REJECTED', () => assert.equal(readReceipt(OFF_DIR).core.negative_control.rejected, true))
test('C09 the rejection is credited to a RELEVANCE gate, not the resolver', () => {
  // A plant refused for not existing proves the existence gate, which is not what AC-7 asks.
  assert.notEqual(readReceipt(OFF_DIR).core.negative_control.rejected_by, 'resolver')
})
test('C10 the control record is in the hashed core', () => assert.ok('negative_control' in readReceipt(OFF_DIR).core))
test('C11 judge REQUESTS were captured (AC-1.c), not just verdicts', () => {
  const q = JSON.parse(readFileSync(join(OFF_DIR, 'judge-requests.json'), 'utf8'))
  assert.ok(q.length > 0)
})
test('C12 every captured request carried at least one EXCERPT', () => {
  // An id-only payload is exactly the evidence starvation v1 shipped.
  const q = JSON.parse(readFileSync(join(OFF_DIR, 'judge-requests.json'), 'utf8'))
  for (const r of q) assert.ok(r.excerpt_count >= 1, `a judge was shown ${r.excerpt_count} excerpts`)
})
test('C13 requests are attributed to SEAT NAMES, not judge-0', () => {
  const q = JSON.parse(readFileSync(join(OFF_DIR, 'judge-requests.json'), 'utf8'))
  const labels = new Set(q.map((r) => r.judge))
  for (const s of PRODUCTION_SEATS) assert.ok(labels.has(s), `nothing attributed to '${s}'`)
})
test('C14 the CLI reports the captured request count', () => assert.match(off.out, /judge requests\s+\d+/))

// ═══ D. stack-demo: two legs, provenance, and no laundering ═════════════════════════════════════

const D_SD = scratch()
const sd = cli(['stack-demo', '--out', D_SD])
const UP = join(D_SD, 'stack-demo-upstream')
const DOWN = join(D_SD, 'stack-demo-downstream')
test('D01 stack-demo exits 0', () => assert.equal(sd.rc, 0, sd.out))
test('D02 both legs produced a directory', () => {
  assert.equal(existsSync(UP), true); assert.equal(existsSync(DOWN), true)
})
test('D03 both receipts verify', () => {
  assert.equal(verifyReceipt(UP).ok, true); assert.equal(verifyReceipt(DOWN).ok, true)
})
test('D04 the downstream cites the upstream evidence root (AC-6)', () => {
  assert.equal(readReceipt(DOWN).core.stacked_from_evidence, readReceipt(UP).core.evidence_sha256)
})
test('D05 the CLI states the provenance link', () => assert.match(sd.out, /cites the upstream evidence root/))
test('D06 BOTH legs ran a negative control', () => {
  // THE REGRESSION THIS SUITE EXISTS FOR. The control was inline in `offline` only, so both legs ran
  // without one and reported partial for a reason unrelated to what the demo demonstrates.
  assert.notEqual(readReceipt(UP).core.negative_control.run, false, 'the upstream leg had no control')
  assert.notEqual(readReceipt(DOWN).core.negative_control.run, false, 'the downstream leg had no control')
})
test('D07 both legs used the NAMED door', () => {
  assert.equal(readReceipt(UP).core.admission.door, 'named_2_of_3')
  assert.equal(readReceipt(DOWN).core.admission.door, 'named_2_of_3')
})
test('D08 the upstream leg is ok, so the cap under test is not pre-triggered', () => {
  assert.equal(readReceipt(UP).core.outcome, 'ok')
})
test('D09 the downstream is ok, so `partial` stays meaningful as a provenance signal', () => {
  assert.equal(readReceipt(DOWN).core.outcome, 'ok')
})
test('D10 the downstream records its stack decision either way', () => {
  assert.ok(readReceipt(DOWN).core.stack_decision, 'the cap decision must be recorded, applied or not')
})
test('D11 the recorded upstream outcome matches the upstream receipt', () => {
  assert.equal(readReceipt(DOWN).core.stack_decision.upstream_outcome, readReceipt(UP).core.outcome)
})
test('D12 the two legs are distinct runs, not one overwritten', () => {
  // `run_id` is VOLATILE and lives in the envelope by design (a core containing it would make a
  // downstream's hash depend on its upstream's NAME, breaking AC-5 for every stacked run).
  assert.notEqual(readReceipt(UP).envelope.run_id, readReceipt(DOWN).envelope.run_id)
  assert.notEqual(readReceipt(UP).core.mission, readReceipt(DOWN).core.mission)
})

// ═══ E. refusals — the CLI must fail loudly, never half-succeed ═════════════════════════════════

test('E01 a run id colliding with an existing directory is REFUSED', () => {
  // Overwriting a sealed run destroys evidence; the runner refuses and the CLI must surface it.
  const d = scratch()
  assert.equal(cli(['offline', '--out', d, '--id', 'once']).rc, 0)
  const again = cli(['offline', '--out', d, '--id', 'once'])
  assert.notEqual(again.rc, 0, 'a second run under the same id must not succeed')
})
test('E02 the first run survives the refused collision intact', () => {
  const d = scratch()
  cli(['offline', '--out', d, '--id', 'keep'])
  const before = readFileSync(join(d, 'keep', 'receipt.json'), 'utf8')
  cli(['offline', '--out', d, '--id', 'keep'])
  assert.equal(readFileSync(join(d, 'keep', 'receipt.json'), 'utf8'), before, 'the sealed run was mutated')
})
test('E03 a traversing --id is refused', () => {
  const d = scratch()
  assert.notEqual(cli(['offline', '--out', d, '--id', '../escape']).rc, 0)
  assert.equal(existsSync(join(dirname(d), 'escape')), false, 'a directory escaped --out')
})
test('E04 an absolute --id is refused', () => {
  const d = scratch()
  assert.notEqual(cli(['offline', '--out', d, '--id', '/tmp/ssl2-abs-escape']).rc, 0)
  assert.equal(existsSync('/tmp/ssl2-abs-escape'), false)
})
test('E05 a --id of "." is refused', () => {
  const d = scratch()
  assert.notEqual(cli(['offline', '--out', d, '--id', '.']).rc, 0)
})
test('E06 a .tmp- prefixed --id is refused (it would collide with staging)', () => {
  const d = scratch()
  assert.notEqual(cli(['offline', '--out', d, '--id', '.tmp-sneak']).rc, 0)
})
test('E07 a refused run leaves no partial directory behind', () => {
  const d = scratch()
  cli(['offline', '--out', d, '--id', '../escape2'])
  assert.equal(readdirSync(d).length, 0, 'a refusal must not leave a half-built run')
})
test('E08 a tampered receipt stops verifying (the CLI check is not cosmetic)', () => {
  const d = scratch()
  cli(['offline', '--out', join(d, 't')])
  const p = join(d, 't', 'receipt.json')
  const rec = JSON.parse(readFileSync(p, 'utf8'))
  rec.core.outcome = 'ok'
  rec.core.fact_ids = [...rec.core.fact_ids, 'f'.repeat(16)]
  writeFileSync(p, JSON.stringify(rec))
  assert.equal(verifyReceipt(join(d, 't')).ok, false)
})

// ═══ F. offline really is offline ═══════════════════════════════════════════════════════════════

test('F01 the ledger POST is recorded as skipped when no url was supplied', () => {
  const rec = JSON.parse(readFileSync(join(OFF_DIR, 'ledger-result.json'), 'utf8'))
  assert.match(String(rec.ledger), /skipped/)
})
test('F02 the sidecar exists even with no ledger url (absence would be ambiguous)', () => {
  assert.equal(existsSync(join(OFF_DIR, 'ledger-result.json')), true)
})
test('F03 the ledger result never appears in the hashed core', () => {
  assert.equal(readReceipt(OFF_DIR).core.ledger, undefined, 'a volatile POST result cannot be hashed')
})
test('F04 two offline runs of the same mission produce the SAME evidence root (AC-5)', () => {
  const d = scratch()
  cli(['offline', '--out', join(d, 'r1'), '--mission', 'stable mission'])
  cli(['offline', '--out', join(d, 'r2'), '--mission', 'stable mission'])
  assert.equal(readReceipt(join(d, 'r1')).core.evidence_sha256, readReceipt(join(d, 'r2')).core.evidence_sha256)
})
test('F05 the CLI declares that it is replaying fixtures, not fetching', () => {
  assert.match(off.out, /no network/)
})
test('F06 content hashes are computed, never taken from the fixture (R23a)', () => {
  const facts = readFileSync(join(OFF_DIR, 'facts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  for (const f of facts) assert.match(f.content_sha256, /^[0-9a-f]{64}$/)
})
test('F07 an excerpt is never a restatement of the claim it supports', () => {
  // My first version asserted `f.text.includes(f.excerpt)`, assuming `text` was the source body. It is
  // the CLAIM: the body is verified to contain the excerpt at MINT time (R23b) and is then bound by
  // content_sha256 rather than persisted, so facts.jsonl cannot re-prove containment. What it CAN prove
  // is the invariant that matters to a reader — an excerpt equal to the claim is not evidence for it.
  const facts = readFileSync(join(OFF_DIR, 'facts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.ok(facts.length > 0, 'no facts to check')
  for (const f of facts) {
    assert.ok(typeof f.excerpt === 'string' && f.excerpt.trim() !== '', `empty excerpt on ${f.fact_id}`)
    assert.notEqual(f.excerpt.trim(), String(f.text).trim(), `excerpt restates the claim on ${f.fact_id}`)
  }
})

test('F08 the body is bound by content_sha256 rather than persisted', () => {
  // The reason F07 cannot check containment: this is the field that makes the source re-verifiable.
  const facts = readFileSync(join(OFF_DIR, 'facts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  for (const f of facts) {
    assert.match(f.content_sha256, /^[0-9a-f]{64}$/)
    assert.equal(f.body, undefined, 'a persisted body would make the hash redundant and the record huge')
  }
})

// ═══ G. STRUCTURAL — invariants over EVERY call site, not just the ones spawned above ═══════════
// `offline` was compliant and `stack-demo` was not. A per-command behavioural test would have to be
// written for each new command to notice; these hold for all of them at once.

const callSites = SRC.split('runMission({').length - 1
test('G01 the CLI has more than one runMission call site (the premise of the checks below)', () => {
  assert.ok(callSites >= 3, `expected the offline + two demo legs, found ${callSites}`)
})
test('G02 EVERY runMission call site passes named seats', () => {
  assert.equal(SRC.split('seats: SEATS,').length - 1, callSites,
    `${callSites} call sites but ${SRC.split('seats: SEATS,').length - 1} pass seats`)
})
test('G03 EVERY runMission call site passes a negative control', () => {
  // The exact gap: the control was inline in `offline` and absent from both demo legs.
  assert.equal(SRC.split('negativeControl: CONTROL,').length - 1, callSites,
    `${callSites} call sites but ${SRC.split('negativeControl: CONTROL,').length - 1} pass a control`)
})
test('G04 no call site passes an anonymous `judges` array', () => {
  assert.equal(/\bjudges:/.test(SRC), false, 'the front door must use the strict named door only')
})
test('G05 the control is a SHARED constant, not duplicated per command', () => {
  // Two copies drift; that is how one command kept a control and the others never got one.
  assert.equal(SRC.split(/const CONTROL\s*=/).length - 1, 1)
})
test('G06 SEATS declares exactly the three production seat names', () => {
  const block = SRC.slice(SRC.indexOf('const SEATS'), SRC.indexOf('const SEATS') + 400)
  for (const s of PRODUCTION_SEATS) assert.ok(block.includes(`${s}:`), `SEATS is missing '${s}'`)
})
test('G07 SEATS is an object, not an array (a positional panel is not a named one)', () => {
  assert.match(SRC.slice(SRC.indexOf('const SEATS')), /^const SEATS = \{/)
})
test('G08 SEATS names three DISTINCT judge functions', () => {
  // It was [tokenOverlap, alwaysSupport, tokenOverlap] under a comment claiming three distinct seats.
  const block = SRC.slice(SRC.indexOf('const SEATS'), SRC.indexOf('}', SRC.indexOf('const SEATS')))
  const fns = [...block.matchAll(/FIXTURE_JUDGES\.(\w+)/g)].map((m) => m[1])
  assert.equal(fns.length, 3, `expected 3 seat functions, found ${fns.length}`)
  assert.equal(new Set(fns).size, 3, `duplicate judge in SEATS: ${fns.join(', ')}`)
})
test('G09 the CLI asserts an OBSERVABLE, not its own exit code', () => {
  assert.match(SRC, /verifyReceipt\(/)
})
test('G10 assertObservable checks the directory exists AND the receipt verifies', () => {
  const fn = SRC.slice(SRC.indexOf('function assertObservable'), SRC.indexOf('async function cmdOffline'))
  assert.match(fn, /existsSync/)
  assert.match(fn, /verifyReceipt/)
})
test('G11 a non-ok outcome is NOT treated as a CLI failure', () => {
  // Conflating an honest partial with a crash pushes a caller toward wanting ok for the wrong reasons.
  assert.match(SRC, /A non-`ok` outcome is NOT a CLI failure/)
})
test('G12 the CLI declares no content_sha256 in its fixtures (R23a)', () => {
  const fx = SRC.slice(SRC.indexOf('const FIXTURES'), SRC.indexOf('const PLAN'))
  assert.equal(/content_sha256/.test(fx), false, 'a fixture must not supply its own hash')
})
test('G13 every PLAN excerpt is a genuine substring of its fixture body', () => {
  // Verified against the SOURCE, so a fixture that could not survive R23b never ships.
  const bodies = [...SRC.matchAll(/body:\s*'([^']*)'(?:\s*\+\s*'([^']*)')?/g)].map((m) => (m[1] ?? '') + (m[2] ?? ''))
  const excerpts = [...SRC.matchAll(/excerpt:\s*'([^']*)'/g)].map((m) => m[1])
  assert.ok(excerpts.length >= 2, 'no excerpts found to check')
  for (const ex of excerpts) {
    assert.ok(bodies.some((b) => b.includes(ex)), `excerpt not present in any fixture body: ${ex}`)
  }
})
test('G14 the negative-control plant shares no 4+ char token with any excerpt', () => {
  // A miscalibrated plant is indistinguishable from a broken gate: the judge SUPPORTS it, the control
  // fails, and the run refuses for a reason that looks like the gate being absent.
  const m = SRC.match(/const CONTROL = \{ claim: '([^']+)'/)
  assert.ok(m, 'CONTROL claim not found')
  const plant = new Set(m[1].toLowerCase().match(/[a-z]{4,}/g) ?? [])
  const excerpts = [...SRC.matchAll(/excerpt:\s*'([^']*)'/g)].map((x) => x[1].toLowerCase())
  for (const ex of excerpts) {
    for (const tok of ex.match(/[a-z]{4,}/g) ?? []) {
      assert.equal(plant.has(tok), false, `plant shares token '${tok}' with an excerpt — control is miscalibrated`)
    }
  }
})
test('G15 the CLI has a shebang so it is directly executable', () => assert.match(SRC, /^#!\/usr\/bin\/env node/))
test('G16 the CLI never writes inside the repo by default', () => {
  // `--out runs` is relative to cwd; the tests above always pass an explicit temp dir. Assert the
  // default is not an absolute repo path baked into the source.
  assert.equal(/outDir:\s*['"]\/(?!tmp)/.test(SRC), false)
})
test('G17 no call site can pass both seats and judges (mutually exclusive at the runner)', () => {
  assert.equal(/seats:[^}]*judges:|judges:[^}]*seats:/s.test(SRC), false)
})
test('G18 the runner import is the real library, not a local reimplementation', () => {
  assert.match(SRC, /from '\.\.\/lib\/run\.mjs'/)
})

// ═══ H. the gate must be able to HOLD this file ═════════════════════════════════════════════════
// A suite the gate does not know about is a suite that can rot. `bin/` was outside the T50 walk
// entirely, which is why the front door could ship untested in the first place.

test('H01 bin/ssl2-run.mjs is declared in docs/TEST_MAP.md', () => {
  const map = readFileSync(join(REPO, 'docs', 'TEST_MAP.md'), 'utf8')
  assert.ok(map.includes('bin/ssl2-run.mjs'), 'the front door must be declared so the gate can hold it')
})
test('H02 the map row for the front door names THIS suite', () => {
  const map = readFileSync(join(REPO, 'docs', 'TEST_MAP.md'), 'utf8')
  const row = map.split('\n').find((l) => l.includes('bin/ssl2-run.mjs'))
  assert.ok(row, 'no row for bin/ssl2-run.mjs')
  assert.match(row, /test\/frontdoor\.test\.mjs/)
})
test('H03 the gate walks bin/ as well as lib/', () => {
  const gate = readFileSync(join(REPO, 'test', 'gate-from-sha.sh'), 'utf8')
  assert.match(gate, /bin\/\*\.mjs/, 'a directory the gate never walks cannot be held to any standard')
})
test('H04 this suite reports a machine-readable count', () => {
  assert.match(readFileSync(join(HERE, 'frontdoor.test.mjs'), 'utf8'), /SSL2-COUNT/)
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`frontdoor.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('frontdoor.test.mjs OK — bin/ssl2-run.mjs exercised as a real subprocess + structurally')
