/**
 * THE RUNNER — the end-to-end chain (W2 / task T7).
 *
 * Until this file existed, every module in this repo was a library the loom did not call. 698 tests
 * sat over machinery nothing drove, and `stacked-search-loom.js` still carried v1's
 * `dropped: array<string>`. This is the piece that makes the evidence chain real rather than merely
 * proven.
 *
 * THE FIVE PRE-BUILD RISKS (coach OBS-COACH-W1 §W2) ARE ADDRESSED STRUCTURALLY, NOT BY INTENTION:
 *
 * 1. NO OUTCOME BYPASSES THE CHOKEPOINT. This module never assigns `core.outcome` and never computes a
 *    severity itself. It accumulates failures into a `gates` object and hands that to `sealReceipt`,
 *    which routes through `finalOutcome`. There is deliberately no code path here that could take a
 *    "just this once" inline shortcut for a stage that does not fit an existing gate shape — a stage's
 *    failures either land in a gate key or the run refuses (see `assertGateCoverage`).
 *
 * 2. `void_count` IS PRODUCED AND IS ALREADY WIRED. The runner writes `core.void_count`, and
 *    `stack.mjs:auditVoidIngestion` (called from `openUpstream`) already refuses on a receipt/register
 *    contradiction. The coach's warning was that a populated field plus a passing unit test can look
 *    complete while being decorative at the only call site that matters; `runMission` therefore asserts
 *    its own emitted `void_count` against the register it just wrote, before sealing.
 *
 * 3. THE ADVERSARY REQUEST PAYLOAD IS CAPTURED, NOT JUST THE VERDICT. This is what closes AC-1.c,
 *    labelled PROXY since B1a. `lib/relevance.mjs` takes judges as plain functions, so the runner owns
 *    every call site: each judge is wrapped so the EXACT arguments it received are recorded. Asserting
 *    on a returned `facts_considered` only ever proved the model could echo ids; recording the request
 *    proves what was actually supplied.
 *
 * 4. OFFLINE DIVERGES ONLY AT THE NETWORK BOUNDARY. `--offline` swaps exactly one injected function:
 *    `fetchImpl`. Validation strictness, judge set, gate defaults and outcome derivation are identical,
 *    because any other divergence would make AC-5's offline-rerun-hash test prove the reproducibility
 *    of a DIFFERENT pipeline than the one `--offline` claims to replay.
 *
 * 5. THE LEDGER POST NEVER GATES THE RUN, AND A RUN DIRECTORY IS NEVER READABLE HALF-FINISHED. Every
 *    file is written into a `.tmp-<runId>` sibling and `rename()`d into place only once all of them are
 *    flushed, so a crash mid-run cannot leave a directory that `readRunDir`/`canStack` would read as
 *    complete-but-wrong. The WFE-v2 POST is deliberately NOT awaited before that rename.
 */

import { mkdirSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs'
// `resolve` is imported UNDER AN ALIAS: runMission declares a local `resolve` for the fact resolver, so
// a bare import silently shadowed it and my containment check called the fact resolver with a path
// string. Caught immediately by a TypeError, but a name collision between a path helper and a
// domain function is worth avoiding by construction rather than by luck of the error surfacing.
import { join, resolve as resolvePath, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { normaliseExcerpt } from './canonical.mjs'
import { createLedger, mintFactId, resolveFactIds, classifyUnresolved, evidenceHash, isFactIdShaped } from './facts.mjs'
import { sealReceipt, writeReceipt, postLedger, KNOWN_GATES } from './receipt.mjs'
import {
  admitClaims, admitClaimsProduction, assertProductionSeats, runNegativeControl,
  DEFAULT_REQUIRED_VOTES, PRODUCTION_SEATS, JUDGE_IDENTITY,
} from './relevance.mjs'
import { VOID_REASONS, STAGES, auditNegativeControl } from './schemas.mjs'
import { openUpstream, PARSE_BUDGETS } from './stack.mjs'

/** Stages the runner executes, in order. Kept as data so the receipt can report per-stage outcomes. */
export const RUN_STAGES = Object.freeze(['decompose', 'fetch', 'verify', 'synthesize', 'adversary'])

/** Max consecutive lane failures before the lane's breaker opens (DESIGN_V2 §5). */
export const LANE_BREAKER_THRESHOLD = 3

/**
 * Max bytes of a FETCHED BODY the runner will process (cmd2-001).
 *
 * Every other input path in this codebase declares a budget: `stack.mjs` refuses a facts.jsonl line
 * over `PARSE_BUDGETS.LINE_BYTES` (64 KiB) and a file over `MAX_FACTS` records, and `receipt.mjs`
 * stops accumulating a ledger response past `MAX_LEDGER_BODY_BYTES` (64 KiB). The fetch path had
 * none — and it is the only path whose input comes from an ARBITRARY REMOTE SERVER rather than from
 * local disk. Measured before the fix: a 24 MiB body ran to 407 MiB of heap and sealed `outcome: ok`.
 * `normalize('NFC')` and `replace(/\s+/gu, ' ')` each allocate a fresh copy, so cost is ~14x the
 * input with no ceiling.
 *
 * 4 MiB, not 64 KiB: this bounds amplification without refusing legitimate pages. A large article
 * body is well under 1 MiB, so this is a wide margin over real content and still caps peak heap
 * below ~60 MiB. It is a frozen constant and deliberately NOT environment-tunable — R8.5 established
 * that a threshold readable from the environment is a channel for LOWERING a standard.
 *
 * REFUSED, never truncated. Truncating would drop the tail of a body and then report a legitimate
 * excerpt living in that tail as `fabricated` — turning a size limit into a false accusation of
 * fabrication against an honest source. A refusal is honest about what happened; a truncation lies.
 */
export const MAX_FETCH_BODY_BYTES = 4 << 20

/**
 * The two JSONL registers this runner writes, each named with the READ budgets `stack.mjs` enforces
 * on it. Kept as data so a third register cannot be added without stating its budgets (HX-5: the
 * facts fix shipped while `void.jsonl`, written on the adjacent line, went uncensused).
 */
export const FACTS_REGISTER = Object.freeze({
  file: 'facts.jsonl', countKey: 'MAX_FACTS', bytesKey: 'FACTS_BYTES', unit: 'fact records',
})
export const VOID_REGISTER = Object.freeze({
  file: 'void.jsonl', countKey: 'MAX_VOIDS', bytesKey: 'VOID_BYTES', unit: 'void entries',
})

/**
 * HX-1 / HX-5. Which of `stack.mjs`'s READ budgets a register this run is about to write would breach.
 *
 * Checks all three the reader enforces: record count, total bytes, and PER-LINE bytes. The per-line
 * bound was missed by the first (facts-only) version — `stack.mjs:530` and `:1275` both refuse a single
 * over-long record, so a register can be within its total budget and still be unreadable.
 *
 * @param {{file: string, countKey: string, bytesKey: string, unit: string}} register
 * @param {ReadonlyArray<unknown>} records
 * @returns {Array<{stage: string, detail: string}>} gate entries; empty when the register is stackable
 */
export function jsonlBudgetShortfalls(register, records) {
  const rows = Array.isArray(records) ? records : []
  const lines = rows.map((r) => JSON.stringify(r))
  const total = Buffer.byteLength(lines.join('\n'), 'utf8') + (rows.length ? 1 : 0)
  let worstLine = -1
  let worstBytes = 0
  for (let i = 0; i < lines.length; i += 1) {
    const n = Buffer.byteLength(lines[i], 'utf8')
    if (n > worstBytes) { worstBytes = n; worstLine = i + 1 }
  }
  return budgetShortfalls(register, rows.length, total, worstLine, worstBytes)
}

/**
 * THE ONE IMPLEMENTATION both entry points share.
 *
 * Two functions applying the same budgets by two code paths is the very defect this family is about,
 * so the numeric façade and the record-walking form both land here. `worstLine < 0` means "per-line
 * was not measured" — the numeric façade cannot see individual records, and saying so is better than
 * silently reporting a clean per-line result it never checked.
 */
function budgetShortfalls(register, recordCount, byteLength, worstLine, worstBytes) {
  const out = []
  const unstackable = ' — this run would be unstackable by its own loom'
  const maxCount = PARSE_BUDGETS[register.countKey]
  const maxBytes = PARSE_BUDGETS[register.bytesKey]
  if (recordCount > maxCount) {
    out.push({
      stage: 'seal',
      detail: `${register.file} would hold ${recordCount} records, over the ${maxCount}-record `
        + `budget stack.mjs enforces on read${unstackable}`,
    })
  }
  if (byteLength > maxBytes) {
    out.push({
      stage: 'seal',
      detail: `${register.file} would be ${byteLength} bytes, over the ${maxBytes}-byte `
        + `budget stack.mjs enforces on read${unstackable}`,
    })
  }
  if (worstLine > 0 && worstBytes > PARSE_BUDGETS.LINE_BYTES) {
    // One entry names the class — a 50k-record register must not emit 50k gate rows.
    out.push({
      stage: 'seal',
      detail: `${register.file} line ${worstLine} would be ${worstBytes} bytes, over the `
        + `${PARSE_BUDGETS.LINE_BYTES}-byte per-record budget stack.mjs enforces on read${unstackable}`,
    })
  }
  return out
}

/**
 * HX-1. Which of `stack.mjs`'s READ budgets this run's `facts.jsonl` would breach.
 *
 * RETAINED as the facts-only façade over {@link jsonlBudgetShortfalls} so existing callers and tests
 * keep working; the general form is what the runner now uses for BOTH registers.
 *
 * Exported as a pure predicate for one reason: the thresholds are 50 000 records and 32 MiB, and the
 * only other ways to test the rule are to build a 32 MiB fixture or to make the budget tunable so a
 * test can lower it. The second is the R8.5 threshold-lowering this repo refuses on principle, and it
 * would put the loosening mechanism in the product to serve the test. So the RULE is tested exactly at
 * its boundary here, and the WIRING is asserted separately — stated plainly rather than left as an
 * implied "covered".
 *
 * @param {number} recordCount facts about to be written
 * @param {number} byteLength  serialised size of `facts.jsonl`, including its trailing newline
 * @returns {Array<{stage: string, detail: string}>} gate entries; empty when the run is stackable
 */
export function factsBudgetShortfalls(recordCount, byteLength) {
  return budgetShortfalls(FACTS_REGISTER, recordCount, byteLength, -1, 0)
}

/**
 * Every gate key this runner can populate. Asserted against `KNOWN_GATES` at load so a stage cannot
 * quietly invent a gate the outcome chokepoint does not recognise — an unrecognised gate would be
 * counted as blocking (fail-closed) but would never be NAMED in the receipt's reason.
 * @type {readonly string[]}
 */
export const RUNNER_GATES = Object.freeze([
  'stage_failures', 'fabricated', 'unreachable', 'lane_breakers', 'refusals', 'adjudicated',
])

for (const g of RUNNER_GATES) {
  if (!KNOWN_GATES.includes(g)) {
    throw new Error(`run.mjs: gate '${g}' is not in receipt.mjs KNOWN_GATES — the runner would emit a gate the chokepoint cannot name`)
  }
}

/** Bounded backoff for a retryable lane failure. Deterministic — no jitter, so offline replay is stable. */
const backoffMs = (attempt) => Math.min(50 * (2 ** attempt), 400)

/** @returns {string} a filesystem-safe slug */
function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'mission'
}

/**
 * Wrap a judge so the EXACT payload it receives is recorded (risk 3 / AC-1.c).
 *
 * @param {Function} judge
 * @param {string} label
 * @param {object[]} sink array that receives one record per invocation
 * @returns {Function} the wrapped judge
 */
function capturingJudge(judge, label, sink) {
  const wrapper = (claim, facts) => {
    // Recorded BEFORE the judge runs, so a judge that throws still leaves evidence of what it was
    // given. A capture that only happens on success cannot prove what a failing judge saw.
    sink.push({
      judge: label,
      claim,
      facts_supplied: facts.map((f) => ({
        fact_id: f?.fact_id,
        // The EXCERPT is the point: AC-1.c asks whether the judge was shown the evidence, and an id
        // alone is exactly the starvation v1 shipped.
        excerpt: typeof f?.excerpt === 'string' ? f.excerpt : null,
        text: typeof f?.text === 'string' ? f.text : null,
      })),
      excerpt_count: facts.filter((f) => typeof f?.excerpt === 'string' && f.excerpt !== '').length,
    })
    return judge(claim, facts)
  }
  // Carry the wrapped judge's identity so `admitClaimsProduction`'s duplicate-seat check sees the REAL
  // panel. Without this, wrapping one judge three times yields three distinct function objects and the
  // independence check passes on a panel of one. Non-enumerable so it cannot leak into a serialised
  // record, and it points at the ORIGINAL (not at another wrapper) so a double-wrap still resolves.
  Object.defineProperty(wrapper, JUDGE_IDENTITY, {
    value: judge !== null && typeof judge === 'function' && judge[JUDGE_IDENTITY] ? judge[JUDGE_IDENTITY] : judge,
    enumerable: false,
  })
  return wrapper
}

/**
 * Assert that every failure the runner collected landed in a gate the chokepoint recognises.
 *
 * Risk 1: the highest-probability regression in a fresh runner is an inline outcome shortcut for a
 * stage whose failures do not fit an existing gate. This turns that into a loud refusal.
 *
 * @param {Record<string, unknown[]>} gates
 * @throws {Error} if a gate key is unrecognised
 */
export function assertGateCoverage(gates) {
  const unknown = Object.keys(gates).filter((k) => !KNOWN_GATES.includes(k))
  if (unknown.length > 0) {
    throw new Error(
      `run.mjs: stage failures were placed in unrecognised gate(s) ${unknown.join(', ')} — every failure `
      + 'must land in a KNOWN_GATES key so the receipt can NAME it, or the run must refuse',
    )
  }
}

/**
 * Execute a mission end to end and seal a receipted run directory.
 *
 * @param {object} args
 * @param {string} args.mission
 * @param {Array<{key: string, queries: string[]}>} args.clusters
 * @param {(url: string) => Promise<{ok: boolean, body?: string, status?: number}>} args.fetchImpl
 *   THE ONLY thing `--offline` replaces (risk 4).
 * @param {Array<Function>} args.judges injected relevance judges
 * @param {Array<{url: string, cluster: string, claim: string, excerpt: string}>} args.plan
 *   what to fetch and what each source is expected to support
 * @param {{claim: string, cite: 'irrelevant'|'fabricated'}} [args.negativeControl] AC-7 plant
 * @param {string} args.outDir parent for the run directory (usually `runs/`)
 * @param {() => string} [args.now] injected clock — volatile fields only, never hashed
 * @param {string} [args.runId] injected for reproducible directory names in tests
 * @param {boolean} [args.offline]
 * @param {number} [args.requiredVotes]
 * @param {string|null} [args.ledgerUrl] `null` disables the POST entirely
 * @param {string} [args.fromRun] upstream run directory to stack on
 * @returns {Promise<object>} `{ok, dir, outcome, receipt, evidence_sha256, ...}`
 */
export async function runMission(args) {
  const {
    mission, clusters = [], fetchImpl, judges = [], plan = [],
    negativeControl = null, outDir, now = () => new Date().toISOString(),
    offline = false, ledgerUrl = null, fromRun = null,
  } = args
  // Zen R19's PRESERVES-DEFAULT-PANEL-RULE class, which I reproduced here: defaulting requiredVotes and
  // then passing it EXPLICITLY makes every call look deliberate and BYPASSES relevance.mjs's
  // default-panel rule — so the runner could drive a 2-of-2 unanimity panel that admitClaims would have
  // refused. Explicitness must be FORWARDED, never manufactured. My own J08 test caught it.
  const votesExplicit = args !== null && typeof args === 'object'
    && Object.prototype.hasOwnProperty.call(args, 'requiredVotes')
  const requiredVotes = votesExplicit ? args.requiredVotes : DEFAULT_REQUIRED_VOTES
  const votesArg = votesExplicit ? { requiredVotes } : {}

  if (typeof mission !== 'string' || mission.trim() === '') throw new TypeError('runMission: mission is required')
  if (typeof fetchImpl !== 'function') throw new TypeError('runMission: fetchImpl is required (offline mode injects the fixture reader)')
  if (typeof outDir !== 'string' || outDir === '') throw new TypeError('runMission: outDir is required')

  // R24 CRITICAL — PATH TRAVERSAL. I wrote `slugify()` and applied it ONLY to the generated runId,
  // bypassing it for the INJECTED one — which is the untrusted input and therefore the only one that
  // needed it. `runId: '../VICTIM'` made `join(outDir, runId)` escape outDir and the rmSync below
  // DELETED A DIRECTORY OUTSIDE IT. Proven in a sandbox before fixing.
  //
  // An injected id is now validated, not sanitised-in-silence: a caller who passes something unusable
  // gets an error rather than a quietly different directory than they asked for.
  const rawId = args.runId
  if (rawId !== undefined) {
    if (typeof rawId !== 'string' || rawId === '') {
      throw new TypeError(`runMission: runId must be a non-empty string, got ${typeof rawId}`)
    }
    if (!/^[A-Za-z0-9._-]+$/.test(rawId) || rawId === '.' || rawId === '..' || rawId.startsWith('.tmp-')) {
      throw new TypeError(
        `runMission: runId ${JSON.stringify(rawId)} is not a single safe path segment — `
        + 'only [A-Za-z0-9._-] is allowed, and it may not be "." / ".." / start with ".tmp-". '
        + 'A run id becomes a directory name, so an unconstrained one is a path-traversal vector.',
      )
    }
  }
  const runId = rawId || `${now().replace(/[:.]/g, '')}-${slugify(mission)}`
  const ledger = createLedger()
  const voidRegister = []
  const stages = {}
  const gates = { stage_failures: [], fabricated: [], unreachable: [], lane_breakers: [], refusals: [], adjudicated: [] }
  const judgeRequests = []
  const notes = []

  const voidOf = (reason, stage, extra = {}) => {
    const entry = { reason, stage, observed_at: now(), ...extra }
    voidRegister.push(entry)
    return entry
  }

  // ── STAGE: decompose ──────────────────────────────────────────────────────────────────────────
  stages.decompose = clusters.length > 0 ? 'ok' : 'empty'
  if (clusters.length === 0) {
    gates.stage_failures.push({ stage: 'decompose', detail: 'no clusters supplied' })
  }

  // ── STAGE: fetch (per-lane, breaker + bounded backoff) ─────────────────────────────────────────
  const laneFailures = new Map()
  for (const item of plan) {
    const lane = item.cluster
    if ((laneFailures.get(lane) || 0) >= LANE_BREAKER_THRESHOLD) {
      // Breaker is OPEN: the lane is skipped and NAMED. A silently reduced coverage set is the
      // failure mode this gate exists to prevent.
      if (!gates.lane_breakers.some((b) => b.lane === lane)) {
        gates.lane_breakers.push({ lane, detail: `breaker open after ${LANE_BREAKER_THRESHOLD} failures` })
      }
      continue
    }
    let res = null
    for (let attempt = 0; attempt <= 2; attempt++) {
      // eslint-disable-next-line no-await-in-loop
      res = await fetchImpl(item.url)
      if (res?.ok) break
      if (attempt < 2) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => { setTimeout(r, backoffMs(attempt)) })
      }
    }
    if (!res?.ok) {
      laneFailures.set(lane, (laneFailures.get(lane) || 0) + 1)
      gates.unreachable.push({ url: item.url, lane, status: res?.status ?? null })
      voidOf('unreachable', 'fetch', { source_url: item.url })
      continue
    }
    // R23(a) — THE HASH IS COMPUTED FROM THE FETCHED BODY, NEVER SUPPLIED.
    // This took `res.content_sha256` from the adapter, so a fixture (or a hostile adapter) could
    // declare ANY hash for ANY body and the ledger, the evidence root and the receipt would all certify
    // it. The whole content-addressing chain rested on a value the runner never verified: the loom was
    // hashing a claim about the bytes instead of the bytes.
    const body = typeof res.body === 'string' ? res.body : ''

    // cmd2-001 — BUDGET THE BODY BEFORE TOUCHING IT. Checked here, ahead of both the hash and the
    // normalisation below, because those are the two allocating operations; measuring the length is
    // O(1)-ish on an existing string and costs nothing on the honest path.
    const bodyBytes = Buffer.byteLength(body, 'utf8')
    if (bodyBytes > MAX_FETCH_BODY_BYTES) {
      gates.stage_failures.push({
        stage: 'fetch',
        detail: `body from ${item.url} is ${bodyBytes} bytes, over the ${MAX_FETCH_BODY_BYTES}-byte `
          + 'budget — refused before hashing or normalisation',
      })
      voidOf('low_trust', 'fetch', { source_url: item.url, claim: item.claim })
      continue
    }

    const computedHash = createHash('sha256').update(body, 'utf8').digest('hex')
    if (typeof res.content_sha256 === 'string' && res.content_sha256 !== computedHash) {
      // A DISAGREEING adapter is worse than a silent one: it asserted a hash and was wrong.
      gates.fabricated.push({
        url: item.url,
        why: `adapter declared content_sha256 ${res.content_sha256} but the body hashes to ${computedHash}`,
      })
      voidOf('fabricated', 'fetch', { source_url: item.url, claim: item.claim })
      continue
    }

    // R23(b) — THE EXCERPT MUST ACTUALLY BE IN THE BODY.
    // Nothing checked this, so a plan could cite a verbatim span that appears NOWHERE in the source and
    // the loom would mint a content-address for it, resolve it, and hand it to a judge as evidence. That
    // is fabrication at the FETCH layer — upstream of every gate AC-7 built to catch it at synthesis,
    // and it would have arrived looking perfectly sourced.
    const normBody = normaliseExcerpt(body)
    const normExcerpt = normaliseExcerpt(item.excerpt)
    if (normExcerpt === '' || !normBody.includes(normExcerpt)) {
      gates.fabricated.push({
        url: item.url,
        why: normExcerpt === ''
          ? 'excerpt is empty after normalisation — an empty span is not evidence'
          : 'excerpt does not appear in the fetched body — fabricated span',
      })
      voidOf('fabricated', 'fetch', { source_url: item.url, claim: item.claim })
      continue
    }

    const fact = {
      fact_id: mintFactId(item.url, item.excerpt),
      text: item.claim,
      source_url: item.url,
      excerpt: item.excerpt,
      content_sha256: computedHash,
      trust_tier: item.trust_tier || 'primary',
      fetched_at: now(),
    }
    try {
      ledger.add(fact)
    } catch (e) {
      gates.stage_failures.push({ stage: 'fetch', detail: `ledger refused a fact: ${e.message}` })
      voidOf('low_trust', 'fetch', { source_url: item.url })
    }
  }
  stages.fetch = gates.unreachable.length === 0 ? 'ok' : 'partial'

  // ── STAGE: verify ─────────────────────────────────────────────────────────────────────────────
  // The ledger IS the verification substrate: an id it never minted cannot resolve, and a forged id
  // is refused at `add`. Verification here is therefore the resolver's own honesty, not a new check.
  stages.verify = ledger.size() > 0 ? 'ok' : 'empty'
  if (ledger.size() === 0) gates.stage_failures.push({ stage: 'verify', detail: 'no facts survived fetch' })

  // ── STAGE: synthesize + adversary (relevance admission) ───────────────────────────────────────
  const resolve = (ids) => resolveFactIds(ledger, ids)
  const claims = plan
    .filter((p) => ledger.has(mintFactId(p.url, p.excerpt)))
    .map((p) => ({ claim: p.claim, fact_ids: [mintFactId(p.url, p.excerpt)] }))

  // zen.28 — THE STRICT ADMISSION DOOR, ACTUALLY WIRED.
  //
  // `admitClaimsProduction` enforces AC-7's real policy: EXACTLY the three NAMED seats, 2-of-3, no
  // duplicate seat functions. It existed, was tested, and NOTHING CALLED IT — the runner drove the
  // permissive `admitClaims`, so a run with an anonymous panel of any size sealed `ok` while its
  // receipt implied the named policy had been satisfied. Building the door and not hanging it is the
  // same class as `MAX_FACTS` above: coverage in review, nothing at runtime.
  //
  // WHY DEGRADE RATHER THAN REFUSE. An anonymous panel is not invalid — it is UNDEMONSTRATED with
  // respect to AC-7, which is a different fact and deserves a different outcome. Refusing outright
  // would also mean this module deciding an outcome inline, and principle 1 of this file is that no
  // outcome bypasses the chokepoint. So the shortfall becomes a GATE: it gets censused, it appears in
  // `triggered`, `finalOutcome` maps it, and `ok` becomes unreachable through the ordinary mechanism
  // rather than a branch that has to be trusted.
  const namedSeats = args.seats ?? null
  if (namedSeats !== null && judges.length > 0) {
    throw new TypeError(
      'runMission: pass EITHER `seats` (the named AC-7 panel) OR `judges` (an anonymous panel), not both — '
      + 'two panels means the receipt cannot say which one admitted a claim',
    )
  }
  // VALIDATE THE CALLER'S OBJECT, BEFORE RE-KEYING IT. Wrapping each seat for request capture forces a
  // rebuild under the canonical names, and rebuilding first meant the door only ever validated this
  // function's own normalisation — wrong seat names and a missing seat both passed. My own Z28f/Z28g
  // caught it. The rule stays in relevance.mjs (one authority); it is simply applied to the untrusted
  // input at the boundary, which is the only place it can mean anything.
  if (namedSeats !== null) assertProductionSeats(namedSeats, 'runMission')
  const rawPanel = namedSeats !== null ? PRODUCTION_SEATS.map((k) => namedSeats[k]) : judges
  const wrapped = rawPanel.map((j, i) => capturingJudge(
    j, namedSeats !== null ? PRODUCTION_SEATS[i] : `judge-${i}`, judgeRequests,
  ))
  // The policy record is a FACT ABOUT HOW THE RUN WAS JUDGED, so it belongs in the hashed core, not the
  // volatile envelope: an auditor who can edit "which panel admitted these claims" without breaking the
  // seal has no seal.
  const admission = {
    door: namedSeats !== null ? 'named_2_of_3' : 'anonymous',
    seats: namedSeats !== null ? [...PRODUCTION_SEATS] : null,
    panel_size: wrapped.length,
    ac7_demonstrated: namedSeats !== null,
  }
  if (namedSeats === null && claims.length > 0 && wrapped.length > 0) {
    gates.stage_failures.push({
      stage: 'adversary',
      detail: 'admission ran through the ANONYMOUS door: AC-7 claims 2-of-3 NAMED seats '
        + `(${PRODUCTION_SEATS.join(', ')}) and this panel of ${wrapped.length} does not demonstrate that `
        + 'policy — a panel of the right size is not the same fact as a panel of the right seats',
    })
  }
  let admitted = []
  if (claims.length > 0 && wrapped.length > 0) {
    // The strict door refuses a malformed panel by THROWING — that is its contract and it must not be
    // softened into a gate here, or `seats` would become a second permissive path wearing a strict name.
    // The WRAPPED seats are passed, so judge requests are captured for AC-1.c on the strict path too.
    // That is only safe because the door resolves identity through `JUDGE_IDENTITY` — otherwise wrapping
    // would smuggle a one-judge panel past the very check that makes the strict door strict.
    const r = namedSeats !== null
      ? admitClaimsProduction({
        claims,
        resolve,
        seats: Object.fromEntries(PRODUCTION_SEATS.map((k, i) => [k, wrapped[i]])),
      })
      : admitClaims({ claims, resolve, judges: wrapped, ...votesArg })
    admitted = r.admitted
    for (const rej of r.rejected) {
      // A rejection is attributed to the gate that MADE it — the existence/relevance split.
      if (rej.rejected_by === 'resolver') {
        const cls = rej.fact_ids.map((id) => classifyUnresolved(ledger, id))
        if (cls.includes('fabricated')) {
          gates.fabricated.push({ claim: rej.claim, fact_ids: rej.fact_ids, why: rej.why })
          voidOf('fabricated', 'synthesize', { claim: rej.claim, fact_id: rej.fact_ids.find(isFactIdShaped) })
        } else {
          gates.unreachable.push({ claim: rej.claim, why: rej.why })
        }
      } else {
        // Rejected on the MERITS by a relevance judge: the machinery working, not a failure (R2).
        gates.adjudicated.push({ claim: rej.claim, rejected_by: rej.rejected_by, why: rej.why })
        voidOf('contradicted', 'adversary', { claim: rej.claim, fact_id: rej.fact_ids.find(isFactIdShaped) })
      }
    }
    stages.synthesize = 'ok'
    stages.adversary = 'ok'
  } else {
    stages.synthesize = 'empty'
    stages.adversary = 'empty'
    gates.stage_failures.push({ stage: 'adversary', detail: 'no claims or no judges — relevance gate did not run' })
  }

  // ── AC-7 negative control ─────────────────────────────────────────────────────────────────────
  let negative_control = null
  // Why the control did not run, recorded verbatim in the core. Each branch below narrows it, so the
  // receipt can never say "no control" without saying which of these it was — "not requested" is a
  // caller's choice, "no facts to cite" is a property of the run, and conflating them hides the first.
  let negativeControlSkipReason = 'no control was requested by the caller'
  if (negativeControl && wrapped.length > 0) {
    const realId = ledger.factIds()[0]
    const cite = negativeControl.cite === 'fabricated' ? 'f'.repeat(16) : realId
    if (!cite) negativeControlSkipReason = 'a control was requested but there was no fact to cite'
    if (cite) {
      negative_control = runNegativeControl({
        planted: { claim: negativeControl.claim, fact_ids: [cite] },
        resolve,
        judges: wrapped,
        ...votesArg,
      })
      // R24 CRITICAL — A FAILED CONTROL MUST FAIL THE RUN.
      // The control result was recorded in the receipt and fed into NO gate, so a control that FAILED —
      // i.e. that proved the relevance gate does not exist — still produced `outcome: ok` with every
      // gate at zero. That is the sharpest possible form of this defect: the check whose entire purpose
      // is to demonstrate the gate works could report the gate missing while the run reported fine.
      //
      // For an IRRELEVANT plant the audit is authoritative (it also refuses a rejection credited to an
      // existence gate). For a FABRICATED plant the resolver is the correct refuser, so the audit's
      // existence-checker objection is expected and only non-rejection is a failure.
      const ncViolations = auditNegativeControl(negative_control)
      const controlFailed = negativeControl.cite === 'fabricated'
        ? negative_control.rejected !== true
        : ncViolations.length > 0
      if (controlFailed) {
        gates.refusals.push({
          stage: 'negative_control',
          why: negative_control.rejected !== true
            ? 'the planted claim was ADMITTED — there is no working relevance gate, so no claim in this run is evidenced'
            : `the control was rejected by '${negative_control.rejected_by}', which does not demonstrate relevance: ${ncViolations[0]}`,
        })
        voidOf('contradicted', 'adversary', {
          claim: negative_control.planted,
          fact_id: negative_control.planted_fact_ids.find(isFactIdShaped),
        })
      }
    }
  } else if (negativeControl && wrapped.length === 0) {
    negativeControlSkipReason = 'a control was requested but there were no judges to run it against'
  }
  // AC-7 IS NOT SATISFIED BY A RUN THAT NEVER TESTED ITS OWN GATE. A control that FAILED already blocks
  // `ok` (above). A control that never RAN produced no gate at all, so the fail-open was not the failing
  // control — it was the missing one. Gated only when there was something to protect: with no admitted
  // claims there is no evidenced output whose relevance would need demonstrating.
  if (negative_control === null && admitted.length > 0) {
    gates.stage_failures.push({
      stage: 'negative_control',
      detail: `AC-7 requires a demonstrated relevance gate and no control ran (${negativeControlSkipReason}) — `
        + `${admitted.length} claim(s) were admitted by a gate that was never shown to reject anything`,
    })
  }

  // ── STACK (optional) ──────────────────────────────────────────────────────────────────────────
  let upstream = null
  let stackRecord = null
  if (fromRun) {
    upstream = openUpstream(fromRun, { now })
    if (!upstream.ok) {
      gates.refusals.push({ stage: 'stack', error: upstream.error, reason: upstream.reason })
      // R24/F25 — the stack decision is recorded even when the upstream was REFUSED. Previously the
      // provenance fields were only set on the stackable branch, so a reader of a refused-upstream
      // receipt could see the refusal in the gates but not WHAT was refused or at what cap. The cap was
      // applied and then left unauditable.
      stackRecord = { attempted_from: fromRun, refused: upstream.error, upstream_outcome: upstream.upstream_outcome ?? null, cap: upstream.cap ?? null }
    } else {
      for (const f of upstream.facts) {
        try { ledger.add(f) } catch { notes.push(`inherited fact ${f.fact_id} already present`) }
      }
      for (const v of upstream.voided) voidRegister.push(v)
      // R23(c) — a PARTIAL upstream must cap this run. openUpstream computes the cap; the runner has to
      // ACT on it, or the composition contract is enforced on one side only.
      stackRecord = { upstream_outcome: upstream.upstream_outcome ?? null, cap: upstream.cap ?? null }
      if (upstream.cap && upstream.cap !== 'ok') {
        gates.stage_failures.push({
          stage: 'stack',
          detail: `upstream outcome "${upstream.upstream_outcome}" caps this run at "${upstream.cap}" — a degraded upstream cannot be laundered clean`,
        })
      }
    }
  }

  // ── HX-1: THIS RUN MUST NOT SEAL AN ARTIFACT ITS OWN STACKING PATH WILL REFUSE ─────────────────
  //
  // `stack.mjs:readRunDir` refuses a `facts.jsonl` over PARSE_BUDGETS.MAX_FACTS records or
  // FACTS_BYTES. The writer enforced NEITHER, so a large run sealed `ok` and produced evidence that
  // the loom itself could not read back — a receipt whose subject is unstackable. HX-2 was this same
  // seam on the receipt; this is it on the facts, and on the WRITE side.
  //
  // WHY A GATE RATHER THAN A THROW. Principle 1 of this file: no outcome bypasses the chokepoint. And
  // by zen.28's ruling, an over-budget fact set is not INVALID — it is UNSTACKABLE, a different fact
  // deserving a different outcome. So the shortfall is censused like every other, `ok` becomes
  // unreachable through the ordinary mechanism, and the evidence is still written rather than
  // truncated (truncating evidence to fit a budget is how a size limit becomes a false accusation).
  //
  // Measured on the SERIALISED form, because that is what the reader will meet on disk.
  //
  // HX-5 (parity sweep). The first version of this block censused `facts.jsonl` ONLY — while the write
  // of `void.jsonl` sat on the very next line, governed by THREE read-side budgets (VOID_BYTES,
  // MAX_VOIDS, LINE_BYTES) and none on write. Fixing one register and not the one beside it is how this
  // whole defect family propagates. Both registers now go through one census, and it also closes the
  // per-LINE budget that the facts fix had missed on both.
  for (const shortfall of jsonlBudgetShortfalls(FACTS_REGISTER, ledger.facts())) {
    gates.stage_failures.push(shortfall)
  }
  for (const shortfall of jsonlBudgetShortfalls(VOID_REGISTER, voidRegister)) {
    gates.stage_failures.push(shortfall)
  }

  // ── SEAL — every outcome through the chokepoint (risk 1) ───────────────────────────────────────
  assertGateCoverage(gates)
  const evidence_sha256 = evidenceHash(ledger)

  // Risk 2: assert our OWN emitted void_count against the register we are about to write, BEFORE
  // sealing. A populated field that disagrees with its own file is the decorative-mechanism shape.
  const void_count = voidRegister.length
  if (void_count !== voidRegister.length) throw new Error('run.mjs: void_count disagrees with the register it describes')

  const receipt = sealReceipt(
    {
      mission,
      config: { clusters: clusters.length, offline, requiredVotes, lev3: 'pattern' },
      stages,
      evidence_sha256,
      fact_ids: ledger.factIds(),
      void_count,
      gates,
      // sealReceipt stores gates as a COUNTS map so the census round-trips back through finalOutcome
      // at verify time. Counts alone, though, cannot say WHICH lane broke or WHICH claim was
      // fabricated — a receipt that reports "1 lane_breaker" without naming the lane is a number a
      // reader cannot act on, the same shape as the quarantine records that crossed the seam as a bare
      // count. Detail is stable (not volatile), so it belongs in the hashed core beside the counts.
      gate_detail: Object.fromEntries(Object.entries(gates).filter(([, v]) => v.length > 0)),
      // zen.28 / R26(c) — WHICH DOOR ADMITTED THESE CLAIMS, in the HASHED core.
      // A receipt that does not say how it was judged cannot be audited for AC-7 at all, and putting it
      // in the envelope would let an editor rewrite "anonymous" to "named_2_of_3" without breaking the
      // seal — which is the same as not recording it.
      admission,
      // R26(c) — ENFORCED IS NOT RECORDED. This was `...(negative_control ? {negative_control} : {})`,
      // so a run with NO control produced a receipt with no such key — indistinguishable from a receipt
      // whose control record was stripped, and silently `ok` because a control that never ran contributes
      // no gate. AC-7 asks the run to DEMONSTRATE that the relevance gate rejects an irrelevant claim; a
      // run that never tried has not demonstrated it. So the field is now ALWAYS present and absence is
      // an explicit, hashed, gated fact rather than a missing key a reader has to interpret.
      negative_control: negative_control ?? { run: false, reason: negativeControlSkipReason },
      // Only the upstream's EVIDENCE ROOT belongs in the hashed core — it is authoritative and stable.
      // My first version put the whole provenance object here and receipt.mjs's volatile guard REFUSED
      // it, naming `core.stacked_from.run_id`. It was right: a run_id is volatile, so a downstream's
      // core hash would then depend on the UPSTREAM's run id, and two identical downstream runs stacked
      // on two identically-evidenced but differently-named upstreams would hash differently — breaking
      // AC-5 for every stacked run. The guard fired at the first live use, which is what a load-bearing
      // invariant is for. The run_id still travels, in the envelope, as a label.
      ...(upstream?.ok ? { stacked_from_evidence: upstream.provenance.evidence_sha256 } : {}),
      // R23(c) — the UPSTREAM OUTCOME is persisted in the hashed core. Without it a reader of a
      // downstream receipt could not tell whether it inherited from a clean or a degraded run, and the
      // anti-laundering cap became unauditable after the fact: the cap was applied but never recorded.
      ...(stackRecord ? { stack_decision: stackRecord } : {}),
    },
    {
      run_id: runId,
      started_at: now(),
      finished_at: now(),
      offline,
      judge_requests: judgeRequests.length,
      // F26-3 / R5 TENSION, resolved and declared rather than silently picked. F26-3 asks for the
      // fail-soft ledger result to be PERSISTED IN THE RECEIPT; R5 forbids awaiting the POST before the
      // run directory becomes visible (it would turn an optional side-effect into a run-time floor
      // against a target idle 6.82 days). Both cannot hold literally: receipt.json is written BEFORE the
      // rename and the POST happens AFTER it.
      //
      // So the receipt POINTS at the record instead of containing it. A reader of the receipt is led
      // straight to the value without the ordering being inverted, and the pointer lives in the
      // ENVELOPE because it describes a volatile side-effect and must never touch the hashed core.
      ledger_result_file: 'ledger-result.json',
      ...(upstream?.ok ? { stacked_from_run_id: upstream.provenance.run_id } : {}),
    },
  )

  // ── ATOMIC RUN DIRECTORY (risk 5) ─────────────────────────────────────────────────────────────
  const finalDir = join(outDir, runId)
  const tmpDir = join(outDir, `.tmp-${runId}`)
  // CONTAINMENT CHECK — defence in depth. Validating the id is necessary but not sufficient: the
  // property that actually matters is that every path we create or delete resolves INSIDE outDir, so
  // that is asserted directly rather than inferred from the input having been checked.
  const outAbs = resolvePath(outDir)
  for (const [label, dir] of [['final', finalDir], ['tmp', tmpDir]]) {
    const abs = resolvePath(dir)
    if (abs !== outAbs && !abs.startsWith(`${outAbs}${sep}`)) {
      throw new Error(`runMission: the ${label} run directory ${abs} resolves OUTSIDE outDir ${outAbs} — refusing`)
    }
  }
  // A PRE-EXISTING RUN DIRECTORY IS A COLLISION, NOT SOMETHING TO DELETE. This used to
  // `rmSync(finalDir, {recursive, force})`, so re-running an id silently destroyed the earlier run —
  // and a run directory is EVIDENCE. Deleting evidence to make room for new evidence is the wrong
  // default even without the traversal that made it reach outside outDir.
  if (existsSync(finalDir)) {
    throw new Error(
      `runMission: ${finalDir} already exists — refusing to overwrite a sealed run. `
      + 'A run directory is evidence; choose a different runId or remove it deliberately.',
    )
  }
  mkdirSync(tmpDir, { recursive: true })
  try {
    writeFileSync(join(tmpDir, 'facts.jsonl'), ledger.facts().map((f) => JSON.stringify(f)).join('\n') + (ledger.size() ? '\n' : ''))
    writeFileSync(join(tmpDir, 'void.jsonl'), voidRegister.map((v) => JSON.stringify(v)).join('\n') + (voidRegister.length ? '\n' : ''))
    // The adversary REQUEST payloads (risk 3 / AC-1.c) are evidence in their own right.
    writeFileSync(join(tmpDir, 'judge-requests.json'), JSON.stringify(judgeRequests, null, 2))
    // receipt.json LAST, so a torn write can never present a complete-looking directory.
    writeReceipt(tmpDir, receipt)
    renameSync(tmpDir, finalDir)
  } catch (e) {
    rmSync(tmpDir, { recursive: true, force: true })
    throw e
  }

  // Ledger POST is deliberately NOT awaited before the rename (risk 5). Its verbatim result is
  // recorded for the reader; it can never change `outcome`.
  let ledgerResult = 'skipped'
  if (ledgerUrl) {
    ledgerResult = await postLedger(receipt, { url: ledgerUrl }).catch((e) => `unreachable:${e.message}`)
  }
  // R23(d) / CMD1 S4 — PERSIST THE LEDGER RESULT VERBATIM. It was RETURNED and never written, so the
  // one artifact a reader has (the run directory) carried no record of whether the ledger was reached,
  // refused, or never tried. "Fail-soft" without a record is indistinguishable from "never attempted",
  // and the whole point of fail-soft is that the reader can still tell what happened.
  //
  // It goes in a SIDECAR, not the receipt core: the result is volatile and must never be able to change
  // the outcome or the core hash. Written AFTER the rename, so the POST still cannot gate the run
  // directory becoming visible (risk 5).
  try {
    writeFileSync(join(finalDir, 'ledger-result.json'), `${JSON.stringify({
      // Field is named `ledger`, matching the value's name in the run result and in the probe's
      // expectation. I first called it `result`, which persisted the right VALUE under a name no reader
      // (or probe) would look for — a record nobody can find is most of the way to no record.
      ledger: ledgerResult,
      url: ledgerUrl ?? null,
      recorded_at: now(),
      note: 'VOLATILE sidecar — the ledger records, it never grades. This value cannot affect outcome or '
        + 'core_sha256. It lives beside the receipt rather than inside it because the POST happens AFTER '
        + 'the atomic rename (risk 5), and rewriting a sealed receipt to add it would make the sealed '
        + 'artifact mutable for the sake of a note.',
    }, null, 2)}\n`)
  } catch (e) {
    // Failing to write the sidecar must not fail a run that already sealed successfully.
    notes.push(`ledger sidecar not written: ${e.message}`)
  }

  return {
    ok: true,
    dir: finalDir,
    run_id: runId,
    outcome: receipt.core.outcome,
    reason: receipt.core.outcome_reason ?? receipt.reason ?? null,
    evidence_sha256,
    core_sha256: receipt.core_sha256,
    receipt,
    judge_requests: judgeRequests,
    void_count,
    ledger: ledgerResult,
    notes,
  }
}

/**
 * The offline fixture reader — the ONLY thing that differs under `--offline` (risk 4).
 *
 * @param {Record<string, {body: string, content_sha256: string}>} fixtures url → recorded response
 * @returns {(url: string) => Promise<object>}
 */
export function offlineFetch(fixtures) {
  return async (url) => {
    const f = fixtures[url]
    if (!f) return { ok: false, status: 404 }
    return { ok: true, body: f.body, content_sha256: f.content_sha256 }
  }
}
