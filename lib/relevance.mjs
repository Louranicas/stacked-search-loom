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
