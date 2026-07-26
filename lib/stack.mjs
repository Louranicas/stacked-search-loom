/**
 * SSL2 stacking — the composition contract that makes the README's "loom-of-looms" promise real.
 *
 * WHY THIS MODULE EXISTS
 * ---------------------
 * README.md:63-77 promises that looms compose ("a loom's MICRO proof loop can itself BE another
 * whole loom") and that composition is safe because layers are linked, proven, and "fail safely —
 * rollback, refuse, or escalate; never silently proceed" (README.md:61). v1 shipped the claim with
 * no mechanism: there was no reader for an upstream run, no admission gate, and — the load-bearing
 * absence — nothing stopping a degraded upstream from being consumed into a clean downstream
 * result. A composition layer without that gate does not merely lack a feature; it manufactures
 * false confidence, because the downstream reader sees `ok` and has no way to learn that the
 * evidence underneath it was incomplete.
 *
 * THE CONTRACT (DESIGN_V2.md §6)
 * -----------------------------
 * A run directory is a valid mission input for another loom **iff** it contains a `receipt.json`
 * whose `outcome ∈ {ok, partial}` AND a resolvable `facts.jsonl`.
 *
 * FOUR INVARIANTS (binding)
 * -------------------------
 * 1. FAIL-CLOSED ADMISSION. Anything unreadable, unparseable, outcome-less, or carrying an outcome
 *    outside the closed enum is REFUSED. Absence of evidence is never read as evidence of health.
 * 2. PROVENANCE SURVIVES COMPOSITION. Inherited facts are re-tagged `trust_tier: 'inherited'` and
 *    nothing else changes. `fact_id`, `content_sha256`, `source_url`, `excerpt` are byte-identical
 *    to the upstream ledger — never re-hashed, never re-attributed. Re-hashing would sever the
 *    downstream claim from the upstream run that actually witnessed it, which is the exact opposite
 *    of what a citation is for.
 * 3. NO NEW FIELDS ON AN INHERITED FACT. `FACT_SCHEMA` is `additionalProperties: false`, so a
 *    tempting `inherited_from` marker on the fact itself would make every inherited fact a schema
 *    violation. Fact-level provenance therefore lives in the RECEIPT (`stackProvenance`), not on
 *    the fact. The constraint is a feature: the ledger stays content-addressed and hash-stable
 *    across hops (AC-5), because nothing in the hashed core is touched by stacking.
 * 4. STACKING NEVER LAUNDERS. `LAUNDERING_FORBIDDEN` is a frozen upstream -> cleanest-permissible-
 *    downstream map, and every outcome routes through it. A `partial` upstream cannot become an
 *    `ok` downstream — not by policy, by construction (AC-6 fail-closed corollary).
 *
 * Node built-ins only. No third-party dependencies (the loom stays portable — README.md:7).
 */

import { createHash } from 'node:crypto'
import { OUTCOME_SEVERITY as SSOT_SEVERITY, normaliseExcerpt, evidenceRoot as ssotEvidenceRoot, receiptField, receiptVolatileField } from './canonical.mjs'
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { validate } from './validate.mjs'

/**
 * Module-private capability for the ONE internal caller that must skip address verification.
 *
 * A Symbol that is never exported cannot be constructed or guessed by a caller, so unlike a string
 * key it is not part of the public surface. This is the difference between "hard to reach" and
 * "unreachable", and Zen's b081432 finding is that only the second one counts.
 */
const SKIP_ADDRESS_CAPABILITY = Symbol('ssl2.internal.skipAddressVerification')

/**
 * PARSE BUDGETS — enforced BEFORE allocation, not after (Zen b081432, CRIT-3's bounded-parser half).
 *
 * `readRunDir` and `ingestUpstreamVoids` read whole files with no byte, line or count budget, so a
 * hostile or corrupt upstream could exhaust memory before a single validation ran. Validating after
 * allocation is not a bound: the damage is done by the read. Every limit here is checked against the
 * file's SIZE ON DISK first, and per line while streaming.
 * @type {Readonly<Record<string, number>>}
 */
export const PARSE_BUDGETS = Object.freeze({
  // HX-2: sourced from schemas.mjs so `verifyReceipt` enforces the SAME number, not a copy of it.
  // (ESM imports are hoisted, so the binding is live here despite the import sitting further down.)
  RECEIPT_BYTES: SSOT_RECEIPT_BYTES,
  FACTS_BYTES: 32 << 20,       // 32 MiB
  VOID_BYTES: 8 << 20,         // 8 MiB
  LINE_BYTES: 64 << 10,        // 64 KiB per line — bounds a single record
  MAX_FACTS: 50000,
  MAX_VOIDS: 50000,
  // How much of a REFUSED file we are willing to stream-hash so the refusal binds real bytes. Streaming
  // is O(1) memory, so the only cost this bounds is TIME — an attacker pointing us at a 500 GB file
  // should not be able to make the refusal itself the denial of service.
  HASH_CEILING_BYTES: 64 << 20, // 64 MiB
  // Chunk size for that streaming read. Fixed buffer ⇒ memory is constant regardless of file size.
  HASH_CHUNK_BYTES: 1 << 20, // 1 MiB
})

/**
 * Hash a file we have REFUSED to load, without loading it. Reads through a fixed buffer so memory is
 * constant no matter how large the file is, and stops at `ceiling` so a hostile size cannot turn the
 * audit record into the denial of service the budget existed to prevent.
 *
 * COVERAGE IS PART OF THE RESULT, NOT A FOOTNOTE. When the whole file was hashed the digest genuinely
 * binds the content and is returned as `raw_sha256`. When the ceiling cut it short, the digest binds a
 * PREFIX, and it is returned under a different name (`prefix_sha256`) with `raw_sha256` ABSENT. A field
 * name is a claim about what the hash covers; putting a prefix digest in a field that means
 * "the hash of the content" is a false claim however correct the arithmetic is — that is precisely the
 * zen.27(c) defect, and repeating it here while fixing it there would be absurd.
 *
 * @param {string} path
 * @param {number} [ceiling] max bytes to hash
 * @returns {{file_bytes: number, hashed_bytes: number, complete: boolean,
 *            raw_sha256?: string, prefix_sha256?: string, hash_error?: string}}
 */
export function hashFileBounded(path, ceiling = PARSE_BUDGETS.HASH_CEILING_BYTES) {
  let fileBytes = -1
  try {
    fileBytes = statSync(path).size
  } catch (e) {
    return { file_bytes: -1, hashed_bytes: 0, complete: false, hash_error: `stat: ${e.code || e.message}` }
  }
  const h = createHash('sha256')
  const buf = Buffer.allocUnsafe(PARSE_BUDGETS.HASH_CHUNK_BYTES)
  let fd
  let hashed = 0
  try {
    fd = openSync(path, 'r')
    while (hashed < ceiling) {
      const want = Math.min(buf.length, ceiling - hashed)
      const n = readSync(fd, buf, 0, want, hashed)
      if (n <= 0) break
      h.update(buf.subarray(0, n))
      hashed += n
    }
  } catch (e) {
    return { file_bytes: fileBytes, hashed_bytes: hashed, complete: false, hash_error: `read: ${e.code || e.message}` }
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* the digest is already computed; a close failure cannot invalidate it */ }
    }
  }
  const digest = h.digest('hex')
  // `hashed >= fileBytes` rather than `===`: a file that GREW between the stat and the read is not
  // "incompletely hashed", and reporting it as a prefix would misdescribe a digest that covered
  // everything we were told existed.
  const complete = hashed >= fileBytes
  return complete
    ? { file_bytes: fileBytes, hashed_bytes: hashed, complete: true, raw_sha256: digest }
    : { file_bytes: fileBytes, hashed_bytes: hashed, complete: false, prefix_sha256: digest }
}

/**
 * Quarantine a WHOLE FILE that was refused before parse (over its byte budget, or over its record
 * count). Distinct from `quarantineRecord`, which quarantines one line.
 *
 * WHY THIS EXISTS (zen.27(d)). Both refusal paths used to call `quarantineRecord(at, '', reason)`.
 * Hashing the empty string yields `e3b0c442…` — the same digest for EVERY over-budget file, with
 * `raw_bytes: 0` for a file that might be 40 MiB. An auditor comparing two runs would see identical
 * hashes and conclude identical content was refused. An empty hash is worse than no hash: it looks
 * like evidence. This binds the actual bytes, bounded.
 *
 * @param {string} at
 * @param {string} path file on disk
 * @param {string} reason
 * @returns {object} quarantine record
 */
function quarantineFileRecord(at, path, reason) {
  const { file_bytes: fileBytes, hashed_bytes: hashedBytes, complete, raw_sha256: raw, prefix_sha256: pre, hash_error: err } = hashFileBounded(path)
  return {
    at,
    raw: '', // the whole point is that we did not read it into memory
    raw_bytes: fileBytes,
    hashed_bytes: hashedBytes,
    hash_complete: complete,
    ...(raw ? { raw_sha256: raw } : {}),
    ...(pre ? { prefix_sha256: pre } : {}),
    ...(err ? { hash_error: err } : {}),
    reason,
  }
}

/**
 * Read a file only if it fits its budget. Refuses BEFORE the read, based on the size on disk.
 *
 * @param {string} path
 * @param {number} maxBytes
 * @param {string} label
 * @returns {{ok: true, text: string} | {ok: false, error: string, reason: string}}
 */
function readWithinBudget(path, maxBytes, label) {
  let size
  try {
    size = statSync(path).size
  } catch (e) {
    // ENOENT must stay DISTINGUISHABLE: "the file is absent" and "the file is unreadable" are different
    // facts, and callers map them to different errors (E_NO_RECEIPT / E_NO_FACTS / ABSENT-not-none). My
    // first version collapsed both into E_UNREADABLE and two stack tests caught it immediately.
    if (e && e.code === 'ENOENT') return { ok: false, error: 'E_ABSENT', reason: `${label}: not present` }
    return { ok: false, error: 'E_UNREADABLE', reason: `${label}: ${e.message}` }
  }
  if (size > maxBytes) {
    return {
      ok: false,
      error: 'E_BUDGET_EXCEEDED',
      reason: `${label} is ${size} bytes, over the ${maxBytes}-byte budget — refused BEFORE reading, `
        + 'because validating after allocation is not a bound',
    }
  }
  try {
    return { ok: true, text: readFileSync(path, 'utf8') }
  } catch (e) {
    return { ok: false, error: 'E_UNREADABLE', reason: `${label}: ${e.message}` }
  }
}
import { createHash as _ch } from 'node:crypto'
import { canonicalJson as _cj } from './canonical.mjs'

/** Recompute a receipt's core hash exactly as receipt.mjs seals it (same SSOT canonicalisation). */
function receiptCoreHash(receipt) {
  return _ch('sha256').update(_cj(receipt.core)).digest('hex')
}

import { FACT_SCHEMA, LIMITS, OUTCOMES, PATTERNS, VOID_REASONS, VOID_ENTRY_SCHEMA, auditVoidEntryRules, RECEIPT_BYTES as SSOT_RECEIPT_BYTES } from './schemas.mjs'

/** The two files that make a directory a run directory (DESIGN_V2 §3). */
export const RECEIPT_FILE = 'receipt.json'
/** The append-only evidence ledger, one FACT per line (DESIGN_V2 §3). */
export const FACTS_FILE = 'facts.jsonl'

/** Name of the upstream void register inside a run directory. */
export const VOID_FILE = 'void.jsonl'

/** The stage name this module stamps on void-register entries it emits (VOID_ENTRY_SCHEMA.stage). */
export const STACK_STAGE = 'stack'

/**
 * The four fact fields that MUST survive composition byte-identically.
 *
 * These are exactly the fields that bind a claim to the thing that witnessed it: the content
 * address (`fact_id`), the body hash (`content_sha256`), the origin (`source_url`), and the
 * verbatim span (`excerpt`). A fact missing any of them cannot be attributed downstream, so it is
 * voided rather than inherited — see `inheritFacts`.
 */
export const PROVENANCE_KEYS = Object.freeze(['fact_id', 'source_url', 'excerpt', 'content_sha256'])

/**
 * A declared TOTAL ORDER over `OUTCOMES` by severity, lowest = cleanest.
 *
 * This is a clamping order, not a semantic claim that `refused` is "worse" than `degraded` in every
 * frame. It exists so `worseOutcome` is total and deterministic: without a total order, "cap the
 * downstream outcome" is undefined for the pairs that matter most.
 */
export { OUTCOME_SEVERITY } from './canonical.mjs'

/** Upstream outcomes a downstream loom may consume at all (DESIGN_V2 §6). */
export const STACKABLE_OUTCOMES = Object.freeze(['ok', 'partial'])

/** Upstream outcomes that make a downstream loom refuse to start. */
export const NON_STACKABLE_OUTCOMES = Object.freeze(
  OUTCOMES.filter((o) => !STACKABLE_OUTCOMES.includes(o)),
)

/**
 * THE ANTI-LAUNDERING MAP — upstream outcome -> the CLEANEST outcome a downstream run may emit.
 *
 * Read as "max downstream outcome" under the cleanliness ordering of `SSOT_SEVERITY`: the value
 * is a FLOOR on severity, never a ceiling. A downstream run that fails its own gates lands worse
 * than the cap (see `worseOutcome`); it can never land cleaner.
 *
 * It is the identity map, and that is the whole point stated structurally: **no upstream outcome
 * admits a cleaner downstream outcome than itself.** Exported frozen so a test can assert the
 * property over the map instead of probing behaviour fixture-by-fixture — a behavioural test only
 * covers the fixtures someone thought of (AC-4's structural-assertion reasoning, applied to AC-6).
 */
export const LAUNDERING_FORBIDDEN = Object.freeze({
  ok: 'ok',
  partial: 'partial',
  degraded: 'degraded',
  refused: 'refused',
})

/** Build a structured error result. Never thrown — always returned, so callers cannot miss it. */
const fail = (error, reason) => ({ error, reason })

/** Is `v` a plain (non-array, non-null) object? */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Is `v` a non-empty string? */
const isStr = (v) => typeof v === 'string' && v.length > 0

/** A short, safe type label for error messages (never interpolates untrusted content). */
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

/**
 * The content-addressed prefix length and shape of a `fact_id`, taken from the schema rather than
 * hand-copied so a change to `LIMITS`/`PATTERNS` cannot leave this module silently disagreeing with
 * the contract it is enforcing.
 */
const FACT_ID_LEN = LIMITS.FACT_ID
const FACT_ID_RE = new RegExp(PATTERNS.FACT_ID)

/** Collapse runs of whitespace — the only normalisation `verifyFactAddress` tolerates. */
const collapseWs = (s) => s.replace(/\s+/g, ' ').trim()

/** Clip a string to a schema bound. Bounded provenance is a contract rule (LIMITS, Zen F3/SSL2-R4). */
const clip = (s, max) => (typeof s === 'string' && s.length > max ? s.slice(0, max) : s)

/**
 * Do two ledger entries carry the same evidence content?
 *
 * Compares the provenance core plus `text`. `fetched_at` and `trust_tier` are excluded: the first is
 * declared VOLATILE by FACT_SCHEMA (AC-5 carve-out) and the second is exactly what stacking re-tags,
 * so treating either as content would make legitimate re-emission look like a conflict.
 */
function sameFactContent(a, b) {
  if (!isObj(a) || !isObj(b)) return false
  for (const k of [...PROVENANCE_KEYS, 'text']) {
    if (a[k] !== b[k]) return false
  }
  return true
}

/**
 * Recompute a fact's content address and compare it to the `fact_id` it claims.
 *
 * `fact_id` is `sha256(source_url + '\n' + excerpt)` truncated to 16 hex chars (DESIGN_V2 §2), which
 * is what makes offline reruns hash-stable. A fact whose id does NOT address its own content is a
 * laundering vector: a downstream would cite a stable-looking address that no longer names the span
 * beneath it.
 *
 * TOLERANCE REMOVED (A-9 closed, CMD1 R10 + R8.3). This previously accepted a whitespace-collapsed
 * variant as well as the verbatim excerpt, because `schemas.mjs` said "normalised excerpt" without
 * defining the normalisation. That was an UNDEFINED SPEC FORCING A FAIL-CLOSED GATE TO BE LENIENT —
 * the worst shape available, since the gate reported green while not actually gating. R10 made
 * `lib/canonical.mjs:normaliseExcerpt` the SSOT (NFC, collapse whitespace, trim), so the
 * normalisation is now DECLARED and the address can be checked exactly against it.
 * The full 64-char digest is still NOT accepted — `PATTERNS.FACT_ID` pins the id to 16 lowercase hex.
 *
 * @param {object} fact - a fact to check.
 * @returns {{ok: boolean, fact_id: string|null, expected: string[], reason: string}}
 */
export function verifyFactAddress(fact) {
  if (!isObj(fact)) {
    return { ok: false, fact_id: null, expected: [], reason: `expected a fact object, got ${typeOf(fact)}` }
  }
  if (!isStr(fact.fact_id) || !isStr(fact.source_url) || !isStr(fact.excerpt)) {
    return {
      ok: false,
      fact_id: isStr(fact.fact_id) ? fact.fact_id : null,
      expected: [],
      reason: 'fact lacks fact_id / source_url / excerpt — address cannot be recomputed',
    }
  }
  const digest = (ex) => createHash('sha256').update(`${fact.source_url}\n${ex}`).digest('hex').slice(0, FACT_ID_LEN)
  // A-9 INVERSION FIX (Zen, R16). This previously compared against `fact.excerpt` raw and against a
  // LOCAL whitespace-only `collapseWs`, while `facts.mjs:mintFactId` mints from the SSOT
  // `normaliseExcerpt` (NFC + collapse + trim). The two never agreed on Unicode composition, so the
  // gate was INVERTED IN BOTH DIRECTIONS: a correctly-minted fact from an NFD excerpt was REFUSED,
  // and a raw-NFD id that the SSOT would never mint was ACCEPTED.
  //
  // Worse, this was a regression from MY OWN A-9 fix: I flipped verifyAddress ON and propagated R10
  // into the schemas.mjs description, but never into this comparison — so turning the gate on made
  // it actively wrong rather than merely lenient. Propagating a rule into prose is not propagating it.
  //
  // The SSOT normalisation is now the ONLY accepted address. The raw and whitespace-collapsed
  // variants are retained in `expected` for the DIAGNOSTIC message only, never as accepted values.
  const canonicalId = digest(normaliseExcerpt(fact.excerpt))
  const expected = [...new Set([canonicalId, digest(fact.excerpt), digest(collapseWs(fact.excerpt))])]
  if (!FACT_ID_RE.test(fact.fact_id)) {
    return {
      ok: false,
      fact_id: fact.fact_id,
      expected,
      reason: `fact_id does not match ${PATTERNS.FACT_ID} — not a content address`,
    }
  }
  if (fact.fact_id === canonicalId) {
    return { ok: true, fact_id: fact.fact_id, expected, reason: 'fact_id addresses its own content' }
  }
  return {
    ok: false,
    fact_id: fact.fact_id,
    expected,
    reason: 'fact_id does not address its own source_url + excerpt — fabricated or tampered',
  }
}

/**
 * Build a `VOID_ENTRY_SCHEMA`-conformant void-register entry for a rejected ledger entry.
 *
 * Three contract rules the naive shape violates, all discovered by validating against the live
 * schema rather than against this module's own idea of a void entry:
 *
 * 1. `observed_at` is REQUIRED — a void must always be dated. It is VOLATILE (excluded from the
 *    hashed core), and the clock is injectable so a caller can make a run byte-reproducible.
 * 2. `anyOf: [{required:[fact_id]}, {required:[source_url]}]` — an entry that identifies NOTHING is
 *    unauditable, which defeats AC-3. If neither identity is available this returns an error and the
 *    caller fails the stack CLOSED; emitting a non-conformant entry, or dropping the entry silently,
 *    are both worse than refusing.
 * 3. `reason: 'fabricated'` requires `claim` (`auditVoidEntryRules`). The claim is taken from `text`,
 *    falling back to the disputed `excerpt` so a fabrication entry is never claim-less; if neither
 *    exists the reason is downgraded to `low_trust` rather than emitting a rule-violating entry.
 *
 * `claim` and `source_url` are clipped to their `LIMITS`, because an over-long provenance string is
 * rejected at the stage boundary and would fail the run far from here.
 *
 * @param {unknown} f - the rejected ledger entry.
 * @param {string} reason - a `VOID_REASONS` member.
 * @param {() => string} nowFn - clock returning an ISO-8601 timestamp.
 * @returns {{entry: object} | {error: string, reason: string}}
 */
function buildVoidEntry(f, reason, nowFn) {
  const entry = { reason, stage: STACK_STAGE, observed_at: clip(String(nowFn()), LIMITS.SHORT) }
  if (isObj(f)) {
    if (isStr(f.fact_id) && FACT_ID_RE.test(f.fact_id)) entry.fact_id = f.fact_id
    if (isStr(f.source_url)) entry.source_url = clip(f.source_url, LIMITS.URL)
    const claim = isStr(f.text) ? f.text : isStr(f.excerpt) ? f.excerpt : null
    if (claim !== null) entry.claim = clip(claim, LIMITS.TEXT)
  }
  if (entry.fact_id === undefined && entry.source_url === undefined) {
    return fail(
      'E_UNIDENTIFIABLE_ENTRY',
      'ledger entry has neither a schema-shaped fact_id nor a source_url — a void entry that ' +
        'identifies nothing is unauditable (AC-3), so the stack fails closed',
    )
  }
  if (entry.reason === 'fabricated' && entry.claim === undefined) entry.reason = 'low_trust'
  return { entry }
}

/**
 * Return whichever of two outcomes is more severe under `SSOT_SEVERITY`.
 *
 * Unknown inputs fail closed to `refused` rather than being ignored: an outcome we cannot rank is
 * an outcome we cannot certify.
 *
 * @param {string} a - an outcome from `OUTCOMES`.
 * @param {string} b - an outcome from `OUTCOMES`.
 * @returns {string} the more severe of the two, or `'refused'` if either is unrankable.
 */
export function worseOutcome(a, b) {
  const sa = SSOT_SEVERITY[a]
  const sb = SSOT_SEVERITY[b]
  if (typeof sa !== 'number' || typeof sb !== 'number') return 'refused'
  return sa >= sb ? a : b
}

/**
 * Read a run directory as a candidate mission input.
 *
 * Never throws — every malformed-input path returns `{error, reason}` so a caller cannot get a
 * stack trace where it expected a decision. A partially parseable `facts.jsonl` is a HARD failure
 * (not a per-line void): the contract requires a *resolvable* ledger, and a ledger we can only
 * half-read cannot be resolved against. Semantically invalid facts inside an otherwise parseable
 * ledger are a different class, handled by `inheritFacts`.
 *
 * @param {string} dir - absolute or relative path to a run directory.
 * @returns {{dir: string, receipt: object, facts: object[]} | {error: string, reason: string}}
 *   On success: the parsed receipt and the fact ledger in file order (may be empty).
 *   On failure: `error` is one of `E_BAD_ARG`, `E_NO_RUN_DIR`, `E_NOT_A_DIR`, `E_NO_RECEIPT`,
 *   `E_RECEIPT_MALFORMED`, `E_RECEIPT_NOT_OBJECT`, `E_NO_FACTS`, `E_FACTS_MALFORMED`.
 */
export function readRunDir(dir) {
  if (!isStr(dir)) {
    return fail('E_BAD_ARG', `run dir must be a non-empty string, got ${typeOf(dir)}`)
  }

  let st
  try {
    st = statSync(dir)
  } catch (e) {
    return fail('E_NO_RUN_DIR', `${dir}: ${e.code || e.message}`)
  }
  if (!st.isDirectory()) {
    return fail('E_NOT_A_DIR', `${dir} exists but is not a directory`)
  }

  const receiptPath = join(dir, RECEIPT_FILE)
  let receiptRaw
  try {
    {
      const rd = readWithinBudget(receiptPath, PARSE_BUDGETS.RECEIPT_BYTES, RECEIPT_FILE)
      if (!rd.ok) return fail(rd.error === 'E_ABSENT' ? 'E_NO_RECEIPT' : rd.error, `${receiptPath}: ${rd.reason}`)
      receiptRaw = rd.text
    }
  } catch (e) {
    return fail('E_NO_RECEIPT', `${receiptPath}: ${e.code || e.message} — not a run directory`)
  }

  let receipt
  try {
    receipt = JSON.parse(receiptRaw)
  } catch (e) {
    return fail('E_RECEIPT_MALFORMED', `${receiptPath}: ${e.message}`)
  }
  if (!isObj(receipt)) {
    return fail('E_RECEIPT_NOT_OBJECT', `${receiptPath}: expected a JSON object, got ${typeOf(receipt)}`)
  }

  const factsPath = join(dir, FACTS_FILE)
  let factsRaw
  try {
    {
      const fd = readWithinBudget(factsPath, PARSE_BUDGETS.FACTS_BYTES, FACTS_FILE)
      if (!fd.ok) {
        // The reason must keep saying WHY this matters, not just what is missing: without facts.jsonl
        // every fact_id the receipt cites is unresolvable, so nothing can be inherited. A test asserted
        // on that word and caught my rewrite dropping it — the message is part of the contract.
        return fail(
          fd.error === 'E_ABSENT' ? 'E_NO_FACTS' : fd.error,
          fd.error === 'E_ABSENT'
            ? `${factsPath}: not present — the evidence ledger is unresolvable, so no cited fact_id can be inherited`
            : `${factsPath}: ${fd.reason}`,
        )
      }
      factsRaw = fd.text
    }
  } catch (e) {
    return fail('E_NO_FACTS', `${factsPath}: ${e.code || e.message} — evidence ledger is unresolvable`)
  }

  const facts = []
  const byId = new Map()
  const lines = factsRaw.split('\n')
  // zen.27(a): MAX_FACTS was DECLARED in PARSE_BUDGETS and never read. The byte budget alone is not a
  // record-count bound — `facts.jsonl` at 31 MiB of `{"a":1}\n` is ~4 million records, each of which
  // becomes a live object, a Map entry, and a schema validation. A declared-but-unenforced limit is
  // worse than an absent one: it reads as coverage in review and buys nothing at runtime, which is the
  // same built-but-not-wired class as the strict admission door below. Counted on NON-BLANK lines so a
  // trailing newline cannot spend a record's worth of budget.
  const recordCount = lines.reduce((n, l) => (l.trim() === '' ? n : n + 1), 0)
  if (recordCount > PARSE_BUDGETS.MAX_FACTS) {
    return fail(
      'E_BUDGET_EXCEEDED',
      `${factsPath}: ${recordCount} fact records exceeds the ${PARSE_BUDGETS.MAX_FACTS} budget — refused `
        + 'before parse, because a byte budget does not bound record count',
    )
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (line === '') continue
    // zen.27(b): LINE_BYTES was enforced on the void register but NOT here, so a single 32 MiB line
    // passed both gates — the file was under its byte budget and there was only one record. `JSON.parse`
    // on it is the unbounded allocation the budget exists to prevent, one gate away from being caught.
    // A bound applied on one of two parallel read paths is a bound on neither.
    if (Buffer.byteLength(line, 'utf8') > PARSE_BUDGETS.LINE_BYTES) {
      return fail(
        'E_BUDGET_EXCEEDED',
        `${factsPath} line ${i + 1}: ${Buffer.byteLength(line, 'utf8')} bytes is over the `
          + `${PARSE_BUDGETS.LINE_BYTES}-byte per-record budget — refused before parse`,
      )
    }
    let f
    try {
      f = JSON.parse(line)
    } catch (e) {
      return fail('E_FACTS_MALFORMED', `${factsPath} line ${i + 1}: ${e.message}`)
    }
    if (!isObj(f)) {
      return fail('E_FACTS_MALFORMED', `${factsPath} line ${i + 1}: expected a JSON object, got ${typeOf(f)}`)
    }
    // A content-addressed ledger that binds ONE id to TWO different contents is unresolvable: any
    // downstream citation of that id would be ambiguous. Identical repeats are fine (append-only
    // ledgers legitimately re-emit a fact) and are collapsed later by `inheritFacts`.
    if (isStr(f.fact_id)) {
      const prior = byId.get(f.fact_id)
      if (prior !== undefined && !sameFactContent(prior.fact, f)) {
        return fail(
          'E_FACTS_CONFLICT',
          `${factsPath} line ${i + 1}: fact_id ${JSON.stringify(f.fact_id)} already bound to different ` +
            `content at line ${prior.line} — content address is ambiguous`,
        )
      }
      if (prior === undefined) byId.set(f.fact_id, { line: i + 1, fact: f })
    }
    facts.push(f)
  }

  return { dir, receipt, facts }
}

/**
 * Decide whether an upstream receipt admits stacking at all.
 *
 * Fail-closed in four ways, each of which a naive `outcome !== 'refused'` check would wave through:
 * a non-object receipt, a missing `outcome`, an `outcome` outside the closed enum (a typo, a
 * different tool's vocabulary, or `"OK"` from a case-insensitive producer), and the explicitly
 * non-stackable outcomes `refused` / `degraded`.
 *
 * @param {object} receipt - a parsed `receipt.json`.
 * @returns {{ok: boolean, reason: string, outcome?: string, cap?: string}}
 *   `ok: true` also carries the upstream `outcome` and the `cap` the downstream is bound by.
 */
export function canStack(receipt) {
  if (!isObj(receipt)) {
    return { ok: false, reason: `E_RECEIPT_INVALID: receipt must be a JSON object, got ${typeOf(receipt)}` }
  }
  // CRIT-1: read through the SSOT accessor so a SEALED receipt (core.outcome) is readable, not only
  // a flat one. This gate previously fail-closed with E_NO_OUTCOME on every receipt the chokepoint
  // produced, so AC-6 had never been exercised against a real receipt.
  const outcome = receiptField(receipt, 'outcome')
  if (!isStr(outcome)) {
    return { ok: false, reason: `E_NO_OUTCOME: receipt has no outcome (got ${typeOf(outcome)}) — fail-closed` }
  }
  if (!OUTCOMES.includes(outcome)) {
    return {
      ok: false,
      reason: `E_UNKNOWN_OUTCOME: ${JSON.stringify(outcome)} is not one of ${OUTCOMES.join('|')} — fail-closed`,
    }
  }
  if (!STACKABLE_OUTCOMES.includes(outcome)) {
    return {
      ok: false,
      outcome,
      cap: LAUNDERING_FORBIDDEN[outcome],
      reason: `E_NOT_STACKABLE: upstream outcome "${outcome}" — downstream refuses to start`,
    }
  }
  const cap = LAUNDERING_FORBIDDEN[outcome]
  return {
    ok: true,
    outcome,
    cap,
    reason: `upstream outcome "${outcome}" is stackable; downstream may emit no cleaner than "${cap}"`,
  }
}

/**
 * Re-tag an upstream fact ledger for downstream consumption.
 *
 * The ONLY mutation is `trust_tier: 'inherited'`. Every other field — including all of
 * `PROVENANCE_KEYS` — is copied verbatim, so `fact_id` stays the upstream content address and the
 * downstream can always name which upstream run witnessed a claim. Input objects are never mutated.
 *
 * Facts that cannot be attributed (non-objects, or missing any of `PROVENANCE_KEYS`) are NOT
 * silently dropped: each lands in `voided` as a `VOID_ENTRY_SCHEMA`-conformant record with
 * `stage: 'stack'`, because adverse evidence is evidence (DESIGN_V2 §2). Human diagnostics ride in
 * `notes` rather than being smuggled into a void entry, which is `additionalProperties: false` and
 * has no free-text field.
 *
 * An id repeated with IDENTICAL content is collapsed (inheriting one fact twice would double-count
 * the same evidence) and the collapse is recorded in `notes`. An id repeated with DIFFERENT content
 * is `contradicted`: the address is ambiguous, so the later binding is voided rather than allowed to
 * shadow the first.
 *
 * ADDRESS VERIFICATION IS UNCONDITIONAL AND HAS NO PUBLIC OPT-OUT. Every fact whose `fact_id` does not
 * address its own content is voided (reason `fabricated`). There is no option — of any name — that a
 * caller can pass to disable it: the internal bypass is keyed by a module-private Symbol that is not
 * exported, so it cannot be constructed from outside this file.
 *
 * THIS DOC BLOCK WAS THE LAST PLACE THE REMOVED BYPASS SURVIVED (Zen warning.1). It still read
 * "`verifyAddress` defaults to TRUE; pass `false` to opt out" AND, contradicting itself two lines later,
 * "Default OFF" — while the code had read only the Symbol for some time. Both spellings were inert in
 * fact, and I verified that by execution rather than by reading: `{}`, `{verifyAddress: false}` and
 * `{__unsafeSkipAddressVerification: true}` all void a forged fact identically.
 *
 * A stale doc is not a cosmetic problem here. Zen's finding was precisely "a caller-constructible option
 * on an exported function is a PUBLIC bypass whatever it is named" — and a doc that advertises one keeps
 * that finding true for every reviewer who reads the contract instead of the implementation. The
 * documentation is part of the public surface, so removing a bypass means removing its documentation too.
 *
 * @param {{facts: object[]} | object[]} upstream - a `readRunDir` result, or a bare fact array.
 * @param {{now?: () => string}} [opts] - `now` injects the `observed_at` clock so a run can be made
 *   byte-reproducible. No verification-disabling option is accepted; see `verifyFactAddress`.
 * @returns {{facts: object[], voided: object[], notes: string[]} | {error: string, reason: string}}
 *   `E_UNIDENTIFIABLE_ENTRY` when a rejected entry cannot be voided auditably (see `buildVoidEntry`).
 */
export function inheritFacts(upstream, opts = {}) {
  const src = Array.isArray(upstream)
    ? upstream
    : isObj(upstream) && Array.isArray(upstream.facts)
      ? upstream.facts
      : null
  if (src === null) {
    return fail(
      'E_BAD_UPSTREAM',
      `inheritFacts expects a readRunDir result ({facts: [...]}) or a fact array, got ${typeOf(upstream)}`,
    )
  }
  // R8.3: address verification is ON and FAIL-CLOSED. It was previously opt-in (`=== true`) only because
  // the normalisation was undefined (A-9); R10 defined it, so the reason for the default-off is gone.
  // The sentence that used to sit here — "an explicit `verifyAddress: false` can still opt out" — was
  // FALSE and sat three lines above "BYPASS REMOVED ENTIRELY". Two contradictory claims in one comment
  // block mean a reader believes whichever they read first.
  // BYPASS REMOVED ENTIRELY (Zen b081432). My previous fix RENAMED the opt-out to
  // `__unsafeSkipAddressVerification` and called it internal. Zen's correction is exact:
  // "NON-OBVIOUS IS NOT INTERNAL." A caller-constructible string key on an exported function is a
  // public bypass whatever it is named, and a forged-but-schema-valid fact_id escaped through it while
  // the run opened `ok`. Renaming an escape hatch does not remove it.
  //
  // The address check is now UNCONDITIONAL on every exported path. The only way to skip it is
  // `inheritFactsUnchecked`, an unexported function reachable solely through the module-private
  // capability below — a caller cannot forge a Symbol it has no reference to.
  const verifyAddress = !(isObj(opts) && opts[SKIP_ADDRESS_CAPABILITY] === true)
  const nowFn = isObj(opts) && typeof opts.now === 'function' ? opts.now : () => new Date().toISOString()

  const facts = []
  const voided = []
  const notes = []
  const seen = new Map()

  for (let i = 0; i < src.length; i++) {
    const f = src[i]

    let reason = null
    let note = ''
    if (!isObj(f)) {
      reason = 'low_trust'
      note = `ledger entry ${i}: expected a fact object, got ${typeOf(f)} — cannot be attributed`
    } else {
      const missing = PROVENANCE_KEYS.filter((k) => !isStr(f[k]))
      if (missing.length > 0) {
        reason = 'low_trust'
        note = `ledger entry ${i}: missing provenance ${missing.join(',')} — cannot be attributed`
      } else if (validate(FACT_SCHEMA, f).errors.length > 0) {
        // STACK-FACT-FULL-SCHEMA-ENFORCED (Zen R19). Inheritance checked provenance keys and text but
        // never the FULL contract, so a fact carrying a SMUGGLED unknown field was inherited even
        // though additionalProperties:false would reject it at any stage boundary. A fact that cannot
        // pass the contract downstream must not cross the seam.
        reason = 'low_trust'
        note = `ledger entry ${i}: fails FACT_SCHEMA — ${validate(FACT_SCHEMA, f).errors.slice(0, 2).join('; ')}`
      } else if (!isStr(f.text) || f.text.trim() === '') {
        // Zen VALIDATION-missing-text: a fact with an address and a source but NO TEXT was inherited.
        // `text` is FACT_SCHEMA-required, so such a fact can never validate at a stage boundary — and
        // more importantly it asserts nothing, so a downstream claim citing it would carry a
        // resolvable id pointing at no statement. That is the AC-7 shape arriving through the stacking
        // seam instead of through synthesis: evidence that LOOKS present and says nothing.
        // I fixed the equivalent hole in relevance.mjs and missed this one; Zen caught it.
        reason = 'low_trust'
        note = `ledger entry ${i}: fact has no text — a resolvable id pointing at no statement`
      } else if (normaliseExcerpt(f.excerpt) === '') {
        // HD-1 (CMD1 HUNTER-D, confirmed by CMD2 execution). FACT_SCHEMA's `minLength` counts
        // WHITESPACE, so an excerpt of '  ' satisfies the contract while normalising to nothing.
        // `ledger.add` has refused exactly this since it was written ("an empty span is not
        // evidence") — but inheritance never applied that guard, so a fact the ledger would reject
        // at mint time LAUNDERED across the stacking seam and arrived downstream as inherited
        // evidence backing nothing. Same shape as the missing-text hole above, one field over.
        //
        // The guard is `normaliseExcerpt(...) === ''`, deliberately NOT a schema `\S` pattern: the
        // schema variant is weaker (it does not see what normalisation sees), it shadows this
        // semantic message with a contract error, and CMD1 measured it breaking facts 036/037.
        // Parity with `ledger.add` is the point — one rule, enforced at both doors.
        reason = 'low_trust'
        note = `ledger entry ${i}: excerpt normalises to empty — an empty span is not evidence`
      } else if (f.source_url.trim() === '') {
        // The other half of `ledger.add`'s pair: PROVENANCE_KEYS proves source_url is a STRING, not
        // that it locates anything. A blank source is an unciteable fact.
        reason = 'low_trust'
        note = `ledger entry ${i}: source_url is blank — a fact must be locatable`
      } else if (verifyAddress) {
        const addr = verifyFactAddress(f)
        if (!addr.ok) {
          reason = 'fabricated'
          note = `ledger entry ${i}: ${addr.reason}`
        }
      }
      if (reason === null) {
        const prior = seen.get(f.fact_id)
        if (prior !== undefined) {
          if (sameFactContent(prior, f)) {
            notes.push(`ledger entry ${i}: duplicate of fact_id ${f.fact_id} with identical content — collapsed`)
            continue
          }
          reason = 'contradicted'
          note = `ledger entry ${i}: fact_id ${f.fact_id} rebound to different content — ambiguous`
        }
      }
    }

    if (reason !== null) {
      const built = buildVoidEntry(f, reason, nowFn)
      if (built.error) return fail(built.error, `${note} — ${built.reason}`)
      voided.push(built.entry)
      notes.push(note)
      continue
    }

    seen.set(f.fact_id, f)
    facts.push({ ...f, trust_tier: 'inherited' })
  }

  return { facts, voided, notes }
}

/**
 * Extract the provenance a downstream receipt must cite (AC-6).
 *
 * Both values come from the upstream receipt and are never recomputed here: the upstream is the
 * authority on its own identity and its own ledger root. A missing value is an error rather than a
 * synthesised placeholder — a fabricated provenance citation is strictly worse than a refusal.
 *
 * Accepts a `readRunDir` result or a bare receipt, and reads a nested `receipt.core` as a fallback
 * because AC-5 requires the receipt to separate a stable hashed core from a volatile envelope, and
 * `lib/receipt.mjs` (owned elsewhere) chooses where the boundary sits.
 *
 * @param {{receipt: object} | object} upstream - a `readRunDir` result or a parsed receipt.
 * @returns {{run_id: string, evidence_sha256: string} | {error: string, reason: string}}
 *   Exactly two keys on success — a downstream schema may be `additionalProperties: false`.
 */
export function stackProvenance(upstream) {
  const receipt = isObj(upstream) && isObj(upstream.receipt) ? upstream.receipt : upstream
  if (!isObj(receipt)) {
    return fail('E_BAD_UPSTREAM', `stackProvenance expects a receipt object, got ${typeOf(upstream)}`)
  }
  // CRIT-1: run_id is VOLATILE and lives in `envelope` on a sealed receipt, so it is read through
  // the volatile accessor — and treated as a label, never as authority. evidence_sha256 is
  // AUTHORITATIVE and is read core-first, so a flat field cannot shadow the hashed one.
  const rid = receiptVolatileField(receipt, 'run_id')
  const runId = isStr(rid) ? rid : null
  const esha = receiptField(receipt, 'evidence_sha256')
  const sha = isStr(esha) ? esha : null

  if (runId === null) {
    return fail('E_NO_RUN_ID', 'upstream receipt has no run_id — downstream cannot name its provenance (AC-6)')
  }
  if (sha === null) {
    return fail(
      'E_NO_EVIDENCE_SHA',
      'upstream receipt has no evidence_sha256 — downstream cannot cite the evidence ledger (AC-6)',
    )
  }
  return { run_id: runId, evidence_sha256: sha }
}

/**
 * Reduce one declared downstream gate to a candidate outcome.
 *
 * Accepted shapes: `boolean` (pass/fail), a string from `OUTCOMES`, or an object with either an
 * `outcome` string or a `passed` / `ok` / `pass` boolean plus optional `fatal: true`. Anything else
 * is an error rather than a guess — silently coercing an unrecognised gate shape to "passed" is the
 * exact silent-swallow class this repo exists to close.
 *
 * @param {boolean|string|object} gate - one gate result.
 * @returns {{outcome: string} | {error: string, reason: string}}
 */
function gateOutcome(gate) {
  if (typeof gate === 'boolean') return { outcome: gate ? 'ok' : 'partial' }
  if (typeof gate === 'string') {
    return OUTCOMES.includes(gate)
      ? { outcome: gate }
      : fail('E_BAD_GATE', `gate outcome ${JSON.stringify(gate)} is not one of ${OUTCOMES.join('|')}`)
  }
  if (isObj(gate)) {
    if ('outcome' in gate) return gateOutcome(gate.outcome)
    const passed = 'passed' in gate ? gate.passed : 'ok' in gate ? gate.ok : 'pass' in gate ? gate.pass : undefined
    if (typeof passed === 'boolean') {
      if (passed) return { outcome: 'ok' }
      return { outcome: gate.fatal === true ? 'refused' : 'partial' }
    }
    return fail('E_BAD_GATE', 'gate object needs an `outcome` string or a boolean `passed`/`ok`/`pass`')
  }
  return fail('E_BAD_GATE', `unsupported gate shape: ${typeOf(gate)}`)
}

/**
 * Reduce a downstream gate collection to the run's OWN candidate outcome, before any cap.
 *
 * Policy, stated so it can be argued with: no declared gates means nothing failed, so the candidate
 * is `ok`; a failed gate caps the run at `partial`; a gate marked `fatal` refuses it. This is a
 * deliberately conservative LOCAL policy — `lib/receipt.mjs` owns `finalOutcome(gates)` for the real
 * pipeline, and passing its result in as a string uses it verbatim. The anti-laundering guarantee
 * does not rest on this policy: the cap in `inheritOutcome` applies to whatever candidate arrives.
 *
 * @param {undefined|null|string|boolean[]|object[]|object} gates - gate collection or a computed outcome.
 * @returns {{outcome: string} | {error: string, reason: string}}
 */
export function downstreamCandidate(gates) {
  if (gates === undefined || gates === null) return { outcome: 'ok' }
  if (typeof gates === 'string' || typeof gates === 'boolean') return gateOutcome(gates)

  let list
  if (Array.isArray(gates)) list = gates
  else if (isObj(gates)) {
    if ('outcome' in gates) return gateOutcome(gates.outcome)
    list = Object.values(gates)
  } else return fail('E_BAD_GATES', `unsupported gates shape: ${typeOf(gates)}`)

  let worst = 'ok'
  for (const g of list) {
    const r = gateOutcome(g)
    if (r.error) return r
    worst = worseOutcome(worst, r.outcome)
  }
  return { outcome: worst }
}

/**
 * THE ANTI-LAUNDERING GATE — derive a downstream outcome that can never be cleaner than upstream.
 *
 * - upstream `refused` / `degraded` -> `start: false`; the downstream never runs.
 * - upstream outside `OUTCOMES` -> `start: false`, `outcome: 'refused'` (fail-closed).
 * - upstream `partial` -> the downstream is capped at `partial` even with every gate green. The
 *   inherited degradation is recorded, not inherited-and-forgotten: `capped: true` and `reason`
 *   name it, so a receipt writer cannot omit it by accident.
 * - upstream `ok` -> the downstream's own gates decide, unclamped.
 *
 * @param {string} upstreamOutcome - the upstream run's `outcome`.
 * @param {undefined|null|string|boolean[]|object[]|object} downstreamGates - the downstream's own gates.
 * @returns {{start: boolean, outcome: string, cap: string, upstream: unknown,
 *   downstream_candidate: string|null, capped: boolean, reason: string}}
 */
export function inheritOutcome(upstreamOutcome, downstreamGates) {
  if (!isStr(upstreamOutcome) || !OUTCOMES.includes(upstreamOutcome)) {
    return {
      start: false,
      outcome: 'refused',
      cap: 'refused',
      upstream: upstreamOutcome === undefined ? null : upstreamOutcome,
      downstream_candidate: null,
      capped: true,
      reason:
        `E_UNKNOWN_UPSTREAM_OUTCOME: ${JSON.stringify(upstreamOutcome ?? null)} is not one of ` +
        `${OUTCOMES.join('|')} — fail-closed to refused`,
    }
  }

  const cap = LAUNDERING_FORBIDDEN[upstreamOutcome]

  if (!STACKABLE_OUTCOMES.includes(upstreamOutcome)) {
    return {
      start: false,
      outcome: cap,
      cap,
      upstream: upstreamOutcome,
      downstream_candidate: null,
      capped: true,
      reason: `upstream outcome "${upstreamOutcome}" is not stackable — downstream refuses to start`,
    }
  }

  // STACK-DOWNSTREAM-GATES-ABSENT-NONOK (Zen R19). `inheritOutcome('ok', undefined)` returned
  // start:true outcome:'ok' — a downstream that computed NO GATES AT ALL inherited a clean outcome
  // purely because the upstream was clean. This is the same rule R16 item 3 established for
  // finalOutcome (an uncomputed gate is not a passed gate), and it was missing at the stacking seam:
  // composition could manufacture an `ok` that no gate anywhere had justified.
  // EMPTY COLLECTIONS ALSO COUNT AS NO GATES (Zen b081432). This rejected only undefined/null, so
  // `{}` and `[]` — an EMPTY gate census, i.e. nothing computed — still manufactured a downstream `ok`.
  // R16 item 3's rule is that an uncomputed gate is not a passed gate; an empty census is the
  // uncomputed case spelled a different way.
  const noGatesSupplied = downstreamGates === undefined || downstreamGates === null
    || (Array.isArray(downstreamGates) && downstreamGates.length === 0)
    || (isObj(downstreamGates) && Object.keys(downstreamGates).length === 0)
  if (noGatesSupplied) {
    return {
      start: false,
      outcome: 'refused',
      cap,
      upstream: upstreamOutcome,
      downstream_candidate: null,
      capped: true,
      reason: 'E_NO_DOWNSTREAM_GATES: the downstream computed no gates — an uncomputed gate is not a '
        + 'passed gate (R16 item 3), so a clean upstream cannot manufacture a clean downstream',
    }
  }

  const candidate = downstreamCandidate(downstreamGates)
  if (candidate.error) {
    return {
      start: false,
      outcome: 'refused',
      cap,
      upstream: upstreamOutcome,
      downstream_candidate: null,
      capped: true,
      reason: `${candidate.error}: ${candidate.reason} — fail-closed to refused`,
    }
  }

  const outcome = worseOutcome(candidate.outcome, cap)
  const capped = outcome !== candidate.outcome
  return {
    start: true,
    outcome,
    cap,
    upstream: upstreamOutcome,
    downstream_candidate: candidate.outcome,
    capped,
    reason: capped
      ? `downstream gates alone would emit "${candidate.outcome}"; inherited "${upstreamOutcome}" ` +
        `caps it at "${outcome}" — the inherited degradation is recorded, not laundered`
      : `downstream outcome "${outcome}" is already no cleaner than the inherited cap "${cap}"`,
  }
}

/**
 * Compute the evidence-ledger root over a fact set (DESIGN_V2 §3).
 *
 * sha256 over de-duplicated `fact_id`s sorted lexicographically and joined by `\n`, so agent
 * scheduling jitter cannot change it. ADVISORY ONLY here: the canonical writer is
 * `lib/receipt.mjs`. Deliberately NOT wired into `canStack` / `openUpstream` — if the writer picks
 * a different join separator, a mismatch must never manifest as a false refusal of a valid run.
 *
 * @param {object[]} facts - a fact ledger.
 * @returns {string} hex sha256 digest.
 */
export function evidenceLedgerHash(facts) {
  // CRIT-2 FIXED (Zen, R16 item 1). This hashed `fact_id`s joined by newline — the PRE-F4
  // algorithm that F4 was raised to REPLACE, because a truncated-id-only root does not cover the
  // evidence it certifies. facts.mjs had already moved to canonical-JSON over fact CORES, so the two
  // roots disagreed on every non-trivial run and the mismatch was downgraded to "advisory" rather
  // than treated as the contradiction it was. Now delegates to the single SSOT implementation.
  return ssotEvidenceRoot(facts)
}

/**
 * ADVISORY tamper check: does a receipt's declared `evidence_sha256` match its own ledger?
 *
 * A mismatch means the receipt and the `facts.jsonl` beside it disagree about what evidence the run
 * saw. Reported, never enforced — see `evidenceLedgerHash` for why enforcement here would be unsafe.
 *
 * @param {object} receipt - a parsed receipt.
 * @param {object[]} facts - the ledger read from the same run directory.
 * @returns {{ok: boolean, declared: string|null, computed: string, reason: string}}
 */
export function verifyEvidenceLedger(receipt, facts) {
  const computed = evidenceLedgerHash(facts)
  const d = receiptField(receipt, 'evidence_sha256')
  const declared = isStr(d) ? d : null
  if (declared === null) {
    return { ok: false, declared: null, computed, reason: 'receipt declares no evidence_sha256 (advisory)' }
  }
  return declared === computed
    ? { ok: true, declared, computed, reason: 'declared evidence_sha256 matches the ledger' }
    : {
        ok: false,
        declared,
        computed,
        reason: 'declared evidence_sha256 does not match the ledger — receipt and facts.jsonl disagree (advisory)',
      }
}

/**
 * The front door for `--from-run <dir>`: read, admit, inherit, and cite in one fail-closed call.
 *
 * Routing every consumer through here is what makes the gate unskippable. A caller that assembled
 * the four primitives by hand could read the facts and forget `canStack` — and that omission is
 * precisely the laundering path, since inherited facts carry no outcome of their own to object with.
 * On refusal NO `facts` key is returned at all: a refused upstream leaks no evidence downstream.
 *
 * @param {string} dir - path to the upstream run directory.
 * @param {{verifyAddress?: boolean, now?: () => string}} [opts] - forwarded to `inheritFacts`.
 * @returns {{ok: true, dir: string, cap: string, upstream_outcome: string,
 *   provenance: {run_id: string, evidence_sha256: string}, facts: object[], voided: object[],
 *   notes: string[], ledger_check: object, reason: string}
 *   | {ok: false, error: string, reason: string, upstream_outcome?: string, cap?: string}}
 */
export function openUpstream(dir, opts = {}) {
  const run = readRunDir(dir)
  if (run.error) return { ok: false, error: run.error, reason: run.reason }

  const gate = canStack(run.receipt)
  if (!gate.ok) {
    const out = { ok: false, error: 'E_NOT_STACKABLE', reason: gate.reason }
    if (gate.outcome) out.upstream_outcome = gate.outcome
    if (gate.cap) out.cap = gate.cap
    return out
  }

  const provenance = stackProvenance(run.receipt)
  if (provenance.error) return { ok: false, error: provenance.error, reason: provenance.reason }

  const inherited = inheritFacts(run, opts)
  if (inherited.error) return { ok: false, error: inherited.error, reason: inherited.reason }

  // CRIT-3 WIRING (Zen upstream-void-propagated). `ingestUpstreamVoids` existed but NOTHING CALLED
  // IT, so the upstream's adverse-evidence channel was still discarded at composition — the very
  // hole the function was written to close. Building a mechanism and not wiring it is
  // indistinguishable, from the outside, from not having built it.
  // ROOT-MISMATCH-REFUSES-OPEN (Zen R17). This was computed but only REPORTED: openUpstream returned
  // ok:true while ledger_check.ok was false, so a receipt whose declared evidence_sha256 disagreed
  // with its own facts.jsonl still opened for stacking. A declared root that does not match the
  // evidence means the receipt and the ledger describe different runs — there is no basis for
  // inheriting anything from it. Now fail-closed.
  // STACK-VERIFIES-RECEIPT-CORE-HASH (Zen R19). The upstream receipt's own core_sha256 was NEVER
  // recomputed, so a receipt tampered AFTER sealing (mission rewritten, hash left stale) opened
  // cleanly and every downstream decision rested on fields nothing had vouched for. The receipt
  // carries a self-check; not running it means inheriting on trust.
  const declaredHash = run.receipt?.core_sha256
  // A MISSING core_sha256 is now a REFUSAL (Zen b081432). This verified the hash "only when it
  // exists", so DELETING the field admitted the receipt and released its facts as `ok` — the absence
  // of a self-check read as permission to skip checking, the same shape as the AC-4 verifier gap.
  // A receipt that makes no hash claim cannot be vouched for by one.
  if (run.receipt?.core !== undefined && typeof declaredHash !== 'string') {
    return {
      ok: false,
      error: 'E_NO_RECEIPT_HASH',
      reason: 'upstream receipt has a core but no core_sha256 — it makes no verifiable hash claim, so nothing can be inherited from it',
    }
  }
  if (typeof declaredHash === 'string' && run.receipt?.core !== undefined) {
    const recomputed = receiptCoreHash(run.receipt)
    if (recomputed !== declaredHash) {
      return {
        ok: false,
        error: 'E_RECEIPT_HASH_MISMATCH',
        reason: `upstream receipt core_sha256 does not match its own core (declared ${declaredHash}, recomputed ${recomputed}) — tampered after sealing`,
      }
    }
  }

  const ledger_check = verifyEvidenceLedger(run.receipt, run.facts)
  if (!ledger_check.ok) {
    return {
      ok: false,
      error: 'E_LEDGER_MISMATCH',
      reason: `upstream receipt and facts.jsonl disagree: ${ledger_check.reason}`,
      ledger_check,
    }
  }

  const upstreamVoids = ingestUpstreamVoids(run.dir, { run_id: provenance.run_id })
  const ingestionViolations = auditVoidIngestion(upstreamVoids, run.receipt)

  // Upstream voids and stacker-created voids are merged into ONE register so a downstream receipt
  // carries the full adverse record, but each is tagged with its origin — an auditor must be able to
  // tell "the upstream already rejected this" from "I rejected this while inheriting".
  // STACK-PROPAGATED-VOID-REMAINS-SCHEMA-VALID (Zen R19). I stamped `void_source` and
  // `inherited_from` ONTO the entry — which breaks VOID_ENTRY_SCHEMA's additionalProperties:false, so
  // a propagated void could no longer validate at a stage boundary. Recording provenance by making
  // the record unverifiable is the same mistake I avoided in ingestUpstreamVoids by using a wrapper,
  // and then made here anyway. Provenance rides ALONGSIDE the entry, never inside it.
  const voided = [
    ...upstreamVoids.ingested.map((v) => ({ ...v.entry })),
    ...inherited.voided.map((v) => ({ ...v })),
  ]
  const voided_provenance = [
    ...upstreamVoids.ingested.map((v) => ({ fact_id: v.entry.fact_id, void_source: 'upstream', inherited_from: v.inherited_from, at: v.at })),
    ...inherited.voided.map((v) => ({ fact_id: v.fact_id, void_source: 'stacker' })),
  ]

  // A QUARANTINED upstream void is unresolved adverse evidence, so it caps the downstream below `ok`
  // — the same rule as R16's empty-or-absent gates: something adverse that cannot be interpreted is
  // not something that passed.
  // STACK-VOID-{ABSENT,COUNT}-CONTRADICTION-REFUSES (Zen R19). C1-1 wired these violations into the
  // outcome CAP, which was the right instinct applied to the wrong class. "The receipt claims 1 void
  // and void.jsonl is ABSENT", or "the receipt says 2 and the register holds 1", is not reduced
  // fidelity — it means the two artifacts describe DIFFERENT RUNS, exactly like the ledger mismatch
  // above, and there is no basis for inheriting from either. Capping let an untrustworthy artifact
  // through with a label on it. A QUARANTINED entry is degraded evidence (cap); a CONTRADICTED
  // register is an untrustworthy artifact (refuse).
  if (ingestionViolations.some((v) => /ABSENT|registers disagree/.test(v))) {
    return {
      ok: false,
      error: 'E_VOID_REGISTER_CONTRADICTION',
      reason: ingestionViolations.join(' | '),
      upstream_voids: {
        present: upstreamVoids.present,
        ingested: upstreamVoids.ingested.length,
        quarantined: upstreamVoids.quarantined.length,
        quarantined_records: upstreamVoids.quarantined.map((q) => ({ ...q })),
        violations: ingestionViolations,
      },
    }
  }

  let cap = gate.cap
  if (cap === 'ok' && upstreamVoids.quarantined.length > 0) cap = 'partial'

  return {
    ok: true,
    dir: run.dir,
    cap,
    upstream_outcome: gate.outcome,
    provenance,
    facts: inherited.facts,
    voided,
    voided_provenance,
    notes: [
      ...inherited.notes,
      ...upstreamVoids.quarantined.map((q) => `upstream void ${q.at} QUARANTINED: ${q.reason}`),
      ...ingestionViolations,
    ],
    upstream_voids: {
      present: upstreamVoids.present,
      ingested: upstreamVoids.ingested.length,
      quarantined: upstreamVoids.quarantined.length,
      // VOID-QUARANTINE-PROPAGATES-MACHINE-RECORD (Zen R19). Only COUNTS and prose `notes` crossed
      // the seam, so a downstream had a number it could not act on and a sentence it could not parse.
      // A machine-readable record is what makes quarantined adverse evidence auditable downstream
      // rather than merely acknowledged.
      quarantined_records: upstreamVoids.quarantined.map((q) => ({ ...q })),
      violations: ingestionViolations,
    },
    ledger_check,
    reason: gate.reason,
  }
}

/**
 * The fact keys `FACT_SCHEMA` permits, re-exported so a caller (or a test) can assert that an
 * inherited fact introduced no field that `additionalProperties: false` would reject (invariant 3).
 * Derived from the schema rather than hand-listed, so it cannot drift from it.
 */
export const FACT_KEYS = Object.freeze(Object.keys(FACT_SCHEMA.properties))

/**
 * The void reasons this module may stamp, intersected with the schema enum so it cannot drift from
 * `VOID_REASONS` — an entry this module emitted that the schema rejects would fail the run closed at
 * receipt-write time, far from the cause.
 */
export const STACK_VOID_REASONS = Object.freeze(
  VOID_REASONS.filter((r) => ['low_trust', 'contradicted', 'fabricated'].includes(r)),
)

// ---------------------------------------------------------------------------
// CRIT-3 · UPSTREAM VOID INGESTION (R9 step 3 / R15 build order step 1)
// ---------------------------------------------------------------------------

/**
 * Ingest an upstream run's void register.
 *
 * WHY THIS EXISTS: before this function, NOTHING in the tree read `void.jsonl` — it appeared only in
 * comments. So composing two looms discarded the upstream's entire adverse-evidence channel. The
 * downstream receipt inherited the facts that SURVIVED and silently lost the record of what had been
 * rejected, which is the CRIT-3 shape at the composition seam: not a corrupted void record, an
 * ABSENT one.
 *
 * THE LOAD-BEARING DECISION — a malformed upstream void entry is QUARANTINED, never dropped.
 * Dropping an unparseable void entry is precisely losing adverse evidence, so the failure mode of
 * the evidence-preserving mechanism must not itself lose evidence. Every rejected line is returned
 * with its raw text and the reason it failed, so an auditor can always see that something adverse
 * existed even when it cannot be interpreted.
 *
 * ABSENT IS NOT THE SAME AS NONE. A missing `void.jsonl` is reported as `present: false`, distinct
 * from an empty one. If the upstream receipt claims voids while the file is absent, that is a
 * CONTRADICTION and callers must fail closed — {@link auditVoidIngestion} enforces it.
 *
 * Provenance is carried in a WRAPPER rather than by mutating the entry: adding fields to the entry
 * would break `VOID_ENTRY_SCHEMA`'s `additionalProperties:false`, so an ingested entry would no
 * longer validate — the record would become unverifiable by the act of recording it.
 *
 * @param {string} dir upstream run directory
 * @param {{run_id?: string}} [provenance]
 * @returns {{present: boolean, ingested: object[], quarantined: object[], lines: number}}
 */
/**
 * Build a quarantine record for an uninterpretable upstream void line.
 *
 * VOID-QUARANTINE-FULL-IDENTITY / -DISTINGUISHES-DISTINCT-LINES (Zen R19). The record was
 * `{at, raw: line.slice(0, 2000), reason}` — so TWO DIFFERENT lines longer than 2000 bytes produced
 * BYTE-IDENTICAL records. Adverse evidence that cannot be told apart from other adverse evidence is
 * most of the way back to adverse evidence being lost: an auditor sees one quarantine entry where
 * there were two distinct problems. The truncation was there to bound the record, which is right —
 * so the identity has to come from a hash of the FULL line plus its true byte length, neither of
 * which truncation can erase.
 *
 * @param {string} at `void.jsonl:<line>`
 * @param {string} line the full raw line
 * @param {string} reason why it could not be interpreted
 * @returns {{at: string, raw: string, raw_sha256: string, raw_bytes: number, reason: string}}
 */
function quarantineRecord(at, line, reason) {
  const bytes = Buffer.byteLength(line, 'utf8')
  return {
    at,
    raw: line.slice(0, 2000),
    raw_sha256: createHash('sha256').update(line, 'utf8').digest('hex'),
    raw_bytes: bytes,
    reason,
  }
}

export function ingestUpstreamVoids(dir, provenance = {}) {
  const out = { present: false, ingested: [], quarantined: [], lines: 0 }
  if (typeof dir !== 'string' || dir === '') return out
  const path = join(dir, VOID_FILE)
  let raw
  const vd = readWithinBudget(path, PARSE_BUDGETS.VOID_BYTES, VOID_FILE)
  if (!vd.ok) {
    if (vd.error === 'E_BUDGET_EXCEEDED') {
      // An over-budget register is PRESENT but uninterpretable — quarantined as a whole rather than
      // read, so the run is capped and the refusal is auditable instead of the process dying.
      out.present = true
      out.quarantined.push(quarantineFileRecord(`${VOID_FILE}:*`, path, vd.reason))
      return out
    }
    return out // ABSENT — auditVoidIngestion may treat this as a contradiction
  }
  raw = vd.text
  out.present = true
  const lines = raw.split('\n').filter((l) => l.trim() !== '')
  if (lines.length > PARSE_BUDGETS.MAX_VOIDS) {
    out.present = true
    out.quarantined.push(quarantineFileRecord(`${VOID_FILE}:*`, path,
      `${lines.length} void entries exceeds the ${PARSE_BUDGETS.MAX_VOIDS} budget`))
    return out
  }
  out.lines = lines.length
  for (const [i, line] of lines.entries()) {
    const at = `${VOID_FILE}:${i + 1}`
    if (Buffer.byteLength(line, 'utf8') > PARSE_BUDGETS.LINE_BYTES) {
      // zen.27(c): this used to pass `line.slice(0, 2000)`. `quarantineRecord` truncates for DISPLAY but
      // hashes what it is GIVEN, so pre-truncating made `raw_sha256` a digest of the 2000-byte prefix
      // and `raw_bytes` report 2000 for an 80 KiB line. Two different hostile lines sharing a prefix
      // then produced the SAME quarantine hash — the record bound bytes it never saw and understated the
      // size by 40×. Pass the FULL line; the truncation belongs to the display field alone.
      out.quarantined.push(quarantineRecord(at, line,
        `line is over the ${PARSE_BUDGETS.LINE_BYTES}-byte budget — refused before parse`))
      continue
    }
    let parsed
    try {
      parsed = JSON.parse(line)
    } catch (e) {
      out.quarantined.push(quarantineRecord(at, line, `unparseable JSON: ${e.message}`))
      continue
    }
    const errs = validate(VOID_ENTRY_SCHEMA, parsed).errors
    const ruleErrs = errs.length === 0 ? auditVoidEntryRules(parsed) : []
    if (errs.length || ruleErrs.length) {
      out.quarantined.push(quarantineRecord(at, line, [...errs, ...ruleErrs].join('; ')))
      continue
    }
    out.ingested.push({
      entry: parsed,
      inherited_from: provenance.run_id ?? null,
      at,
    })
  }
  return out
}

/**
 * Audit an ingestion result against what the upstream receipt claimed.
 *
 * @param {{present: boolean, ingested: object[], quarantined: object[]}} ing result of {@link ingestUpstreamVoids}
 * @param {object} [upstreamReceipt] the upstream receipt, if available
 * @returns {string[]} violations; empty means the ingestion is trustworthy
 */
export function auditVoidIngestion(ing, upstreamReceipt) {
  const v = []
  if (!ing || typeof ing !== 'object') return ['void ingestion: result is missing']
  const core = upstreamReceipt && typeof upstreamReceipt === 'object'
    ? (upstreamReceipt.core ?? upstreamReceipt)
    : null
  const claimed = core && typeof core.void_count === 'number' ? core.void_count : null

  // A receipt claiming voids with no void file is the ABSENT-not-none case: adverse evidence the
  // upstream said it had, and cannot now produce.
  if (claimed !== null && claimed > 0 && !ing.present) {
    v.push(
      `void ingestion FAIL: upstream receipt claims ${claimed} void(s) but ${VOID_FILE} is ABSENT — `
      + 'adverse evidence the upstream recorded cannot be produced. Absent is not the same as none.',
    )
  }
  if (claimed !== null && ing.present) {
    const seen = ing.ingested.length + ing.quarantined.length
    if (seen !== claimed) {
      v.push(
        `void ingestion FAIL: upstream receipt claims ${claimed} void(s) but ${VOID_FILE} yields ${seen} `
        + '— the registers disagree, so some adverse evidence is unaccounted for.',
      )
    }
  }
  if (ing.quarantined && ing.quarantined.length > 0) {
    v.push(
      `void ingestion PARTIAL: ${ing.quarantined.length} upstream void entr(ies) could not be `
      + 'interpreted and are QUARANTINED, not dropped. A downstream run inheriting these must not '
      + 'emit `ok` — an uninterpretable void is unresolved adverse evidence.',
    )
  }
  return v
}
