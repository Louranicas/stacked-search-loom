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
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync, cpSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

const HERE = dirname(fileURLToPath(import.meta.url))
/**
 * The repo root for these scripts.
 *
 * M3 (OBS-GATE): the gate used to export `SSL2_REPO=$REPO_ROOT` — a handle to the NON-HERMETIC WORKING
 * TREE. A suite reading it could observe uncommitted state, so the gate's verdict depended on the very
 * tree it extracts a commit to avoid. This suite was the clearest offender. The gate now exports
 * `SSL2_GIT_DIR` (history only) and EMPTIES `SSL2_REPO`, so the fallback below is the EXTRACTION — which
 * is the correct subject. `SSL2_GIT_DIR` is used only where git HISTORY is genuinely needed.
 */
const REPO = join(HERE, '..')
const GIT_DIR = process.env.SSL2_GIT_DIR && process.env.SSL2_GIT_DIR !== '' ? process.env.SSL2_GIT_DIR : null
const git = (...a) => execFileSync('git', GIT_DIR ? ['--git-dir', GIT_DIR, ...a] : a,
  { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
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
/** Build a TEST_MAP body. Kept as one helper so every fixture and mutant shares the header shape. */
/** The probes gate-from-sha.sh pins as required. Read FROM the script so the two cannot drift. */
const EXPECTED_RED_SET = (readFileSync(join(HERE, 'gate-from-sha.sh'), 'utf8')
  .match(/^EXPECTED_RED="([^"]*)"/m)?.[1] ?? '').split(/\s+/).filter(Boolean)

const MAPROWS = (rows) => `| module | suite | tests | notes |\n|---|---|---|---|\n${rows}\n`

const FIXTURE = (() => {
  const d = mkdtempSync(join(tmpdir(), 'ssl2-gatecfg-'))
  mkdirSync(join(d, 'lib'), { recursive: true })
  mkdirSync(join(d, 'test'), { recursive: true })
  mkdirSync(join(d, 'docs'), { recursive: true })
  writeFileSync(join(d, 'lib', 'widget.mjs'), 'export const widget = () => 1\n')
  // Reports exactly 60 tests: above the floor of 50, and below the 120 used to prove a raised floor bites.
  writeFileSync(join(d, 'test', 'widget.test.mjs'),
    'console.log("SSL2-COUNT 60")\nconsole.log("widget.test.mjs — TESTS=60 PASSED=60 FAILED=0")\n')
  // The fixture must satisfy the gate's OWN rules, including the bidirectional reconcile added for
  // Zen finding.43 / OBS-GATE H1: every module-like file in the tree needs a row. That includes the
  // copy of `gate-from-sha.sh` placed here — the fixture is not exempt from the standard it exercises.
  writeFileSync(join(d, 'docs', 'TEST_MAP.md'), MAPROWS(
    '| `lib/widget.mjs` | `test/widget.test.mjs` | 60 | fixture |\n'
    + '| `test/gate-from-sha.sh` | `test/widget.test.mjs` | 60 | the script under test, declared |'))
  copyFileSync(join(HERE, 'gate-from-sha.sh'), join(d, 'test', 'gate-from-sha.sh'))
  // THE PINNED EXPECTED_RED SET MUST BE PRESENT. Deletion-resistance (R36/OBS-GATE H2) asserts every
  // required probe exists, so a fixture lacking them fails for THAT reason and masks whatever the test
  // was actually probing. The fixture therefore models a compliant tree: each required probe exists as a
  // trivial passing suite. They are `test/*.test.mjs`, so the inventory reconcile excludes them.
  for (const probe of EXPECTED_RED_SET) {
    writeFileSync(join(d, 'test', probe), `console.log("SSL2-COUNT 1")\n`)
  }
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
  // Anchored on `find "$WORK/test"` since the suite loop moved off a depth-1 glob to a recursive walk
  // (OBS-GATE H1 "nested invisible"). Pinning the old literal would have made this test pass by
  // measuring a string that no longer exists.
  assert.ok(SRC.indexOf('refuse_config()') < SRC.indexOf('find "$WORK/test"'),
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

// ═══ E. THE GATE'S OTHER REFUSAL PATHS ══════════════════════════════════════════════════════════
// Reaching the T50 floor by covering surface that was genuinely untested, not by padding (Zen Z11:
// "retired controls are not padding"). Every test below drives a DIFFERENT branch of the gate and
// asserts an exit code or a counter — the two things a caller can act on. The gate was the last
// unhardened surface in the repo (CMD1 R35: "audit it whole"), and these are the holes I found by
// probing it rather than by reading it.

/**
 * Clone the fixture, mutate it, commit, and run the real gate against it.
 * @param {(dir: string) => void} mutate applied before the commit
 * @param {Record<string,string>} [env]
 */
function gateWith(mutate, env = {}) {
  const d = mkdtempSync(join(tmpdir(), 'ssl2-gcmut-'))
  cpSync(FIXTURE, d, { recursive: true })
  rmSync(join(d, '.git'), { recursive: true, force: true })
  mutate(d)
  const git = (...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q', '.'); git('add', '-A')
  git('-c', 'user.email=f@ssl2.test', '-c', 'user.name=f', 'commit', '-qm', 'mutant')
  const e = { ...process.env, ...env }
  delete e.SSL2_REPO
  delete e.SSL2_TEST_MIN
  try {
    const out = execFileSync('bash', ['test/gate-from-sha.sh', 'HEAD'],
      { cwd: d, encoding: 'utf8', env: e, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] })
    return { rc: 0, out }
  } catch (er) {
    return { rc: typeof er.status === 'number' ? er.status : -1, out: `${er.stdout ?? ''}${er.stderr ?? ''}` }
  }
}
const MAP = MAPROWS
const ROW = '| `lib/widget.mjs` | `test/widget.test.mjs` | 60 | fixture |'
/** Every mutant map must still declare the copied gate script, or the reconcile fires for that reason. */
const GATEROW = '| `test/gate-from-sha.sh` | `test/widget.test.mjs` | 60 | script under test |'

test('E01 an ABSENT docs/TEST_MAP.md REFUSES — the SSOT cannot be optional', () => {
  // Deriving the floor set from a file that is not there yields ZERO rows and therefore zero checks,
  // which is indistinguishable from a clean run. Found by asking "what if the SSOT is missing?".
  const g = gateWith((d) => rmSync(join(d, 'docs', 'TEST_MAP.md')))
  assert.equal(g.rc, REFUSAL_RC, g.out.slice(0, 300))
  assert.match(g.out, /TEST_MAP\.md is absent or unreadable/)
})
test('E02 the absent-map refusal explains why zero rows is not a pass', () => {
  const g = gateWith((d) => rmSync(join(d, 'docs', 'TEST_MAP.md')))
  assert.match(g.out, /indistinguishable from a clean run/)
})
test('E03 the unreadable-map guard is a READ test, not just an existence test', () => {
  // I tried to drive this behaviourally and could not, honestly: git stores only the exec bit, so a
  // mode-000 file cannot survive `git archive` — and `git add -A` refuses to read it in the first place.
  // The extraction always yields 644. So the `-r` branch is unreachable through git, and asserting it
  // behaviourally would require faking a condition git cannot produce.
  // Asserted structurally instead, and the limitation is stated rather than hidden: a test that cannot
  // reach its branch should say so, not quietly assert something weaker under the original name.
  assert.match(SRC, /if \[ ! -r "\$WORK\/docs\/TEST_MAP\.md" \]/,
    'the guard must test READABILITY, not mere existence — an unreadable SSOT is as empty as an absent one')
})
test('E04 a TEST_MAP with NO module rows is not a pass', () => {
  // An empty floor set means nothing is held; silence there would be the same bypass as an absent file.
  const g = gateWith((d) => writeFileSync(join(d, 'docs', 'TEST_MAP.md'), MAP(GATEROW.replace(/^.*$/, ''))))
  assert.notEqual(g.rc, 0, g.out.slice(-300))
  assert.match(g.out, /declares NO modules/)
})
test('E05 a module DECLARED but whose suite is absent is caught', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
    MAP('| `lib/widget.mjs` | `test/ghost.test.mjs` | 60 | missing |\n' + GATEROW)))
  assert.notEqual(g.rc, 0)
  assert.match(g.out, /NO RESOLVABLE SUITE/)
})
test('E06 a suite that reports NO count is treated as a FAILURE, not skipped', () => {
  // "A suite that will not state its count cannot be gated" — silence must never read as success.
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'widget.test.mjs'), 'console.log("hello")\n'))
  assert.notEqual(g.rc, 0, g.out.slice(-400))
  assert.match(g.out, /COUNT-UNREPORTED/)
})
test('E07 a suite that EXITS NON-ZERO fails the gate', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'widget.test.mjs'),
    'console.log("SSL2-COUNT 60")\nprocess.exit(1)\n'))
  assert.equal(g.rc, 1)
  assert.match(g.out, /failing=1/)
})
test('E08 TEST_MAP DRIFT is detected when the declared count is wrong', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
    MAP('| `lib/widget.mjs` | `test/widget.test.mjs` | 59 | off by one |\n' + GATEROW)))
  assert.notEqual(g.rc, 0)
  assert.match(g.out, /TEST_MAP DRIFT/)
  assert.match(g.out, /declares 59 tests.*reports 60/)
})
test('E09 a row with an UNPARSEABLE count fails closed', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
    MAP('| `lib/widget.mjs` | `test/widget.test.mjs` | many | prose |\n' + GATEROW)))
  assert.notEqual(g.rc, 0)
  assert.match(g.out, /no parseable count/)
})
test('E10 an UNDECLARED module is caught by the inventory reconcile', () => {
  // The glob's remaining job: declaration decides WHAT is held, the glob decides nothing may go
  // undeclared. Without this, a module could escape the floor simply by being left out of the map.
  const g = gateWith((d) => {
    writeFileSync(join(d, 'lib', 'orphan.mjs'), 'export const x = 1\n')
  })
  assert.notEqual(g.rc, 0, g.out.slice(0, 300))
  assert.match(g.out, /UNDECLARED MODULE: lib\/orphan\.mjs/)
})
test('E11 a module declared OUTSIDE lib/ and bin/ IS held to the floor (Zen finding.41)', () => {
  // The whole point of the root fix. A row for a path the old glob never scanned used to escape.
  const g = gateWith((d) => {
    writeFileSync(join(d, 'test', 'tiny.test.mjs'), 'console.log("SSL2-COUNT 7")\n')
    writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
      MAP(`${ROW}\n${GATEROW}\n| \`test/some-script.sh\` | \`test/tiny.test.mjs\` | 7 | below floor |`))
    writeFileSync(join(d, 'test', 'some-script.sh'), '#!/usr/bin/env bash\n')
  })
  assert.notEqual(g.rc, 0, g.out.slice(-500))
  assert.match(g.out, /some-script\.sh.*has 7 tests, standard is 50.*BELOW FLOOR/s)
})
test('E12 and the floor for such a row uses the same MIN as everything else', () => {
  const g = gateWith((d) => {
    writeFileSync(join(d, 'test', 'tiny.test.mjs'), 'console.log("SSL2-COUNT 7")\n')
    writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
      MAP(`${ROW}\n${GATEROW}\n| \`test/some-script.sh\` | \`test/tiny.test.mjs\` | 7 | below floor |`))
    writeFileSync(join(d, 'test', 'some-script.sh'), '#!/usr/bin/env bash\n')
  }, { SSL2_TEST_MIN: '5' })
  // MIN clamps up to 50, so 7 is still below floor — a caller cannot lower the bar to admit it.
  assert.notEqual(g.rc, 0)
  assert.match(g.out, /BELOW FLOOR/)
})
test('E13 EXPECTED_RED is an EXACT-token allowlist, not a substring match', () => {
  // I verified `dverse.test.mjs` matched `adverse.test.mjs` under `grep -qF`. A failing probe with such
  // a name would have been silently reclassified expected-red — merge-blocking but NOT failing — so an
  // unlisted red probe could ride in on a listed one's name. A fuzzy match on an allowlist is a fail-open.
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'dverse.test.mjs'),
    'console.log("SSL2-COUNT 1")\nprocess.exit(1)\n'))
  assert.equal(g.rc, 1, g.out.slice(-400))
  assert.match(g.out, /failing=1/)
  assert.equal(/expected-red=1/.test(g.out), false, 'a substring name must not inherit the carve-out')
})
test('E14 a genuinely listed expected-red probe yields PASS-WITH-BLOCKERS (rc=2), not FAIL', () => {
  // The carve-out must still work for what it is for, or the fix to E13 would be an over-tightening.
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'adverse.test.mjs'),
    'console.log("SSL2-COUNT 3")\nconsole.log("DEFECTS=3")\nprocess.exit(1)\n'))
  assert.equal(g.rc, 2, g.out.slice(-400))
  assert.match(g.out, /EXPECTED-RED/)
  assert.match(g.out, /MERGE IS BLOCKED/)
})
test('E15 a COUNTER CONTRADICTION fails the gate (probe claims defects while exiting 0)', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'liar.test.mjs'),
    'console.log("SSL2-COUNT 1")\nconsole.log("DEFECTS=3")\n'))
  assert.notEqual(g.rc, 0)
  assert.match(g.out, /COUNTER CONTRADICTION/)
  assert.match(g.out, /counter-contradictions=1/)
})
test('E16 the reverse contradiction is also caught (DEFECTS=0 while failing)', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'liar2.test.mjs'),
    'console.log("SSL2-COUNT 1")\nconsole.log("DEFECTS=0")\nprocess.exit(1)\n'))
  assert.match(g.out, /counter-contradictions=1/)
})
test('E17 a nonexistent sha REFUSES rather than gating an empty extraction', () => {
  // I hypothesised this was exploitable — `git archive | tar` checks only tar's status — and PROBED it
  // instead of reporting it: tar rejects empty input, so the guard holds. Recorded as a verified
  // NON-defect, and pinned so a future change to that pipeline cannot silently make it one.
  const d = mkdtempSync(join(tmpdir(), 'ssl2-badsha-'))
  cpSync(FIXTURE, d, { recursive: true })
  let rc = 0, out = ''
  try {
    out = execFileSync('bash', ['test/gate-from-sha.sh', 'deadbeefdeadbeef'],
      { cwd: d, encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) { rc = typeof e.status === 'number' ? e.status : -1; out = `${e.stdout ?? ''}${e.stderr ?? ''}` }
  assert.notEqual(rc, 0, 'a bad sha must never produce a green gate')
  assert.match(out, /cannot extract/)
})
test('E18 the gate reports a total of 0 for no suites only by FAILING, never passing', () => {
  const g = gateWith((d) => rmSync(join(d, 'test', 'widget.test.mjs')))
  assert.notEqual(g.rc, 0, 'zero suites is not a clean run')
})

test('E19 ZEN finding.45 — a path MENTIONED in a notes cell does not count as declared', () => {
  // The bypass: `grep -qF "$path"` searched the WHOLE map, so a module with no row and no suite passed
  // if its path appeared anywhere — including another row's free-text notes. Zen added src/sneaky.mjs,
  // mentioned it in a note, and got PASS with missing=0. THIRD substring fail-open in this one script
  // (EXPECTED_RED, the suite lookup, this), which is why the rule is worth stating: A MEMBERSHIP TEST
  // WRITTEN AS A SUBSTRING SEARCH IS NOT A MEMBERSHIP TEST. Prose is not a declaration.
  const g = gateWith((d) => {
    mkdirSync(join(d, 'src'), { recursive: true })
    writeFileSync(join(d, 'src', 'sneaky.mjs'), 'export const s = 1\n')
    writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
      MAP(`${ROW.replace(/\|$/, '')} see also src/sneaky.mjs |\n${GATEROW}`))
  })
  assert.notEqual(g.rc, 0, g.out.slice(-400))
  assert.match(g.out, /UNDECLARED MODULE: src\/sneaky\.mjs/)
})

test('E20 the refusal explains that a notes mention is prose, not a declaration', () => {
  const g = gateWith((d) => {
    mkdirSync(join(d, 'src'), { recursive: true })
    writeFileSync(join(d, 'src', 'sneaky.mjs'), 'export const s = 1\n')
  })
  assert.match(g.out, /prose, not a declaration/)
})

test('E21 a module declared in its OWN module cell is accepted (not over-refused)', () => {
  // The mirror of E19: tightening membership must not start rejecting genuine declarations.
  const g = gateWith((d) => {
    mkdirSync(join(d, 'src'), { recursive: true })
    writeFileSync(join(d, 'src', 'sneaky.mjs'), 'export const s = 1\n')
    writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
      MAP(`${ROW}\n${GATEROW}\n| \`src/sneaky.mjs\` | \`test/widget.test.mjs\` | 60 | declared properly |`))
  })
  assert.equal(/UNDECLARED MODULE: src\/sneaky\.mjs/.test(g.out), false, g.out.slice(-300))
})

// ═══ F. R39 — ONE EXACT PARSER, EXCLUSION-BASED INVENTORY, rc==0 PER SUITE ══════════════════════

test('F01 R39(1) a backticked token BEFORE the module in cell 2 does not become the module', () => {
  // Row-scoped extraction (`grep backticks | head -1` over the whole row) yielded "legacy" here. The
  // consolidated parser reads cell 2 only.
  const g = gateWith((d) => writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
    MAP('| `legacy` `lib/widget.mjs` | `test/widget.test.mjs` | 60 | f |\n' + GATEROW)))
  assert.equal(/UNDECLARED MODULE: legacy/.test(g.out), false, 'the decoy token must not be read as a module')
  assert.equal(/ORPHAN TEST_MAP ROW: declares legacy/.test(g.out), false)
})
test('F02 R39(1) a test/*.mjs token in the MODULE cell does not bind the suite', () => {
  // The fail-OPEN case from the R38 audit: a module's floor measured against a suite it does not own.
  const g = gateWith((d) => {
    writeFileSync(join(d, 'test', 'decoy.test.mjs'), 'console.log("SSL2-COUNT 3")\n')
    writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
      MAP('| `lib/widget.mjs` was test/decoy.test.mjs | `test/widget.test.mjs` | 60 | f |\n' + GATEROW))
  })
  // Bound to the real suite (60), never to the decoy (3), which would have been below the floor.
  assert.match(g.out, /widget\.test\.mjs\s+60 tests/)
})
test('F03 R39(1) the count comes from cell 4, not the first number in the row', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'docs', 'TEST_MAP.md'),
    MAP('| `lib/widget.mjs` v99 | `test/widget.test.mjs` | 60 | see 12 notes |\n' + GATEROW)))
  assert.equal(/TEST_MAP DRIFT/.test(g.out), false, 'stray digits elsewhere in the row must not be the count')
})
test('F04 R39(2) a .cjs module is in scope and must be declared', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'lib', 'sneaky.cjs'), 'module.exports = 1\n'))
  assert.match(g.out, /UNDECLARED MODULE: lib\/sneaky\.cjs/)
})
test('F05 R39(2) a .py module is in scope', () => {
  const g = gateWith((d) => { mkdirSync(join(d, 'src'), { recursive: true }); writeFileSync(join(d, 'src', 's.py'), 'x=1\n') })
  assert.match(g.out, /UNDECLARED MODULE: src\/s\.py/)
})
test('F06 R39(2) an EXTENSIONLESS executable is in scope', () => {
  // The one an allowlist can never anticipate, which is the argument for an exclusion.
  const g = gateWith((d) => { mkdirSync(join(d, 'bin'), { recursive: true }); writeFileSync(join(d, 'bin', 'tool'), '#!/usr/bin/env bash\n') })
  assert.match(g.out, /UNDECLARED MODULE: bin\/tool/)
})
test('F07 R39(2) declared non-code (a .md) stays out of scope — the exclusion is not over-broad', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'NOTES.md'), '# notes\n'))
  assert.equal(/UNDECLARED MODULE: NOTES\.md/.test(g.out), false)
})
test('F08 R39(3) a module cannot meet the floor on a suite that exited non-zero', () => {
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'widget.test.mjs'),
    'console.log("SSL2-COUNT 60")\nprocess.exit(1)\n'))
  assert.notEqual(g.rc, 0)
  assert.match(g.out, /exited rc=1 — a module cannot meet the floor on a failing suite/)
})
test('F09 caching: each suite is executed ONCE, so a second rc cannot be ignored', () => {
  // finding.47 needed a suite whose SECOND execution differed. With one execution the vector cannot be
  // expressed — the class is eliminated rather than detected.
  const tally = join(mkdtempSync(join(tmpdir(), 'ssl2-tally-')), 't')
  const g = gateWith((d) => writeFileSync(join(d, 'test', 'widget.test.mjs'),
    `import {appendFileSync} from 'node:fs'\nappendFileSync(${JSON.stringify(tally)}, 'r\\n')\nconsole.log("SSL2-COUNT 60")\n`))
  assert.equal(g.rc, 0, g.out.slice(-300))
  assert.equal(readFileSync(tally, 'utf8').trim().split('\n').length, 1, 'the suite must run exactly once')
})
test('F10 the retired reproducibility claim is gone from the PASS line', () => {
  // Caching means the gate no longer verifies reproducibility, so asserting it would be an unverified
  // boast — the class this sprint has spent itself deleting.
  //
  // CHECKED AGAINST A COMMENT-STRIPPED VIEW. This fired on my own note QUOTING the retired sentence to
  // record why it went — the FIFTH time that collision has bitten in this session (E02, D09, G01/G02,
  // the WF_CODE view, now this). A claim is a property of CODE; prose that documents a removal must
  // necessarily mention the thing removed, and an assertion that cannot tell them apart forbids
  // documenting the removal at all.
  const CODE = SRC.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n')
  assert.equal(/IS reproducible from the sha/.test(CODE), false)
  assert.match(SRC, /count derived from the commit, not the working tree/)
})
test('F11 every TEST_MAP read goes through the one parser — no site greps the map directly', () => {
  const body = SRC.slice(SRC.indexOf('map_cell()'))
  assert.equal(/grep -qF "\$path" "\$WORK\/docs\/TEST_MAP\.md"/.test(body), false)
  for (const fn of ['row_module', 'row_suite', 'row_count']) {
    assert.ok(SRC.split(fn).length > 2, `${fn} must be used, not merely defined`)
  }
})

// ═══ G. GATE-F5 — THE WORD-SPLIT BYPASS GATE-F1 CLOSED IS NOW PINNED ════════════════════════════
//
// GATE-F1 was a GATE BYPASS: the reconcile read the inventory with `for path in $INVENTORY`, so a module
// path containing a SPACE was tokenised into fragments. Choose the fragments to be paths that are
// themselves declared and the undeclared file produces no token of its own — it is not misreported, it is
// never examined, and the gate prints `GATE: PASS`.
//
// GATE-F5 is that the fix shipped with NO test. A closed bypass with no regression is a bypass waiting for
// the next refactor; the whole point of vendoring probes here (see the header) is that a fix which lives
// only in a commit message decays. The G-series is the executable form of GATE-F1.

const SPACE_PATH = 'lib/x.mjs y.mjs'

/**
 * Plant the bypass: two DECLARED fragment paths plus one UNDECLARED file whose name is their
 * concatenation. Verified against real git before it was written — `ls-tree -r --name-only` emits such a
 * path RAW (unquoted), which is precisely why the unquoted expansion could split it.
 */
function plantSpaceNamedModule(d) {
  writeFileSync(join(d, 'lib', 'x.mjs'), 'export const x = 1\n')
  writeFileSync(join(d, 'y.mjs'), 'export const y = 1\n')
  writeFileSync(join(d, SPACE_PATH), 'export const undeclared = 1\n')
  writeFileSync(join(d, 'docs', 'TEST_MAP.md'), MAP(
    `${ROW}\n${GATEROW}\n`
    + '| `lib/x.mjs` | `test/widget.test.mjs` | 60 | word-split fragment 1 |\n'
    + '| `y.mjs` | `test/widget.test.mjs` | 60 | word-split fragment 2 |'))
}

/** Restore the PRE-GATE-F1 reconcile in the fixture's COPY of the gate — the real script is untouched. */
function withWordSplitReconcile(d) {
  const path = join(d, 'test', 'gate-from-sha.sh')
  const src = readFileSync(path, 'utf8')
  const start = src.indexOf('while IFS= read -r path; do')
  const END = '\nGATE_F1_INVENTORY\n'
  const end = src.indexOf(END, start) + END.length
  assert.ok(start > 0 && end > start, 'the reconcile loop must be locatable, or the mutation proves nothing')
  const preFix = [
    'for path in $INVENTORY; do',
    '  if ! printf \'%s\\n\' "$DECLARED_MODULES" | /usr/bin/grep -Fxq -- "$path"; then',
    '    echo "  UNDECLARED MODULE: $path exists in $RESOLVED but has no docs/TEST_MAP.md module-cell row"',
    '    missing=$((missing + 1))',
    '  fi',
    'done',
    ''].join('\n')
  writeFileSync(path, src.slice(0, start) + preFix + src.slice(end))
}

const gSpace = gateWith(plantSpaceNamedModule)
const spaceUndeclared = gSpace.out.match(/^ *UNDECLARED MODULE: .*$/gm) ?? []

test('G01 GATE-F1 REGRESSION — a space-named undeclared module is CAUGHT, not split into declared parts', () => {
  assert.notEqual(gSpace.rc, 0, gSpace.out.slice(-600))
  assert.match(gSpace.out, /UNDECLARED MODULE: lib\/x\.mjs y\.mjs exists/)
})

test('G02 MUTATION PROOF — the pre-GATE-F1 loop passes the SAME tree clean, so G01 is not vacuous', () => {
  // Without this, G01 could pass for any reason at all and nobody would learn it had stopped testing the
  // bypass. Two vacuous self-referential tests were deleted this same hunt (GATE-F6); a regression that
  // cannot be shown to fail against the defect is the artifact that replaced them, not an improvement.
  const g = gateWith((d) => { plantSpaceNamedModule(d); withWordSplitReconcile(d) })
  assert.equal(g.rc, 0, `the bypass must reproduce under the old loop:\n${g.out.slice(-600)}`)
  assert.equal(/UNDECLARED MODULE/.test(g.out), false,
    'the old loop must see NOTHING undeclared — that silence is the defect')
  assert.match(g.out, /^GATE: PASS/m, 'and it must print PASS, which is what made it a bypass rather than a miscount')
})

test('G03 exactly ONE module is reported, and it is the space-named one (no over-refusal)', () => {
  // The mirror of E21: tightening membership must not start rejecting the genuine fragment declarations.
  assert.equal(spaceUndeclared.length, 1, `expected only the space path, got:\n${spaceUndeclared.join('\n')}`)
  assert.match(spaceUndeclared[0], /lib\/x\.mjs y\.mjs/)
})

test('G04 the word-split shape is gone from the script itself, not merely out-competed', () => {
  // Checked against a COMMENT-STRIPPED view: the GATE-F1 scar note at the fix site QUOTES the old
  // `for path in $INVENTORY` to record what went wrong. The sixth time that collision has bitten in this
  // session (F10 lists five) — a claim is a property of CODE, and prose documenting a removal must name
  // the thing removed.
  const CODE = SRC.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n')
  assert.equal(/for path in \$INVENTORY/.test(CODE), false, 'an unquoted expansion re-opens the bypass')
  assert.match(CODE, /while IFS= read -r path; do/)
  assert.match(CODE, /grep -Fxq -- "\$path"/)
})

test('G05 GATE-F7 — no shell variable in this script is READ before it is ASSIGNED', () => {
  // The defect this generalises: a union loop consumed $DECLARED_MODULES ~20 lines above the line that
  // assigns it, so it iterated an empty string on every run since it was written. It was deleted (the
  // union could never affect a verdict, and repairing the ordering would have moved the gate fail-open),
  // but deleting one instance does not stop the next.
  //
  // Asserting the CLASS instead: for each variable the script assigns at top level, its first read must
  // not precede its first assignment. This is the check that would have caught GATE-F7 on the day it
  // landed. Comment lines are stripped first — the scar note above quotes the very variable it describes,
  // and an assertion that cannot tell code from prose forbids documenting the removal (the F10 scar).
  const CODE = SRC.split('\n').filter((l) => !l.trimStart().startsWith('#'))
  const assignedAt = new Map()
  CODE.forEach((line, i) => {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=/)
    if (m && !assignedAt.has(m[1])) assignedAt.set(m[1], i)
  })
  const offenders = []
  for (const [name, assignLine] of assignedAt) {
    const firstRead = CODE.findIndex((line, i) => i < assignLine
      && new RegExp(`\\$\\{?${name}\\b`).test(line))
    if (firstRead !== -1) offenders.push(`${name}: read at line ${firstRead + 1}, assigned at ${assignLine + 1}`)
  }
  assert.deepEqual(offenders, [], `use-before-assignment reads an EMPTY value and fails silently:\n${offenders.join('\n')}`)
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`gate-config.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('gate-config.test.mjs OK — an unevaluatable threshold refuses the gate instead of lowering it')
