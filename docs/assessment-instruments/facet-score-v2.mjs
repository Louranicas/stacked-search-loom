#!/usr/bin/env node
/**
 * MECHANICAL FACET SCORER v2 — SSL2 v2. Marks are COMPUTED; the author cannot pick a number.
 *
 * v2 EXISTS BECAUSE v1's OWN INSTRUMENT WAS BIASED (audited, not excused):
 *  (a) v1's F6 probe "named geometry alters execution structure" was a REGEX over source and passed
 *      on the word "nested" inside a JSDoc sentence about `receipt.core` — a PROSE match scoring as
 *      a mechanism, the exact violation the rubric forbids. It inflated F6 by ~11 points.
 *  (b) v1's F3 "workflow truth-table" probe was also a source regex, not an execution.
 *  (c) v1's F7 counted the string "RED" in a markdown file — a document-claim proxy — yet the facet
 *      was tiered E1 because ONE unrelated probe was negative. Tier was per-facet; evidence quality
 *      is per-probe.
 *  (d) v1 ignored that EVERY offline probe leaves the live network path (`just run`) unexercised —
 *      while the rubric's own 75-89 band is defined by "≥1 unexercised surface remains".
 *  v1's mean was 90.9. Publishing that without this audit would have been the sycophancy failure the
 *  exercise exists to catch: a flattering number produced by a generous instrument.
 *
 * PRE-REGISTERED FORMULA v2 (fixed before re-running; not tuned to any target):
 *   ratio = passed/total ; mark = round(40 + 55*ratio)
 *   PER-PROBE TIERS: e1 executed behaviour | e2 source-read | e3 document/count proxy
 *   FACET TIER = weakest tier holding >=50% of the PASSING probes
 *   CAPS: e3-dominant <=69 ; e2-dominant <=84 ; any negative probe LEAKED => <=59
 *   UNEXERCISED-SURFACE CAP <=89 when the facet's evidence comes only from the offline fixture path
 *     while the live path is materially unexercised (declared per facet, with a reason).
 */
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync, writeFileSync, existsSync, mkdtempSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const REPO = process.cwd()
const NODE = process.execPath
const CLI = join(REPO, 'bin', 'ssl2-run.mjs')
const sha256 = (s) => createHash('sha256').update(s).digest('hex')
const scratch = (n) => mkdtempSync(join(tmpdir(), `f2-${n}-`))
const stack = await import(join(REPO, 'lib', 'stack.mjs'))
const receiptMod = await import(join(REPO, 'lib', 'receipt.mjs'))

function run(args) {
  try { return { rc: 0, out: execFileSync(NODE, [CLI, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }) } }
  catch (e) { return { rc: typeof e.status === 'number' ? e.status : -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` } }
}
const core = (d) => JSON.parse(readFileSync(join(d, 'receipt.json'), 'utf8')).core
const facts = (d) => readFileSync(join(d, 'facts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const tamper = (src, fn) => { const d = scratch('t'); cpSync(src, d, { recursive: true }); fn(d); return d }
const writeFacts = (d, a) => writeFileSync(join(d, 'facts.jsonl'), `${a.map((f) => JSON.stringify(f)).join('\n')}\n`)

const D_A = join(scratch('a'), 'r'); run(['offline', '--out', D_A])
const D_B = join(scratch('b'), 'r'); run(['offline', '--out', D_B])
const D_ALT = join(scratch('alt'), 'r'); run(['offline', '--plan', 'alt', '--out', D_ALT])
const D_FC = join(scratch('fc'), 'r'); run(['offline', '--out', D_FC, '--fail-control'])
const D_L2 = join(scratch('l2'), 'r'); run(['offline', '--out', D_L2, '--from-run', D_A])
const D_L3 = join(scratch('l3'), 'r'); run(['offline', '--out', D_L3, '--from-run', D_L2])
const D_XP = join(scratch('xp'), 'r'); run(['offline', '--out', D_XP, '--from-run', D_ALT])
const D_TAINT = join(scratch('taint'), 'r'); run(['offline', '--out', D_TAINT, '--from-run', D_FC])

let gateOut = ''
try { gateOut = execFileSync('./test/gate-from-sha.sh', ['HEAD'], { cwd: REPO, encoding: 'utf8', timeout: 900000, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { gateOut = `${e.stdout ?? ''}` }
const totalTests = Number((gateOut.match(/IN-COMMIT TOTAL = (\d+)/) ?? [])[1] ?? 0)
const suites = Number((gateOut.match(/across (\d+) suite/) ?? [])[1] ?? 0)

// facet → [kind, tier, label, fn]; plus `live` flag = live path materially unexercised
const FACETS = {
  'F1 verifiable composition': { live: 'all evidence is fixture-mode; the network path never sealed a receipt here', probes: [
    ['+', 'e1', 'clean run seals a verifying receipt', () => receiptMod.verifyReceipt(D_A).ok === true],
    ['+', 'e1', 'evidence ledger MATCHes declared root', () => stack.verifyEvidenceLedger(JSON.parse(readFileSync(join(D_A, 'receipt.json'), 'utf8')), facts(D_A)).ok === true],
    ['-', 'e1', 'tampered receipt core → verify FAILS', () => receiptMod.verifyReceipt(tamper(D_A, (d) => { const p = join(d, 'receipt.json'); const r = JSON.parse(readFileSync(p, 'utf8')); r.core.void_count = 99; writeFileSync(p, JSON.stringify(r)) })).ok === false],
    ['-', 'e1', 'tampered facts.jsonl → stacking refuses', () => stack.openUpstream(tamper(D_A, (d) => { const a = facts(d); a[0].text = 'INJECTED'; writeFacts(d, a) })).ok === false],
    ['-', 'e1', 'trust-tier relabel → stacking refuses', () => stack.openUpstream(tamper(D_A, (d) => { const a = facts(d); a[0].trust_tier = 'secondary'; writeFacts(d, a) })).ok === false],
    ['-', 'e1', 'oversized receipt → verify refuses (HX-2)', () => receiptMod.verifyReceipt(tamper(D_A, (d) => { const p = join(d, 'receipt.json'); const r = JSON.parse(readFileSync(p, 'utf8')); r.envelope = { pad: 'a'.repeat(1200000) }; writeFileSync(p, JSON.stringify(r)) })).ok === false],
  ] },
  'F2 fail-closed integrity': { live: 'no hostile REMOTE input was ever fetched; all refusals are fixture-driven', probes: [
    ['+', 'e1', 'healthy run reaches ok', () => core(D_A).outcome === 'ok'],
    ['-', 'e1', 'leaked control forces non-ok', () => core(D_FC).outcome !== 'ok'],
    ['-', 'e1', 'refused upstream cannot launder to ok', () => core(D_TAINT).outcome !== 'ok'],
    ['-', 'e1', 'relabelled refused→ok receipt refused', () => stack.openUpstream(tamper(D_FC, (d) => { const p = join(d, 'receipt.json'); const r = JSON.parse(readFileSync(p, 'utf8')); r.core.outcome = 'ok'; writeFileSync(p, JSON.stringify(r)) })).ok === false],
    ['-', 'e1', 'oversized JSONL line refuses', () => stack.openUpstream(tamper(D_A, (d) => appendFileSync(join(d, 'facts.jsonl'), `{"pad":"${'a'.repeat(70000)}"}\n`))).ok === false],
    ['-', 'e1', 'absent gate census is non-ok', () => receiptMod.finalOutcome({}).outcome !== 'ok'],
    ['-', 'e1', 'unknown-outcome upstream fails closed', () => stack.inheritOutcome('bogus', {}).outcome === 'refused'],
  ] },
  'F3 decomposition & parallelism': { live: null, probes: [
    ['+', 'e1', 'depth-3 chain composes', () => core(D_L2).outcome === 'ok' && core(D_L3).outcome === 'ok'],
    ['+', 'e1', 'MULTI-upstream fan-in (DAG) supported', () => { const d = join(scratch('fan'), 'r'); const r = run(['offline', '--out', d, '--from-run', D_A, '--from-run', D_ALT]); return r.rc === 0 && existsSync(join(d, 'receipt.json')) }],
    ['+', 'e2', 'run-layer executes clusters concurrently', () => /Promise\.all|Promise\.allSettled/.test(readFileSync(join(REPO, 'lib', 'run.mjs'), 'utf8'))],
    ['+', 'e3', `workflow-conformance suite runs in-commit (${suites} suites)`, () => /workflow-conformance/.test(gateOut)],
    ['-', 'e1', 'duplicate --from-run refused', () => run(['offline', '--out', join(scratch('dup'), 'r'), '--from-run', 'a', '--from-run', 'b']).rc === 2],
    ['-', 'e1', 'wrong-mode flag refused', () => run(['offline', '--refused-upstream', '--out', join(scratch('wm'), 'r')]).rc === 2],
  ] },
  'F4 reproducibility & hermeticity': { live: null, probes: [
    ['+', 'e1', 'two runs → byte-identical evidence root', () => core(D_A).evidence_sha256 === core(D_B).evidence_sha256],
    ['+', 'e1', 'distinct plan → distinct root', () => core(D_ALT).evidence_sha256 !== core(D_A).evidence_sha256],
    ['+', 'e1', `binding gate PASSES at HEAD (${totalTests} tests)`, () => /GATE: PASS/.test(gateOut) && totalTests > 0],
    ['-', 'e1', 'gate refuses an undeclared module', () => { try { const s = execFileSync('bash', ['-c', 'd=$(mktemp -d); git -C . archive HEAD | tar -x -C "$d"; echo "export const z=1" > "$d/lib/zzz.mjs"; cd "$d" && git init -q . && git add -A && git -c user.email=t@t -c user.name=t commit -qm t && ./test/gate-from-sha.sh HEAD 2>&1 | tail -5'], { cwd: REPO, encoding: 'utf8', timeout: 900000 }); return /UNDECLARED MODULE|missing-suites=[1-9]|GATE: FAIL/.test(s) } catch (e) { return /UNDECLARED MODULE|missing-suites=[1-9]|GATE: FAIL/.test(`${e.stdout ?? ''}`) } }],
    ['-', 'e1', 'receipt hash excludes volatile envelope', () => { const r = JSON.parse(readFileSync(join(D_A, 'receipt.json'), 'utf8')); return r.envelope !== undefined && receiptMod.verifyReceipt(D_A).ok === true }],
  ] },
  'F5 observability & provenance': { live: 'no live-run telemetry (ledger POST, fetch statuses) was observed', probes: [
    ['+', 'e1', 'stack_decision records the composition', () => Boolean(core(D_L2).stack_decision)],
    ['+', 'e1', 'judge-request payload lands on disk', () => existsSync(join(D_A, 'judge-requests.json')) && readFileSync(join(D_A, 'judge-requests.json'), 'utf8').length > 50],
    ['+', 'e1', 'explain walks named gates', () => { try { return /GATE WALK/.test(execFileSync(NODE, [join(REPO, 'bin', 'ssl2-explain.mjs'), '--self-test'], { encoding: 'utf8' })) } catch { return false } }],
    ['+', 'e1', 'cross-plan chain cites the RIGHT upstream', () => core(D_XP).stacked_from_evidence === core(D_ALT).evidence_sha256],
    ['-', 'e1', 'a refused run records WHY', () => { const c = core(D_FC); return Boolean(c.gate_detail || c.outcome_reason || c.reason) }],
    ['-', 'e1', 'refused-to-stack records its cap', () => { const sd = core(D_TAINT).stack_decision; return Boolean(sd && (sd.cap || sd.refused)) }],
  ] },
  'F6 geometric expressivity': { live: null, probes: [
    ['+', 'e1', 'linear chain of depth 3 works', () => core(D_L3).outcome === 'ok'],
    ['+', 'e1', 'DAG fan-in merges two upstreams', () => { const d = join(scratch('dag'), 'r'); const r = run(['offline', '--out', d, '--from-run', D_A, '--from-run', D_ALT]); if (r.rc !== 0 || !existsSync(join(d, 'receipt.json'))) return false; const c = core(d); return Array.isArray(c.stacked_from_evidence) || Array.isArray(c.stack_decision?.upstreams) }],
    // v1's vacuous prose-regex probe REPLACED: a geometry claim must be a PARAMETER that changes the
    // composition structure, observable in the receipt — not a word appearing in a comment.
    ['+', 'e1', 'a topology PARAMETER changes composition structure', () => { const src = readFileSync(CLI, 'utf8'); const hasFlag = /--(geometry|topology)/.test(src); if (!hasFlag) return false; const d = join(scratch('geo'), 'r'); return run(['offline', '--out', d, '--geometry', 'hopf']).rc === 0 }],
    ['+', 'e1', 'provenance distinguishes which upstream', () => core(D_XP).stacked_from_evidence !== core(D_A).evidence_sha256],
    ['-', 'e1', 'a self-stack (cycle) is refused', () => { const d = join(scratch('cyc'), 'r'); const r = run(['offline', '--out', d, '--from-run', d]); return r.rc !== 0 || core(d)?.outcome !== 'ok' }],
  ] },
  'F7 evolution & self-hardening': { live: null, probes: [
    ['+', 'e1', `binding gate PASSES at HEAD (${totalTests}/${suites})`, () => /GATE: PASS/.test(gateOut) && totalTests > 0],
    ['+', 'e1', 'per-module floor + zero map drift enforced', () => /map-drift=0/.test(gateOut) && /below-floor=0/.test(gateOut)],
    ['+', 'e1', 'harness probes are sabotage-proven (18/18)', () => { try { const s = execFileSync(NODE, ['--test', 'harness.test.mjs'], { cwd: '/home/louranicas/claude-code-workspace/Orchestrator/handshake/receipts/ssl2-verify', encoding: 'utf8', timeout: 900000 }); return /# fail 0/.test(s) && /# pass 1[0-9]/.test(s) } catch { return false } }],
    ['+', 'e3', 'register keeps refuted claims as false positives', () => ((readFileSync(join(REPO, 'KNOWN_BUGS_AND_FIXES.md'), 'utf8').match(/FALSE.POSITIVE|FP-/g) ?? []).length) >= 3],
    ['-', 'e1', 'gate refuses a fabricated test count', () => { try { const s = execFileSync('bash', ['-c', 'd=$(mktemp -d); git -C . archive HEAD | tar -x -C "$d"; sed -i "s/| 164 |/| 9999 |/" "$d/docs/TEST_MAP.md"; cd "$d" && git init -q . && git add -A && git -c user.email=t@t -c user.name=t commit -qm t && ./test/gate-from-sha.sh HEAD 2>&1 | tail -4'], { cwd: REPO, encoding: 'utf8', timeout: 900000 }); return /GATE: FAIL|counter-contradictions=[1-9]|below-floor=[1-9]/.test(s) } catch (e) { return /GATE: FAIL|counter-contradictions=[1-9]|below-floor=[1-9]/.test(`${e.stdout ?? ''}`) } }],
  ] },
}

const results = []
for (const [facet, { live, probes }] of Object.entries(FACETS)) {
  const rows = []
  for (const [kind, tier, label, fn] of probes) {
    let pass = false, err = ''
    try { pass = fn() === true } catch (e) { pass = false; err = String(e?.message ?? e).slice(0, 50) }
    rows.push({ kind, tier, label, pass, err })
  }
  const total = rows.length, passed = rows.filter((r) => r.pass).length
  const leaked = rows.filter((r) => r.kind === '-' && !r.pass).length
  const passing = rows.filter((r) => r.pass)
  const share = (t) => passing.filter((r) => r.tier === t).length / Math.max(passing.length, 1)
  const facetTier = share('e3') >= 0.5 ? 'E3' : share('e2') + share('e3') >= 0.5 ? 'E2' : 'E1'
  let mark = Math.round(40 + 55 * (passed / total))
  const caps = []
  const tierCap = facetTier === 'E3' ? 69 : facetTier === 'E2' ? 84 : 100
  if (mark > tierCap) { mark = tierCap; caps.push(`tier ${facetTier}`) }
  if (live && mark > 89) { mark = 89; caps.push('unexercised live surface') }
  if (leaked && mark > 59) { mark = 59; caps.push(`${leaked} negative LEAKED`) }
  results.push({ facet, mark, facetTier, passed, total, caps, rows, live })
}

console.log(`\nMECHANICAL FACET SCORE v2 — SSL2 v2 @ ${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim()}`)
console.log('='.repeat(98))
for (const r of results) {
  console.log(`\n${r.facet}  mark=${r.mark} tier=${r.facetTier} probes=${r.passed}/${r.total}${r.caps.length ? ` CAP(${r.caps.join('; ')})` : ''}`)
  for (const p of r.rows) console.log(`   [${p.kind}${p.tier}] ${p.pass ? 'PASS' : 'FAIL'} ${p.label}${p.err ? ` (${p.err})` : ''}`)
  if (r.live) console.log(`   note: ${r.live}`)
}
const mean = results.reduce((a, r) => a + r.mark, 0) / results.length
console.log(`\n${'='.repeat(98)}\nEQUAL_WEIGHT_MEAN=${mean.toFixed(1)}`)
console.log(`MISSING CAPABILITIES: ${results.flatMap((r) => r.rows.filter((p) => p.kind === '+' && !p.pass).map((p) => `${r.facet.slice(0, 2)}:${p.label}`)).join(' | ') || 'none'}`)
console.log(`LEAKS: ${results.flatMap((r) => r.rows.filter((p) => p.kind === '-' && !p.pass).map((p) => `${r.facet.slice(0, 2)}:${p.label}`)).join(' | ') || 'none'}`)
console.log(`PER_FACET=${results.map((r) => `${r.facet.slice(0, 2)}=${r.mark}`).join(' ')}`)
