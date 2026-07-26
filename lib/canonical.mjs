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
    return JSON.stringify(value)
  }
  if (t === 'undefined') {
    throw new TypeError('canonicalJson: undefined is not representable — JSON.stringify would drop it')
  }
  if (Array.isArray(value)) {
    // Array order is semantic — preserved, never sorted.
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (t === 'object') {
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
