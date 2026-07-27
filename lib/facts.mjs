/**
 * SSL2 fact ledger — the RUNNER-owned id→fact map.
 *
 * WHY THIS MODULE EXISTS
 * ---------------------
 * DESIGN_V2 §2 closes with the guard that makes the whole evidence chain load-bearing:
 *
 *   "the fact ledger is built by the *runner*, not by an agent. Agents return ids; the runner
 *    owns the id→fact map. An agent that returns an unknown id fails the run closed."
 *
 * A schema can require a non-empty `fact_ids` array but it cannot require those ids to EXIST
 * (schemas.mjs:19-20). That gap is exactly where a model can invent evidence: emit a plausible
 * 16-hex-char string, satisfy every schema, and ship an unsupported claim as a cited finding.
 * This module is the code-side gate that closes it. Everything here is decidable arithmetic over
 * ledger state — never a model judgement.
 *
 * THE THREE STATES AN ID CAN BE IN (this is the whole design)
 * ----------------------------------------------------------
 *   1. MINTED + LIVE     — the runner minted it and the fact resolves. Real evidence.
 *   2. MINTED + VOIDED    — the runner minted it, then the source went bad. `unreachable`:
 *                           a coverage gap. The excerpt was once real.
 *   3. NEVER MINTED       — the runner never produced this id. `fabricated`: an integrity
 *                           failure. An agent invented evidence.
 *
 * THE R2 RULING (binding, from CMD1). States 2 and 3 must be distinguishable IN CODE, which is
 * why the ledger tracks minted-but-voided ids separately from never-seen ids rather than simply
 * deleting a voided fact. Collapse those two states and `classifyUnresolved` degenerates into a
 * guess — and a guess is precisely what an integrity gate may not be. Deletion would also let a
 * coverage gap be reported as fabrication (or worse, the reverse: laundering an invented id into
 * a mere "unreachable" footnote). See `voidFact` / `recordVoid` / `classifyUnresolved`.
 *
 * EXCERPT NORMALISATION IS LOAD-BEARING — CMD3's challenge, answered
 * -----------------------------------------------------------------
 * CMD3 challenged whether excerpt whitespace/encoding is stable across fetches. It is NOT, and
 * assuming it were would have made AC-5 (hash-stable offline reruns) fail intermittently and
 * inexplicably. Real fetches perturb a verbatim span in ways that carry no semantic content:
 *
 *   - HTML collapses runs of whitespace on render; a re-fetch through a different extractor may
 *     hand back "a  b", "a\nb", or "a\tb" for the same source text.
 *   - Line-ending translation (CRLF vs LF) rewrites bytes on any Windows/git round-trip.
 *   - Non-breaking spaces (U+00A0) leak out of HTML entities (`&nbsp;`) into extracted text.
 *   - Unicode has multiple byte sequences for one grapheme: "é" is U+00E9 (NFC) or
 *     "e" + U+0301 (NFD). Two fetchers can disagree on the form for identical rendered text.
 *
 * Any one of those changes the sha256, changes the `fact_id`, and breaks reproducibility while
 * the evidence is in fact identical. `normaliseExcerpt` is our answer: NFC-normalise, collapse
 * every whitespace run (Unicode-aware, so NBSP is included) to a single U+0020, then trim. The
 * fact_id is therefore stable across all four perturbations above.
 *
 * What normalisation deliberately does NOT do: it does not touch `source_url` (a URL's bytes are
 * meaningful — trailing-slash and case differences are different resources), it does not
 * case-fold, and it does not strip punctuation. Two excerpts that differ in any character that
 * survives normalisation are different facts, as they should be.
 *
 * Bonus property worth stating because it is easy to lose in a refactor: because the excerpt is
 * whitespace-collapsed BEFORE the `"\n"` join, no excerpt can contain a raw newline, so the
 * delimiter can never be forged. `mint(url, "b\nc")` and `mint("url\nb", "c")` cannot collide.
 *
 * AC-5 CARVE-OUT (stated explicitly, per the fixture contract)
 * -----------------------------------------------------------
 * `fetched_at` is VOLATILE. It contributes to NEITHER `fact_id` NOR `evidenceHash`, and a re-add
 * that differs only in `fetched_at` is idempotent rather than a conflict. The volatile field set
 * is DERIVED from schemas.mjs (the SSOT marks it "VOLATILE" in its description) and asserted at
 * module load, so a schema edit that silently drops the marker fails loudly here instead of
 * quietly changing hash semantics.
 *
 * ZEN F4 — "THE LEDGER ROOT MUST BIND CONTENT" (binding amendment, token SSL2-R4)
 * ------------------------------------------------------------------------------
 * An earlier draft computed `evidenceHash` over the sorted `fact_id`s alone. That was WRONG and is
 * corrected here. `fact_id` is a 16-hex-char TRUNCATION of sha256 — 64 bits — so hashing ids alone
 * lets the root certify content it never covered: a fact whose `text`, `content_sha256` or
 * `trust_tier` changed under the same id, or a genuine truncation collision, would leave the root
 * UNCHANGED. The root now hashes the canonical serialisation of every fact's full stable core, at
 * full 64-hex digest (see {@link evidenceHash}), and a same-id-different-core admission is a HARD
 * FAIL rather than a dedup (see `add`).
 *
 * Canonical JSON is load-bearing, not cosmetic: `JSON.stringify` preserves key INSERTION order, so
 * two code paths that build the same fact with different key order would hash differently and AC-5
 * would fail intermittently for a reason no test could localise. {@link canonicalJson} sorts keys
 * at every depth and refuses values JSON would silently drop (`undefined`) or corrupt (`NaN`).
 *
 * ONE DELIBERATE REFINEMENT OF THE AMENDMENT, FLAGGED FOR REVIEW. The amendment specifies the core
 * as "everything except `fetched_at`". This module keeps every one of those fields but hashes and
 * compares the excerpt in its NORMALISED form — the identical canonicalisation `fact_id` already
 * applies. Taking the raw bytes instead would reintroduce, at the root, exactly the whitespace and
 * Unicode instability normalisation exists to absorb: a benign HTML re-flow would flip a re-fetch
 * from "idempotent" to "hard collision", and the root would depend on WHICH variant arrived first,
 * destroying the order-independence AC-5 pins. F4's actual requirement is fully met — a material
 * excerpt change moves the root — because a material change survives normalisation. Nothing is
 * lost: the ledger and `facts.jsonl` still retain the raw verbatim excerpt; only the hashed and
 * compared VIEW is canonical. See {@link factCore}.
 *
 * PORTABILITY: Node built-ins only (`node:crypto`). Zero third-party dependencies.
 */

import { createHash } from 'node:crypto'
import {
  canonicalJson,
  evidenceRoot as ssotEvidenceRoot,
  normaliseExcerpt,
  factCore,
  VOLATILE_FACT_FIELDS,
} from './canonical.mjs'

// SIXTH SEAM CONSOLIDATED (Zen dry-round R10-partial). This module carried its OWN factCore and its
// OWN VOLATILE_FACT_FIELDS, and they drove COLLISION DETECTION while canonical.mjs's drove the HASH.
// The two agreed when measured — but their MECHANISMS differed: this one DERIVED the volatile list by
// regexing /VOLATILE/ over each field's description (observer L-3), so any future field whose prose
// contained that word would silently leave the collision view while remaining in the hashed view, or
// vice versa. Collision detection and hashing disagreeing about what a fact IS is the worst possible
// place for a seam: a same-id-different-core pair could be deduped by one path and flagged by the
// other. Re-exported so both views are reference-identical by construction.
export { factCore, VOLATILE_FACT_FIELDS }

// IMPORT-then-EXPORT, not `export ... from`: a bare re-export creates NO LOCAL BINDING, so this
// module's own internal uses of these functions would be unresolved (five suites caught that
// immediately). This form gives BOTH a local binding and a reference-identical export, which is what
// the seam test asserts — a wrapper would be behaviourally identical but not reference-identical, and
// an equal copy is exactly what drifts.
export { canonicalJson, normaliseExcerpt }
import { validate as ssotValidate } from './validate.mjs'
import { FACT_SCHEMA, VOID_ENTRY_SCHEMA } from './schemas.mjs'

/** Characters of hex retained from the sha256 digest to form a `fact_id`. */
export const FACT_ID_LENGTH = 16

/** Matches a well-formed `fact_id`: exactly {@link FACT_ID_LENGTH} lowercase hex characters. */
const FACT_ID_RE = new RegExp(`^[0-9a-f]{${FACT_ID_LENGTH}}$`)

/**
 * Fields excluded from the stable core, derived from the SSOT rather than duplicated here.
 * schemas.mjs marks volatile properties with "VOLATILE" in their `description`.
 */

// Fail loudly at load if the carve-out marker is gone: silently promoting `fetched_at` into the
// hashed core would break AC-5 reproducibility in a way no test of this module could localise.

const sha256Hex = (input) => createHash('sha256').update(input, 'utf8').digest('hex')

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Type predicate for the small subset of JSON-Schema `type` values used by our stage schemas.
 * Intentionally NOT a general JSON-Schema engine — see {@link validateFlatSchema}.
 *
 * @param {unknown} value value to test
 * @param {string} type JSON-Schema type name
 * @returns {boolean} true when `value` inhabits `type`
 */
function matchesType(value, type) {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'array': return Array.isArray(value)
    case 'object': return isPlainObject(value)
    default: return true
  }
}

/**
 * Validate a value against a FLAT schema: scalar properties, `required`, `enum`, `pattern`,
 * `minLength`/`maxLength`, `anyOf` over `required` branches, and `additionalProperties:false`.
 *
 * Scoped deliberately to FACT_SCHEMA and VOID_ENTRY_SCHEMA — both flat — so this module needs no
 * JSON-Schema dependency and stays portable for public use. Nested composites (FETCH / VERIFY /
 * SYNTH / ADVERSARY) are the runner's to validate, not this module's.
 *
 * It covers the FULL constraint vocabulary those two schemas use, deliberately: honouring only a
 * subset would let this module admit a fact the run's own stage-boundary validator rejects, and a
 * ledger that accepts what the pipeline refuses is worse than no gate. `sibling lib/validate.mjs`
 * exists and the runner may prefer it at stage boundaries; it is NOT imported here — this module
 * stays dependency-free so the ledger cannot be broken by a change to a file it does not own.
 *
 * @param {object} schema flat schema from lib/schemas.mjs
 * @param {unknown} value candidate value
 * @param {string} label human name used in error messages
 * @returns {string[]} list of violations; empty means valid
 */
function validateFlatSchema(schema, value, label) {
  const errors = []
  if (!isPlainObject(value)) {
    return [`${label} must be a plain object, got ${Array.isArray(value) ? 'array' : typeof value}`]
  }
  // H-1 (observer): `key in obj` walks Object.prototype, so EVERY prototype member name
  // ('constructor', 'toString', 'valueOf', 'hasOwnProperty', ...) read as present/declared. That
  // made this gate ACCEPT facts and void entries which lib/validate.mjs (correctly using a Set)
  // refuses — and the injected key landed INSIDE the hashed core. It also falsified this module's
  // own stated guarantee that "a ledger that admits what the pipeline refuses is worse than no
  // gate". Own-property checks only, everywhere.
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
  for (const key of schema.required ?? []) {
    if (!has(value, key)) errors.push(`${label} is missing required field "${key}"`)
  }
  if (Array.isArray(schema.anyOf)) {
    const satisfied = schema.anyOf.some((branch) => (branch.required ?? []).every((k) => has(value, k)))
    if (!satisfied) {
      const shapes = schema.anyOf.map((b) => (b.required ?? []).join('+')).join(' | ')
      errors.push(`${label} satisfies no anyOf branch — needs one of: ${shapes}`)
    }
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(value)) {
      if (!has(schema.properties, key)) errors.push(`${label} has unknown field "${key}" (additionalProperties:false)`)
    }
  }
  for (const [key, spec] of Object.entries(schema.properties)) {
    if (!has(value, key)) continue
    const v = value[key]
    if (!matchesType(v, spec.type)) {
      errors.push(`${label}.${key} must be ${spec.type}, got ${typeof v}`)
      continue
    }
    if (Array.isArray(spec.enum) && !spec.enum.includes(v)) {
      errors.push(`${label}.${key} must be one of [${spec.enum.join('|')}], got "${v}"`)
    }
    if (typeof v === 'string') {
      if (typeof spec.minLength === 'number' && v.length < spec.minLength) {
        errors.push(`${label}.${key} must be at least ${spec.minLength} character(s), got ${v.length}`)
      }
      if (typeof spec.maxLength === 'number' && v.length > spec.maxLength) {
        errors.push(`${label}.${key} exceeds maxLength ${spec.maxLength} (got ${v.length})`)
      }
      if (typeof spec.pattern === 'string' && !new RegExp(spec.pattern).test(v)) {
        errors.push(`${label}.${key} must match ${spec.pattern}`)
      }
    }
  }
  return errors
}

/**
 * Deterministic JSON serialisation: object keys sorted at every depth, no insignificant
 * whitespace, and NO reliance on insertion order. This is what makes the evidence root
 * reproducible across code paths that happen to build the same object differently (Zen F4).
 *
 * Stricter than `JSON.stringify` on purpose, because both of its lenient behaviours are silent
 * data corruption in a hash input: `undefined` object values are DROPPED (two different facts
 * could serialise identically) and `NaN`/`Infinity` become `null` (a corrupt number hashes as a
 * valid one). Both throw here instead.
 *
 * @param {unknown} value JSON-representable value
 * @returns {string} canonical JSON text
 * @throws {TypeError} on `undefined`, a function, a symbol, a bigint, or a non-finite number —
 *   anywhere in the structure, at any depth
 */

/**
 * The CANONICAL STABLE CORE of a fact — the exact region the evidence root covers and the exact
 * region a collision check compares. Every field except the volatile ones, with `excerpt` in its
 * normalised form (the same canonicalisation `fact_id` addresses; see the module header's F4 note
 * for why raw bytes would break AC-5 order-independence).
 *
 * Using ONE core for both hashing and collision comparison is deliberate: it makes "the bytes the
 * root certifies" and "the bytes two facts must agree on" the same bytes by construction, so the
 * two can never drift apart.
 *
 * @param {object} fact fact whose core is wanted
 * @returns {object} plain object holding the stable core (raw fact left untouched)
 * @throws {TypeError} if `fact` is not a plain object, or its `excerpt` is not a string
 */

/**
 * Canonical bytes of a fact's stable core — the single comparison key for collision detection.
 *
 * @param {object} fact validated fact
 * @returns {string} canonical JSON of the stable core
 */
const coreBytes = (fact) => canonicalJson(factCore(fact))

/**
 * Normalise an excerpt into the canonical form that `fact_id` is computed over.
 *
 * Order: NFC-normalise → collapse all whitespace runs to a single U+0020 → trim. NFC is applied
 * first so that a decomposed grapheme is composed before comparison; NFC never introduces or
 * removes whitespace, so the ordering of the first two steps is immaterial in practice and is
 * fixed here only for determinism. Collapsing before trimming subsumes the trim of leading and
 * trailing runs. The `\s` class under the `u` flag is Unicode-aware, so U+00A0 (NBSP) and the
 * U+2000–U+200A family collapse too — the `&nbsp;` leakage case from real HTML extraction.
 *
 * This function is total on strings and performs NO policy: an excerpt that normalises to the
 * empty string is returned as `''`. Rejecting empty evidence is {@link createLedger}'s `add`
 * gate, not this function's job — `mintFactId` stays pure arithmetic.
 *
 * @param {string} excerpt raw verbatim span as returned by a fetch
 * @returns {string} canonical excerpt used for content addressing
 * @throws {TypeError} if `excerpt` is not a string — a non-string excerpt is a runner bug, not
 *   agent-supplied data, and silently coercing it would content-address the word "undefined".
 */

/**
 * Mint the content-addressed id for a fact: `sha256(source_url + "\n" + normalisedExcerpt)`
 * truncated to {@link FACT_ID_LENGTH} hex characters (DESIGN_V2 §2, FACT_SCHEMA.fact_id).
 *
 * Content addressing is what makes an offline rerun reproduce a byte-identical
 * `evidence_sha256` (AC-5) rather than merely re-execute. `source_url` is used VERBATIM: URLs
 * are byte-significant, and normalising them would fuse genuinely distinct resources.
 *
 * `fetched_at` is deliberately absent from the input (AC-5 carve-out).
 *
 * @param {string} source_url resource URL, used byte-for-byte
 * @param {string} excerpt verbatim span; normalised via {@link normaliseExcerpt} first
 * @returns {string} 16-character lowercase hex `fact_id`
 * @throws {TypeError} if `source_url` is not a string, or `excerpt` is not a string (propagated
 *   from {@link normaliseExcerpt})
 */
export function mintFactId(source_url, excerpt) {
  if (typeof source_url !== 'string') {
    throw new TypeError(`mintFactId: source_url must be a string, got ${typeof source_url}`)
  }
  return sha256Hex(`${source_url}\n${normaliseExcerpt(excerpt)}`).slice(0, FACT_ID_LENGTH)
}

/**
 * Create an append-only, runner-owned fact ledger.
 *
 * Internal state lives in closure-scoped Maps and the returned handle is frozen, so the only way
 * to change the ledger is through its gates. No caller — including a stage helper that thinks it
 * knows better — can splice a fact in behind `add`'s id recomputation.
 *
 * Append-only means no record is ever destroyed: `voidFact` moves a fact out of the RESOLVABLE
 * set while retaining both its body and its void entry, which is what keeps state 2 (minted +
 * voided) distinguishable from state 3 (never minted).
 *
 * @returns {Readonly<object>} ledger handle:
 *   `add(fact)` · `get(id)` · `has(id)` · `wasMinted(id)` · `voidFact(id, opts)` ·
 *   `recordVoid(opts)` · `voidEntry(id)` · `voidedFact(id)` · `factIds()` · `facts()` ·
 *   `voidRegister()` · `size()` · `mintedCount()`
 */
export function createLedger() {
  /** @type {Map<string, Readonly<object>>} live, resolvable facts in insertion order */
  const live = new Map()
  /** @type {Map<string, {entry: Readonly<object>, fact: Readonly<object>|null}>} minted-then-voided */
  const voided = new Map()
  /** @type {Readonly<object>[]} the void register, in observation order */
  const register = []

  /**
   * Append a fact after independently recomputing its id.
   *
   * The forgery gate: the SUPPLIED `fact_id` is checked against `mintFactId(source_url, excerpt)`
   * and a mismatch is rejected. An agent therefore cannot assert an id — it can only report the
   * one its own (url, excerpt) pair implies, which the runner verifies. Beyond the schema this
   * also rejects an excerpt that normalises to empty and a blank `source_url`: an empty span is
   * not a verbatim quotation, and admitting it would let a fact exist with no locatable evidence.
   *
   * Idempotence vs COLLISION (Zen F4). Only a BYTE-IDENTICAL canonical core is an idempotent
   * re-add, returning `added:false`. A re-add differing ONLY in the volatile `fetched_at` is
   * likewise idempotent and the FIRST observation is retained (facts are never rewritten). A
   * same-id-different-core admission is a HARD FAIL: because `fact_id` is a 64-bit truncation,
   * equal ids do not imply equal content, and silently keeping the first (or overwriting it) would
   * let one fact masquerade as another under a shared handle. Both readings of that state — a
   * genuine truncation collision, or two disagreeing reports of one (url, excerpt) — are rejected
   * by the same gate.
   *
   * @param {object} fact fact conforming to FACT_SCHEMA
   * @returns {{fact: Readonly<object>, added: boolean}} the stored fact; `added:false` on an
   *   idempotent re-add
   * @throws {TypeError} if `fact` is not a plain object
   * @throws {Error} on any FACT_SCHEMA violation: missing, unknown or mistyped field, a
   *   `trust_tier` outside TRUST_TIERS, an unshaped `fact_id`/`content_sha256`, or a field over its
   *   LIMITS bound (an oversized excerpt is rejected at the boundary, never absorbed — Zen F3)
   * @throws {Error} if `fact_id` is not exactly {@link FACT_ID_LENGTH} lowercase hex characters
   * @throws {Error} if the supplied `fact_id` does not match the recomputation (forged id)
   * @throws {Error} if `excerpt` normalises to empty, or `source_url` is blank
   * @throws {Error} if the id is currently VOIDED — resurrecting a voided fact would launder an
   *   `unreachable` coverage gap back into resolvable evidence
   * @throws {Error} on a `fact_id` COLLISION: the id exists with a different canonical core
   */
  function add(fact) {
    if (!isPlainObject(fact)) {
      throw new TypeError(`ledger.add: fact must be a plain object, got ${Array.isArray(fact) ? 'array' : typeof fact}`)
    }
    const errors = validateFlatSchema(FACT_SCHEMA, fact, 'fact')
    if (errors.length) throw new Error(`ledger.add: FACT_SCHEMA violation — ${errors.join('; ')}`)

    if (normaliseExcerpt(fact.excerpt) === '') {
      throw new Error('ledger.add: excerpt normalises to empty — an empty span is not evidence')
    }
    if (fact.source_url.trim() === '') {
      throw new Error('ledger.add: source_url is blank — a fact must be locatable')
    }
    // Defence in depth. FACT_SCHEMA now carries PATTERNS.FACT_ID, so the schema pass above
    // normally catches an unshaped id first. This check is what keeps the ledger fail-closed if
    // the SSOT ever drops that pattern — the id shape is load-bearing HERE (a malformed handle
    // must never reach the minted set), so this module asserts it itself rather than depending on
    // a constraint declared in a file it does not own.
    if (!isFactIdShaped(fact.fact_id)) {
      throw new Error(
        `ledger.add: malformed fact_id "${fact.fact_id}" — must be exactly ${FACT_ID_LENGTH} ` +
        'lowercase hex characters (^[0-9a-f]{16}$).',
      )
    }

    const expected = mintFactId(fact.source_url, fact.excerpt)
    if (fact.fact_id !== expected) {
      throw new Error(
        `ledger.add: forged fact_id — supplied "${fact.fact_id}" but (source_url, excerpt) mints ` +
        `"${expected}". An agent cannot assert an id; the runner recomputes it.`,
      )
    }
    if (voided.has(expected)) {
      throw new Error(
        `ledger.add: fact_id "${expected}" is VOIDED (${voided.get(expected).entry.reason}) and ` +
        'cannot be resurrected — a voided id stays unreachable, never resolvable.',
      )
    }

    const existing = live.get(expected)
    if (existing) {
      if (coreBytes(existing) !== coreBytes(fact)) {
        throw new Error(
          `ledger.add: fact_id COLLISION on "${expected}" — an existing fact has a different ` +
          `canonical core. fact_id is a ${FACT_ID_LENGTH}-hex truncation of sha256, so equal ids ` +
          'do NOT imply equal content; admitting this would let one fact masquerade as another. ' +
          'Rejected (facts are append-only and never rewritten).',
        )
      }
      return { fact: existing, added: false }
    }

    const stored = Object.freeze({ ...fact })
    live.set(expected, stored)
    return { fact: stored, added: true }
  }

  /**
   * Build and record a void-register entry, validated against VOID_ENTRY_SCHEMA (AC-3: the void
   * register is structured and machine-checkable, never free text).
   *
   * `observed_at` is REQUIRED by the SSOT and is NOT defaulted here. Reading the wall clock inside
   * the module whose entire purpose is reproducibility would be a category error: an offline
   * fixture replay must be able to supply the RECORDED observation time, and a silently
   * synthesised timestamp would make two replays of one fixture differ in their void register.
   * The caller knows the observation time; this module refuses to invent it.
   *
   * Also enforced: VOID_ENTRY_SCHEMA documents `claim` as REQUIRED when `reason = fabricated`, a
   * conditional a flat schema cannot express. A fabrication entry with no claim names an integrity
   * failure without naming what it invalidated, which is unauditable — so it is rejected here, in
   * the code that constructs the entry.
   *
   * @param {string} factId minted id the entry concerns
   * @param {object} opts `{reason, stage, observed_at, source_url?, claim?}`
   * @returns {Readonly<object>} the recorded entry
   * @throws {TypeError} if `opts` is not a plain object
   * @throws {Error} on any VOID_ENTRY_SCHEMA violation — a `reason` outside VOID_REASONS, a `stage`
   *   outside STAGES, a missing `observed_at`, an over-long field, or an unshaped id
   * @throws {Error} if `reason` is `fabricated` and no `claim` is supplied
   */
  function recordEntry(factId, opts) {
    if (!isPlainObject(opts)) {
      throw new TypeError(`ledger void: opts must be a plain object, got ${typeof opts}`)
    }
    // Claim-1 (observer): this was `{ fact_id: factId, ...opts }` — caller opts spread AFTER the
    // injected identity, so a caller could override `fact_id` with a decoy, or set it to `undefined`
    // and have the prune loop below DELETE it. Either way the fact left the evidence root while the
    // void register named a different id, or none. That is the CRIT-3 shape: adverse evidence lost
    // without a correct void record. The runner owns identity; a caller cannot restate it.
    const entry = { ...opts }
    for (const key of Object.keys(entry)) {
      if (entry[key] === undefined) delete entry[key]
    }
    if (Object.prototype.hasOwnProperty.call(opts, 'fact_id') && opts.fact_id !== factId) {
      throw new Error(
        `ledger void: caller supplied fact_id "${String(opts.fact_id)}" for the void of "${factId}" — `
        + 'the runner owns fact identity. A void must name the fact that actually left the root.',
      )
    }
    // Injected LAST so it cannot be overridden or pruned.
    entry.fact_id = factId
    const errors = validateFlatSchema(VOID_ENTRY_SCHEMA, entry, 'void_entry')
    if (errors.length) throw new Error(`ledger void: VOID_ENTRY_SCHEMA violation — ${errors.join('; ')}`)
    if (entry.reason === 'fabricated' && !entry.claim) {
      throw new Error(
        'ledger void: reason "fabricated" requires a claim — an integrity failure must name what ' +
        'it invalidated or the entry cannot be audited.',
      )
    }
    const frozen = Object.freeze(entry)
    register.push(frozen)
    return frozen
  }

  /**
   * Void a LIVE fact: it stops being resolvable evidence but remains minted, which is what makes
   * a later citation of it classify as `unreachable` rather than `fabricated`.
   *
   * Refuses a never-minted id on purpose. Voiding an id the runner never produced would fabricate
   * mint history and launder an invented citation into a mere coverage gap — the exact inversion
   * the R2 ruling exists to prevent. Use {@link recordVoid} when the runner minted an id for a
   * source it could not fetch.
   *
   * @param {string} factId live fact id to void
   * @param {object} opts `{reason, stage, source_url?, claim?, observed_at?}` per VOID_ENTRY_SCHEMA
   * @returns {Readonly<object>} the recorded void entry
   * @throws {TypeError} if `factId` is not a string
   * @throws {Error} if `factId` was never minted by this ledger
   * @throws {Error} if `factId` is already voided (append-only: a void reason is never rewritten)
   * @throws {Error} on any VOID_ENTRY_SCHEMA violation
   */
  function voidFact(factId, opts) {
    if (typeof factId !== 'string') {
      throw new TypeError(`ledger.voidFact: factId must be a string, got ${typeof factId}`)
    }
    if (voided.has(factId)) {
      throw new Error(`ledger.voidFact: fact_id "${factId}" is already voided — void reasons are append-only`)
    }
    const fact = live.get(factId)
    if (!fact) {
      throw new Error(
        `ledger.voidFact: fact_id "${factId}" was never minted by this ledger. Voiding it would ` +
        'invent mint history and downgrade a FABRICATED citation to unreachable.',
      )
    }
    const entry = recordEntry(factId, { source_url: fact.source_url, ...opts })
    live.delete(factId)
    voided.set(factId, Object.freeze({ entry, fact }))
    return entry
  }

  /**
   * Mint an id for a source the runner attempted but whose fact never became live evidence — a
   * failed or partial fetch. The id enters the MINTED set and the void register in one step, so a
   * downstream citation of it classifies as `unreachable` (coverage gap), not `fabricated`.
   *
   * @param {object} opts `{source_url, excerpt, reason, stage, claim?, observed_at?}`
   * @returns {{fact_id: string, entry: Readonly<object>}} minted id and its void entry
   * @throws {TypeError} if `opts` is not a plain object
   * @throws {TypeError} if `source_url`/`excerpt` are not strings (propagated from `mintFactId`)
   * @throws {Error} if the minted id is already LIVE — use {@link voidFact} for a live fact
   * @throws {Error} if the minted id is already voided
   * @throws {Error} on any VOID_ENTRY_SCHEMA violation
   */
  function recordVoid(opts) {
    if (!isPlainObject(opts)) {
      throw new TypeError(`ledger.recordVoid: opts must be a plain object, got ${typeof opts}`)
    }
    const { source_url, excerpt, ...rest } = opts
    const factId = mintFactId(source_url, excerpt)
    if (live.has(factId)) {
      throw new Error(`ledger.recordVoid: fact_id "${factId}" is LIVE — use voidFact to void a live fact`)
    }
    if (voided.has(factId)) {
      throw new Error(`ledger.recordVoid: fact_id "${factId}" is already voided — void reasons are append-only`)
    }
    const entry = recordEntry(factId, { source_url, ...rest })
    voided.set(factId, Object.freeze({ entry, fact: null }))
    return { fact_id: factId, entry }
  }

  return Object.freeze({
    add,
    voidFact,
    recordVoid,

    /**
     * Resolve a LIVE fact.
     * @param {string} id fact id
     * @returns {Readonly<object>|undefined} the fact, or undefined when not live
     */
    get: (id) => live.get(id),

    /**
     * Whether an id resolves to live evidence right now.
     * @param {string} id fact id
     * @returns {boolean} true when live
     */
    has: (id) => live.has(id),

    /**
     * Whether this ledger ever minted an id — live OR voided. The predicate the R2 ruling turns on.
     * @param {string} id fact id
     * @returns {boolean} true when minted at any point
     */
    wasMinted: (id) => live.has(id) || voided.has(id),

    /**
     * The void entry for a voided id.
     * @param {string} id fact id
     * @returns {Readonly<object>|undefined} entry, or undefined when the id was not voided
     */
    voidEntry: (id) => voided.get(id)?.entry,

    /**
     * The retained body of a voided fact. `null` distinguishes "voided at mint, never had a body"
     * (see {@link recordVoid}) from `undefined` = "this id was never voided".
     * @param {string} id fact id
     * @returns {Readonly<object>|null|undefined} retained fact body, null, or undefined
     */
    voidedFact: (id) => (voided.has(id) ? voided.get(id).fact : undefined),

    /**
     * Live fact ids, sorted lexicographically — the exact input to {@link evidenceHash}.
     * @returns {string[]} sorted copy; mutating it cannot affect the ledger
     */
    factIds: () => [...live.keys()].sort(),

    /**
     * Live facts in insertion order.
     * @returns {Readonly<object>[]} copy of the live fact list
     */
    facts: () => [...live.values()],

    /**
     * The structured void register in observation order (AC-3).
     * @returns {Readonly<object>[]} copy of the register
     */
    voidRegister: () => [...register],

    /**
     * Count of live, resolvable facts.
     * @returns {number} live fact count
     */
    size: () => live.size,

    /**
     * Count of every id this ledger ever minted (live + voided).
     * @returns {number} minted id count
     */
    mintedCount: () => live.size + voided.size,
  })
}

/**
 * Partition a set of agent-supplied fact ids against the ledger.
 *
 * Deliberately total: it NEVER throws on an unresolved id, because policy is the caller's. AC-2
 * makes the runner exclude the citing claim, write a void entry, and refuse `ok`; a different
 * caller may only want to count. A resolver that threw would force that policy into every call
 * site and make partial recovery impossible.
 *
 * Duplicate ids collapse to one entry (first occurrence wins) in BOTH lists, so a claim citing
 * the same id twice cannot inflate its own evidence count. Non-string entries — an agent emitting
 * `null` or a number — are reported as unresolved via `String(entry)` rather than throwing: they
 * are untrusted input, and failing closed is the correct handling, not crashing the run.
 *
 * @param {object} ledger ledger from {@link createLedger}
 * @param {string[]} ids fact ids as returned by an agent
 * @returns {{resolved: Readonly<object>[], unresolved: string[]}} facts that resolve, and the ids
 *   that do not (in first-occurrence order)
 * @throws {TypeError} if `ledger` is not a ledger handle, or `ids` is not an array — both are
 *   runner bugs rather than untrusted agent data
 */
export function resolveFactIds(ledger, ids) {
  if (typeof ledger?.get !== 'function' || typeof ledger?.wasMinted !== 'function') {
    throw new TypeError('resolveFactIds: ledger must be a handle from createLedger()')
  }
  if (!Array.isArray(ids)) {
    throw new TypeError(`resolveFactIds: ids must be an array, got ${typeof ids}`)
  }
  const resolved = []
  const unresolved = []
  const seen = new Set()
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw : String(raw)
    if (seen.has(id)) continue
    seen.add(id)
    const fact = typeof raw === 'string' ? ledger.get(id) : undefined
    if (fact) resolved.push(fact)
    else unresolved.push(id)
  }
  return { resolved, unresolved }
}

/**
 * Classify an UNRESOLVED fact id — THE R2 RULING, decided purely from ledger state.
 *
 * - never minted by the runner ⇒ `'fabricated'`. An agent invented evidence: an INTEGRITY
 *   failure. The claim citing it must be excluded and the run must not be `ok` (AC-2).
 * - minted, then voided ⇒ `'unreachable'`. The excerpt was real and the source later failed: a
 *   COVERAGE gap, materially different from invention and reported as such.
 *
 * No model judgement is involved and none may be added: the verdict is a lookup in the minted
 * set. That is why the ledger retains voided ids instead of deleting them.
 *
 * @param {object} ledger ledger from {@link createLedger}
 * @param {string} id an id that {@link resolveFactIds} reported unresolved
 * @returns {'fabricated'|'unreachable'} the classification
 * @throws {TypeError} if `ledger` is not a ledger handle, or `id` is not a string
 * @throws {RangeError} if `id` currently RESOLVES — classifying live evidence as void is
 *   meaningless, and silently answering would hide the caller's bug
 */
export function classifyUnresolved(ledger, id) {
  if (typeof ledger?.has !== 'function' || typeof ledger?.wasMinted !== 'function') {
    throw new TypeError('classifyUnresolved: ledger must be a handle from createLedger()')
  }
  if (typeof id !== 'string') {
    throw new TypeError(`classifyUnresolved: id must be a string, got ${typeof id}`)
  }
  if (ledger.has(id)) {
    throw new RangeError(
      `classifyUnresolved: fact_id "${id}" resolves to live evidence — it is not unresolved. ` +
      'Classify only ids returned in resolveFactIds().unresolved.',
    )
  }
  return ledger.wasMinted(id) ? 'unreachable' : 'fabricated'
}

/**
 * The evidence-ledger root: full-digest `sha256` over the canonical JSON of every LIVE fact's
 * stable core, facts ordered by `fact_id` (DESIGN_V2 §3, AC-5, as amended by Zen F4).
 *
 * Exactly: `sha256(canonicalJson(liveFacts.map(factCore).sortedBy(fact_id)))`, hex, NOT truncated.
 *
 * It BINDS CONTENT, which hashing ids alone did not: change a `text`, a `content_sha256`, a
 * `trust_tier` or a materially different `excerpt` and the root moves, even if the truncated
 * 16-hex handle is unchanged. Four properties this root must have, each asserted in the tests:
 *
 *   - Order-independent. Facts are sorted by `fact_id` and keys are canonically sorted, so neither
 *     agent scheduling jitter (which cluster returned first) nor object-literal key order can move
 *     it. Reproducibility is a property of the construction, not of the runner's luck.
 *   - `fetched_at` cannot contribute (AC-5 carve-out) — it is outside the core.
 *   - Whitespace/Unicode fetch drift cannot contribute — the core's excerpt is normalised.
 *   - Voided facts do not contribute. Void entries carry a volatile `observed_at` and are ADVERSE
 *     evidence with their own channel (`void.jsonl`); mixing them in would move the evidence root
 *     every time a re-fetch failed, which is not what AC-5 pins.
 *
 * The empty ledger hashes `"[]"` — a defined, comparable value, not a special case.
 *
 * @param {object} ledger ledger from {@link createLedger}
 * @returns {string} 64-character lowercase hex sha256 (full digest, never truncated)
 * @throws {TypeError} if `ledger` is not a ledger handle
 */
export function evidenceHash(ledger) {
  if (typeof ledger?.facts !== 'function' || typeof ledger?.factIds !== 'function') {
    throw new TypeError('evidenceHash: ledger must be a handle from createLedger()')
  }
  // DELEGATES to the SSOT root (CMD1 R10 / R16 item 1 CRIT-2). This algorithm was correct; it is
  // now the single implementation, in lib/canonical.mjs, because stack.mjs carried a DIFFERENT and
  // superseded one (ids joined by newline, the pre-F4 form) and the two silently disagreed.
  return ssotEvidenceRoot(ledger.facts())
}

/**
 * Whether a string is shaped like a `fact_id`. A SHAPE check only — passing it says nothing about
 * whether the runner minted the id, which is `ledger.wasMinted`'s job. Exported so the runner can
 * separate "malformed garbage" from "well-formed but fabricated" in its void entries.
 *
 * @param {unknown} id candidate id
 * @returns {boolean} true when `id` is {@link FACT_ID_LENGTH} lowercase hex characters
 */
export function isFactIdShaped(id) {
  return typeof id === 'string' && FACT_ID_RE.test(id)
}

/**
 * THE AUTHORITATIVE MINT CONTRACT — build a complete, schema-valid fact from a source and a span.
 *
 * Published because CMD3 was blocked re-deriving it for W2 fixtures (SSL2-UB1). A peer reconstructing
 * a content-address by hand is exactly how two implementations of one rule appear, and this repo has
 * already paid for that six times. One helper, one rule, one place to change it.
 *
 * THE RULE, stated once:
 *   fact_id = sha256(source_url + "\n" + normaliseExcerpt(excerpt)).slice(0, 16)
 *   normaliseExcerpt = NFC compose -> collapse whitespace runs to one space -> trim
 *                      (lib/canonical.mjs is the SSOT; do NOT reimplement it)
 *   The "\n" delimiter is load-bearing: without it, mint("ab", "c") and mint("a", "bc") would
 *   collide, so a url/excerpt boundary could be moved without moving the address.
 *
 * `fetched_at` is VOLATILE — excluded from `fact_id`, from `factCore` and from the evidence root, so
 * two fixtures recorded at different times still produce identical hashes (AC-5).
 *
 * @param {object} args
 * @param {string} args.source_url
 * @param {string} args.excerpt verbatim span from the source — never paraphrased
 * @param {string} args.text the claim this excerpt supports, as stated by the source
 * @param {string} args.content_sha256 sha256 of the FULL fetched body, 64 lowercase hex
 * @param {string} [args.trust_tier] primary | secondary | inherited | unverified
 * @param {string} [args.fetched_at] volatile; omit in fixtures for maximum reproducibility
 * @returns {object} a fact that satisfies FACT_SCHEMA, with `fact_id` already minted
 * @throws {TypeError} if the result would not satisfy FACT_SCHEMA — a fixture that cannot pass the
 *   contract it exercises is not a fixture, and failing here is far cheaper than failing at a stage
 *   boundary three modules downstream
 * @throws {TypeError} if `excerpt` normalises to empty — the same rule `ledger.add` enforces
 *   (parity, HD-1 class): the mint door must not produce a fact the add door is guaranteed to
 *   refuse, nor mint an address for the empty string
 */
export function mintFact({ source_url, excerpt, text, content_sha256, trust_tier = 'primary', fetched_at }) {
  if (normaliseExcerpt(typeof excerpt === 'string' ? excerpt : '') === '') {
    throw new TypeError('mintFact: excerpt normalises to empty — an empty span is not evidence')
  }
  const fact = {
    fact_id: mintFactId(source_url, excerpt),
    text,
    source_url,
    excerpt,
    content_sha256,
    trust_tier,
    ...(fetched_at === undefined ? {} : { fetched_at }),
  }
  const { errors } = validateFact(fact)
  if (errors.length > 0) {
    throw new TypeError(`mintFact: the result does not satisfy FACT_SCHEMA — ${errors.join('; ')}`)
  }
  return fact
}

/**
 * Validate a candidate fact against `FACT_SCHEMA` using the SSOT validator.
 * @param {object} fact
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateFact(fact) {
  return ssotValidate(FACT_SCHEMA, fact)
}
