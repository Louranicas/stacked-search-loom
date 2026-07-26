/**
 * SSL2 acceptance harness — implements CMD3's AC-0 meta-rule.
 *
 * AC-0: "A test that passes against v1 (md5 a64be123) is not testing the fix."
 *
 * So this harness does not assert on v2 alone. It runs every schema-level AC against BOTH
 * targets and requires DISCRIMINATION: RED on v1, GREEN on v2. An AC that is green on both is
 * reported as a HARNESS FAILURE, because it is measuring nothing.
 *
 * The v1 baseline is extracted from git at a PINNED commit and md5-verified, never hand-copied.
 * A hand-copied "v1 snapshot" is just another artifact that can drift from real v1 — and a
 * baseline that drifts toward the fix silently converts every AC into a green-on-both no-op.
 *
 * Run: node test/ac.mjs
 * Exit: 0 = all ACs discriminate correctly; 1 = any AC failed to discriminate.
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import * as v2 from '../lib/schemas.mjs'

const V1_COMMIT = '03370e7'
const V1_MD5 = 'a64be123d140fb5064168fb136d19133'

const md5 = (s) => createHash('md5').update(s).digest('hex')

/** Load real v1 source from git and prove it is the md5 the contract names. */
function loadV1Source() {
  // The v1 baseline lives in git history, so this harness needs a REPO as an input — it cannot run
  // from a bare `git archive` extraction (a temp dir with no .git).
  //
  // S1010921: test/gate-from-sha.sh exposed this. The harness previously assumed cwd was inside the
  // repo, so gating an EXTRACTION failed with an opaque git error. The repo is now an explicit
  // input (SSL2_REPO), and if the baseline cannot be obtained we FAIL LOUDLY rather than skipping —
  // a silently-skipped AC-0 proof is worse than no proof, because the run still reports green.
  // M3 (OBS-GATE): SSL2_REPO was a handle to the NON-HERMETIC WORKING TREE, so a suite reading it could
  // observe uncommitted state and the gate's verdict would depend on the tree it extracts a commit to
  // avoid. The v1 baseline is HISTORY, not worktree, so `--git-dir` is the right instrument: it reaches
  // the commit object without exposing anything uncommitted. SSL2_REPO is still honoured as a fallback
  // for a direct developer run outside the gate, where cwd IS the repo.
  const gitDir = process.env.SSL2_GIT_DIR || ''
  const repo = process.env.SSL2_REPO || process.cwd()
  const gitArgs = gitDir !== ''
    ? ['--git-dir', gitDir, 'show', `${V1_COMMIT}:stacked-search-loom.js`]
    : ['-C', repo, 'show', `${V1_COMMIT}:stacked-search-loom.js`]
  let src
  try {
    src = execFileSync('git', gitArgs, {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
  } catch (e) {
    throw new Error(
      `AC-0 baseline unobtainable (git-dir='${gitDir}', repo='${repo}'): ${e.message}\n` +
      'Set SSL2_GIT_DIR (preferred, history-only) or SSL2_REPO. This is a HARD FAIL: without the v1 ' +
      'baseline every AC ' +
      'would degrade to a green-on-v2-only assertion, which measures nothing (AC-0).',
    )
  }
  const got = md5(src)
  if (got !== V1_MD5) {
    throw new Error(`v1 baseline md5 mismatch: expected ${V1_MD5}, got ${got} — baseline drifted, ACs would be meaningless`)
  }
  return src
}

/**
 * Extract a top-level `const <name> = { ... }` object literal from source by brace matching,
 * then evaluate it in isolation. Used only on our own md5-pinned file.
 */
function extractSchema(src, name) {
  const start = src.indexOf(`const ${name} = {`)
  if (start === -1) return null
  const open = src.indexOf('{', start)
  let depth = 0
  let inStr = null
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    const prev = src[i - 1]
    if (inStr) {
      if (c === inStr && prev !== '\\') inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        const literal = src.slice(open, i + 1)
        // eslint-disable-next-line no-new-func
        return Function(`"use strict"; return (${literal});`)()
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// AC definitions. Each returns true when the SCHEMA SET SATISFIES the AC.
// v1 must return false (RED); v2 must return true (GREEN).
// ---------------------------------------------------------------------------

const props = (schema, path) => path.reduce((o, k) => (o ? o[k] : undefined), schema)

const ACS = [
  {
    id: 'AC-1.a',
    what: 'post-verify resource still carries fact_ids[] + content_sha256',
    check: (S) => {
      const item = props(S.verify, ['properties', 'verified', 'items'])
      if (!item) return false
      const req = item.required || []
      return req.includes('fact_ids') && req.includes('content_sha256')
        && !!item.properties?.fact_ids && !!item.properties?.content_sha256
    },
  },
  {
    id: 'AC-1.a-strict',
    what: 'verify stage preserves additionalProperties:false (fix widens contract, never relaxes strictness)',
    check: (S) => {
      const item = props(S.verify, ['properties', 'verified', 'items'])
      return item?.additionalProperties === false && S.verify?.additionalProperties === false
    },
    // NOTE: v1 also satisfies this. Declared expectGreenOnBoth so AC-0 does not flag it —
    // it is a REGRESSION guard, not a fix assertion. Stating that explicitly is the honest
    // move; silently letting it look like a passing fix-AC would inflate the green count.
    expectGreenOnBoth: true,
  },
  {
    id: 'AC-1.b',
    what: 'every spine_claim carries a non-empty fact_ids[]',
    check: (S) => {
      const item = props(S.synthesize, ['properties', 'spine_claims', 'items'])
      if (!item || item.type !== 'object') return false
      return (item.required || []).includes('fact_ids') && item.properties?.fact_ids?.minItems >= 1
    },
  },
  {
    id: 'AC-1.c',
    what: 'adversary verdicts cite facts_considered',
    check: (S) => {
      const item = props(S.adversary, ['properties', 'verdicts', 'items'])
      if (!item) return false
      return (item.required || []).includes('facts_considered')
        && item.properties?.facts_considered?.minItems >= 1
    },
    // GREEN-CLAIM PROTOCOL (SSL2-R4). Zen F1: the contract observable for AC-1.c is
    // "the adversary's INPUT CONTEXT contains the fact text". This assertion inspects the OUTPUT
    // schema instead — and an agent can echo ids it was never shown. Requiring facts_considered
    // raises the cost of faking, but it does not OBSERVE what was supplied.
    // Therefore this may never print GREEN AC-1.c. It stays PROXY until the runner captures the
    // adversary REQUEST payload and asserts the excerpts were actually in it (B2).
    proxyOnly: true,
    proxyReason: 'asserts the OUTPUT schema; AC-1.c requires observing the adversary INPUT payload'
      + ' — CLOSED BEHAVIOURALLY in test/run.test.mjs (D01-D07): the runner captures each judge REQUEST'
      + ' and asserts the excerpts were actually supplied. This row stays PROXY because THIS harness'
      + ' compares SCHEMAS across v1/v2 and structurally cannot observe a runtime payload; relabelling'
      + ' it GREEN here would claim a proof this file does not contain.',
  },
  {
    id: 'AC-3',
    what: 'void register is an array of STRUCTURED objects with an enum reason, not array-of-string',
    check: (S) => {
      const reg = props(S.verify, ['properties', 'void_register'])
        || props(S.verify, ['properties', 'dropped'])
      if (!reg) return false
      const it = reg.items
      if (!it || it.type !== 'object') return false
      return Array.isArray(it.properties?.reason?.enum) && it.properties.reason.enum.length > 0
    },
  },
  {
    id: 'AC-fetch',
    what: 'fetch stage emits structured facts (content_sha256 + verbatim excerpt), not bare key_facts strings',
    check: (S) => {
      const item = props(S.fetch, ['properties', 'resources', 'items'])
      if (!item) return false
      const facts = item.properties?.facts
      if (!facts || facts.items?.type !== 'object') return false
      const req = facts.items.required || []
      return req.includes('content_sha256') && req.includes('excerpt')
    },
  },
]

// ---------------------------------------------------------------------------
// Run both targets and require discrimination.
// ---------------------------------------------------------------------------

const v1src = loadV1Source()
const V1 = {
  fetch: extractSchema(v1src, 'FETCH_SCHEMA'),
  verify: extractSchema(v1src, 'VERIFY_SCHEMA'),
  synthesize: extractSchema(v1src, 'SYNTH_SCHEMA'),
  adversary: extractSchema(v1src, 'ADVERSARY_SCHEMA'),
}
for (const [k, v] of Object.entries(V1)) {
  if (!v) throw new Error(`failed to extract ${k} from v1 — harness cannot establish a baseline`)
}

const V2 = {
  fetch: v2.FETCH_SCHEMA,
  verify: v2.VERIFY_SCHEMA,
  synthesize: v2.SYNTH_SCHEMA,
  adversary: v2.ADVERSARY_SCHEMA,
}

console.log(`SSL2 AC harness — v1 baseline ${V1_COMMIT} md5 ${V1_MD5} VERIFIED\n`)
console.log('AC        v1     v2     discriminates?  what')
console.log('─'.repeat(100))

let failures = 0
let greens = 0
let proxies = 0
for (const ac of ACS) {
  let redV1
  let greenV2
  try { redV1 = ac.check(V1) } catch { redV1 = false }
  try { greenV2 = ac.check(V2) } catch { greenV2 = false }

  let ok
  let note
  let label = greenV2 ? 'GREEN' : 'RED'
  if (ac.expectGreenOnBoth) {
    ok = redV1 === true && greenV2 === true
    note = ok ? 'REGRESSION-GUARD' : 'GUARD BROKEN'
    label = 'n/a'
  } else if (ac.proxyOnly) {
    // The assertion may hold, but it does not observe the contract's observable. It is therefore
    // reported as a PROXY and never as a satisfied AC — this is the SSL2-R4 green-claim protocol.
    ok = redV1 === false && greenV2 === true
    note = ok ? 'PROXY-not-AC' : 'PROXY BROKEN'
    label = 'PROXY'
    if (ok) proxies++
  } else {
    ok = redV1 === false && greenV2 === true
    if (ok) { note = 'YES'; greens++ }
    else if (redV1 === true && greenV2 === true) note = 'NO — GREEN ON BOTH (AC-0 violation)'
    else if (greenV2 === false) note = 'NO — v2 FAILS THE AC'
    else note = 'NO'
  }
  if (!ok) failures++

  console.log(
    `${ac.id.padEnd(9)} ${(redV1 ? 'GREEN' : 'RED').padEnd(6)} ${label.padEnd(6)} ` +
    `${note.padEnd(16)} ${ac.what}`,
  )
  if (ac.proxyOnly) console.log(`${' '.repeat(10)}└─ PROXY because: ${ac.proxyReason}`)
}

console.log('─'.repeat(100))
if (failures) {
  console.error(`\nFAIL — ${failures} check(s) did not behave as declared. Per AC-0 this increment is NOT green.`)
  process.exit(1)
}
console.log(`\nPASS — ${greens} AC(s) GREEN on the contract observable; ${proxies} PROXY (NOT counted as AC); ` +
  `${ACS.length - greens - proxies} regression guard(s).`)
console.log(`SSL2-COUNT ${greens}`)
console.log('GREEN-CLAIM PROTOCOL (SSL2-R4): only the GREEN rows above may be reported as satisfied ACs.')
console.log('AC-1.c stays PROXY *here* by design — this harness compares schemas and cannot observe a')
console.log('  runtime payload. Its BEHAVIOURAL closure is test/run.test.mjs D01-D07 (judge REQUESTS')
console.log('  captured, excerpts asserted). AC-2/4/5/6/7 likewise closed end-to-end in run.test.mjs.')
