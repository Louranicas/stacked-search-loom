/**
 * SSL2 receipt writer + THE SINGLE OUTCOME CHOKEPOINT.
 *
 * WHY THIS MODULE EXISTS
 * ---------------------
 * Two reviewer findings are load-bearing here, and both are answered STRUCTURALLY rather than by
 * review discipline:
 *
 * 1. Zen HIGH-5 / AC-4 — "refusal/partial/degraded must never emit `ok`". Every outcome in the
 *    pipeline flows through `finalOutcome()`. `ok` is reachable only when every gate named in the
 *    frozen `OK_REQUIRES` list is empty, and unknown non-empty gates fail CLOSED. A behavioural
 *    test only covers the fixture you thought of; `OK_REQUIRES` lets a test assert the guard itself.
 *
 * 2. AC-5 — reproducible receipts. The receipt is split into `core` (hashed, stable) and `envelope`
 *    (VOLATILE, excluded). `receiptHash()` hashes ONLY `core`. Hashing the whole receipt makes AC-5
 *    fail permanently and correctly, so `buildReceipt()`/`sealReceipt()` REFUSE a core that contains
 *    a volatile field rather than letting the instability ship.
 *
 * THE R2 RULING (binding, from CMD1) — the two-class rule
 * -----------------------------------------------------
 * - `fabricated` non-empty (synthesis cited a fact_id the runner never minted) => NOT ok. Integrity
 *   failure; the reader must see it.
 * - `adjudicated` non-empty (a claim rejected on the merits by 2-of-3 consensus, all fact_ids
 *   resolvable) => `ok` is STILL POSSIBLE. That is the machinery working. Without this carve-out,
 *   normal adversarial pruning would read as failure and would punish exactly the dissent we want.
 *
 * The distinction is declared in `GATE_OUTCOME` (data), not buried in a branch, so it is assertable.
 *
 * DEPENDENCIES: Node built-ins only (`node:crypto`, `node:fs`, `node:path`, `node:http`).
 */

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'
import { types as utilTypes } from 'node:util'
import { OUTCOMES, RECEIPT_BYTES } from './schemas.mjs'
import { canonicalJson, OUTCOME_SEVERITY as SSOT_SEVERITY } from './canonical.mjs'

// IMPORT-then-EXPORT — see the note in lib/facts.mjs. A bare `export ... from` leaves this module's
// own uses unbound.
export { canonicalJson }

// ---------------------------------------------------------------------------
// §1  THE OUTCOME CHOKEPOINT
// ---------------------------------------------------------------------------

/**
 * The gate keys that MUST be empty for `outcome === 'ok'` (AC-4, structural form).
 *
 * A test can assert the guard against this list instead of against a hand-picked fixture: for every
 * subset of these keys, `finalOutcome` must refuse `ok`. `adjudicated` is deliberately ABSENT — see
 * the R2 ruling in the module header.
 *
 * This list is LOAD-BEARING, not documentation: `finalOutcome` reads it to decide whether a gate
 * blocks `ok`. Removing a key from it changes behaviour (and is caught by the exhaustive sweep in
 * test/receipt.test.mjs), which is what keeps the declaration honest.
 *
 * @type {readonly string[]}
 */
export const OK_REQUIRES = Object.freeze([
  'refusals',
  'stage_failures',
  'fabricated',
  'unreachable',
  'lane_breakers',
])

/** The one known gate whose non-emptiness does NOT block `ok` (R2 ruling). @type {string} */
export const ADJUDICATED_GATE = 'adjudicated'

/** Every gate key this module recognises. Anything else fails closed. @type {readonly string[]} */
export const KNOWN_GATES = Object.freeze([...OK_REQUIRES, ADJUDICATED_GATE])

/**
 * Declarative severity mapping: which outcome each non-empty gate contributes.
 *
 * `adjudicated -> 'ok'` IS the R2 two-class rule, stated as data so a reviewer can read the ruling
 * off the module instead of tracing control flow.
 *
 * `lane_breakers -> 'partial'` follows docs/DESIGN_V2.md §5 ("a dead lane degrades the run to
 * `partial` and is NAMED in the receipt").
 *
 * @type {Readonly<Record<string, string>>}
 */
export const GATE_OUTCOME = Object.freeze({
  refusals: 'refused',
  stage_failures: 'partial',
  fabricated: 'partial',
  lane_breakers: 'partial',
  unreachable: 'degraded',
  [ADJUDICATED_GATE]: 'ok',
})

/**
 * Ordered severity over the closed `OUTCOMES` enum. `finalOutcome` returns the MOST severe outcome
 * contributed by any non-empty gate.
 *
 * `partial > degraded` because `partial` means the RESULT SET is incomplete (a claim was shed),
 * whereas `degraded` means capability was reduced (a source was unreachable) but what came back is
 * whole. Both are not-`ok`; the ordering only decides which label a mixed run carries.
 *
 * @type {Readonly<Record<string, number>>}
 */
export { OUTCOME_SEVERITY } from './canonical.mjs'

/** Outcome assigned to an unrecognised non-empty gate key. Fail-closed. @type {string} */
export const UNKNOWN_GATE_OUTCOME = 'partial'

/**
 * Normalise any gate representation to a count. Fail-closed: anything this function cannot read as
 * "empty" counts as PRESENT, so a novel representation can never silently unlock `ok`.
 *
 * Numbers are accepted because a sealed receipt stores gates as a counts map (see `sealReceipt`),
 * and that counts map must round-trip back through this same chokepoint at verify time.
 *
 * @param {unknown} value - array of failures, a count, a map, a flag, or nothing.
 * @returns {number} number of entries in the gate (0 = empty).
 */
/** Whether a value is a Proxy. Node built-in; a proxy can lie about its own keys, so it must be
 * identified rather than inspected. */
const isProxy = (v) => utilTypes.isProxy(v)

export function gateSize(value) {
  if (value === undefined || value === null || value === false) return 0
  if (Array.isArray(value)) return value.length
  if (typeof value === 'number') {
    // F4: -1, NaN and 0.5 all collapsed to 0 — a NEGATIVE or non-integral count is not "no failures",
    // it is a value this function cannot interpret. Only 0 itself means empty.
    if (Number.isInteger(value) && value >= 0) return value
    return 1
  }
  if (typeof value === 'string') return value.length > 0 ? 1 : 0
  if (typeof value === 'boolean') return 1 // `false` already returned 0 above
  if (value instanceof Map || value instanceof Set) return value.size
  // F4 (observer). This was `Object.keys(value).length` for EVERY object, so the entire exotic-object
  // class read as EMPTY: a generator holding a pending failure, a Date, a RegExp, an Error, a Proxy
  // with ownKeys=[], a class instance with private fields, an array iterator — all 0 own enumerable
  // keys, all therefore "empty", all able to unlock `ok`. The `return 1` fallback below was
  // UNREACHABLE for objects, so the docstring's promise ("anything this function cannot read as
  // 'empty' counts as PRESENT, so a novel representation can never silently unlock ok") was false for
  // the widest input class there is.
  //
  // Only a PLAIN object can be counted by its keys. Anything else is a representation this function
  // does not understand, which is exactly the case the fail-closed rule exists for.
  if (typeof value === 'object') {
    // A PROXY must be caught explicitly. `Object.getPrototypeOf` returns the TARGET's prototype, so a
    // proxy over a plain object took the plain path — and then `Object.keys` returns whatever the
    // proxy's ownKeys trap says, which may be `[]` over a target holding real failures. The object is
    // free to lie about its own contents, so it can never be counted; it is PRESENT by definition.
    if (isProxy(value)) return 1
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) return Object.keys(value).length
    return 1 // exotic object — unreadable means PRESENT, never empty
  }
  return 1 // function, symbol, bigint, ... — unreadable means present
}

/**
 * THE ONE FUNCTION EVERY OUTCOME FLOWS THROUGH (AC-4).
 *
 * `ok` is returned only when every `OK_REQUIRES` gate is empty AND no unrecognised gate is
 * non-empty. `adjudicated` is recorded and named but never downgrades the outcome (R2 ruling).
 *
 * @param {Record<string, unknown>} gates - failure lists, e.g.
 *   `{ stage_failures, fabricated, unreachable, lane_breakers, adjudicated }`.
 *   `refusals` is also honoured so that `refused` is reachable through this same chokepoint instead
 *   of being set by hand somewhere else in the pipeline.
 * @param {{requireAllGates?: boolean}} [options] - `requireAllGates: true` refuses `ok` unless every
 *   `OK_REQUIRES` key is EXPLICITLY present (an uncomputed gate is not a passed gate). Default
 *   `false`: NO LONGER RELAXES THE OUTCOME (R16 item 3). An absent or placeholder gate blocks `ok`
 *   unconditionally; this flag only widens the reported reason. Retained for report compatibility.
 * @returns {Readonly<{outcome: string, reason: string, triggered: readonly object[],
 *   counts: Readonly<Record<string, number>>, missing: readonly string[]}>}
 *   `outcome` is always a member of `OUTCOMES`; `reason` is always a non-empty string.
 */
export function finalOutcome(gates, options = {}) {
  const requireAllGates = options?.requireAllGates === true

  if (gates === null || typeof gates !== 'object' || Array.isArray(gates)) {
    return Object.freeze({
      outcome: 'refused',
      reason: `refused: finalOutcome received ${Array.isArray(gates) ? 'an array' : typeof gates} instead of a gate object — fail-closed`,
      triggered: Object.freeze([]),
      counts: Object.freeze({}),
      missing: Object.freeze([...OK_REQUIRES]),
    })
  }

  /** @type {Record<string, number>} */
  // Claim-2 (observer): a plain `{}` inherits Object.prototype's `__proto__` accessor, so
  // `counts['__proto__'] = 7` invoked the SETTER — a no-op for a non-object value — and the key
  // landed in NEITHER counts, missing, NOR reason. A receipt carrying "__proto__": 7 inside its
  // hashed gates verified as ok=true with 7 entries of an unknown gate completely invisible. Every
  // OTHER unknown key was correctly censused; only this one vanished.
  // THIRD instance of this class in this repo (facts.mjs factCore, receipt.mjs here) — the pattern
  // is `obj[untrustedKey] = v` on a prototype-bearing object, and the fix is a null prototype plus
  // defineProperty so no inherited accessor can intercept the write.
  const counts = Object.create(null)
  for (const key of KNOWN_GATES) {
    Object.defineProperty(counts, key, { value: 0, enumerable: true, writable: true, configurable: true })
  }
  for (const key of Object.keys(gates)) {
    Object.defineProperty(counts, key, {
      value: gateSize(gates[key]), enumerable: true, writable: true, configurable: true,
    })
  }

  // R16 item 3 + observer F3: EMPTY-OR-ABSENT GATES ARE NON-ok, BY DEFAULT.
  //
  // Presence was tested with hasOwnProperty while emptiness was tested with gateSize, so `null` —
  // the canonical JSON encoding of "not computed" — read as PRESENT and EMPTY and yielded `ok`.
  // Same for undefined/NaN/0. An uncomputed gate is not a passed gate, so a gate now counts as
  // COMPUTED only when its value is an interpretable result: an array (a live decision) or a number
  // (a sealed receipt's counts map, which must round-trip back through this same chokepoint).
  //
  // Crucially this no longer depends on `requireAllGates`: absence blocks `ok` unconditionally. That
  // removes the flag as an attack surface — F2 showed `gate_policy` sits INSIDE the tamperable region,
  // so a policy that could be flipped to relax the rule was never a real gate.
  const computed = (key) => {
    if (!Object.prototype.hasOwnProperty.call(gates, key)) return false
    const v = gates[key]
    if (Array.isArray(v)) return true
    if (typeof v === 'number') return Number.isFinite(v)
    // A Set/Map is a legitimate live representation; anything else (null, undefined, NaN, a string,
    // an object) is a placeholder, not a decision.
    return v instanceof Set || v instanceof Map
  }
  const missing = OK_REQUIRES.filter((key) => !computed(key))

  const triggered = []
  const reasons = []
  let outcome = 'ok'
  let severity = 0

  for (const key of Object.keys(counts)) {
    const count = counts[key]
    if (count === 0) continue
    const known = KNOWN_GATES.includes(key)
    // `OK_REQUIRES` is the SINGLE authority on whether a gate blocks `ok` — not a parallel
    // declaration that could silently disagree with the logic. An unrecognised gate always blocks
    // (fail-closed). `GATE_OUTCOME` only supplies the LABEL, and a label that would contradict the
    // authority (zero severity for a blocking gate) falls back to the fail-closed outcome.
    const blocking = known ? OK_REQUIRES.includes(key) : true
    const declared = known ? GATE_OUTCOME[key] : UNKNOWN_GATE_OUTCOME
    const mapped = blocking && SSOT_SEVERITY[declared] === 0 ? UNKNOWN_GATE_OUTCOME : declared
    triggered.push(Object.freeze({ gate: key, count, outcome: mapped, ok_blocking: blocking, known }))
    if (!blocking) continue
    reasons.push(known ? `${key}=${count}` : `unknown_gate:${key}=${count}`)
    if (SSOT_SEVERITY[mapped] > severity) {
      severity = SSOT_SEVERITY[mapped]
      outcome = mapped
    }
  }

  // R16 item 3: an UNCOMPUTED gate blocks `ok` UNCONDITIONALLY. This was gated on
  // `requireAllGates`, i.e. opt-in — and F2 showed `gate_policy` lives INSIDE the tamperable region
  // of the receipt, so a rule that could be switched off by editing the artifact it governs was never
  // a gate at all. `requireAllGates` is retained ONLY to widen the report (naming every ungated
  // gate); it can no longer relax the outcome.
  if (missing.length > 0 && outcome === 'ok') {
    outcome = UNKNOWN_GATE_OUTCOME
    reasons.push(`ungated:${missing.join('+')}`)
  }

  let reason
  if (outcome === 'ok') {
    const adjudicated = counts[ADJUDICATED_GATE] || 0
    reason = adjudicated > 0
      ? `ok: every ok-blocking gate empty; ${ADJUDICATED_GATE}=${adjudicated} recorded (claims rejected on the merits by consensus — the machinery working, not a failure)`
      : 'ok: every ok-blocking gate empty'
    if (missing.length > 0) reason += ` [gates not supplied: ${missing.join(', ')}]`
  } else {
    reason = `${outcome}: ${reasons.join(', ')}`
  }

  return Object.freeze({
    outcome,
    reason,
    triggered: Object.freeze(triggered),
    counts: Object.freeze(counts),
    missing: Object.freeze(missing),
  })
}

// ---------------------------------------------------------------------------
// §2  CANONICAL HASHING
// ---------------------------------------------------------------------------

/**
 * sha256 hex of a UTF-8 string. Used for the receipt core hash.
 *
 * @param {string} data
 * @returns {string} 64-char lowercase hex digest.
 */
export function sha256(data) {
  return createHash('sha256').update(String(data), 'utf8').digest('hex')
}

// NOTE: a local `canonicalise` helper lived here and became DEAD when canonicalJson moved to the SSOT
// (R8). Removed rather than left in place: a dead second implementation of a hash rule is a seam
// waiting to be re-adopted by the next person who greps for it — five of this repo's seams began as a
// second implementation that looked harmless.

/**
 * Deterministic JSON for hashing. Key-order independent, `undefined`-stable, `NaN`-rejecting.
 *
 * @param {unknown} value
 * @returns {string}
 */

// ---------------------------------------------------------------------------
// §3  RECEIPT: core (hashed) vs envelope (volatile)
// ---------------------------------------------------------------------------

/** Name of the receipt file inside a run directory. @type {string} */
export const RECEIPT_FILENAME = 'receipt.json'

/**
 * Field names that are VOLATILE by definition and therefore banned from `receipt.core` (AC-5).
 *
 * `ledger` is on this list on purpose: a ledger POST result must never be able to change the core
 * hash, which is the same invariant as "a ledger success must never upgrade the outcome".
 *
 * @type {readonly string[]}
 */
export const RECEIPT_VOLATILE_KEYS = Object.freeze([
  'run_id',
  'started_at',
  'finished_at',
  'observed_at',
  'fetched_at',
  'timestamp',
  'wall_clock',
  'duration_ms',
  'durations',
  'elapsed_ms',
  'agent_id',
  'agent_ids',
  'ledger',
  'host',
  'hostname',
  'pid',
  'node_version',
])

/**
 * Locate every volatile key inside a value, reporting dotted paths so the error can name the exact
 * field to move into the envelope.
 *
 * @param {unknown} node
 * @param {string} path
 * @param {string[]} [out]
 * @returns {string[]}
 */
function findVolatile(node, path, out = []) {
  if (node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    node.forEach((child, i) => findVolatile(child, `${path}[${i}]`, out))
    return out
  }
  for (const key of Object.keys(node)) {
    const childPath = `${path}.${key}`
    if (RECEIPT_VOLATILE_KEYS.includes(key)) out.push(childPath)
    findVolatile(node[key], childPath, out)
  }
  return out
}

/**
 * Hash ONLY `receipt.core`. The envelope and the stored `core_sha256` are excluded by construction,
 * so the hash cannot be self-referential and cannot move when a run_id or duration changes (AC-5).
 *
 * @param {{core?: unknown}} receipt
 * @returns {string} sha256 hex of the canonical core.
 * @throws {TypeError|Error} when there is no core to hash.
 */
export function receiptHash(receipt) {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new TypeError('receiptHash requires a receipt object with a `core` region')
  }
  if (receipt.core === undefined) {
    throw new Error('receipt has no `core` — the hashed-stable region is required (AC-5)')
  }
  return sha256(canonicalJson(receipt.core))
}

/**
 * Assemble a receipt from a stable core and a volatile envelope, refusing the AC-5 failure mode at
 * construction time rather than at verify time.
 *
 * @param {Record<string, unknown>} core - mission, config, stage outcomes, evidence_sha256, outcome,
 *   fact_ids. Must contain NO volatile field, at any depth.
 * @param {Record<string, unknown>} [envelope] - run_id, wall-clock timestamps, durations, agent ids,
 *   ledger status. Never hashed.
 * @returns {{core: object, envelope: object, core_sha256: string}}
 * @throws {Error} when core carries a volatile field or an outcome outside `OUTCOMES`.
 */
export function buildReceipt(core, envelope = {}) {
  if (core === null || typeof core !== 'object' || Array.isArray(core)) {
    throw new TypeError('buildReceipt requires a `core` object')
  }
  if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new TypeError('buildReceipt requires an `envelope` object')
  }
  const volatile = findVolatile(core, 'core')
  if (volatile.length > 0) {
    throw new Error(
      `receipt.core contains VOLATILE field(s) [${volatile.join(', ')}] — move them to receipt.envelope, `
      + 'or AC-5 (hash-stable offline rerun) fails permanently and correctly',
    )
  }
  if (core.outcome !== undefined && !OUTCOMES.includes(core.outcome)) {
    throw new Error(`receipt.core.outcome ${JSON.stringify(core.outcome)} is outside the closed enum [${OUTCOMES.join('|')}]`)
  }
  const receipt = { core, envelope }
  receipt.core_sha256 = receiptHash(receipt)
  return receipt
}

/**
 * Build a receipt whose outcome is DERIVED, never supplied — the construction-site form of the AC-4
 * guard. Gates are stored in the core as a counts map so the derivation is reproducible at rest by
 * `verifyReceipt`, while the full (timestamp-bearing) void register stays in `void.jsonl`.
 *
 * @param {{gates: Record<string, unknown>, outcome?: never} & Record<string, unknown>} coreFields -
 *   core fields plus the raw `gates`. Supplying `outcome` is an error: it would bypass the chokepoint.
 * @param {Record<string, unknown>} [envelope]
 * @param {{requireAllGates?: boolean}} [options] - forwarded to `finalOutcome` and recorded in the
 *   core as `gate_policy` so verification re-derives under the same rule.
 * @returns {{core: object, envelope: object, core_sha256: string}}
 * @throws {Error} when `outcome` is supplied by the caller or `gates` is absent.
 */
/**
 * Reject a malformed gate count at SEAL time.
 *
 * RECEIPT-SEAL-REFUSES-MALFORMED-COUNTS (Zen R19). sealReceipt accepted NEGATIVE counts and
 * normalised them to zero, so `{fabricated: -3}` was sealed as `fabricated: 0` — a malformed input
 * silently became a CLEAN GATE inside the hashed core, and the receipt then verified. Normalising an
 * uninterpretable value toward "no failures" is the fail-open direction; at seal time, where the
 * artifact becomes authoritative, it must be a refusal.
 *
 * @param {Record<string, unknown>} gates
 * @throws {Error} naming every malformed gate
 */
function assertGateCountsWellFormed(gates) {
  if (gates === null || typeof gates !== 'object') return
  const bad = []
  for (const k of Object.keys(gates)) {
    const v = gates[k]
    if (typeof v === 'number' && !(Number.isInteger(v) && v >= 0)) bad.push(`${k}=${String(v)}`)
  }
  if (bad.length > 0) {
    throw new Error(
      `sealReceipt: malformed gate count(s) ${bad.join(', ')} — a negative or non-integral count is not `
      + 'a clean gate and must not be normalised to zero inside the hashed core',
    )
  }
}

export function sealReceipt(coreFields, envelope = {}, options = {}) {
  assertGateCountsWellFormed(arguments[0] && arguments[0].gates)
  if (coreFields === null || typeof coreFields !== 'object' || Array.isArray(coreFields)) {
    throw new TypeError('sealReceipt requires a core-fields object containing `gates`')
  }
  if (coreFields.outcome !== undefined) {
    throw new Error('sealReceipt refuses a caller-supplied `outcome` — the outcome is derived by finalOutcome (AC-4 chokepoint)')
  }
  if (coreFields.gates === undefined) {
    throw new Error('sealReceipt requires `gates` — an outcome with no gate evidence is unauditable')
  }
  const { gates, ...rest } = coreFields
  const decided = finalOutcome(gates, options)
  // OBSERVER F5 FIXED. This persisted `decided.counts`, which finalOutcome SEEDS with every
  // KNOWN_GATES key at 0 for its own census. So the record of which gates were NEVER COMPUTED was
  // destroyed by the act of sealing: at rest every gate read as computed-and-clean, finalOutcome
  // re-derived `ok`, and an HONEST receipt that had sealed as `partial` then FAILED ITS OWN VERIFIER.
  // The only way to make such a receipt verify was to tamper its outcome to `ok` — a verifier that
  // rewards laundering and punishes honesty, which is as inverted as this codebase got.
  //
  // sealReceipt's own docstring promised "the derivation is reproducible at rest". It was not. Now the
  // persisted map contains ONLY the gates that were actually supplied, so an absent gate is absent at
  // rest exactly as it was at seal time, and R16's uncomputed-gate rule reaches the same verdict on
  // both sides.
  const suppliedKeys = gates !== null && typeof gates === 'object' ? Object.keys(gates) : []
  const persistedCounts = {}
  for (const k of suppliedKeys) {
    if (Object.prototype.hasOwnProperty.call(decided.counts, k)) persistedCounts[k] = decided.counts[k]
  }
  const core = {
    ...rest,
    gates: persistedCounts,
    gate_policy: { requireAllGates: options?.requireAllGates === true },
    outcome: decided.outcome,
    outcome_reason: decided.reason,
  }
  return buildReceipt(core, envelope)
}

/**
 * Create the run directory (recursively) and write `receipt.json`, stamping the core hash beside the
 * core rather than inside it.
 *
 * The file is written pretty-printed for human audit; the hash is over the CANONICAL form, so
 * reformatting the file never invalidates it while editing any core value always does.
 *
 * @param {string} dir - run directory; created if absent.
 * @param {{core?: unknown, envelope?: unknown}} receipt
 * @returns {{path: string, core_sha256: string, bytes: number}}
 */
export function writeReceipt(dir, receipt) {
  if (typeof dir !== 'string' || dir.length === 0) {
    throw new TypeError('writeReceipt requires a non-empty directory path')
  }
  const core_sha256 = receiptHash(receipt)
  const onDisk = {
    core: receipt.core,
    envelope: receipt.envelope === undefined ? {} : receipt.envelope,
    core_sha256,
  }
  mkdirSync(dir, { recursive: true })
  const path = join(dir, RECEIPT_FILENAME)
  const json = `${JSON.stringify(onDisk, null, 2)}\n`
  writeFileSync(path, json, 'utf8')
  return { path, core_sha256, bytes: Buffer.byteLength(json, 'utf8') }
}

/**
 * Recompute the core hash from disk and compare it to the stored one. Also re-derives the outcome
 * from the stored gate counts, so a receipt whose `outcome` was hand-edited AND re-hashed is still
 * caught (AC-4 enforced at rest, not only at emit time).
 *
 * Never throws — a broken receipt is a reported failure, not an exception.
 *
 * @param {string} dirOrFile - run directory, or a direct path to a `.json` receipt.
 * @returns {{ok: boolean, expected: string|null, got: string|null, reason: string, unverifiable?: true}}
 *   `expected` = the hash the receipt claims; `got` = the hash recomputed from its core.
 *   `unverifiable: true` marks a refusal to RENDER a verdict (over budget) as opposed to a verdict of
 *   FAILURE. Both are `ok:false` so every consumer fails closed, but they are not the same fact (HX-2).
 */
export function verifyReceipt(dirOrFile) {
  if (typeof dirOrFile !== 'string' || dirOrFile.length === 0) {
    return { ok: false, expected: null, got: null, reason: 'verifyReceipt requires a non-empty path' }
  }
  const path = dirOrFile.endsWith('.json') ? dirOrFile : join(dirOrFile, RECEIPT_FILENAME)

  let raw
  try {
    // HX-2. This was a bare unbounded `readFileSync`, while `stack.mjs:readRunDir` refused the SAME file
    // at RECEIPT_BYTES. Proven with a 2 MB receipt: stacking returned E_BUDGET_EXCEEDED and this function
    // returned ok:true — the loom's own VERIFIER blessing an artifact the loom refuses to stack.
    //
    // `unverifiable` is deliberately NOT folded into `ok:false` alone. "Too big to check" is not "the hash
    // claim failed", and CMD3 spent this same sprint fixing that exact conflation in their harness (A3:
    // --expect-red counted UNRUNNABLE as red). Consumers reading `.ok` still fail closed; an auditor can
    // tell the two apart. Size on disk is checked BEFORE the read, mirroring readWithinBudget — validating
    // after allocation is not a bound.
    const size = statSync(path).size
    if (size > RECEIPT_BYTES) {
      return {
        ok: false,
        unverifiable: true,
        expected: null,
        got: null,
        reason: `oversize: ${size} bytes exceeds the ${RECEIPT_BYTES}-byte receipt budget — `
          + 'refused BEFORE reading; this is not a hash verdict',
      }
    }
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    return { ok: false, expected: null, got: null, reason: `unreadable:${err.code || 'UNKNOWN'}: ${path}` }
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { ok: false, expected: null, got: null, reason: `unparseable: ${err.message}` }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, expected: null, got: null, reason: 'receipt is not a JSON object' }
  }

  const expected = typeof parsed.core_sha256 === 'string' ? parsed.core_sha256 : null
  if (parsed.core === undefined) {
    return { ok: false, expected, got: null, reason: 'missing core — there is no hashed-stable region to verify (AC-5)' }
  }
  if (expected === null) {
    return { ok: false, expected: null, got: null, reason: 'missing core_sha256 — the receipt makes no verifiable hash claim' }
  }

  let got
  try {
    got = receiptHash(parsed)
  } catch (err) {
    return { ok: false, expected, got: null, reason: `uncomputable: ${err.message}` }
  }
  if (got !== expected) {
    return { ok: false, expected, got, reason: 'core_hash_mismatch — receipt.core changed after it was sealed' }
  }

  const core = parsed.core
  // AC4 (Zen adverse row 'ungated-build-verifier-refuses'): this required BOTH gates AND outcome to
  // be present, so a receipt claiming `outcome: "ok"` with NO gates at all skipped the AC-4
  // cross-check entirely and verified clean. The absence of the evidence for a claim was treated as
  // permission to stop checking the claim — F2's shape, and the exact inverse of what a verifier is
  // for. Now: if a receipt states an OUTCOME, the derivation ALWAYS runs. Missing gates flow into
  // finalOutcome({}) which is non-ok by R16 item 3, so a bare `ok` claim is caught by the same rule
  // that governs a live run rather than by a special case.
  // RECEIPT-VERIFY-REQUIRES-OUTCOME (Zen R19). A receipt with NO outcome verified as ok — the hash
  // matched, so nothing objected. But a receipt that states no outcome makes no verifiable claim
  // about the run at all, and reporting ok for it means "the bytes are intact" is being read as "the
  // run was fine". An artifact that asserts nothing cannot be confirmed.
  if (core === null || typeof core !== 'object' || core.outcome === undefined) {
    return {
      ok: false,
      expected,
      got,
      reason: 'receipt states no core.outcome — it makes no verifiable claim about the run (AC-4)',
    }
  }
  if (core !== null && typeof core === 'object' && core.outcome !== undefined) {
    const policy = core.gate_policy && typeof core.gate_policy === 'object' ? core.gate_policy : {}
    const derived = finalOutcome(
      core.gates === undefined ? {} : core.gates,
      { requireAllGates: policy.requireAllGates === true },
    )
    if (derived.outcome !== core.outcome) {
      return {
        ok: false,
        expected,
        got,
        reason: `outcome_not_derived_from_gates — core.outcome=${JSON.stringify(core.outcome)} but finalOutcome(core.gates)=${JSON.stringify(derived.outcome)} (AC-4)`,
      }
    }
  }

  return { ok: true, expected, got, reason: 'core hash verified; envelope excluded from the hashed region (AC-5)' }
}

// ---------------------------------------------------------------------------
// §4  WFE-v2 LEDGER — fail-soft, /runs only
// ---------------------------------------------------------------------------

/**
 * The ledger path. VERIFIED live: `:8143/runs` returns 200 while `/api/runs` returns 404.
 *
 * `postLedger` appends this path to the ORIGIN of whatever URL it is given and discards any supplied
 * path, so the known-404 endpoint is unreachable by construction rather than by convention.
 *
 * @type {string}
 */
export const LEDGER_PATH = '/runs'

/** Default WFE-v2 origin. Loopback only; SSL2 stays portable when no habitat exists. @type {string} */
export const DEFAULT_LEDGER_URL = 'http://127.0.0.1:8143'

/** Cap on the response body retained from the ledger. @type {number} */
export const MAX_LEDGER_BODY_BYTES = 64 * 1024

/**
 * Derive the ledger row from a receipt. Every field is READ from the receipt — nothing is invented,
 * so a ledger row can never assert something the receipt does not.
 *
 * @param {{core?: any, envelope?: any, core_sha256?: string}} receipt
 * @returns {object|null} the row, or `null` when the receipt is too incomplete to describe honestly.
 */
export function ledgerRow(receipt) {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return null
  const core = receipt.core
  if (core === null || typeof core !== 'object' || Array.isArray(core)) return null
  if (typeof core.outcome !== 'string') return null
  const envelope = receipt.envelope && typeof receipt.envelope === 'object' ? receipt.envelope : {}
  return {
    source: 'stacked-search-loom',
    schema: 'ssl2.run.v1',
    mission: core.mission === undefined ? null : core.mission,
    outcome: core.outcome,
    outcome_reason: core.outcome_reason === undefined ? null : core.outcome_reason,
    evidence_sha256: core.evidence_sha256 === undefined ? null : core.evidence_sha256,
    core_sha256: typeof receipt.core_sha256 === 'string' ? receipt.core_sha256 : receiptHash(receipt),
    run_id: envelope.run_id === undefined ? null : envelope.run_id,
    posted_at: new Date().toISOString(),
  }
}

/**
 * POST the run row to WFE-v2 and report the result verbatim. Fail-soft in every branch: unreachable,
 * timeout, non-2xx, bad URL, and unpostable receipt all RESOLVE — nothing throws, the run continues.
 *
 * The receipt is never mutated and the result never grades: a 200 does not upgrade `outcome`, and a
 * 500 does not downgrade it. The ledger records; it does not grade.
 *
 * @param {object} receipt
 * @param {{url?: string, timeoutMs?: number, request?: Function}} [opts] - `request` is injectable
 *   for deterministic tests; it defaults to `node:http`'s `request`.
 * @returns {Promise<Readonly<{label: string, status: string, code: string|number|null,
 *   body: string|null, endpoint: string|null, row: object|null}>>}
 */
export async function postLedgerVerbose(receipt, opts = {}) {
  const url = opts.url === undefined ? DEFAULT_LEDGER_URL : opts.url
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 3000
  const request = typeof opts.request === 'function' ? opts.request : httpRequest

  const fail = (code, extra = {}) => Object.freeze({
    label: `unreachable:${code}`,
    status: 'unreachable',
    code,
    body: null,
    endpoint: null,
    row: null,
    ...extra,
  })

  let origin
  try {
    origin = new URL(String(url))
  } catch {
    return fail('bad_url')
  }
  if (origin.protocol !== 'http:') {
    return fail('unsupported_protocol') // node:http only — no silent https fallback
  }

  let row
  try {
    row = ledgerRow(receipt)
  } catch {
    row = null
  }
  if (row === null) return fail('invalid_receipt')

  const payload = JSON.stringify(row)
  const endpoint = `${origin.protocol}//${origin.host}${LEDGER_PATH}`

  return new Promise((resolve) => {
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      resolve(Object.freeze({ endpoint, row, ...result }))
    }

    let req
    try {
      req = request(
        {
          protocol: origin.protocol,
          hostname: origin.hostname,
          port: origin.port === '' ? 80 : Number(origin.port),
          path: LEDGER_PATH,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
          },
          timeout: timeoutMs,
        },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => {
            if (Buffer.byteLength(body) < MAX_LEDGER_BODY_BYTES) body += chunk
          })
          res.on('error', (err) => done({
            label: `unreachable:${err.code || 'RESPONSE_ERROR'}`,
            status: 'unreachable',
            code: err.code || 'RESPONSE_ERROR',
            body: null,
          }))
          res.on('end', () => {
            const code = res.statusCode
            const posted = code >= 200 && code < 300
            done({
              label: posted ? `posted:${code}` : `unreachable:${code}`,
              status: posted ? 'posted' : 'unreachable',
              code,
              body,
            })
          })
        },
      )
    } catch (err) {
      done({
        label: `unreachable:${err.code || 'REQUEST_THROW'}`,
        status: 'unreachable',
        code: err.code || 'REQUEST_THROW',
        body: null,
      })
      return
    }

    if (req && typeof req.on === 'function') {
      req.on('error', (err) => done({
        label: `unreachable:${err.code || 'REQUEST_ERROR'}`,
        status: 'unreachable',
        code: err.code || 'REQUEST_ERROR',
        body: null,
      }))
      req.on('timeout', () => {
        if (typeof req.destroy === 'function') req.destroy()
        done({ label: 'unreachable:ETIMEDOUT', status: 'unreachable', code: 'ETIMEDOUT', body: null })
      })
    }

    try {
      req.end(payload)
    } catch (err) {
      done({
        label: `unreachable:${err.code || 'WRITE_ERROR'}`,
        status: 'unreachable',
        code: err.code || 'WRITE_ERROR',
        body: null,
      })
    }
  })
}

/**
 * Receipt-ready ledger label. `posted:<status>` on success, `unreachable:<code>` on every failure.
 * Store it in `receipt.envelope.ledger` — never in the core (see `RECEIPT_VOLATILE_KEYS`).
 *
 * @param {object} receipt
 * @param {{url?: string, timeoutMs?: number, request?: Function}} [opts]
 * @returns {Promise<string>}
 */
export async function postLedger(receipt, opts = {}) {
  const result = await postLedgerVerbose(receipt, opts)
  return result.label
}
