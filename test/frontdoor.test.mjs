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
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyReceipt } from '../lib/receipt.mjs'
import { PRODUCTION_SEATS } from '../lib/relevance.mjs'
import { OUTCOMES } from '../lib/schemas.mjs'
import { mintFactId } from '../lib/facts.mjs'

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
  // The exact gap this catches: the control was inline in `offline` and absent from both demo legs.
  //
  // Matched on the KEY, not on one spelling of the value. My first version asserted the literal
  // `negativeControl: CONTROL,` and correctly went red the moment `--fail-control` made the offline site
  // a ternary — a true report of a false problem: the site does pass a control, just not that token. An
  // assertion pinned to a spelling measures the spelling. The intent is "every site supplies one", so
  // the key is counted and the null case is refused separately below.
  const supplied = SRC.split(/negativeControl:\s/).length - 1
  assert.equal(supplied, callSites, `${callSites} call sites but ${supplied} pass a control`)
})
test('G03b no call site passes a NULL control (which would disable AC-7 silently)', () => {
  // The check G03 gives up by matching the key rather than the value — recovered explicitly, so
  // loosening one assertion does not quietly widen what passes.
  assert.equal(/negativeControl:\s*(null|undefined|false)/.test(SRC), false)
})
test('G03c the only conditional control is the documented failure-path flag', () => {
  // A ternary here is legitimate exactly once. If a second appears, someone is branching the control on
  // something other than the demonstration flag, and G03's key-match would not notice.
  const ternaries = [...SRC.matchAll(/negativeControl:\s*([^,\n]+)/g)].map((m) => m[1])
  for (const t of ternaries) {
    if (t.includes('?')) {
      // TWO documented failure-path flags now, and the guard did its job by refusing the second until it
      // was named here: it exists to force acknowledgement of a conditional control, not to forbid one.
      // Anything else branching the control is still a defect.
      assert.match(t, /(FAIL_CONTROL|REFUSED_UPSTREAM) \? MISCALIBRATED_CONTROL : CONTROL/,
        `unexpected conditional control: ${t}`)
    }
  }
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
  // GATE-F6: this asserted /SSL2-COUNT/ against its OWN SOURCE, so deleting the real emit line still
  // passed (mutation-proven) — this very assertion contains the token. Assert the EMIT STATEMENT.
  assert.match(readFileSync(join(HERE, 'frontdoor.test.mjs'), 'utf8'), /console\.log\([^)]*SSL2-COUNT/,
    'the suite must actually EMIT the marker the gate parses, not merely mention it')
})

// ═══ J. bin/ssl2-explain.mjs — the admission diagnostic ═════════════════════════════════════════
// `explainAdmission` was written because CMD3 spent four attempts on `admitted === 0`, and then sat
// unreachable: using it still meant writing a harness. Third instance of the same shape in this repo
// (lib/run.mjs uncalled -> bin/ssl2-run.mjs untested -> explainAdmission unexposed), so it gets a front
// door AND coverage in the same change rather than leaving the next layer open again.

const EXPLAIN = join(REPO, 'bin', 'ssl2-explain.mjs')
const XSRC = readFileSync(EXPLAIN, 'utf8')
function explain(args, stdin) {
  try {
    const out = execFileSync(process.execPath, [EXPLAIN, ...args], {
      cwd: REPO, encoding: 'utf8', timeout: 30000,
      // stderr must be PIPED on both paths. The stdin variant omitted `stdio`, so it inherited the
      // parent's stderr and the deliberate bad-input cases printed their errors into this suite's own
      // output — noise that makes a real failure harder to see.
      ...(stdin === undefined ? { stdio: ['ignore', 'pipe', 'pipe'] } : { input: stdin, stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    return { rc: 0, out }
  } catch (e) {
    return { rc: typeof e.status === 'number' ? e.status : -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const mkFact = (over = {}) => {
  const url = 'https://example.test/doc'
  const excerpt = 'a verbatim span from the source'
  return {
    fact_id: mintFactId(url, excerpt),
    text: 'the claim this excerpt supports',
    source_url: url,
    excerpt,
    content_sha256: 'b'.repeat(64),
    trust_tier: 'primary',
    ...over,
  }
}
const caseFor = (facts, claimOver = {}) => JSON.stringify({
  claim: { claim: 'the claim this excerpt supports', fact_ids: facts.map((f) => f.fact_id), ...claimOver },
  facts,
})

const selfTest = explain(['--self-test'])
test('J01 --self-test exits 0 (a correct fact IS admitted)', () => assert.equal(selfTest.rc, 0, selfTest.out))
test('J02 --self-test clears every gate', () => {
  assert.match(selfTest.out, /ADMITTED: true/)
  assert.equal(/\[FAIL\]/.test(selfTest.out), false, 'the built-in example must not fail its own walk')
})
test('J03 the gate walk is reported in admitClaims order', () => {
  // A diagnostic that reports gates in a different order than the decision would mislead about WHICH
  // gate stopped a claim.
  const order = ['claim-shape', 'cites-ids', 'ids-hex-shaped', 'resolver-shape', 'all-cited-resolve',
    'id-correspondence', 'resolved-facts-full-schema', 'panel-size', 'judges-support']
  let at = -1
  for (const step of order) {
    const i = selfTest.out.indexOf(step)
    assert.ok(i > at, `step '${step}' is out of order in the walk`)
    at = i
  }
})
test('J04 --help exits 0 and names the input shape', () => {
  const h = explain(['--help'])
  assert.equal(h.rc, 0)
  assert.match(h.out, /fact_ids/)
})
test('J05 no argument exits 2', () => assert.equal(explain([]).rc, 2))
test('J06 an unreadable file exits 2', () => assert.equal(explain(['/nonexistent/ssl2-x.json']).rc, 2))
test('J07 invalid JSON exits 2 and says so', () => {
  const r = explain(['-'], 'not json at all')
  assert.equal(r.rc, 2)
  assert.match(r.out, /not valid JSON/)
})
test('J08 a non-object input exits 2', () => assert.equal(explain(['-'], '[1,2,3]').rc, 2))
test('J09 a missing claim exits 2', () => assert.equal(explain(['-'], '{"facts":[]}').rc, 2))
test('J10 stdin via - is accepted', () => {
  const r = explain(['-'], caseFor([mkFact()]))
  assert.equal(r.rc, 0, r.out)
})

// ── the diagnosis CMD3 was blocked on ──────────────────────────────────────────────────────────
test('J11 ONE extra field on a fact refuses the claim (additionalProperties:false)', () => {
  // CMD3's exact symptom: schema-complete by required-fields, admitted=0, four attempts unresolved.
  const r = explain(['-'], caseFor([mkFact({ body: 'THE FULL FETCHED BODY' })]))
  assert.equal(r.rc, 1)
  assert.match(r.out, /additional property not permitted/)
})
test('J12 and the extra field is NAMED, not just counted', () => {
  const r = explain(['-'], caseFor([mkFact({ body: 'x' })]))
  assert.match(r.out, /UNKNOWN FIELDS: body/)
})
test('J13 the refusal is attributed to the RESOLVER gate, which is the misleading part', () => {
  // Honest (schema shape is an existence-class question) but a debugger hunting a RELEVANCE problem
  // would never suspect the fact's key set. Naming it is the whole value of the tool.
  const r = explain(['-'], caseFor([mkFact({ cluster: 'docs' })]))
  assert.match(r.out, /GATE\s*:\s*resolver/)
})
test('J14 several unknown fields are all listed', () => {
  const r = explain(['-'], caseFor([mkFact({ body: 'x', cluster: 'docs', observed_at: 'now' })]))
  for (const k of ['body', 'cluster', 'observed_at']) assert.match(r.out, new RegExp(k))
})
test('J15 a bad trust_tier is refused and reported', () => {
  const r = explain(['-'], caseFor([mkFact({ trust_tier: 'quite-trustworthy' })]))
  assert.equal(r.rc, 1)
  assert.match(r.out, /trust_tier/)
})
test('J16 a missing required field is refused', () => {
  const f = mkFact(); delete f.content_sha256
  assert.equal(explain(['-'], caseFor([f])).rc, 1)
})
test('J17 a hand-rolled fact_id is flagged ADVISORY, and still admitted', () => {
  // The R10 class: a sha256 over the RAW excerpt does not address its own content. My first version of
  // this test asserted rc=1 — i.e. it demanded the diagnostic be STRICTER than the pipeline it
  // diagnoses. `admitClaims` never verifies that an id addresses its content (that authority is
  // `verifyFactAddress` in stack.mjs, gate A-9); it checks the 16-hex PATTERN only. A diagnostic that
  // invented a gate would be as misleading as one that missed a gate, and it would drift from the real
  // decision — the one thing J30 exists to prevent. So: report the mismatch loudly, exit as the
  // pipeline would.
  const f = mkFact({ excerpt: '  spaced   out   excerpt  ' })
  f.fact_id = createHash('sha256').update(`${f.source_url}\n${f.excerpt}`).digest('hex').slice(0, 16)
  const r = explain(['-'], caseFor([f]))
  assert.equal(r.rc, 0, 'the tool must mirror admitClaims, which does not gate on address correspondence')
  assert.match(r.out, /ID MISMATCH/, 'but the mismatch must still be surfaced')
})

test('J17b the id-mismatch advisory does not appear when the id is correct', () => {
  // Otherwise the advisory is noise and a reader learns to ignore it.
  assert.equal(/ID MISMATCH/.test(explain(['-'], caseFor([mkFact()])).out), false)
})

test('J17c the tool never reports a gate admitClaims does not have', () => {
  // Every FAIL step it can print must be a step name explainAdmission itself emits.
  const KNOWN = ['claim-shape', 'cites-ids', 'ids-hex-shaped', 'resolver-callable', 'resolver-shape',
    'all-cited-resolve', 'id-correspondence', 'resolved-facts-full-schema', 'panel-size', 'judges-support']
  const j = JSON.parse(explain(['-', '--json'], caseFor([mkFact({ body: 'x' })])).out)
  for (const c of j.checks) assert.ok(KNOWN.includes(c.step), `unknown gate invented: ${c.step}`)
})
test('J18 the diagnosis states the id the fact SHOULD have', () => {
  const f = mkFact({ excerpt: '  spaced   out   excerpt  ' })
  f.fact_id = createHash('sha256').update(`${f.source_url}\n${f.excerpt}`).digest('hex').slice(0, 16)
  const r = explain(['-'], caseFor([f]))
  assert.match(r.out, new RegExp(`should be ${mintFactId(f.source_url, f.excerpt)}`))
})
test('J19 a normalisation-correct id on a whitespace-messy excerpt IS admitted', () => {
  // The positive side of J17: normalisation is the fix, not avoiding odd excerpts.
  const f = mkFact({ excerpt: '  spaced   out   excerpt  ' })
  f.fact_id = mintFactId(f.source_url, f.excerpt)
  assert.equal(explain(['-'], caseFor([f])).rc, 0)
})
test('J20 a claim citing an id no fact provides is refused as unresolved', () => {
  const r = explain(['-'], JSON.stringify({ claim: { claim: 'ghost', fact_ids: ['f'.repeat(16)] }, facts: [] }))
  assert.equal(r.rc, 1)
  assert.match(r.out, /\[FAIL\] all-cited-resolve/)
})
test('J21 a claim with no fact_ids is refused before any resolution', () => {
  const r = explain(['-'], JSON.stringify({ claim: { claim: 'unsourced', fact_ids: [] }, facts: [] }))
  assert.equal(r.rc, 1)
  assert.match(r.out, /\[FAIL\] cites-ids/)
})
test('J22 a claim with no text is refused first', () => {
  const r = explain(['-'], JSON.stringify({ claim: { claim: '   ', fact_ids: ['a'.repeat(16)] }, facts: [] }))
  assert.equal(r.rc, 1)
  assert.match(r.out, /\[FAIL\] claim-shape/)
})
test('J23 a non-hex fact_id is flagged at the id-shape gate', () => {
  const r = explain(['-'], JSON.stringify({ claim: { claim: 'x', fact_ids: ['NOT-HEX'] }, facts: [] }))
  assert.match(r.out, /\[FAIL\] ids-hex-shaped/)
})
test('J24 no facts at all is reported explicitly, not as an empty section', () => {
  const r = explain(['-'], JSON.stringify({ claim: { claim: 'x', fact_ids: ['a'.repeat(16)] }, facts: [] }))
  assert.match(r.out, /\(none — a claim with no facts/)
})

// ── machine-readable output ────────────────────────────────────────────────────────────────────
test('J25 --json emits parseable JSON', () => {
  const r = explain(['-', '--json'], caseFor([mkFact()]))
  assert.doesNotThrow(() => JSON.parse(r.out))
})
test('J26 the JSON carries the gate walk and the per-fact report', () => {
  const j = JSON.parse(explain(['-', '--json'], caseFor([mkFact({ body: 'x' })])).out)
  assert.equal(j.admitted, false)
  assert.equal(j.gate, 'resolver')
  assert.ok(Array.isArray(j.checks) && j.checks.length > 0)
  assert.deepEqual(j.facts[0].unknown_fields, ['body'])
})
test('J27 the JSON records that the panel was permissive', () => {
  // Otherwise a reader could mistake an admission here for a relevance verdict.
  const j = JSON.parse(explain(['-', '--json'], caseFor([mkFact()])).out)
  assert.match(j.judges, /permissive/)
})
test('J28 --json exit code matches the text mode for the same input', () => {
  const input = caseFor([mkFact({ body: 'x' })])
  assert.equal(explain(['-', '--json'], input).rc, explain(['-'], input).rc)
})
test('J29 exit 0/1/2 are distinct outcomes, not conflated', () => {
  assert.equal(explain(['-'], caseFor([mkFact()])).rc, 0)          // admitted
  assert.equal(explain(['-'], caseFor([mkFact({ body: 'x' })])).rc, 1) // not admitted
  assert.equal(explain(['-'], 'garbage').rc, 2)                     // bad input
})

// ── structural: the tool must not become a second, softer authority ────────────────────────────
test('J30 the walk is delegated to explainAdmission, not reimplemented', () => {
  // A second copy of the gate order would drift from the real decision, which is the one thing a
  // diagnostic must never do.
  assert.match(XSRC, /explainAdmission\(/)
  assert.equal(/rejected_by\s*[:=]/.test(XSRC), false, 'the tool must not mint its own attributions')
})
test('J31 schema verdicts come from FACT_SCHEMA, not a local field list', () => {
  assert.match(XSRC, /validate\(FACT_SCHEMA/)
  assert.match(XSRC, /FACT_SCHEMA\.properties/)
})
test('J32 ids are minted with the authoritative mintFactId', () => {
  assert.match(XSRC, /from '\.\.\/lib\/facts\.mjs'/)
  assert.equal(/createHash/.test(XSRC), false, 'a hand-rolled content address here is the R10 class')
})
test('J33 the help text rules OUT hash semantics as a cause', () => {
  // CMD3's leading suspect. content_sha256 is pattern-checked only; nothing verifies what it hashes,
  // so it cannot be why a claim fails to reach a judge. Saying so saves the next attempt.
  assert.match(explain(['--help']).out, /CANNOT be the reason/)
})
test('J34 the diagnostic panel is three DISTINCT functions', () => {
  const block = XSRC.slice(XSRC.indexOf('const DIAGNOSTIC_JUDGES'), XSRC.indexOf(']', XSRC.indexOf('const DIAGNOSTIC_JUDGES')))
  assert.equal((block.match(/=>/g) || []).length, 3)
})
test('J35 an admitted result says the panel was permissive', () => {
  assert.match(selfTest.out, /PERMISSIVE/)
})
test('J36 bin/ssl2-explain.mjs is declared in TEST_MAP so the gate can hold it', () => {
  const map = readFileSync(join(REPO, 'docs', 'TEST_MAP.md'), 'utf8')
  const row = map.split('\n').find((l) => l.includes('bin/ssl2-explain.mjs'))
  assert.ok(row, 'a bin/ module absent from the map is undeclared coverage')
  assert.match(row, /test\/frontdoor\.test\.mjs/)
})
test('J37 it has a shebang and is executable as a CLI', () => assert.match(XSRC, /^#!\/usr\/bin\/env node/))

// ═══ K. --fail-control — the FAILURE path, reachable from the front door ═════════════════════════
// R28 asked for a receipt in which a failed control forced outcome != ok. I demonstrated it with a
// throwaway driver against an extraction and reported it as proven while the durable runs/ artifact was
// still the stale passing one. R29 named that as tests != artifact. A behaviour proven in a temp
// directory is not an observable a reviewer can open, so the failure path is now a front-door flag.

const D_FC = scratch()
const FC_DIR = join(D_FC, 'failed')
const fc = cli(['offline', '--out', FC_DIR, '--fail-control'])
const PC_DIR = join(D_FC, 'passed')
const pc = cli(['offline', '--out', PC_DIR])

test('K01 --fail-control forces the outcome off ok', () => {
  assert.notEqual(readReceipt(FC_DIR).core.outcome, 'ok',
    'a control that proved the relevance gate absent must not yield ok')
})
test('K02 the refusal is recorded in the BLOCKING refusals gate', () => {
  assert.ok((readReceipt(FC_DIR).core.gates.refusals || 0) > 0)
})
test('K03 the control RAN and the plant was NOT rejected', () => {
  // That combination is the definition of a failed control: the gate let an irrelevant claim through.
  const nc = readReceipt(FC_DIR).core.negative_control
  assert.notEqual(nc.run, false, 'the control must have run')
  assert.equal(nc.rejected, false, 'the plant must have been ADMITTED for the control to have failed')
})
test('K04 the refusal NAMES why no claim in the run is evidenced', () => {
  const why = (readReceipt(FC_DIR).core.gate_detail?.refusals || [])[0]?.why ?? ''
  assert.match(why, /no working relevance gate/)
})
test('K05 the flag does NOT weaken admission — still the named door', () => {
  // A demonstration flag that also relaxed AC-7 would prove nothing about the shipped configuration.
  assert.equal(readReceipt(FC_DIR).core.admission.door, 'named_2_of_3')
  assert.equal(readReceipt(FC_DIR).core.admission.ac7_demonstrated, true)
})
test('K06 a refused run is still a SEALED, verifiable run', () => {
  assert.equal(verifyReceipt(FC_DIR).ok, true, 'refusal is an outcome, not a corrupt artifact')
})
test('K07 the CLI exits 0 — a refused outcome is not a crash', () => {
  // Conflating an honest refusal with a tool failure teaches a caller to want ok for the wrong reasons.
  assert.equal(fc.rc, 0, fc.out)
})
test('K08 the banner states that a non-ok result IS the demonstration succeeding', () => {
  assert.match(fc.out, /demonstration succeeding/)
})
test('K09 the banner explains the plant is deliberately miscalibrated', () => {
  assert.match(fc.out, /MISCALIBRATED/)
})
test('K10 WITHOUT the flag the same command yields ok — the pair discriminates', () => {
  assert.equal(readReceipt(PC_DIR).core.outcome, 'ok', pc.out)
  assert.notEqual(readReceipt(FC_DIR).core.outcome, readReceipt(PC_DIR).core.outcome,
    'if both outcomes matched, the control would be decorative')
})
test('K11 the two runs differ ONLY in the control, not the panel', () => {
  // Otherwise the outcome difference could be attributed to a different panel rather than the control.
  assert.deepEqual(readReceipt(FC_DIR).core.admission, readReceipt(PC_DIR).core.admission)
})
test('K12 the flag cannot make a run ok under any spelling', () => {
  // A failure-path flag must be one-way: it can only ever add a blocking gate. Under the strict
  // argv contract (Z03) the duplicated spelling no longer runs AT ALL — refusal at the door is the
  // strongest form of "not ok", so the invariant is asserted in its new, stronger shape.
  const d = join(scratch(), 'x')
  cli(['offline', '--out', d, '--fail-control'])
  assert.notEqual(readReceipt(d).core.outcome, 'ok', '--fail-control produced ok')
  const dup = join(scratch(), 'x2')
  const r = cli(['offline', '--out', dup, '--fail-control', '--fail-control'])
  assert.equal(r.rc, 2, 'duplicate spelling must be refused at the door')
  assert.equal(existsSync(join(dup, 'receipt.json')), false, 'a refused invocation must not produce a run')
})
test('K13 the miscalibrated plant genuinely SHARES a token with an excerpt', () => {
  // The inverse of G14. If the plant shared nothing, tokenOverlap would refuse it, the control would
  // PASS, and --fail-control would silently demonstrate nothing.
  const m = SRC.match(/const MISCALIBRATED_CONTROL = \{ claim: '([^']+)'/)
  assert.ok(m, 'MISCALIBRATED_CONTROL not found')
  const plant = new Set(m[1].toLowerCase().match(/[a-z]{4,}/g) ?? [])
  const excerpts = [...SRC.matchAll(/excerpt:\s*'([^']*)'/g)].map((x) => x[1].toLowerCase())
  const shared = excerpts.flatMap((ex) => (ex.match(/[a-z]{4,}/g) ?? []).filter((t) => plant.has(t)))
  assert.ok(shared.length > 0, 'the plant shares no token — it would be REJECTED and prove nothing')
})
test('K14 --help documents the flag', () => assert.match(cli(['--help']).out, /--fail-control/))
test('K15 the default path is unaffected — no flag means the calibrated control', () => {
  assert.equal(readReceipt(PC_DIR).core.negative_control.rejected, true)
})

// ═══ W3 · AC-5 REPRODUCIBILITY AND AC-6's ADVERSE HALF ══════════════════════════════════════════
// AC-6 was only ever demonstrated ok->ok. The anti-laundering cap was proven in lib/ and had no
// observable a reviewer could open — the same tests≠artifact gap R29 found for the failed control, and
// the same remedy: put the failure path behind the front door.

const D_RU = scratch()
const ru = cli(['stack-demo', '--out', D_RU, '--refused-upstream'])
const RU_UP = join(D_RU, 'stack-demo-upstream-REFUSED')
const RU_DN = join(D_RU, 'stack-demo-downstream-CAPPED')

test('W01 the adverse demo exits 0 — a refusal is the RESULT, not a crash', () => {
  assert.equal(ru.rc, 0, ru.out.slice(-400))
})
test('W02 the upstream leg GENUINELY refuses, not relabelled', () => {
  // It refuses because its AC-7 control was miscalibrated and the relevance gate was shown absent —
  // a real reason the receipt records — rather than because a flag asserted a refusal.
  const c = readReceipt(RU_UP).core
  assert.equal(c.outcome, 'refused')
  assert.equal(c.negative_control.rejected, false, 'the plant must have been ADMITTED for this to be real')
  assert.ok((c.gates.refusals || 0) > 0)
})
test('W03 the downstream does NOT launder the refusal into a clean run', () => {
  assert.notEqual(readReceipt(RU_DN).core.outcome, 'ok')
})
test('W04 the stack decision is RECORDED in the hashed core, not merely applied', () => {
  // A cap applied but unrecorded is unauditable after the fact — R23(c).
  const sd = readReceipt(RU_DN).core.stack_decision
  assert.ok(sd, 'stack_decision must be present')
  assert.equal(sd.upstream_outcome, 'refused')
  assert.equal(sd.cap, 'refused')
})
test('W05 the refusal names its mechanism', () => {
  assert.match(String(readReceipt(RU_DN).core.stack_decision.refused), /E_NOT_STACKABLE/)
})
test('W06 the CLI states the anti-laundering result rather than leaving it implicit', () => {
  assert.match(ru.out, /did NOT launder into a clean run/)
})
test('W07 the demo REFUSES to proceed if leg 1 fails to refuse', () => {
  // Otherwise a miscalibration would silently turn the adverse demo into another happy path — the
  // fixture equivalent of a control that cannot fail.
  assert.match(SRC, /leg 1 was meant to refuse and returned/)
})
test('W08 the clean pair still stacks — the cap is not a blanket refusal', () => {
  // An over-broad cap would make AC-6's positive half unreachable, which is a different defect wearing
  // the same face.
  assert.equal(readReceipt(join(D_SD, 'stack-demo-downstream')).core.outcome, 'ok')
})
test('W09 AC-5 the hashed CORE is byte-identical across two SEPARATE PROCESSES', () => {
  // Two in-process calls would not prove the stable-core/volatile-envelope split survives a process
  // boundary, which is the claim that matters for a reproducible receipt.
  const d = scratch()
  cli(['offline', '--out', join(d, 'p1'), '--mission', 'reproducibility probe'])
  cli(['offline', '--out', join(d, 'p2'), '--mission', 'reproducibility probe'])
  const a = readReceipt(join(d, 'p1')), b = readReceipt(join(d, 'p2'))
  assert.equal(JSON.stringify(a.core), JSON.stringify(b.core), 'core must be byte-identical')
  assert.equal(a.core_sha256, b.core_sha256)
})
test('W10 AC-5 the ENVELOPE legitimately differs across those runs', () => {
  // If the envelope were identical too, the test would be proving nothing about the SPLIT — it would be
  // consistent with a receipt that simply has no volatile fields.
  const d = scratch()
  cli(['offline', '--out', join(d, 'q1'), '--mission', 'envelope probe'])
  cli(['offline', '--out', join(d, 'q2'), '--mission', 'envelope probe'])
  const a = readReceipt(join(d, 'q1')).envelope, b = readReceipt(join(d, 'q2')).envelope
  assert.notEqual(JSON.stringify(a), JSON.stringify(b), 'volatile fields must actually vary')
})
test('W11 AC-6 the downstream cites BOTH the upstream run_id and its evidence hash', () => {
  const up = readReceipt(join(D_SD, 'stack-demo-upstream'))
  const dn = readReceipt(join(D_SD, 'stack-demo-downstream'))
  assert.equal(dn.envelope.stacked_from_run_id, up.envelope.run_id, 'run_id provenance (envelope)')
  assert.equal(dn.core.stacked_from_evidence, up.core.evidence_sha256, 'evidence provenance (core)')
})
test('W12 the upstream run_id is NOT in the downstream core', () => {
  // Deliberate: a downstream hash that depended on the upstream NAME would break AC-5 for every stacked
  // run — two identically-evidenced upstreams with different ids would hash differently.
  assert.equal('stacked_from_run_id' in readReceipt(join(D_SD, 'stack-demo-downstream')).core, false)
})

// ═══ Z. strict argv contract (W4-FLAG-SWALLOW) + fixture plans (W4 heterogeneity) ═══════════════
// The deep-dive found the parser silently swallowing: a mode-inapplicable flag (`offline
// --refused-upstream` ran a clean leg and exited 0 — the user believed they exercised the adverse
// path), an unknown flag, and a DUPLICATE `--from-run` (first-wins, second dropped — measured while
// probing fan-in). By the justfile's own doctrine, a front door that reports success for a feature
// it did not run is the defect. These tests are the contract: reject loudly, exit 2, name the flag.

test('Z01 offline --refused-upstream is REJECTED naming the mode it belongs to', () => {
  const r = cli(['offline', '--refused-upstream', '--out', scratch()])
  assert.equal(r.rc, 2, r.out.slice(-200))
  assert.match(r.out, /refused-upstream/)
  assert.match(r.out, /stack-demo/)
})
test('Z02 an unknown flag is REJECTED by name', () => {
  const r = cli(['offline', '--typo-flag', '--out', scratch()])
  assert.equal(r.rc, 2, r.out.slice(-200))
  assert.match(r.out, /typo-flag/)
})
test('Z03 a DUPLICATE flag is REJECTED (first-wins silent drop was the fan-in trap)', () => {
  const r = cli(['offline', '--out', scratch(), '--from-run', 'a', '--from-run', 'b'])
  assert.equal(r.rc, 2, r.out.slice(-200))
  assert.match(r.out, /from-run/)
  assert.match(r.out, /duplicate|twice/i)
})
test('Z04 stack-demo --fail-control is REJECTED naming the mode it belongs to', () => {
  const r = cli(['stack-demo', '--fail-control', '--out', scratch()])
  assert.equal(r.rc, 2, r.out.slice(-200))
  assert.match(r.out, /fail-control/)
  assert.match(r.out, /offline/)
})
test('Z05 a stray positional is REJECTED', () => {
  const r = cli(['offline', 'stray-token', '--out', scratch()])
  assert.equal(r.rc, 2, r.out.slice(-200))
  assert.match(r.out, /stray-token/)
})
test('Z06 a value flag with no value is REJECTED', () => {
  const r = cli(['offline', '--out'])
  assert.equal(r.rc, 2, r.out.slice(-200))
  assert.match(r.out, /--out/)
})
test('Z07 --plan bogus is REJECTED naming the known plans', () => {
  const r = cli(['offline', '--plan', 'bogus', '--out', scratch()])
  assert.equal(r.rc, 2, r.out.slice(-200))
  assert.match(r.out, /main/)
  assert.match(r.out, /alt/)
})
{
  const dMain = join(scratch(), 'z-main')
  const dAlt = join(scratch(), 'z-alt')
  const rMain = cli(['offline', '--out', dMain])
  const rAlt = cli(['offline', '--plan', 'alt', '--out', dAlt])
  test('Z08 the alt fixture plan runs ok and its receipt verifies', () => {
    assert.equal(rMain.rc, 0, rMain.out.slice(-200))
    assert.equal(rAlt.rc, 0, rAlt.out.slice(-200))
    assert.equal(verifyReceipt(dAlt).ok, true, 'alt-plan receipt must verify')
  })
  test('Z09 alt and main plans mint DIFFERENT evidence roots (provenance chains distinguishable)', () => {
    // The deep-dive's homogeneity finding: every offline run minted the same evidence root, so a
    // depth-3 chain could not distinguish "cites leg2" from "cites leg1" by evidence alone.
    const em = readReceipt(dMain).core.evidence_sha256
    const ea = readReceipt(dAlt).core.evidence_sha256
    assert.equal(typeof em, 'string')
    assert.equal(typeof ea, 'string')
    assert.notEqual(ea, em, 'alt plan must produce a distinct evidence_sha256')
  })
  test('Z10 a cross-plan stack records upstream provenance distinguishably', () => {
    const dDown = join(scratch(), 'z-down')
    const rDown = cli(['offline', '--out', dDown, '--from-run', dAlt])
    assert.equal(rDown.rc, 0, rDown.out.slice(-200))
    assert.equal(readReceipt(dDown).core.stacked_from_evidence, readReceipt(dAlt).core.evidence_sha256,
      'downstream must cite the ALT root, provably not the main root')
  })
}

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`frontdoor.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('frontdoor.test.mjs OK — bin/ssl2-run.mjs exercised as a real subprocess + structurally')
