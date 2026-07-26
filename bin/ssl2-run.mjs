#!/usr/bin/env node
/**
 * SSL2 CLI — the real entry point behind `just run-offline` and `just stack-demo`.
 *
 * WHY THIS EXISTS. `lib/run.mjs` is a library with no `main`, so `node lib/run.mjs` exits 0 having done
 * nothing. The justfile guarded the recipes with `if [ ! -f "$runner" ]` → NOT YET IMPLEMENTED, which
 * was honest while the file was absent — but once it existed the guard passed, the recipes invoked it,
 * and both reported SUCCESS for work that never happened. `stack-demo` printed "both legs completed"
 * having created no run directory at all.
 *
 * THE PRESENCE OF A FILE WAS TAKEN AS PROOF OF A CAPABILITY. That is the same proxy class as gating a
 * working tree instead of a commit, and as reading a test count as proof the tests ran. The fix is two
 * parts: a CLI that actually runs (here), and recipes that assert the OBSERVABLE — a run directory with
 * a verifiable receipt — rather than an exit code (in the justfile).
 *
 * Usage:
 *   ssl2-run.mjs offline --out runs [--id ID]           one offline fixture run
 *   ssl2-run.mjs stack-demo --out runs                  the two-leg stacked pair (spine D)
 *   ssl2-run.mjs --help
 *
 * Exit codes: 0 = a run directory was produced AND its receipt verifies; 1 = failure; 2 = bad usage.
 * A non-`ok` outcome is NOT a CLI failure — `partial`/`degraded` are legitimate honest results, and
 * conflating them with a crash would push a caller toward wanting `ok` for the wrong reasons.
 */

import { existsSync } from 'node:fs'
import { dirname, basename } from 'node:path'
import { runMission, offlineFetch } from '../lib/run.mjs'
import { verifyReceipt } from '../lib/receipt.mjs'
import { FIXTURE_JUDGES } from '../lib/relevance.mjs'

const U_ZELLIJ = 'https://zellij.dev/documentation/cli-actions'
const U_K8S = 'https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/'

/**
 * Recorded fixture bodies. Each excerpt below is a genuine substring of its body — R23(b) verifies that
 * before minting, so a fixture whose excerpt is absent would be voided rather than silently accepted.
 * `content_sha256` is deliberately NOT declared: the runner computes it from the body (R23(a)).
 */
const FIXTURES = {
  [U_ZELLIJ]: {
    body: 'zellij action dump-screen --path FILE -p terminal_N writes the pane contents without moving focus. '
      + 'The --pane-id flag addresses a pane directly, so no focus walk is required.',
  },
  [U_K8S]: {
    body: 'Requests are used by the scheduler to place Pods on nodes. Limits are enforced by the kubelet at '
      + 'runtime. A request is not a guarantee of utilization.',
  },
}

const PLAN = [
  {
    url: U_ZELLIJ,
    cluster: 'docs',
    claim: 'zellij dump-screen can address a pane by id',
    excerpt: 'The --pane-id flag addresses a pane directly',
  },
  {
    url: U_K8S,
    cluster: 'docs',
    claim: 'kubernetes requests drive scheduling rather than runtime enforcement',
    excerpt: 'Requests are used by the scheduler to place Pods on nodes',
  },
]

/**
 * A SECOND fixture plan (`--plan alt`), W4 heterogeneity fix. Every offline run used to mint the
 * SAME evidence root, so a depth-3 chain could not distinguish "cites leg2" from "cites leg1" by
 * evidence alone — fixture homogeneity masked exactly the provenance ordering the receipts exist to
 * carry. A second plan makes chains distinguishable (and cross-plan stacking testable). Excerpts are
 * genuine substrings of their bodies (R23(b)); each claim shares >3-char tokens with its own excerpt
 * (so the tokenOverlap seat admits it) and none with the shared negative control.
 */
const U_ATUIN = 'https://docs.atuin.sh/guide/sync/'
const U_SQLITE = 'https://www.sqlite.org/wal.html'
const FIXTURES_ALT = {
  [U_ATUIN]: {
    body: 'Atuin syncs your shell history across all of your machines, end to end encrypted. '
      + 'A fresh login replays the full history from the sync server.',
  },
  [U_SQLITE]: {
    body: 'WAL mode allows readers to proceed concurrently with a single writer. '
      + 'Checkpointing transfers WAL content back into the main database file.',
  },
}
const PLAN_ALT = [
  {
    url: U_ATUIN,
    cluster: 'docs',
    claim: 'atuin syncs shell history across machines',
    excerpt: 'Atuin syncs your shell history across all of your machines',
  },
  {
    url: U_SQLITE,
    cluster: 'docs',
    claim: 'wal mode allows readers concurrent with a writer',
    excerpt: 'WAL mode allows readers to proceed concurrently with a single writer',
  },
]
const PLANS = { main: { fixtures: FIXTURES, plan: PLAN }, alt: { fixtures: FIXTURES_ALT, plan: PLAN_ALT } }

/**
 * The three NAMED AC-7 seats, passed to `runMission` as `seats` so admission goes through the STRICT
 * door (`admitClaimsProduction`): exactly these three names, 2-of-3, no duplicate seat functions.
 *
 * THE COMMENT USED TO LIE. This was an ARRAY `[tokenOverlap, alwaysSupport, tokenOverlap]` described as
 * "three NAMED production seats. Distinct functions — three references to one judge is one judge." It
 * was neither named nor distinct: `tokenOverlap` appeared twice, so the front door had been driving a
 * two-judge panel presented as three seats, and the array form meant the strict door was never consulted
 * at all. Wiring the strict door is what surfaced it — the check refused this panel immediately.
 *
 * CALIBRATION. These are FIXTURES, not production judges, and the composition is deliberate: the
 * substantive judge holds the deciding vote in both directions. A genuine claim gets tokenOverlap=yes +
 * alwaysSupport=yes = 2 ⇒ admitted; the irrelevant plant gets tokenOverlap=no + alwaysSupport=yes = 1
 * ⇒ rejected on relevance. So `alwaysSupport` can never carry a claim on its own, and `alwaysRefuse`
 * can never sink one on its own.
 */
const SEATS = {
  synthesizer: FIXTURE_JUDGES.tokenOverlap,
  adversary: FIXTURE_JUDGES.alwaysRefuse,
  independent_auditor: FIXTURE_JUDGES.alwaysSupport,
}

/**
 * The AC-7 negative control, shared by EVERY command so the two front doors cannot drift apart.
 *
 * The plant must be GENUINELY irrelevant to the fact it cites. An earlier version was
 * 'pane id writes are proven safe', which shares the token "pane" with the zellij fact — so
 * tokenOverlap SUPPORTED it, the plant was admitted, the control FAILED, and the run correctly went
 * `refused`. A miscalibrated control is indistinguishable from a broken gate, which is exactly why the
 * run refused rather than shrugging. No token of four or more characters is shared with any excerpt.
 *
 * WHY IT IS NOW SHARED. It was inline in `offline` only, so BOTH stack-demo legs ran with no control —
 * and once an absent control became a gate (R26(c)), the demo reported `partial` on both legs and the
 * downstream ALSO inherited the anti-laundering cap from its partial upstream. That makes `partial`
 * useless as a signal here: a reader cannot tell whether it is about provenance (what the demo exists
 * to show) or about a control nobody asked for. The demo must model the sanctioned path, for the same
 * reason the test fixture's default does.
 */
const CONTROL = { claim: 'marsupial migration follows seasonal rainfall', cite: 'irrelevant' }

/**
 * A DELIBERATELY MISCALIBRATED plant, for `--fail-control`: it shares the tokens "pane" and "addresses"
 * with the zellij excerpt, so `tokenOverlap` SUPPORTS it, the panel admits it, and the control therefore
 * demonstrates that the relevance gate is NOT working. The run must then refuse.
 *
 * WHY A FLAG FOR THE FAILURE PATH. R28 asked for a receipt in which a failed control forced
 * `outcome != ok`, and I demonstrated it with a throwaway driver against an extraction — then reported it
 * as proven while the durable `runs/` artifact was still the stale passing one. R29 named that correctly
 * as tests≠artifact: a behaviour proven in a temp directory is not an observable a reviewer can open.
 * The failure path has to be reachable from the FRONT DOOR to be evidence, and AC-0 says every
 * acceptance condition must be demonstrable RED, not only argued.
 *
 * IT CANNOT BE ABUSED. A failed control only ever makes the outcome WORSE — it populates `refusals`,
 * which is a blocking gate. There is no configuration of this flag that turns a bad run into `ok`, so
 * exposing it adds a way to prove the gate exists and no way to evade it.
 */
const MISCALIBRATED_CONTROL = { claim: 'pane addresses are proven safe by dump-screen', cite: 'irrelevant' }

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback
}

/**
 * THE STRICT ARGV CONTRACT (W4-FLAG-SWALLOW fix, 2026-07-27). The parser used to be a positional
 * scan that silently swallowed: a mode-inapplicable flag (`offline --refused-upstream` ran a CLEAN
 * leg and exited 0 — the caller believed they exercised the adverse path and had not), an unknown
 * flag, a DUPLICATE flag (first-wins, second dropped — measured live while probing fan-in), and any
 * stray positional. The justfile's own doctrine: a front door that reports success for a feature it
 * did not run is the defect. So: reject loudly, exit 2, name the flag and the mode that owns it.
 */
const FLAG_SPEC = {
  offline: { out: 'value', id: 'value', mission: 'value', 'from-run': 'value', plan: 'value', 'fail-control': 'flag' },
  'stack-demo': { out: 'value', 'refused-upstream': 'flag' },
}

const USAGE = 'usage: ssl2-run.mjs <offline|stack-demo> [--out DIR] [--id ID] [--mission TEXT] '
  + '[--from-run DIR] [--plan main|alt] [--fail-control] [--refused-upstream]'

function validateArgv(cmdName) {
  const spec = FLAG_SPEC[cmdName]
  const seen = new Set()
  const rest = process.argv.slice(3)
  const die = (msg) => { console.error(msg); console.error(USAGE); process.exit(2) }
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i]
    if (!tok.startsWith('--')) die(`unexpected positional ${JSON.stringify(tok)} — every argument after the command is a --flag`)
    const name = tok.slice(2)
    if (!(name in spec)) {
      const owner = Object.keys(FLAG_SPEC).find((m) => m !== cmdName && name in FLAG_SPEC[m])
      die(owner
        ? `--${name} applies to ${owner}, not ${cmdName} — refusing rather than silently ignoring it`
        : `unknown flag --${name}`)
    }
    if (seen.has(name)) die(`--${name} given twice — duplicates are refused, never first-wins-silently-dropped`)
    seen.add(name)
    if (spec[name] === 'value') {
      if (rest[i + 1] === undefined) die(`--${name} requires a value`)
      i += 1
    }
  }
}

/**
 * Assert a run produced the observable it claims. This is the CLI's own version of the gate rule: an
 * exit code is what a process says about itself; a verifiable receipt on disk is evidence.
 *
 * @param {object} res result of `runMission`
 * @returns {boolean} true when the directory exists and its receipt verifies
 */
function assertObservable(res) {
  if (!res?.dir || !existsSync(res.dir)) {
    console.error(`FAIL: no run directory was produced (expected ${res?.dir ?? '<none>'})`)
    return false
  }
  const v = verifyReceipt(res.dir)
  if (!v.ok) {
    console.error(`FAIL: the receipt in ${res.dir} does not verify — ${v.reason}`)
    return false
  }
  console.log(`  dir             ${res.dir}`)
  console.log(`  outcome         ${res.outcome}`)
  console.log(`  evidence_sha256 ${res.evidence_sha256}`)
  console.log(`  facts / voids   ${res.receipt.core.fact_ids.length} / ${res.void_count}`)
  console.log(`  judge requests  ${res.judge_requests.length} (adversary REQUEST payloads captured — AC-1.c)`)
  console.log(`  receipt         VERIFIES`)
  return true
}

async function cmdOffline(out, id) {
  console.log('offline: fixture replay, no network. Hashes computed from bodies; excerpts verified present.')
  if (FAIL_CONTROL) {
    console.log('--fail-control: the AC-7 plant is deliberately MISCALIBRATED (it shares tokens with a real')
    console.log('  fact, so the panel admits it). The control therefore proves the relevance gate is NOT')
    console.log('  working, and the run MUST refuse. A non-ok outcome here is the demonstration succeeding.')
  }
  // HONOUR THE DOCUMENTED FRONT-DOOR CONTRACT (justfile:391-392):
  //   node <runner> --offline --out <dir> --mission <text> [--from-run <upstream-dir>]
  // There, `--out` IS the run directory. runMission takes a PARENT plus an id, so the path is split
  // rather than the contract being changed: stack-demo passes runs/stack-demo-upstream and my first
  // version treated it as a parent, NESTING a timestamped run inside it. The recipe was written before
  // the runner existed and had to guess the interface; the runner is the newer thing, so it adapts.
  // `--out` + `--id` USED TO WRITE OUTSIDE `--out`. The rule was `parent = dirname(out)` whenever an id
  // resolved, so `--out DIR --id x` put the run at `dirname(DIR)/x` — a sibling of the directory the
  // caller nominated. I hit this earlier in the session (`--out .../z28 --id strict-1` landed in
  // `.../strict-1`), read the path, and moved on; the front-door suite is what turned it into a failure.
  // Not a traversal (the runner's containment check is relative to the parent it is given), but a caller
  // who says `--out DIR` and finds nothing in DIR has been silently disobeyed.
  //
  // Now the two flags have disjoint meanings and neither escapes:
  //   --id given            → `--out` is the PARENT, run at out/id
  //   --id absent, --out X  → `--out` IS the run dir (the justfile's documented contract), parent dirname(X)
  //   neither               → parent `runs`, id generated
  const explicitId = id ?? (out !== 'runs' ? basename(out) : null)
  const parent = id ? out : (out !== 'runs' ? dirname(out) : out)
  const fromRun = arg('from-run', null)
  const planKey = arg('plan', 'main')
  if (!(planKey in PLANS)) {
    console.error(`--plan ${JSON.stringify(planKey)} is not a known fixture plan — known plans: ${Object.keys(PLANS).join(', ')}`)
    return 2
  }
  const chosen = PLANS[planKey]
  const res = await runMission({
    mission: arg('mission', 'pane addressing and resource requests'),
    clusters: [{ key: 'docs', queries: ['zellij pane id', 'kubernetes requests'] }],
    fetchImpl: offlineFetch(chosen.fixtures),
    seats: SEATS,
    plan: chosen.plan,
    negativeControl: FAIL_CONTROL ? MISCALIBRATED_CONTROL : CONTROL,
    outDir: parent,
    offline: true,
    ...(explicitId ? { runId: explicitId } : {}),
    ...(fromRun ? { fromRun } : {}),
  })
  return assertObservable(res) ? 0 : 1
}

async function cmdStackDemo(out) {
  console.log('stack-demo: two legs, fixture mode, no network (spine D).')
  if (REFUSED_UPSTREAM) {
    console.log('--refused-upstream: leg 1 is driven to REFUSE (its AC-7 control is miscalibrated, so the')
    console.log('  relevance gate is demonstrably absent). Leg 2 then attempts to stack ON that refusal.')
    console.log('  The demonstration SUCCEEDS when leg 2 REFUSES TO STACK — a refused upstream must not')
    console.log('  become a clean downstream. `LAUNDERING_FORBIDDEN` is identity-mapped, so the cap is')
    console.log('  refusal, not degradation.')
  }
  console.log('--- leg 1/2: upstream research run')
  const up = await runMission({
    mission: 'upstream research leg',
    clusters: [{ key: 'docs', queries: ['q'] }],
    fetchImpl: offlineFetch(FIXTURES),
    seats: SEATS,
    plan: PLAN,
    // AC-6's adverse half needs a GENUINELY refused upstream, not one relabelled. Reusing the
    // miscalibrated plant means leg 1 refuses for a REAL reason the receipt records — its relevance
    // gate was shown absent — rather than because a flag said so.
    negativeControl: REFUSED_UPSTREAM ? MISCALIBRATED_CONTROL : CONTROL,
    outDir: out,
    offline: true,
    runId: REFUSED_UPSTREAM ? 'stack-demo-upstream-REFUSED' : 'stack-demo-upstream',
  })
  if (!assertObservable(up)) return 1
  if (REFUSED_UPSTREAM && up.outcome !== 'refused') {
    console.error(`FAIL: leg 1 was meant to refuse and returned '${up.outcome}' — the adverse demo would`)
    console.error('  prove nothing, so it stops here rather than stacking on a healthy upstream.')
    return 1
  }
  console.log('--- leg 2/2: downstream brief run, seeded from the upstream RECEIPT')
  const down = await runMission({
    mission: 'downstream brief leg',
    clusters: [{ key: 'docs', queries: ['q'] }],
    fetchImpl: offlineFetch(FIXTURES),
    seats: SEATS,
    plan: PLAN,
    negativeControl: CONTROL,
    outDir: out,
    offline: true,
    runId: REFUSED_UPSTREAM ? 'stack-demo-downstream-CAPPED' : 'stack-demo-downstream',
    fromRun: up.dir,
  })
  if (!assertObservable(down)) return 1
  if (REFUSED_UPSTREAM) {
    // THE OBSERVABLE, not the argument. A reviewer opens the receipt and sees the refusal recorded with
    // its cap, rather than reading a claim that stacking is safe.
    const sd = down.receipt.core.stack_decision
    console.log(`  upstream_outcome  ${sd?.upstream_outcome ?? '<unrecorded>'}`)
    console.log(`  cap applied       ${sd?.cap ?? '<none>'}`)
    console.log(`  refused to stack  ${sd?.refused ?? '<not refused>'}`)
    if (down.outcome === 'ok') {
      console.error('FAIL: a refused upstream produced an `ok` downstream — that is laundering.')
      return 1
    }
    console.log(`  downstream outcome ${down.outcome} — the refusal did NOT launder into a clean run (AC-6)`)
    return 0
  }
  const cited = down.receipt.core.stacked_from_evidence
  if (cited !== up.evidence_sha256) {
    console.error(`FAIL: the downstream cites ${cited} but the upstream root is ${up.evidence_sha256}`)
    return 1
  }
  console.log(`  provenance      downstream cites the upstream evidence root ${cited.slice(0, 16)}… (AC-6)`)
  return 0
}

// Accept both `offline` and `--offline`: the justfile recipes (Lane 4's documented contract) pass the
// flag form, and breaking a documented front door to suit a new CLI would be the wrong direction. The
// leading dashes are stripped rather than a second spelling being maintained.
/**
 * Demonstrate the FAILING control path. Prints a banner because a `refused` run must never be mistaken
 * for a broken tool: the refusal IS the result.
 */
const FAIL_CONTROL = process.argv.includes('--fail-control')
/**
 * Drive `stack-demo`'s upstream leg to REFUSE, then attempt to stack on it. W3/AC-6's adverse half:
 * `stack-demo` only ever demonstrated ok→ok, so the anti-laundering cap was proven in the library and
 * had no observable a reviewer could open. Same shape as R29's tests≠artifact finding about the failed
 * control, and the same remedy: put the failure path behind the front door.
 */
const REFUSED_UPSTREAM = process.argv.includes('--refused-upstream')

const cmd = (process.argv[2] || '').replace(/^--?/, '')
const out = arg('out', 'runs')

if (!cmd || cmd === 'help' || cmd === 'h') {
  console.log(USAGE)
  process.exit(cmd ? 0 : 2)
}

let code = 2
if (cmd === 'offline') { validateArgv('offline'); code = await cmdOffline(out, arg('id', null)) }
else if (cmd === 'stack-demo') { validateArgv('stack-demo'); code = await cmdStackDemo(out) }
else {
  console.error(`unknown command '${cmd}' — expected offline|stack-demo`)
  code = 2
}
process.exit(code)
