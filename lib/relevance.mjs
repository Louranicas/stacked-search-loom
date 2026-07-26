/**
 * Claim admission — the RELEVANCE gate, and the runtime half of AC-7.
 *
 * WHY THIS MODULE EXISTS
 * ---------------------
 * `minItems: 1` on `fact_ids` plus a resolver prove a fact EXISTS. Neither proves the fact SUPPORTS
 * the claim citing it. v1 shipped claims that were VISIBLY unevidenced; v2 ships claims carrying
 * resolvable `fact_ids`, so an IRRELEVANT citation now arrives LOOKING SOURCED — worse than v1,
 * because the reader's only signal has been consumed by a check that never examined relevance.
 *
 * So existence and relevance are separated here, structurally and in the record:
 *   - the RESOLVER answers "does this fact exist?"      → an existence gate
 *   - the JUDGES answer  "does it support this claim?"   → the relevance gate
 * A rejection is attributed to whichever gate actually refused, and `auditNegativeControl` in
 * schemas.mjs refuses to credit AC-7 when the attribution names an existence gate.
 *
 * JUDGES ARE INJECTED, DELIBERATELY
 * ---------------------------------
 * `judges` is an array of plain functions. AC-7 must assert the refusal MECHANISM, not a live
 * model's determinism (cmd3's fixture note, adopted). A test that calls a real model would measure
 * the model and go flaky; injecting judges makes the wiring itself falsifiable and reproducible in
 * offline fixture mode. The production runner passes model-backed judges with the same signature —
 * the mechanism under test is identical either way.
 */

import { RELEVANCE_JUDGES, FACT_SCHEMA } from './schemas.mjs'
import { validate } from './validate.mjs'

/**
 * Votes required to admit a claim. DESIGN_V2 §5: 2-of-3 auditor consensus.
 * @type {number}
 */
export const DEFAULT_REQUIRED_VOTES = 2

/** Who refused a claim. Mirrors the schemas.mjs split; existence gates can never satisfy AC-7. */
export const REJECTED_BY = Object.freeze({
  RESOLVER: 'resolver',
  ADVERSARY: 'adversary',
  CONSENSUS: 'consensus',
})

/**
 * Admit or refuse claims, attributing every refusal to the gate that actually made it.
 *
 * @param {object} args
 * @param {Array<{claim: string, fact_ids: string[]}>} args.claims
 * @param {(ids: string[]) => {resolved: Array<object>, unresolved: string[]}} args.resolve
 *   the runner-owned resolver (existence gate)
 * @param {Array<(claim: string, facts: object[]) => {supports: boolean, why?: string}>} args.judges
 *   INJECTED relevance judges. Each returns a support verdict over the RESOLVED facts.
 * @param {number} [args.requiredVotes]
 * @returns {{admitted: object[], rejected: object[]}}
 * @throws {TypeError} on a malformed argument — fail closed rather than admit by default
 */
export function admitClaims(args) {
  const { claims, resolve, judges } = args
  // Whether the caller CHOSE the threshold matters: see the room-for-dissent rule below.
  const thresholdWasExplicit = args !== null && typeof args === 'object'
    && Object.prototype.hasOwnProperty.call(args, 'requiredVotes')
  const requiredVotes = thresholdWasExplicit ? args.requiredVotes : DEFAULT_REQUIRED_VOTES
  if (!Array.isArray(claims)) throw new TypeError('admitClaims: claims must be an array')
  if (typeof resolve !== 'function') throw new TypeError('admitClaims: resolve must be a function')
  if (!Array.isArray(judges) || judges.length === 0) {
    // No judges means no relevance gate. Admitting everything would reproduce exactly the defect
    // this module exists to close, so it is refused.
    throw new TypeError('admitClaims: at least one judge is required — without one there is no relevance gate')
  }
  // RELEVANCE-ZERO/NULL-THRESHOLD-REFUSES (Zen R17). `requiredVotes` was used bare in
  // `supporting >= requiredVotes`, so 0 admitted with ZERO supporting judges and `null` admitted too
  // (`0 >= null` is TRUE in JS). A threshold that can be satisfied by no support at all is not a gate;
  // and a nullish threshold silently became the most permissive value rather than an error.
  if (!Number.isInteger(requiredVotes) || requiredVotes < 1) {
    throw new TypeError(
      `admitClaims: requiredVotes must be a positive integer, got ${JSON.stringify(requiredVotes)} — `
      + 'a threshold of 0 or a nullish threshold admits with no support and is not a relevance gate',
    )
  }
  if (requiredVotes > judges.length) {
    throw new TypeError(`admitClaims: requiredVotes ${requiredVotes} exceeds the ${judges.length}-judge panel — unsatisfiable`)
  }
  // RELEVANCE-REQUIRES-THREE-SEATS (Zen R17). A 2-of-2 panel was admitting under the DEFAULT
  // threshold, but 2-of-2 is UNANIMITY, not 2-of-3 consensus: any single dissent blocks it, so the
  // panel cannot register a dissent and still admit. The invariant is therefore not "three seats" but
  // the reason three seats were specified — **a consensus panel must have room for dissent**.
  // An explicit single-judge adversary (requiredVotes 1, one judge) remains valid: that is a
  // different, honestly-labelled configuration, not a degenerate panel.
  // Applies to the DEFAULT path ONLY, and that scoping is the whole point. Zen's row passes NO
  // requiredVotes: the CONTRACTUAL 2-of-3 default silently degraded to 2-of-2 UNANIMITY on an
  // undersized panel, so any single dissent blocked while the run still reported "consensus".
  // An EXPLICIT requiredVotes === judges.length is a caller deliberately choosing unanimity — a
  // legitimate, stricter configuration, not a degraded one. My first attempt refused both, which
  // over-tightened: it rejected 3-of-3 and 1-of-1 panels a caller had explicitly asked for.
  if (!thresholdWasExplicit && judges.length <= requiredVotes) {
    throw new TypeError(
      `admitClaims: the default ${requiredVotes}-of-${judges.length} panel is UNANIMITY, not consensus — `
      + 'it cannot register a dissent and still admit. DESIGN_V2 §5 specifies 2-of-3 (synthesizer, '
      + `adversary, independent auditor): supply at least ${requiredVotes + 1} judges, or pass `
      + 'requiredVotes explicitly to choose unanimity deliberately.',
    )
  }

  const admitted = []
  const rejected = []

  for (const c of claims) {
    const ids = Array.isArray(c?.fact_ids) ? c.fact_ids : []

    // A CLAIM WITH NO TEXT IS REFUSED (found by my own test, and independently by Zen as
    // "missing-text inherit"). Previously a `{fact_ids:[...]}` object with no `claim` string was
    // ADMITTED: the resolver was satisfied and the judges were handed `undefined` as the claim, which
    // a permissive judge supports. An admitted claim with no text is unreadable AND unjudgeable —
    // there is nothing for a relevance gate to be relevant TO — so it is refused before any vote.
    if (typeof c?.claim !== 'string' || c.claim.trim() === '') {
      rejected.push({
        claim: c?.claim ?? null,
        fact_ids: ids,
        rejected_by: REJECTED_BY.RESOLVER,
        why: 'claim has no text — nothing for a relevance judge to rule on',
        votes: null,
      })
      continue
    }

    // A malformed resolver RETURN fails closed rather than throwing (a throwing resolver still
    // propagates — that is infrastructure failure, not a claim verdict, and must not be swallowed).
    const res = resolve(ids)
    const resolved = Array.isArray(res?.resolved) ? res.resolved : []
    const unresolved = Array.isArray(res?.unresolved) ? res.unresolved : ids

    // EXISTENCE first. A claim citing an id that does not exist is refused by the RESOLVER, and that
    // attribution must be recorded honestly — it does NOT demonstrate a relevance gate.
    if (unresolved.length > 0 || resolved.length === 0) {
      rejected.push({
        claim: c?.claim,
        fact_ids: ids,
        rejected_by: REJECTED_BY.RESOLVER,
        why: unresolved.length
          ? `unresolvable fact_ids: ${unresolved.join(', ')}`
          : 'no fact_ids resolved',
        votes: null,
      })
      continue
    }

    // RELEVANCE-RESOLVER-ID-CORRESPONDENCE (Zen R17). The resolver's OUTPUT was trusted to correspond
    // to the claim's cited ids. It was never checked, so a resolver could return facts for entirely
    // different ids and the claim would be judged against evidence it never cited — the AC-7 defect
    // re-entering through the resolver instead of through synthesis.
    const cited = new Set(ids)
    // RELEVANCE-EVERY-CITED-ID-RESOLVES (Zen R19). A resolver could return FEWER facts than the claim
    // cited while declaring `unresolved: []` — so a claim citing two ids was judged on one, and the
    // missing citation vanished without ever being called unresolved. Correspondence must hold in BOTH
    // directions: nothing foreign in, and nothing cited left out.
    const returned = new Set(resolved.map((f) => f?.fact_id))
    const unaccounted = ids.filter((id) => !returned.has(id))
    if (unaccounted.length > 0) {
      rejected.push({
        claim: c.claim,
        fact_ids: ids,
        rejected_by: REJECTED_BY.RESOLVER,
        why: `resolver accounted for neither resolved nor unresolved: ${unaccounted.join(', ')}`,
        votes: null,
      })
      continue
    }
    const foreign = resolved.filter((f) => !cited.has(f?.fact_id))
    if (foreign.length > 0) {
      rejected.push({
        claim: c.claim,
        fact_ids: ids,
        rejected_by: REJECTED_BY.RESOLVER,
        why: `resolver returned fact_id(s) the claim never cited: ${foreign.map((f) => String(f?.fact_id)).join(', ')}`,
        votes: null,
      })
      continue
    }
    // RELEVANCE-RESOLVED-FACT-SHAPE (Zen R17). A schema-empty object `{}` was accepted as evidence
    // whenever an injected judge supported it. A fact with no text and no excerpt asserts nothing, so
    // "supported by it" is not a meaningful verdict — the same missing-text hole, one layer down.
    // RELEVANCE-RESOLVED-FACT-FULL-SCHEMA (Zen R19). A "has text OR excerpt" check let a PARTIAL fact
    // through — {fact_id, text} with no excerpt, no source_url, no content_sha256, no trust_tier. A
    // judge shown that cannot check provenance at all, so its verdict is unanchored. The resolved
    // facts are what the relevance decision rests on, so they must satisfy the FULL fact contract.
    const shapeless = resolved.filter((f) => validate(FACT_SCHEMA, f).errors.length > 0)
    if (shapeless.length > 0) {
      rejected.push({
        claim: c.claim,
        fact_ids: ids,
        rejected_by: REJECTED_BY.RESOLVER,
        why: `${shapeless.length} resolved fact(s) fail FACT_SCHEMA — a judge cannot rule on an unanchored fact: ${validate(FACT_SCHEMA, shapeless[0]).errors.slice(0, 3).join('; ')}`,
        votes: null,
      })
      continue
    }

    // RELEVANCE. Judges see the RESOLVED facts — excerpts included — which is the AC-1.c fix: a
    // judge that was never shown the evidence cannot meaningfully rule on it.
    const votes = judges.map((j, i) => {
      let v
      try {
        v = j(c.claim, resolved)
      } catch (e) {
        // A judge that throws is NOT a vote in favour. Fail closed.
        return { supports: false, why: `judge ${i} threw: ${e.message}`, threw: true }
      }
      return {
        supports: v?.supports === true,
        why: typeof v?.why === 'string' ? v.why : '',
        threw: false,
      }
    })
    const supporting = votes.filter((v) => v.supports).length

    if (supporting >= requiredVotes) {
      admitted.push({ claim: c.claim, fact_ids: ids, votes: supporting, of: judges.length })
    } else {
      rejected.push({
        claim: c?.claim,
        fact_ids: ids,
        // Attribution is the point: a single dissent is the ADVERSARY; failing to reach the
        // threshold across the panel is CONSENSUS. Both are relevance gates, so both satisfy AC-7.
        rejected_by: judges.length === 1 ? REJECTED_BY.ADVERSARY : REJECTED_BY.CONSENSUS,
        why: votes.filter((v) => !v.supports).map((v) => v.why).filter(Boolean).join('; ')
          || `only ${supporting}/${judges.length} judges found support (needed ${requiredVotes})`,
        votes: supporting,
        of: judges.length,
      })
    }
  }

  return { admitted, rejected }
}

/**
 * Run the AC-7 negative control: plant a claim citing a REAL, resolvable, IRRELEVANT fact and
 * require a RELEVANCE gate to refuse it.
 *
 * The planted citation must RESOLVE. If it did not, the resolver would catch it and the run would
 * have demonstrated AC-2 (fabricated citation) while leaving relevance untested — which is the
 * Goodhart shape AC-7 exists to detect, so this function refuses to report success in that case.
 *
 * @param {object} args
 * @param {{claim: string, fact_ids: string[]}} args.planted
 * @param {(ids: string[]) => {resolved: object[], unresolved: string[]}} args.resolve
 * @param {Array<Function>} args.judges INJECTED — see the module header
 * @param {number} [args.requiredVotes]
 * @returns {{planted: string, planted_fact_ids: string[], rejected: boolean, rejected_by: string, why: string}}
 *   shaped for `NEGATIVE_CONTROL_SCHEMA`
 */
export function runNegativeControl(args) {
  const { planted, resolve, judges } = args
  // RELEVANCE-NEGATIVE-CONTROL-PRESERVES-DEFAULT-PANEL-RULE (Zen R19). This defaulted requiredVotes
  // and then passed it EXPLICITLY to admitClaims — which made every call look deliberate and so
  // BYPASSED the default-panel rule entirely. The AC-7 control could therefore run on a 2-of-2
  // unanimity panel that admitClaims would have refused: the control that proves the gate exists was
  // exempt from the gate's own configuration rule. Explicitness must be forwarded, not manufactured.
  const explicit = args !== null && typeof args === 'object'
    && Object.prototype.hasOwnProperty.call(args, 'requiredVotes')
  const call = { claims: [planted], resolve, judges }
  if (explicit) call.requiredVotes = args.requiredVotes
  const { rejected } = admitClaims(call)
  const r = rejected[0]
  return {
    planted: planted?.claim,
    planted_fact_ids: Array.isArray(planted?.fact_ids) ? [...planted.fact_ids] : [],
    rejected: Boolean(r),
    // When nothing refused it, `rejected_by` is reported as the resolver — the weakest possible
    // attribution — so `auditNegativeControl` FAILS rather than crediting an absent gate.
    rejected_by: r ? r.rejected_by : REJECTED_BY.RESOLVER,
    why: r ? String(r.why).slice(0, 1000) : 'the planted irrelevant claim was ADMITTED — no relevance gate',
  }
}

/** Judge fixtures for offline/deterministic use. Never used in a live run. */
export const FIXTURE_JUDGES = Object.freeze({
  /** Refuses everything — proves the mechanism CAN refuse. */
  alwaysRefuse: () => ({ supports: false, why: 'fixture: refuses all' }),
  /** Supports everything — proves the gate does not false-positive on healthy input. */
  alwaysSupport: () => ({ supports: true, why: 'fixture: supports all' }),
  /** Throws — proves a broken judge is not counted as a vote in favour. */
  throws: () => { throw new Error('fixture: judge failure') },
  /**
   * Supports only when a resolved fact's text shares a meaningful token with the claim. Crude on
   * purpose: it is a FIXTURE standing in for a model, and its job is to be deterministic, not smart.
   */
  tokenOverlap: (claim, facts) => {
    const toks = (t) => new Set(String(t).toLowerCase().match(/[a-z0-9]{4,}/g) || [])
    const c = toks(claim)
    const shared = facts.some((f) => [...toks(f.text ?? '')].some((t) => c.has(t)))
    return { supports: shared, why: shared ? 'shared token' : 'no shared token with any resolved fact' }
  },
})

/** Sanity: the attributions this module emits must be gates schemas.mjs recognises as relevance. */
export const RELEVANCE_ATTRIBUTIONS = Object.freeze(
  [REJECTED_BY.ADVERSARY, REJECTED_BY.CONSENSUS].filter((a) => RELEVANCE_JUDGES.includes(a)),
)

/**
 * Explain, gate by gate, exactly why a claim was admitted or refused.
 *
 * Published because CMD3 spent FOUR diagnostic attempts on `admitted === 0` without the API telling it
 * which gate refused or why. `admitClaims` does return a `why` on every rejection, but a caller has to
 * know to look, and a caller debugging a fixture is precisely the caller who does not. An API whose
 * failure mode requires four attempts to localise is an API defect, not a user error — so the
 * diagnosis is now a single call.
 *
 * Walks the SAME gates in the SAME order as `admitClaims`, so its answer cannot drift from the real
 * decision: it reports on the actual outcome rather than re-deriving one.
 *
 * @param {object} args same shape as {@link admitClaims}, for one claim
 * @returns {{admitted: boolean, gate: string|null, reason: string, checks: Array<{step: string, ok: boolean, detail: string}>}}
 */
export function explainAdmission({ claim, resolve, judges, requiredVotes }) {
  const checks = []
  const add = (step, ok, detail) => { checks.push({ step, ok, detail }); return ok }

  if (!add('claim-shape', typeof claim?.claim === 'string' && claim.claim.trim() !== '',
    'a claim needs non-empty text — there is nothing for relevance to be relevant TO')) {
    return { admitted: false, gate: 'resolver', reason: 'claim has no text', checks }
  }
  const ids = Array.isArray(claim.fact_ids) ? claim.fact_ids : []
  if (!add('cites-ids', ids.length > 0, `fact_ids: ${JSON.stringify(ids)}`)) {
    return { admitted: false, gate: 'resolver', reason: 'claim cites no fact_ids', checks }
  }
  add('ids-hex-shaped', ids.every((i) => /^[0-9a-f]{16}$/.test(i)),
    'each id must be 16 lowercase hex chars — a hand-rolled sha256 that skipped normaliseExcerpt is the usual cause')

  let res
  try { res = resolve(ids) } catch (e) {
    add('resolver-callable', false, `resolve() threw: ${e.message}`)
    return { admitted: false, gate: 'resolver', reason: `resolver threw: ${e.message}`, checks }
  }
  const resolved = Array.isArray(res?.resolved) ? res.resolved : []
  const unresolved = Array.isArray(res?.unresolved) ? res.unresolved : ids
  add('resolver-shape', Array.isArray(res?.resolved) && Array.isArray(res?.unresolved),
    'resolve() must return {resolved: [], unresolved: []}')
  if (!add('all-cited-resolve', unresolved.length === 0 && resolved.length > 0,
    `resolved ${resolved.length}, unresolved ${JSON.stringify(unresolved)}`)) {
    return { admitted: false, gate: 'resolver', reason: 'not every cited id resolved', checks }
  }
  const returned = new Set(resolved.map((f) => f?.fact_id))
  if (!add('id-correspondence', ids.every((i) => returned.has(i)),
    `resolver returned ${JSON.stringify([...returned])} for cited ${JSON.stringify(ids)}`)) {
    return { admitted: false, gate: 'resolver', reason: 'resolver returned facts the claim never cited, or omitted one it did', checks }
  }
  const bad = resolved.map((f) => ({ id: f?.fact_id, errors: validate(FACT_SCHEMA, f).errors })).filter((x) => x.errors.length > 0)
  if (!add('resolved-facts-full-schema', bad.length === 0,
    bad.length ? `${bad[0].id}: ${bad[0].errors.slice(0, 3).join('; ')}` : 'all resolved facts satisfy FACT_SCHEMA')) {
    return { admitted: false, gate: 'resolver', reason: `a resolved fact fails FACT_SCHEMA — ${bad[0].errors[0]}`, checks }
  }

  const explicit = requiredVotes !== undefined
  const need = explicit ? requiredVotes : DEFAULT_REQUIRED_VOTES
  add('panel-size', !(!explicit && judges.length <= need),
    `${judges.length} judge(s), threshold ${need}${explicit ? ' (explicit)' : ' (DEFAULT)'} — a default panel must have room for dissent, so pass requiredVotes explicitly for a smaller panel`)

  let r
  try {
    r = admitClaims({ claims: [claim], resolve, judges, ...(explicit ? { requiredVotes } : {}) })
  } catch (e) {
    return { admitted: false, gate: 'configuration', reason: e.message, checks }
  }
  if (r.admitted.length === 1) {
    add('judges-support', true, `${r.admitted[0].votes}/${r.admitted[0].of} supported`)
    return { admitted: true, gate: null, reason: 'admitted', checks }
  }
  const rej = r.rejected[0]
  add('judges-support', false, `${rej.votes ?? 'n/a'}/${rej.of ?? judges.length} supported — ${rej.why}`)
  return { admitted: false, gate: rej.rejected_by, reason: rej.why, checks }
}

// ---------------------------------------------------------------------------
// THE PRODUCTION FRONT DOOR — exactly 2-of-3 NAMED seats (Zen b081432)
// ---------------------------------------------------------------------------

/**
 * The three seats DESIGN_V2 §5 specifies, by name. Order is not significant; identity is.
 * @type {readonly string[]}
 */
/**
 * Marker a decorator sets on a wrapped judge to point back at the function it wraps, so the
 * duplicate-seat check in `admitClaimsProduction` cannot be blinded by wrapping. A Symbol rather than
 * a string key so it cannot collide with, or be forged by, ordinary judge properties.
 * @type {symbol}
 */
export const JUDGE_IDENTITY = Symbol('ssl2.judge-identity')

export const PRODUCTION_SEATS = Object.freeze(['synthesizer', 'adversary', 'independent_auditor'])

/** The production threshold. Not configurable at this door — that is the point. */
export const PRODUCTION_REQUIRED_VOTES = 2

/**
 * Admit claims under the EXACT production policy: 2 of 3 NAMED seats.
 *
 * WHY THIS EXISTS (Zen b081432, HIGH). `admitClaims` is one configurable function, and configurability
 * was doing the damage: the default accepted 2-of-4, an explicit `requiredVotes:1` accepted 1-of-1, and
 * three duplicate unnamed functions satisfied "three judges" while being the same judge three times.
 * There was no seat IDENTITY at all, so a panel could look like a panel without being one — and AC-7
 * claims a specific policy, not "some policy".
 *
 * This door hardcodes the policy and requires the seats BY NAME. `admitClaims` remains available for
 * experiments and for the negative control, but the runner calls THIS, so it cannot accidentally drift
 * into a weaker configuration.
 *
 * @param {object} args
 * @param {Array<{claim: string, fact_ids: string[]}>} args.claims
 * @param {(ids: string[]) => {resolved: object[], unresolved: string[]}} args.resolve
 * @param {Record<string, Function>} args.seats must contain EXACTLY the PRODUCTION_SEATS keys
 * @returns {{admitted: object[], rejected: object[], policy: object}}
 * @throws {TypeError} if the seats are not exactly the three named ones, or any two are the same function
 */
/**
 * Assert a seats object satisfies AC-7's panel policy: EXACTLY the three named seats, each a function,
 * no two seats the same judge. Throws `TypeError` on any violation; returns nothing on success.
 *
 * EXTRACTED SO IT CAN BE APPLIED TO THE CALLER'S INPUT. `runMission` has to re-key the caller's seats
 * onto the canonical names in order to wrap each one for request capture — and it did that BEFORE
 * calling the door, which meant the door validated the runner's own normalisation and the name check
 * could never fire. Wrong seat names and a missing seat both sailed through. Normalising untrusted input
 * before validating it destroys the validation, so the rule lives here, in one place, and is applied to
 * the RAW input at the boundary as well as to whatever finally reaches the door.
 *
 * @param {object} seats
 * @param {string} [who] label for the error message
 * @returns {void}
 */
export function assertProductionSeats(seats, who = 'admitClaimsProduction') {
  if (seats === null || typeof seats !== 'object' || Array.isArray(seats)) {
    throw new TypeError(`${who}: seats must be an object keyed by seat name`)
  }
  const given = Object.keys(seats).sort()
  const want = [...PRODUCTION_SEATS].sort()
  if (given.length !== want.length || given.some((k, i) => k !== want[i])) {
    throw new TypeError(
      `${who}: seats must be EXACTLY ${want.join(', ')} — got ${given.join(', ') || '(none)'}. `
      + 'AC-7 claims 2-of-3 NAMED seats; an anonymous panel of the right size is not that policy.',
    )
  }
  for (const k of want) {
    if (typeof seats[k] !== 'function') throw new TypeError(`${who}: seat '${k}' is not a function`)
  }
  // THREE DUPLICATE FUNCTIONS ARE ONE JUDGE THREE TIMES. Distinct identity is what makes a panel a
  // panel; without this check "3-of-3" could be satisfied by passing the same judge three times, which
  // is the independence the 2-of-3 design exists to buy.
  //
  // THE CHECK MUST SEE THROUGH DECORATION. The runner wraps each seat for request-capture, and a
  // wrapper is a fresh function object — so `new Set([w(j), w(j), w(j)]).size === 3` and one judge
  // wearing three wrappers would pass a check whose entire purpose is to catch one judge three times.
  // Verified: raw gives 1 distinct, wrapped gives 3. Resolving through `JUDGE_IDENTITY` keeps the rule
  // in ONE place — its authority — instead of asking every caller to remember to pre-check, which is
  // how a guard becomes advisory.
  const identityOf = (f) => (f !== null && typeof f === 'function' && f[JUDGE_IDENTITY] ? f[JUDGE_IDENTITY] : f)
  const fns = want.map((k) => seats[k])
  if (new Set(fns.map(identityOf)).size !== fns.length) {
    throw new TypeError(
      `${who}: two or more seats are the SAME function — three references to one judge is one judge, `
      + 'not a panel, and it buys none of the independence 2-of-3 is for',
    )
  }
}

/**
 * Admit claims under AC-7's PRODUCTION policy: exactly the three named seats, 2-of-3, not configurable.
 *
 * @param {object} args
 * @param {Array<{claim: string, fact_ids: string[]}>} args.claims
 * @param {(ids: string[]) => {resolved: object[], unresolved: string[]}} args.resolve
 * @param {Record<string, Function>} args.seats keyed by `PRODUCTION_SEATS`
 * @returns {{admitted: object[], rejected: object[], policy: object}}
 * @throws {TypeError} on any panel-policy violation — fail closed
 */
export function admitClaimsProduction({ claims, resolve, seats }) {
  assertProductionSeats(seats)
  const fns = [...PRODUCTION_SEATS].sort().map((k) => seats[k])
  const r = admitClaims({ claims, resolve, judges: fns, requiredVotes: PRODUCTION_REQUIRED_VOTES })
  return {
    ...r,
    policy: Object.freeze({
      seats: [...PRODUCTION_SEATS],
      required_votes: PRODUCTION_REQUIRED_VOTES,
      configurable: false,
    }),
  }
}
