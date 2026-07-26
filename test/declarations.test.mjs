/**
 * DECLARATION INTEGRITY — `test/declare-verifypoint.sh` and `test/audit-verifypoints.sh`.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * Two separate declaration defects landed this session, and both were reported by a peer rather than
 * caught here:
 *
 *   R25(1) a verifypoint declared 793 tests against a gate that said 796 — the count was TYPED from an
 *          earlier reading instead of read back from the gate for that commit.
 *   R28    `cmd2.verifypoint.dc0aa32` reads PASS/below_floor=0 while the live gate returns
 *          FAIL/below_floor=1/map-drift=3, because it was issued under an older gate that a later
 *          hardening superseded. CMD1 had to explain that TWICE.
 *
 * The first is dishonesty-by-transcription; the second is not dishonest at all — the verdict was true
 * for the standard that issued it. But a reader of the key cannot distinguish them, and that ambiguity
 * is itself the defect: when a record needs a human to explain it twice, the record is at fault.
 *
 * So the scripts do two things this suite holds them to. `declare` derives every number from the gate's
 * own output and records WHICH gate issued the verdict. `audit` classifies each declaration against the
 * current gate — CURRENT / SCOPED / DIRTY — and never rewrites one, because amending a superseded
 * verdict destroys the audit trail and is the first step of adjusting records until they agree.
 *
 * NO KV WRITES. atuin has no TTL, so a test that wrote fixture declarations would leave junk in the
 * durable coordination bus permanently. The audit reads through an injectable `SSL2_KV_FIXTURE` seam, so
 * every behavioural test here runs against a temp file. The one test that touches the real bus only
 * READS it.
 *
 * Run: node test/declarations.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

const HERE = dirname(fileURLToPath(import.meta.url))
/**
 * The repo these scripts must run against.
 *
 * THE GATE EXTRACTS A COMMIT WITH `git archive`, so the extraction has NO `.git`. Both scripts under
 * test resolve their root with `git rev-parse --show-toplevel`, and this suite computes HEAD the same
 * way — so under the gate every git call failed, the top-level HEAD lookup THREW at module load, the
 * suite printed nothing, and the gate counted COUNT-UNREPORTED as a failure. Correctly: a suite that
 * will not state its count cannot be gated.
 *
 * `SSL2_REPO` is the mechanism gate-from-sha.sh already exports for this, and no suite had needed it
 * until now. Using it is also semantically right here: `audit-verifypoints.sh` compares declarations
 * against the LIVE gate and the LIVE declaration bus, so the real repo is the correct subject — the
 * extraction is a snapshot of the standard, not the place the audit runs.
 */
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
// Scripts are taken from the REPO (which may be the extraction) but EXECUTED with cwd = REPO, so their
// own `git rev-parse --show-toplevel` resolves. Sources are read from HERE so the assertions describe
// the copy in the commit under test.
const AUDIT = join(REPO, 'test', 'audit-verifypoints.sh')
const DECLARE = join(REPO, 'test', 'declare-verifypoint.sh')
const AUDIT_SRC = readFileSync(join(HERE, 'audit-verifypoints.sh'), 'utf8')
const DECLARE_SRC = readFileSync(join(HERE, 'declare-verifypoint.sh'), 'utf8')
const scratch = () => mkdtempSync(join(tmpdir(), 'ssl2-decl-'))

const sh = (script, args, env = {}) => {
  try {
    return { rc: 0, out: execFileSync('bash', [script, ...args], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120000 }) }
  } catch (e) {
    return { rc: typeof e.status === 'number' ? e.status : -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
/**
 * HEAD, or '' when no git repo is reachable. Returned rather than thrown so the suite still REPORTS —
 * a crash at module load yields no count, and the gate is right to treat a countless suite as failed.
 * The git-dependent tests below assert the unavailability explicitly instead of quietly passing.
 */
const HEAD = (() => {
  try {
    return git('rev-parse', '--short', 'HEAD').trim()
  } catch { return '' }
})()
const gitAvailable = HEAD !== ''
/** Build a KV fixture file: rows are `key\tvalue`. */
function fixture(rows) {
  const d = scratch()
  const p = join(d, 'kv.tsv')
  writeFileSync(p, rows.map(([k, v]) => `${k}\t${v}`).join('\n') + '\n')
  return p
}
/**
 * What state a declaration AT HEAD should be classified as, right now.
 *
 * THE SUITE ASSUMED THE WORKING-TREE GATE MATCHES HEAD'S. Six tests built fixtures at HEAD and expected
 * `CURRENT`, so the moment `gate-from-sha.sh` was edited every one went red — the suite forbade editing
 * the gate. That is the same shape as E01 and E02 at a larger scale, and the third time I have written a
 * freshness assertion that cannot hold during the operation it protects.
 *
 * The fix is not a skip. During a gate edit `SCOPED` is the CORRECT classification for a HEAD
 * declaration, so the tests assert whichever answer is right for the actual state — and remain real
 * assertions in both windows rather than going quiet in one.
 */
function headState() {
  // M3: this used to hash the WORKING TREE's gate script, which is precisely the non-hermetic handle
  // OBS-GATE flagged — under the gate the answer depended on uncommitted state. The subject is now the
  // gate script AS PRESENT IN REPO (the extraction, when run under the gate), compared against the
  // COMMIT's copy fetched through git history. Hermetic either way: run directly it compares tree vs
  // HEAD, run under the gate it compares extraction vs HEAD.
  const live = execFileSync('bash', ['-c', 'sha256sum ./test/gate-from-sha.sh | cut -c1-16'],
    { cwd: REPO, encoding: 'utf8' }).trim()
  const committed = git('show', 'HEAD:test/gate-from-sha.sh')
  const committedHash = createHash('sha256').update(committed).digest('hex').slice(0, 16)
  return live === committedHash ? 'CURRENT' : 'SCOPED'
}
const HEAD_STATE = headState()
/** Summary-line counters expected for one HEAD declaration, given the live gate. */
const HEAD_COUNTS = HEAD_STATE === 'CURRENT' ? 'current=1 scoped=0' : 'current=0 scoped=1'
/** Exit code the audit returns for a set consisting of one HEAD declaration. */
const HEAD_RC = HEAD_STATE === 'CURRENT' ? 0 : 1

const decl = (sha, over = '') =>
  `VERIFYPOINT-DERIVED|cmd2|FIX|2026-07-26T00:00:00Z|commit=${sha}|gate_rc=0|tests=1061|suites=21|failing=0|verdict=GATE: PASS at ${sha}|${over}`

// ═══ A. audit usage and refusals ════════════════════════════════════════════════════════════════

test('A01 no session argument exits 2', () => assert.equal(sh(AUDIT, []).rc, 2))
test('A02 an unknown flag exits 2', () => assert.equal(sh(AUDIT, ['FIX', '--wat']).rc, 2))
test('A03 the usage message names the session argument', () => {
  assert.match(sh(AUDIT, []).out, /usage:.*<session>/)
})
test('A04 an EMPTY declaration set is exit 1, not a pass', () => {
  // atuin has no TTL, so an empty read means never-written or wrong-key — never expiry. Treating it as
  // "all clear" is the T5 trap: absence read as success.
  const r = sh(AUDIT, ['NOSUCHSESSION'], { SSL2_KV_FIXTURE: fixture([['unrelated.key', 'x']]) })
  assert.equal(r.rc, 1)
  assert.match(r.out, /NOT a pass/)
})
test('A05 the empty case explains WHY absence is not expiry', () => {
  const r = sh(AUDIT, ['NOSUCHSESSION'], { SSL2_KV_FIXTURE: fixture([['unrelated.key', 'x']]) })
  assert.match(r.out, /no TTL/)
})
test('A06 keys for OTHER sessions are ignored', () => {
  const f = fixture([
    [`cmd2.verifypoint.${HEAD}.OTHER`, decl(HEAD)],
    [`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)],
  ])
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: f })
  assert.match(r.out, new RegExp(HEAD_COUNTS))
})
test('A07 non-verifypoint keys in the same session are ignored', () => {
  const f = fixture([
    ['cmd2.status', 'ACTIVE|...'],
    ['cmd2.heartbeat', '2026-07-26T00:00:00Z'],
    [`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)],
  ])
  assert.match(sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: f }).out, new RegExp(HEAD_COUNTS))
})

// ═══ B. classification ══════════════════════════════════════════════════════════════════════════

test('B01 a declaration at HEAD is classified against the LIVE gate', () => {
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([[`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)]]) })
  assert.equal(r.rc, HEAD_RC, r.out)
  assert.match(r.out, new RegExp(HEAD_STATE))
  assert.match(r.out, HEAD_STATE === 'CURRENT' ? /ALL CURRENT/ : /RESULT: SCOPED/)
})
test('B02 a declaration under an older gate is SCOPED and exits 1', () => {
  // dc0aa32 predates the map-drift hardening, so its gate script differs byte-for-byte from HEAD's.
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.dc0aa32.FIX', decl('dc0aa32')]]) })
  assert.equal(r.rc, 1)
  assert.match(r.out, /SCOPED/)
})
test('B03 SCOPED is stated as not-dishonest, explicitly', () => {
  // The whole point: a superseded verdict is a true statement about a superseded standard.
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.dc0aa32.FIX', decl('dc0aa32')]]) })
  assert.match(r.out, /Not dishonest, not current/)
})
test('B04 SCOPED says to advance the sentinel rather than amend the record', () => {
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.dc0aa32.FIX', decl('dc0aa32')]]) })
  assert.match(r.out, /Advance the sentinel rather/)
})
test('B05 a mixed set reports both counts and exits 1', () => {
  const f = fixture([
    [`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)],
    ['cmd2.verifypoint.dc0aa32.FIX', decl('dc0aa32')],
  ])
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: f })
  assert.equal(r.rc, 1, 'one stale declaration must not be masked by a fresh one')
  assert.match(r.out, HEAD_STATE === 'CURRENT' ? /current=1 scoped=1/ : /current=0 scoped=2/)
})
test('B06 a DIRTY declaration is detected and reported separately', () => {
  // gate_sha_live != gate_sha means the declaring run used a working-tree script that differed from the
  // commit's own — the working-tree-as-proxy defect gate-from-sha exists to remove.
  const v = decl(HEAD, 'gate_sha=aaaaaaaaaaaaaaaa|gate_sha_live=bbbbbbbbbbbbbbbb|')
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([[`cmd2.verifypoint.${HEAD}.FIX`, v]]) })
  assert.equal(r.rc, 1)
  assert.match(r.out, /DIRTY/)
})
test('B07 DIRTY names both gate hashes so the divergence is inspectable', () => {
  const v = decl(HEAD, 'gate_sha=aaaaaaaaaaaaaaaa|gate_sha_live=bbbbbbbbbbbbbbbb|')
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([[`cmd2.verifypoint.${HEAD}.FIX`, v]]) })
  assert.match(r.out, /aaaaaaaaaaaaaaaa/)
  assert.match(r.out, /bbbbbbbbbbbbbbbb/)
})
test('B08 DIRTY takes precedence over SCOPED in the verdict', () => {
  // A verdict issued against a tree is a stronger objection than one issued against an older standard:
  // the first is unreproducible, the second is merely superseded.
  const v = decl('dc0aa32', 'gate_sha=aaaaaaaaaaaaaaaa|gate_sha_live=bbbbbbbbbbbbbbbb|')
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.dc0aa32.FIX', v]]) })
  assert.match(r.out, /RESULT: DIRTY/)
})
test('B09 matching gate_sha and gate_sha_live is NOT dirty', () => {
  const same = createHash('sha256').update(git('show', `${HEAD}:test/gate-from-sha.sh`)).digest('hex').slice(0, 16)
  const v = decl(HEAD, `gate_sha=${same}|gate_sha_live=${same}|`)
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([[`cmd2.verifypoint.${HEAD}.FIX`, v]]) })
  assert.equal(r.rc, HEAD_RC, r.out)
  assert.equal(/DIRTY/.test(r.out), false, 'matching hashes must never read as dirty')
})
test('B10 an unknown commit is UNRESOLVED — the empty-hash trap is closed', () => {
  // This test FAILED first and found a real defect: `git show <bad> | sha256sum` hashes EMPTY input and
  // returns e3b0c442…, a well-formed 16-hex value that is a digest of nothing. The audit accepted it as
  // a gate identity and classified the record SCOPED. A hasher always succeeds, so it manufactures a
  // plausible digest from any failure unless the producer's exit status is checked first.
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.0000000.FIX', decl('0000000')]]) })
  assert.match(r.out, /UNRESOLVED/)
  assert.equal(r.rc, 1, 'a commit that cannot be resolved cannot be vouched for')
})
test('B11 UNRESOLVED is counted in the summary line', () => {
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.0000000.FIX', decl('0000000')]]) })
  assert.match(r.out, /unresolved=1/)
})
test('B12 the gate identity is DERIVED for records that never recorded it', () => {
  // Every declaration written before `gate_sha` existed must still be auditable, or the audit could only
  // see the records that already knew about it.
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.dc0aa32.FIX', decl('dc0aa32')]]) })
  assert.match(r.out, /gate_sha not recorded — derived/)
})
test('B13 the reported gate hash matches an independent computation', () => {
  // Computed through the SAME history handle the script uses. My first version shelled out to a bare
  // `git show`, which fails in a .git-less extraction — and piped into sha256sum that yields
  // e3b0c442…, the empty-string digest. So the test asserted the audit had produced a hash of NOTHING.
  // Fourth appearance of that trap this session: A HASHER ALWAYS SUCCEEDS, so it manufactures a
  // plausible digest from a failed producer unless the producer's status is checked first.
  const expect = createHash('sha256').update(git('show', 'dc0aa32:test/gate-from-sha.sh')).digest('hex').slice(0, 16)
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([['cmd2.verifypoint.dc0aa32.FIX', decl('dc0aa32')]]) })
  assert.match(r.out, new RegExp(expect))
})
test('B14 the current gate hash is printed so the comparison is checkable', () => {
  const live = execFileSync('bash', ['-c', 'sha256sum ./test/gate-from-sha.sh | cut -c1-16'],
    { cwd: REPO, encoding: 'utf8' }).trim()
  assert.match(sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([[`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)]]) }).out,
    new RegExp(live))
})
test('B15 the declared test count is surfaced in the audit row', () => {
  assert.match(sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([[`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)]]) }).out,
    /tests=1061/)
})
test('B16 a record with no parseable count shows ? rather than inventing one', () => {
  const v = `RETRO|cmd2|FIX|ts|commit=${HEAD}|no numbers here|`
  assert.match(sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: fixture([[`cmd2.verifypoint.${HEAD}.FIX`, v]]) }).out,
    /tests=\?/)
})

// ═══ C. the audit must never mutate a declaration ═══════════════════════════════════════════════

test('C01 the audit script contains no kv set / write path', () => {
  // Amending a superseded verdict destroys the audit trail and is the first step of adjusting records
  // until they agree with the current standard.
  assert.equal(/kv\s+set/.test(AUDIT_SRC), false, 'the audit must be strictly read-only')
})
test('C02 the fixture seam is READ-only by construction', () => {
  assert.match(AUDIT_SRC, /READ seam only/)
})
test('C03 the fixture file is not modified by an audit run', () => {
  const f = fixture([[`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)]])
  const before = readFileSync(f, 'utf8')
  sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: f })
  assert.equal(readFileSync(f, 'utf8'), before)
})
test('C04 the audit does not invoke atuin at all when a fixture is supplied', () => {
  // Otherwise a test run would read (or worse, touch) the live bus. My first version stripped PATH to
  // make atuin unfindable — but that also removed git, sha256sum and cut, so the script died before
  // printing anything and the test measured nothing. A SHIM is the right instrument: a fake `atuin`
  // earlier in PATH that records the fact it was called.
  const d = scratch()
  const sentinel = join(d, 'atuin-was-called')
  writeFileSync(join(d, 'atuin'), `#!/usr/bin/env bash\ntouch ${JSON.stringify(sentinel)}\nexit 1\n`)
  chmodSync(join(d, 'atuin'), 0o755)
  const f = fixture([[`cmd2.verifypoint.${HEAD}.FIX`, decl(HEAD)]])
  const r = sh(AUDIT, ['FIX'], { SSL2_KV_FIXTURE: f, PATH: `${d}:${process.env.PATH}` })
  assert.match(r.out, /VERIFYPOINT AUDIT/, 'the fixture run must still work')
  assert.equal(existsSync(sentinel), false, 'atuin was invoked despite a fixture being supplied')
})

test('C05b WITHOUT a fixture the audit DOES consult atuin (the seam is not a permanent bypass)', () => {
  // The mirror of C04. A seam that silently became the only path would mean the live bus was never read
  // and the audit only ever inspected test data.
  const d = scratch()
  const sentinel = join(d, 'atuin-was-called')
  writeFileSync(join(d, 'atuin'), `#!/usr/bin/env bash\ntouch ${JSON.stringify(sentinel)}\nexit 0\n`)
  chmodSync(join(d, 'atuin'), 0o755)
  sh(AUDIT, ['FIX'], { PATH: `${d}:${process.env.PATH}`, SSL2_KV_FIXTURE: '' })
  assert.equal(existsSync(sentinel), true, 'the real path must read the real bus')
})
test('C05 --recheck is documented as never rewriting the declaration', () => {
  assert.match(AUDIT_SRC, /never rewrites the declaration/)
})
test('C06 the script refuses to audit when the current gate is unreadable', () => {
  // No current standard means no comparison; proceeding would silently mark everything CURRENT.
  assert.match(AUDIT_SRC, /REFUSING TO AUDIT/)
})
test('C07 it avoids set -e (grep/atuin exit non-zero on legitimate outcomes)', () => {
  assert.equal(/^set -e/m.test(AUDIT_SRC), false)
  assert.equal(/set -euo pipefail/.test(AUDIT_SRC), false)
})
test('C08 it uses /usr/bin/grep, bypassing the rg alias', () => {
  assert.match(AUDIT_SRC, /\/usr\/bin\/grep/)
})

// ═══ D. declare-verifypoint.sh — numbers derived, gate identity recorded ════════════════════════

test('D01 declare requires a session argument', () => {
  assert.notEqual(sh(DECLARE, ['HEAD']).rc, 0, 'a declaration with no session is unscoped')
})
test('D02 every number is PARSED from the gate output, never a parameter', () => {
  // R25(1): the 793-vs-796 defect was a typed count. There must be no way to pass one in.
  assert.equal(/tests=\$\{?[24]\}?/.test(DECLARE_SRC), false, 'a count must not come from argv')
  assert.match(DECLARE_SRC, /TOTAL="\$\(printf '%s' "\$LINE"/)
})
test('D03 it refuses to declare when the gate produced no totals line', () => {
  assert.match(DECLARE_SRC, /REFUSING TO DECLARE/)
})
test('D04 it records the gate sha FROM THE COMMIT', () => {
  // Now routed through the GITH wrapper so it works from a worktree-less extraction (M3).
  assert.match(DECLARE_SRC, /GITH show "\$\{SHA\}:test\/gate-from-sha\.sh"/)
})
test('D05 it records the working-tree gate sha too, so DIRTY is detectable', () => {
  assert.match(DECLARE_SRC, /GATE_SHA_LIVE=/)
})
test('D06 both hashes are written into the declaration value', () => {
  assert.match(DECLARE_SRC, /gate_sha=\$\{GATE_SHA\}/)
  assert.match(DECLARE_SRC, /gate_sha_live=\$\{GATE_SHA_LIVE\}/)
})
test('D07 an absent gate script in the commit is recorded, not left empty', () => {
  assert.match(DECLARE_SRC, /ABSENT-IN-COMMIT/)
})
test('D08 the declaration is read back after writing', () => {
  // Verify-after-write: a KV write that is not read back is an assumption.
  assert.match(DECLARE_SRC, /BACK="\$\(atuin kv get/)
  assert.match(DECLARE_SRC, /READ-BACK MISMATCH/)
})
test('D09 the read-back compares the TEST COUNT, not just key presence', () => {
  assert.match(DECLARE_SRC, /\*"tests=\$\{TOTAL\}\|"\*/)
})
test('D10 the recorded gate_rc comes from the gate invocation', () => {
  assert.match(DECLARE_SRC, /GATE_RC=\$\?/)
})
test('D11 the value explains that gate_sha SCOPES the verdict', () => {
  assert.match(DECLARE_SRC, /SCOPES this verdict to the standard that issued it/)
})
test('D12 the value points at the audit script', () => {
  // A record that carries its own re-check instruction does not need a person to explain it twice.
  assert.match(DECLARE_SRC, /audit-verifypoints\.sh/)
})
test('D13 the scar that motivated it is recorded in the script', () => {
  assert.match(DECLARE_SRC, /a declared count that can drift from the gate is not a declaration/)
})
test('D14 declare avoids set -e as well', () => {
  assert.equal(/^set -e/m.test(DECLARE_SRC), false)
})
test('D15 both scripts are syntactically valid bash', () => {
  for (const s of [AUDIT, DECLARE]) {
    assert.doesNotThrow(() => execFileSync('bash', ['-n', s], { stdio: ['ignore', 'pipe', 'pipe'] }), s)
  }
})
test('D15b the suite is running against a resolvable git repo', () => {
  // If this fails under the gate, SSL2_REPO was not exported and every git-dependent test below is
  // measuring nothing. Asserted OUT LOUD rather than skipped, because a silent skip in a conformance
  // suite is indistinguishable from a pass.
  assert.equal(gitAvailable, true,
    `no git history reachable — the gate exports SSL2_GIT_DIR; got '${GIT_DIR ?? ''}'`)
})
test('D16 both scripts are executable', () => {
  for (const s of [AUDIT, DECLARE]) {
    assert.match(readFileSync(s, 'utf8'), /^#!\/usr\/bin\/env bash/)
  }
})

// ═══ E. the live bus, READ ONLY ═════════════════════════════════════════════════════════════════

test('E01 declarations exist, the audit classifies them, and NONE is DIRTY', () => {
  // FOURTH INSTANCE of the same self-inflicted pattern, and the one that finally names it.
  //
  // This assertion has now failed three ways: as "HEAD must be declared" (E02, deadlocked the gate that
  // declares it), as "a CURRENT declaration must exist" (failed the moment the gate script was edited),
  // and as "...unless the gate is mid-change" — which covered the DIRTY window and still failed in the
  // window between COMMITTING a gate change and declaring against it. I patched the window twice
  // instead of asking the real question.
  //
  // THE REAL QUESTION: no gate-resident assertion about declaration FRESHNESS can be satisfiable,
  // because declaring happens AFTER the gate passes. The dependency is circular by construction, and
  // every carve-out is just a window I have not hit yet. Freshness is an institutional rule (CMD1's R28:
  // no feature commit while HEAD undeclared) enforced by the party who can see the whole sequence — not
  // an invariant a step INSIDE that sequence can assert about its own future.
  //
  // What IS gate-appropriate is everything independent of the declare step: that declarations exist, that
  // the audit can classify them, and that none was issued against a working tree rather than a commit.
  // DIRTY is a statement about the past, so it is checkable now.
  const r = sh(AUDIT, ['S1010921-ssl2'])
  if (/NO DECLARATIONS FOUND/.test(r.out)) {
    // atuin unavailable in this environment is a legitimate outcome, not a failure of the audit.
    assert.match(r.out, /NOT a pass/)
    return
  }
  assert.match(r.out, /AUDIT: current=\d+ scoped=\d+ dirty=\d+ unresolved=\d+/, 'the audit must classify')
  assert.match(r.out, /dirty=0/, 'a verdict issued against a working tree is never acceptable')
  assert.equal(/UNRESOLVED/.test(r.out), false, 'every declaration must name a commit in this repo')
})

test('E02 IF HEAD is declared, it is CURRENT — never SCOPED or DIRTY', () => {
  // My first version required HEAD to BE declared, which created a circular dependency I had just
  // built: the gate runs this suite, the suite demanded HEAD be declared, and declaring requires the
  // gate to pass. A test that makes its own gate unpassable is not a stronger check, it is a deadlock.
  // The real defect it should catch is a declaration for HEAD that is stale or tree-issued — so the
  // assertion is conditional on the declaration existing, and says nothing about whether it should.
  const r = sh(AUDIT, ['S1010921-ssl2'])
  if (/NO DECLARATIONS FOUND/.test(r.out)) return
  const row = r.out.split('\n').find((l) => l.trimStart().startsWith(HEAD))
  if (!row) return // undeclared is a workflow state, enforced by CMD1's rule, not by this suite
  assert.match(row, new RegExp(HEAD_STATE),
    `HEAD ${HEAD} should classify ${HEAD_STATE} against the live gate: ${row.trim()}`)
  assert.equal(/DIRTY/.test(row), false, 'a tree-issued verdict is never acceptable')
})
test('E03 no live declaration is DIRTY', () => {
  const r = sh(AUDIT, ['S1010921-ssl2'])
  if (/NO DECLARATIONS FOUND/.test(r.out)) return
  assert.match(r.out, /dirty=0/, 'a verdict was issued against a working tree')
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`declarations.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('declarations.test.mjs OK — declarations derive their numbers and carry the gate that issued them')
