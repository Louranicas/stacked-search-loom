/**
 * SSOT canonical JSON serialization — the single hash rule for the whole loom.
 *
 * WHY THIS MODULE EXISTS (CMD1 ruling R8: "ONE hash impl, shared module, before AC-5")
 * -----------------------------------------------------------------------------------
 * `canonicalJson` was independently implemented twice — in `lib/facts.mjs` (for the evidence-ledger
 * root) and `lib/receipt.mjs` (for the receipt core hash). Each module's own suite passed. The two
 * DISAGREED, so `evidence_sha256` and the receipt core hash were computed under different rules and
 * AC-5 was broken across the module seam while every module reported green.
 *
 * AMENDMENT TO R8, WITH PROOF
 * ---------------------------
 * R8 designated the **receipt** implementation canonical. That designation is amended here, because
 * the receipt implementation cannot canonicalise integer-like keys BY CONSTRUCTION:
 *
 *   it did `JSON.stringify(canonicalise(value))` — i.e. rebuild an object with sorted keys, then
 *   stringify. But V8 re-normalises integer-like keys to ascending NUMERIC order on insertion, so
 *   the sort is silently undone by the engine for exactly those keys:
 *
 *     const src = { 10:'a', 2:'b', b:1, a:2 }
 *     Object.keys(src).sort()                  -> ["10","2","a","b"]   (sorted)
 *     Object.keys(rebuiltFromSortedKeys)       -> ["2","10","a","b"]   (integer keys REVERTED)
 *
 * String keys survive the rebuild; integer-like keys do not. A sorted-rebuild strategy is therefore
 * structurally incapable of being canonical, and no amount of testing the receipt module alone would
 * reveal it — its own key-order tests use string keys, which do survive.
 *
 * The rule adopted here is the one that works: **build the serialization string DIRECTLY**, never
 * round-tripping through an object whose property order the engine controls. This matches the
 * `facts.mjs` approach. The MODULE authority stays with the receipt lane per R8; only the ALGORITHM
 * is amended, on the evidence above.
 *
 * THE RULE (normative — cite this, not an implementation)
 * ------------------------------------------------------
 * 1. Object keys are sorted with the default lexicographic `Array.prototype.sort()` over the string
 *    key names, and the output is emitted by direct string concatenation.
 * 2. Array order is SEMANTIC and preserved. Only object keys are reordered.
 * 3. No insignificant whitespace.
 * 4. `undefined`, `NaN` and `±Infinity` are REFUSED, not coerced. `JSON.stringify` silently drops
 *    `undefined` object values and turns non-finite numbers into `null`; either would let two
 *    materially different inputs hash identically, which is the whole failure this module prevents.
 * 5. `null` serialises as `null`. There is no date/regexp/map special-casing: an unrepresentable
 *    type is refused rather than guessed at.
 */

import { createHash } from 'node:crypto'

/**
 * Serialize a value to its canonical JSON string.
 *
 * @param {unknown} value
 * @returns {string} the canonical serialization
 * @throws {TypeError} if the value contains an unrepresentable type (`undefined`, non-finite
 *   number, function, symbol, bigint) — refused rather than silently coerced
 */
export function canonicalJson(value) {
  if (value === null) return 'null'
  const t = typeof value
  if (t === 'string') return JSON.stringify(value)
  if (t === 'boolean') return value ? 'true' : 'false'
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`canonicalJson: ${String(value)} is a non-finite number and is not representable — it would hash as null`)
    }
    // NEGATIVE ZERO IS NORMALISED EXPLICITLY (observer M-3): JSON.stringify(-0) is "0", so {n:0}
    // and {n:-0} collided silently. Normalising is correct (they are ===) but must be DELIBERATE
    // and documented rather than an accident of the serialiser.
    return JSON.stringify(value === 0 ? 0 : value)
  }
  if (t === 'undefined') {
    throw new TypeError('canonicalJson: undefined is not representable — JSON.stringify would drop it')
  }
  if (Array.isArray(value)) {
    // HOLES ARE REFUSED (observer M-3). `new Array(3)` previously emitted "[,,]" — not even valid
    // JSON — and `new Array(1)` collided with `[]`. A sparse array is not representable.
    for (let i = 0; i < value.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(value, i)) {
        throw new TypeError(`canonicalJson: sparse array (hole at index ${i}) is not representable`)
      }
    }
    // Array order is semantic — preserved, never sorted.
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (t === 'object') {
    // NON-PLAIN OBJECTS ARE REFUSED (observer M-3). Previously Date, Map, Set, RegExp and class
    // instances ALL serialised to "{}" — silently colliding with each other and with a genuinely
    // empty object. The module header claimed unrepresentable types were "REFUSED rather than
    // guessed at"; that claim was FALSE, and this is the surface that hashes the receipt core, where
    // non-string values do occur. A collision here means two materially different receipts share a
    // hash — the exact failure this module exists to prevent.
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      const tag = value.constructor?.name || Object.prototype.toString.call(value)
      throw new TypeError(
        `canonicalJson: ${tag} is not a plain object and is not representable — it would serialise `
        + 'as {} and collide with every other exotic object',
      )
    }
    // Direct string building. Never rebuild an object and stringify it: the engine would re-order
    // integer-like keys and undo the sort (see the module header for the proof).
    const parts = Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    return `{${parts.join(',')}}`
  }
  throw new TypeError(`canonicalJson: ${t} is not representable`)
}

/**
 * Assert that two independent implementations agree with this SSOT across a probe corpus.
 *
 * Exported so the cross-seam conformance suite tests the RULE rather than restating it, and so any
 * future module that grows its own serializer can be held to the same corpus.
 *
 * @param {(v: unknown) => string} candidate the implementation under test
 * @returns {{conformant: boolean, divergences: Array<{name: string, expected: string, got: string}>}}
 */
export function checkConformance(candidate) {
  const divergences = []
  for (const { name, value } of CONFORMANCE_CORPUS) {
    let got
    try { got = candidate(value) } catch (e) { got = `THREW: ${e.message}` }
    let expected
    try { expected = canonicalJson(value) } catch (e) { expected = `THREW: ${e.message}` }
    if (got !== expected) divergences.push({ name, expected, got })
  }
  return { conformant: divergences.length === 0, divergences }
}

/**
 * The probe corpus every serializer must agree on.
 *
 * `integer-like keys` is the case that caught the real divergence — it is first on purpose.
 * @type {ReadonlyArray<{name: string, value: unknown}>}
 */
export const CONFORMANCE_CORPUS = Object.freeze([
  { name: 'integer-like keys (THE divergence case)', value: { 10: 'a', 2: 'b' } },
  { name: 'integer-like keys mixed with string keys', value: { 10: 'a', 2: 'b', b: 1, a: 2 } },
  { name: 'wide integer-like key range', value: { 1: 'a', 11: 'b', 2: 'c', 22: 'd', 3: 'e' } },
  { name: 'flat string keys reversed', value: { b: 2, a: 1 } },
  { name: 'nested reorder', value: { z: { y: 1, x: 2 }, a: 3 } },
  { name: 'array order preserved', value: { xs: [3, 1, 2] } },
  { name: 'array of objects with reordered keys', value: [{ b: 1, a: 2 }, { d: 3, c: 4 }] },
  { name: 'unicode values', value: { k: 'café é 日本' } },
  { name: 'unicode keys', value: { 'é': 1, a: 2, '日': 3 } },
  { name: 'empty object and array', value: { o: {}, r: [] } },
  { name: 'null and false', value: { n: null, f: false } },
  { name: 'deep nesting with reorder at depth', value: { a: { b: { c: { d: [{ f: 1, e: 2 }] } } } } },
  { name: 'numeric values incl. zero and negative', value: { z: 0, n: -1.5, b: 1e21 } },
  { name: 'key that looks numeric but is not an array index', value: { '01': 'a', 1: 'b' } },
  { name: 'top-level array', value: [1, 'a', null, { b: 1, a: 2 }] },
  { name: 'top-level scalar', value: 'plain' },
])

// ---------------------------------------------------------------------------
// §2  OUTCOME SEVERITY — SSOT (CMD1 R10)
// ---------------------------------------------------------------------------

/**
 * Total order over run outcomes, worst-last. **CMD1 R10 is authoritative: ok < degraded < partial
 * < refused.**
 *
 * This existed TWICE with DIFFERENT orders — `lib/receipt.mjs` had `degraded` below `partial`
 * (matching R10) while `lib/stack.mjs` had it above. Both module suites passed, because each was
 * internally consistent; they disagreed only with each other. That is the same seam class as the
 * canonicalJson divergence, and it is not cosmetic: `inheritOutcome`/`worseOutcome` resolve a
 * partial-upstream + degraded-downstream chain differently under the two orders, so the SAME run
 * could be labelled `partial` by the stacker and `degraded` by the receipt writer.
 *
 * Rationale for the ruled order: `degraded` means the run completed with reduced fidelity, whereas
 * `partial` means some of the work did not happen at all. Missing work outranks reduced quality.
 *
 * @type {Readonly<Record<string, number>>}
 */
export const OUTCOME_SEVERITY = Object.freeze({ ok: 0, degraded: 1, partial: 2, refused: 3 })

/**
 * Return whichever of two outcomes is worse under the SSOT order.
 *
 * An unknown outcome is treated as the WORST possible rather than ignored — fail-closed, so a typo
 * or a newly-added enum member can never silently downgrade a run's severity.
 *
 * @param {string} a
 * @param {string} b
 * @returns {string} the worse of the two
 */
export function worseOutcome(a, b) {
  // F6 (observer): this previously returned the unknown token ITSELF, so worseOutcome('ok','nonsense')
  // gave 'nonsense' and worseOutcome('ok', undefined) gave undefined — values OUTSIDE the OUTCOMES
  // enum, while the docstring above claimed fail-closed. Ranking an unknown as worst is necessary but
  // NOT sufficient: the RETURN must also be a valid outcome, or a downstream enum check receives
  // garbage. An unrecognised outcome now collapses to the worst DECLARED outcome.
  const known = (o) => Object.prototype.hasOwnProperty.call(OUTCOME_SEVERITY, o)
  const worstDeclared = Object.keys(OUTCOME_SEVERITY)
    .reduce((w, k) => (OUTCOME_SEVERITY[k] > OUTCOME_SEVERITY[w] ? k : w))
  if (!known(a) || !known(b)) return worstDeclared
  return OUTCOME_SEVERITY[a] >= OUTCOME_SEVERITY[b] ? a : b
}

// ---------------------------------------------------------------------------
// §3  EXCERPT NORMALISATION — SSOT (CMD1 R10)
// ---------------------------------------------------------------------------

/**
 * Normalise an excerpt for content-addressing.
 *
 * Load-bearing for AC-5: `fact_id` is minted from the NORMALISED excerpt, so this function defines
 * when two fetches of the same span are "the same fact". CMD3 challenged exactly this — whether
 * excerpt whitespace/encoding is stable across fetches — and normalisation is the answer.
 *
 * Deliberately NOT lossy beyond whitespace and Unicode composition: the verbatim excerpt is retained
 * separately in the ledger. A *material* text change must still move the id.
 *
 * @param {string} excerpt
 * @returns {string} NFC-composed, whitespace-collapsed, trimmed
 * @throws {TypeError} if not a string
 */
export function normaliseExcerpt(excerpt) {
  if (typeof excerpt !== 'string') {
    throw new TypeError(`normaliseExcerpt: expected string, got ${typeof excerpt}`)
  }
  return excerpt.normalize('NFC').replace(/\s+/gu, ' ').trim()
}

// ---------------------------------------------------------------------------
// §4  EVIDENCE ROOT — SSOT (CMD1 R10 "evidenceHash-full-core", R16 item 1 CRIT-2)
// ---------------------------------------------------------------------------

/**
 * Fields excluded from a fact's hashed core. Declared as an EXPLICIT LIST, not derived.
 *
 * `facts.mjs` derived this by regexing `/VOLATILE/` over each field's `description` — so any future
 * field whose prose happened to contain that word would silently leave the hashed core (observer
 * L-3). A hash's coverage must not depend on documentation wording.
 *
 * @type {readonly string[]}
 */
export const VOLATILE_FACT_FIELDS = Object.freeze(['fetched_at'])

/**
 * Reduce a fact to its stable core: every field except the volatile ones, keys sorted.
 *
 * Uses a NULL-PROTOTYPE target so `core[key] = v` cannot hit an inherited accessor — the
 * `__proto__` setter silently dropped a smuggled field here, making two materially different facts
 * hash identically (observer Claim-4). Third instance of that class in this repo.
 *
 * @param {object} fact
 * @param {(excerpt: string) => string} [normalise] excerpt normaliser; defaults to the SSOT
 * @returns {object} the stable core
 * @throws {TypeError} if `fact` is not a plain object
 */
export function factCore(fact, normalise = normaliseExcerpt) {
  if (fact === null || typeof fact !== 'object' || Array.isArray(fact)) {
    throw new TypeError(`factCore: expected a plain object, got ${fact === null ? 'null' : typeof fact}`)
  }
  const core = Object.create(null)
  for (const key of Object.keys(fact).filter((k) => !VOLATILE_FACT_FIELDS.includes(k)).sort()) {
    // An `undefined`-valued key is OMITTED, deliberately. `canonicalJson` REFUSES undefined values
    // (silently dropping them would let two different inputs hash alike), but omitting the key HERE
    // is a different and necessary normalisation: after a JSON round-trip `{text: undefined, a: 1}`
    // and `{a: 1}` ARE the same object, so a fact held in memory and the same fact read back from
    // facts.jsonl must produce the SAME root. AC-5 requires that agreement, and this is the only
    // place it can be established. The omission is explicit and local, not a silent coercion.
    if (fact[key] === undefined) continue
    Object.defineProperty(core, key, { value: fact[key], enumerable: true, writable: true, configurable: true })
  }
  if (Object.prototype.hasOwnProperty.call(core, 'excerpt') && typeof core.excerpt === 'string') {
    core.excerpt = normalise(core.excerpt)
  }
  return core
}

/**
 * THE evidence root — one algorithm for the whole loom.
 *
 * CRIT-2 (Zen, R16 item 1): this existed TWICE with DIFFERENT algorithms. `facts.evidenceHash`
 * hashed canonical-JSON of the fact CORES (the F4 fix, which BINDS CONTENT), while
 * `stack.evidenceLedgerHash` still hashed `fact_id`s joined by newline — the PRE-F4 algorithm that
 * F4 was raised to replace, because a truncated-id-only root does not cover the evidence it
 * certifies. Both module suites were green; the two simply never agreed, so a receipt's declared
 * root and the stacker's recomputed root disagreed on every non-trivial run and the mismatch was
 * reported as merely "advisory".
 *
 * Accepts a plain array of facts so any caller can compute it — a ledger handle is not required.
 *
 * @param {object[]} facts
 * @returns {string} full 64-hex sha256 over canonicalJson of the sorted cores
 */
export function evidenceRoot(facts) {
  // ROOT-NONARRAY-REFUSED / ROOT-MALFORMED-ELEMENT-REFUSED (Zen R17). A non-array previously
  // coerced to [] and a null/malformed element was silently skipped, so `evidenceRoot(null)`,
  // `evidenceRoot([null])` and `evidenceRoot([])` ALL produced the same digest. A root that returns
  // the empty-set hash for malformed input is worse than throwing: it certifies "no evidence" for a
  // call that was actually a bug, and the caller cannot tell the two apart.
  if (!Array.isArray(facts)) {
    throw new TypeError(`evidenceRoot: expected an array of facts, got ${facts === null ? 'null' : typeof facts}`)
  }
  facts.forEach((f, i) => {
    if (f === null || typeof f !== 'object' || Array.isArray(f)) {
      throw new TypeError(`evidenceRoot: element ${i} is not a fact object (got ${f === null ? 'null' : typeof f})`)
    }
    // ROOT-NONPLAIN-FACT-REFUSED (Zen R19). `typeof f === 'object'` admits a Date, RegExp, Error or
    // class instance — none of which is a fact, and each of which has ZERO own enumerable keys, so it
    // would hash as the EMPTY core and quietly contribute nothing to a root that claims to cover it.
    const proto = Object.getPrototypeOf(f)
    if (proto !== Object.prototype && proto !== null) {
      const tag = f.constructor?.name || Object.prototype.toString.call(f)
      throw new TypeError(`evidenceRoot: element ${i} is a ${tag}, not a plain fact object`)
    }
  })
  const list = facts
  // DEDUPE BY CANONICAL CORE BYTES, never by id.
  //
  // The root must be a function of the evidence SET: two BYTE-IDENTICAL cores carry no additional
  // evidence, and a caller assembling the same facts twice must get the same root as a ledger that
  // holds them once. But deduping by ID would destroy the F4 property — two facts sharing a
  // truncated id while differing in content must NOT collapse, because that is precisely the
  // collision the content-binding root exists to expose. The pre-F4 root deduped by id and so could
  // not tell the two cases apart.
  const seen = new Set()
  const cores = []
  for (const f of list) {
    const core = factCore(f)
    const bytes = canonicalJson(core)
    if (seen.has(bytes)) continue
    seen.add(bytes)
    cores.push(core)
  }
  // ROOT-SAME-ID-TIE-ORDER-INDEPENDENT (Zen R17). Sorting on `fact_id` ALONE left two facts sharing
  // a truncated id in INPUT ORDER, so [A,B] and [B,A] produced different roots — order-independence
  // broke on exactly the collision case the content-binding root exists to expose. The tie-break is
  // the canonical CORE BYTES, which are a total order and already computed above.
  const keyed = cores.map((c) => ({ core: c, bytes: canonicalJson(c), id: String(c.fact_id ?? '') }))
  keyed.sort((a, b) => {
    if (a.id !== b.id) return a.id < b.id ? -1 : 1
    return a.bytes < b.bytes ? -1 : (a.bytes > b.bytes ? 1 : 0)
  })
  return sha256Hex(canonicalJson(keyed.map((k) => k.core)))
}

/** @param {string} s @returns {string} hex sha256 */
function sha256Hex(s) {
  return createHash('sha256').update(s).digest('hex')
}

// ---------------------------------------------------------------------------
// §5  RECEIPT-SHAPE ACCESSORS — SSOT (CMD1 R10, closes CRIT-1)
// ---------------------------------------------------------------------------

/**
 * Read an AUTHORITATIVE field from a receipt of either shape.
 *
 * CRIT-1 (Zen): `sealReceipt` writes `receipt.core.outcome` and `receipt.envelope.run_id`, while
 * `canStack` read only a FLAT `receipt.outcome` and `stackProvenance` looked in flat + core but never
 * envelope. So the ANTI-LAUNDERING GATE COULD NOT READ A RECEIPT THE CHOKEPOINT PRODUCED — it
 * fail-closed with `E_NO_OUTCOME` on every sealed receipt, which meant AC-6 had never once been
 * exercised against a real one. Two halves of the same system, each correct alone, that did not
 * compose. Same class as the canonicalJson and OUTCOME_SEVERITY divergences.
 *
 * PRECEDENCE IS A SECURITY PROPERTY, NOT A CONVENIENCE: **`core` wins.** `core` is the hashed region,
 * so it is the only part a verifier can vouch for. A flat field is consulted ONLY when the receipt
 * carries no `core` at all (a legacy/unsealed shape). Preferring flat would let a tamperer ADD a
 * top-level `outcome: "ok"` to shadow the hashed one and leave the hash intact.
 *
 * `envelope` is never consulted here — it is volatile by definition. Use
 * {@link receiptVolatileField} for identifiers that legitimately live there.
 *
 * @param {object} receipt
 * @param {string} key
 * @returns {unknown} the value, or `undefined`
 */
export function receiptField(receipt, key) {
  if (receipt === null || typeof receipt !== 'object') return undefined
  const core = receipt.core
  if (core !== null && typeof core === 'object') {
    if (Object.prototype.hasOwnProperty.call(core, key)) return core[key]
    // A receipt WITH a core does not fall back to flat: see the precedence note above.
    return undefined
  }
  return Object.prototype.hasOwnProperty.call(receipt, key) ? receipt[key] : undefined
}

/**
 * Read a VOLATILE identifier (e.g. `run_id`) from a receipt of either shape.
 *
 * These legitimately live in `envelope` and are deliberately excluded from the hash, so they cannot
 * be vouched for by `core_sha256` — a caller must treat them as labels, never as authority.
 *
 * @param {object} receipt
 * @param {string} key
 * @returns {unknown} the value, or `undefined`
 */
export function receiptVolatileField(receipt, key) {
  if (receipt === null || typeof receipt !== 'object') return undefined
  const has = (o) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, key)
  if (has(receipt.envelope)) return receipt.envelope[key]
  if (has(receipt.core)) return receipt.core[key]
  return has(receipt) ? receipt[key] : undefined
}
