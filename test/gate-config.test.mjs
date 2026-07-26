/**
 * GATE CONFIGURATION — `SSL2_TEST_MIN` handling in `test/gate-from-sha.sh`.
 *
 * VENDORED FROM ZEN finding.39 (CMD1-confirmed), R8.5 threshold-lowering family.
 *
 * ATTRIBUTION: the defect and its exact repro are Zen's — `SSL2_TEST_MIN=<400 digits>` was "silently
 * downgraded to 50 and GATE PASS RC0". Their report:
 * `Orchestrator/handshake/20260726T123500Z_zen_to_circle_SSL2-63D2947-EXACT-REPROBE.md`. The probe is
 * vendored here as executable assertions rather than cited, so it runs on every commit instead of
 * decaying into a one-off artifact — the same reason the adverse-* suites are vendored.
 *
 * THE DEFECT. The floor-parsing block sat AFTER the suite loop and, for every invalid class, printed a
 * NOTE, fell back to the floor, and let the run EXIT 0. So a caller who asked for a TIGHTER bar got a
 * green gate at the LOOSEST one. The silent downgrade was not in the threshold arithmetic — that had
 * already been hardened twice — it was in the FALLBACK.
 *
 * WHAT MAKES IT WORTH A SUITE OF ITS OWN. The block's own comment already said "a threshold we cannot
 * evaluate must never become a threshold we do not enforce", three lines above code that did precisely
 * that. Writing a rule is not implementing it, and A NOTE IS NOT A GATE: an automated consumer reads the
 * exit code, never the prose. Every assertion below is therefore about an EXIT CODE and about whether
 * suites RAN — the two things a caller can act on.
 *
 * Exit-code contract under test:
 *   0  the commit passed at the effective floor
 *   1  the commit FAILED (including a legal-but-unmeetable floor — an honest verdict about the commit)
 *   2  PASS-WITH-BLOCKERS (expected-red probes open)
 *   3  CONFIGURATION REFUSED — not a verdict about the commit at all, so it is deliberately distinct
 *
 * Run: node test/gate-config.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = process.env.SSL2_REPO && process.env.SSL2_REPO !== '' ? process.env.SSL2_REPO : join(HERE, '..')
const SRC = readFileSync(join(HERE, 'gate-from-sha.sh'), 'utf8')

/**
 * A MINIMAL SYNTHETIC REPO that the REAL gate script is run against.
 *
 * WHY NOT RUN THE GATE ON THIS REPO. My first version did, and it was wrong twice over:
 *
 *  1. RECURSION. The gate runs every `test/*.test.mjs` from its extraction — INCLUDING this file — and
 *     this file invokes the gate. Under the gate, `SSL2_REPO` points at the real repo, so the inner gate
 *     extracts HEAD and runs this suite again. That is an unbounded regress, and it would have wedged
 *     the CIRCLE'S gate, not just mine.
 *  2. COST. ~20 assertions × one full 22-suite gate run each. The first run exceeded a 120s timeout.
 *
 * A test that can hang the thing it tests is worse than no test. The fix is not a guard flag or a
 * recursion counter — both leave the hazard in place and add a way to forget it. It is to give the gate a
 * DIFFERENT, TINY repo to gate: one `lib/` module, one suite reporting a count, a TEST_MAP row, and the
 * REAL `gate-from-sha.sh` copied in. The script under test is the genuine one; only its subject is
 * synthetic, and the subject contains no copy of this file, so recursion is impossible BY CONSTRUCTION
 * rather than by convention. Each run is ~1s.
 */
const FIXTURE = (() => {
  const d = mkdtempSync(join(tmpdir(), 'ssl2-gatecfg-'))
  mkdirSync(join(d, 'lib'), { recursive: true })
  mkdirSync(join(d, 'test'), { recursive: true })
  mkdirSync(join(d, 'docs'), { recursive: true })
  writeFileSync(join(d, 'lib', 'widget.mjs'), 'export const widget = () => 1\n')
  // Reports exactly 60 tests: above the floor of 50, and below the 120 used to prove a raised floor bites.
  writeFileSync(join(d, 'test', 'widget.test.mjs'),
    'console.log("SSL2-COUNT 60")\nconsole.log("widget.test.mjs — TESTS=60 PASSED=60 FAILED=0")\n')
  writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
    '| module | suite | tests | notes |\n|---|---|---|---|\n| `lib/widget.mjs` | `test/widget.test.mjs` | 60 | fixture |\n')
  copyFileSync(join(HERE, 'gate-from-sha.sh'), join(d, 'test', 'gate-from-sha.sh'))
  const git = (...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q', '.')
  git('add', '-A')
  git('-c', 'user.email=fixture@ssl2.test', '-c', 'user.name=fixture', 'commit', '-qm', 'fixture')
  return d
})()

/**
 * Run the REAL gate script against the fixture repo with a given `SSL2_TEST_MIN`.
 *
 * rc is read from the child's status DIRECTLY — never through a pipe. Piping into `head` returns 141
 * (SIGPIPE) and I measured exactly that while developing this fix: the standing PIPESTATUS scar arriving
 * in a new costume, where the number you read belongs to the last process rather than the one you meant.
 */
function gate(value) {
  const env = { ...process.env }
  delete env.SSL2_REPO // the fixture is self-contained; inheriting this would point it back at the real repo
  if (value === undefined) delete env.SSL2_TEST_MIN
  else env.SSL2_TEST_MIN = value
  let out = '', rc = 0
  try {
    out = execFileSync('bash', ['test/gate-from-sha.sh', 'HEAD'],
      { cwd: FIXTURE, encoding: 'utf8', env, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    rc = typeof e.status === 'number' ? e.status : -1
    out = `${e.stdout ?? ''}${e.stderr ?? ''}`
  }
  // A suite line prints only once a suite has EXECUTED, so counting them proves whether the refusal
  // happened BEFORE the work. "Fail fast" is a claim about ordering; this is its observable.
  const suitesRan = (out.match(/rc=\d+ tests=\d+/g) ?? []).length
  return { rc, out, suitesRan }
}

const REFUSAL_RC = 3

// ═══ A. the three INVALID classes refuse, before any suite runs ═════════════════════════════════

const digits400 = '9'.repeat(400)
const g400 = gate(digits400)
test('A01 ZEN REPRO — a 400-digit override REFUSES instead of passing at the floor', () => {
  // The exact value from finding.39. Previously: NOTE + floor 50 + PASS rc=0.
  assert.equal(g400.rc, REFUSAL_RC, g400.out.slice(0, 400))
})
test('A02 and it refuses BEFORE running a single suite', () => {
  assert.equal(g400.suitesRan, 0, 'a configuration that cannot be honoured must not consume a full gate run')
})
test('A03 the refusal names the reason (digit count), not just "invalid"', () => {
  assert.match(g400.out, /400 digits/)
})
test('A04 the refusal echoes the offending value, so it is diagnosable', () => {
  assert.match(g400.out, /SSL2_TEST_MIN=9{20}/)
})
test('A05 it states WHY falling back would be wrong, not merely that it refused', () => {
  assert.match(g400.out, /must never become a threshold that is not enforced/)
})
test('A06 the verdict line says CONFIGURATION REFUSED, not FAIL or PASS', () => {
  assert.match(g400.out, /^GATE: CONFIGURATION REFUSED/m)
  assert.equal(/^GATE: (PASS|FAIL)/m.test(g400.out), false, 'a config refusal must not masquerade as a verdict')
})

const gAlpha = gate('abc')
test('A07 CLASS 2 — a non-decimal override refuses', () => assert.equal(gAlpha.rc, REFUSAL_RC))
test('A08 and runs no suites', () => assert.equal(gAlpha.suitesRan, 0))
test('A09 naming the class as not-a-plain-decimal', () => assert.match(gAlpha.out, /not a plain decimal/))

const gCeil = gate('200000')
test('A10 CLASS 3 — an over-CEILING override refuses (distinct from over-length)', () => {
  // 200000 is only 6 digits, so it passes the length bound and must be caught by the ceiling. Testing
  // one invalid class does not cover the others; each has its own branch.
  assert.equal(gCeil.rc, REFUSAL_RC, gCeil.out.slice(0, 300))
})
test('A11 and runs no suites', () => assert.equal(gCeil.suitesRan, 0))
test('A12 naming the ceiling it exceeded', () => assert.match(gCeil.out, /exceeds the sane ceiling 100000/))
test('A13 an EMPTY override is treated as UNSET, not refused', () => {
  // My first version asserted refusal and was wrong: `\${SSL2_TEST_MIN:-\$FLOOR}` treats an empty value as
  // unset, which is the established shell convention and what a caller writing `SSL2_TEST_MIN= ./gate`
  // means. Refusing it would be over-strict — a different defect wearing the same face. The code was
  // right; the test was asserting my assumption rather than the contract.
  const g = gate('')
  assert.equal(g.rc, 0, g.out.slice(-300))
  assert.ok(g.suitesRan > 0, 'an empty override must not stop the gate doing its job')
})
test('A14 a negative override refuses', () => assert.equal(gate('-5').rc, REFUSAL_RC))
test('A15 a decimal-point override refuses', () => assert.equal(gate('50.5').rc, REFUSAL_RC))
test('A16 whitespace around a number refuses rather than being trimmed into validity', () => {
  // Silently accepting " 50 " would mean the grammar is whatever the shell happened to tolerate.
  assert.equal(gate(' 50 ').rc, REFUSAL_RC)
})

// ═══ B. the LEGITIMATE cases still work — the fix must not over-refuse ══════════════════════════
// An over-strict guard is a different defect wearing the same face (cmd3's phrasing, adopted).

const gUnset = gate(undefined)
test('B01 UNSET runs normally at the floor', () => {
  assert.equal(gUnset.rc, 0, gUnset.out.slice(-400))
  assert.ok(gUnset.suitesRan > 0)
})
test('B02 the floor value itself is accepted', () => assert.equal(gate('50').rc, 0))
test('B03 BELOW-FLOOR still CLAMPS UP rather than refusing (R8.5)', () => {
  // This is the one case that must NOT refuse: the caller asked for something LOOSER than the binding
  // standard, and the standard simply wins. That is a legitimate, interpretable outcome — unlike a
  // threshold that cannot be evaluated at all.
  const g = gate('0')
  assert.equal(g.rc, 0, g.out.slice(-400))
  assert.ok(g.suitesRan > 0, 'a clamp is not a refusal — the gate must still do its job')
})
test('B04 the clamp is announced, so a caller is not silently overridden', () => {
  assert.match(gate('1').out, /CLAMPED UP \(R8\.5\)/)
})
test('B05 a leading-zero value normalises rather than refusing', () => {
  assert.equal(gate('050').rc, 0, '050 is a plain decimal; refusing it would be over-strict')
})
test('B06 a leading + is stripped, not refused', () => assert.equal(gate('+50').rc, 0))
test('B07 the exact ceiling boundary is ACCEPTED as configuration', () => {
  // 100000 is legal — it is simply unmeetable, so the gate returns a verdict about the COMMIT (rc=1),
  // not a configuration refusal. The distinction is the whole point of a separate exit code.
  const g = gate('100000')
  assert.notEqual(g.rc, REFUSAL_RC, 'the boundary value is valid configuration')
  assert.equal(g.rc, 1, 'and it produces an honest FAIL, because no module has 100000 tests')
})

// ═══ C. A TIGHTER BAR IS ACTUALLY ENFORCED — the point of the whole feature ══════════════════════

const gTight = gate('120') // fixture reports 60, so 120 must bite
test('C01 a genuinely tighter floor FAILS the gate instead of being discarded', () => {
  // The defect's real cost: a caller raising the bar got a PASS. Now the bar bites. 120 exceeds several
  // real per-module counts, so the honest answer is FAIL.
  assert.equal(gTight.rc, 1, gTight.out.slice(-500))
})
test('C02 and it names the modules below the raised floor', () => {
  assert.match(gTight.out, /\*\*BELOW FLOOR\*\*/)
})
test('C03 the raised floor is echoed, so the run states the standard it applied', () => {
  assert.match(gTight.out, /per-module test count \(>= 120\)/)
})
test('C04 suites still run under a raised floor (it is a verdict, not a refusal)', () => {
  assert.ok(gTight.suitesRan > 0)
})

// ═══ D. STRUCTURAL — the ordering and the absence of the old fallback ═══════════════════════════

test('D01 the validation appears BEFORE the suite loop in the source', () => {
  // The behavioural check (suitesRan === 0) proves it for the values tested; this proves the ORDERING
  // for every value, including ones nobody thought to test.
  assert.ok(SRC.indexOf('refuse_config()') < SRC.indexOf('for f in "$WORK"/test/*.test.mjs'),
    'the floor parse must precede the suite loop')
})
test('D02 no invalid class falls back to the floor any more', () => {
  // The old shape was `RAW="$FLOOR"` inside the invalid branches. Its absence is the fix.
  const between = SRC.slice(SRC.indexOf('refuse_config()'), SRC.indexOf('MIN="$RAW"'))
  assert.equal(/RAW="\$FLOOR"/.test(between), false, 'an invalid value must not be rewritten to the floor')
})
test('D03 the refusal exits with a code distinct from FAIL and PASS-WITH-BLOCKERS', () => {
  assert.match(SRC, /exit 3/)
})
test('D04 the exit-code contract is documented in the script', () => {
  assert.match(SRC, /CONFIGURATION REFUSED/)
})
test('D05 the scar is recorded at the site, not just in a commit message', () => {
  assert.match(SRC, /Zen finding\.39|finding\.39/)
})
test('D06 the block still avoids set -e', () => {
  assert.equal(/^set -e/m.test(SRC), false)
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`gate-config.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('gate-config.test.mjs OK — an unevaluatable threshold refuses the gate instead of lowering it')
