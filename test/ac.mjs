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
  const src = execFileSync('git', ['show', `${V1_COMMIT}:stacked-search-loom.js`], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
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
    what: 'adversary verdicts must cite facts_considered (evidence starvation becomes a schema violation)',
    check: (S) => {
      const item = props(S.adversary, ['properties', 'verdicts', 'items'])
      if (!item) return false
      return (item.required || []).includes('facts_considered')
        && item.properties?.facts_considered?.minItems >= 1
    },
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
for (const ac of ACS) {
  let redV1
  let greenV2
  try { redV1 = ac.check(V1) } catch { redV1 = false }
  try { greenV2 = ac.check(V2) } catch { greenV2 = false }

  let ok
  let note
  if (ac.expectGreenOnBoth) {
    ok = redV1 === true && greenV2 === true
    note = ok ? 'REGRESSION-GUARD' : 'GUARD BROKEN'
  } else {
    ok = redV1 === false && greenV2 === true
    if (ok) note = 'YES'
    else if (redV1 === true && greenV2 === true) note = 'NO — GREEN ON BOTH (AC-0 violation)'
    else if (greenV2 === false) note = 'NO — v2 FAILS THE AC'
    else note = 'NO'
  }
  if (!ok) failures++

  console.log(
    `${ac.id.padEnd(9)} ${(redV1 ? 'GREEN' : 'RED').padEnd(6)} ${(greenV2 ? 'GREEN' : 'RED').padEnd(6)} ` +
    `${note.padEnd(15)} ${ac.what}`,
  )
}

console.log('─'.repeat(100))
if (failures) {
  console.error(`\nFAIL — ${failures} AC(s) did not discriminate. Per AC-0 this increment is NOT green.`)
  process.exit(1)
}
console.log(`\nPASS — all ${ACS.length} ACs discriminate correctly (RED on v1, GREEN on v2).`)
console.log('NOTE: schema-level only. AC-2/AC-4/AC-5/AC-6 need the runner + fixtures (B2) and are NOT claimed here.')
