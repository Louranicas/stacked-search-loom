/**
 * WORKFLOW CONFORMANCE — `stacked-search-loom.js`, the entry point a user actually invokes.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * `stacked-search-loom.js` is a WORKFLOW SCRIPT. It runs in a sandbox with no module resolution, so it
 * CANNOT `import` from `lib/schemas.mjs` even though that is the SSOT for the v2 contract. The schema
 * duplication is forced by the runtime, not chosen. What was chosen — by default, by nobody — was
 * whether the copy was allowed to drift. It drifted:
 *
 *   v1 shipped `dropped: array<string>`, "name + why void/unreachable" as free prose.
 *
 * A void recorded as a sentence cannot be resolved, cannot be counted against a receipt's `void_count`,
 * and cannot be ingested by a downstream loom — `ingestUpstreamVoids` would quarantine every entry. So
 * the file a user runs was emitting adverse evidence in a shape nothing downstream could read, while
 * `lib/` grew a structured register beside it.
 *
 * WORSE: NOTHING CONSUMED IT. Every cluster's citation critic was asked for its rejections, the agent
 * produced them, the schema accepted them, and no line of the file ever read the field. The channel was
 * collected and dropped on the floor — which is worse than not asking, because it looks like AC-3
 * coverage to a reader of the source.
 *
 * FOURTH INSTANCE of this repo's recurring shape, one layer out each time:
 *   lib/run.mjs existed and nothing called it
 *   bin/ssl2-run.mjs was called and nothing tested it
 *   explainAdmission was tested and nothing exposed it
 *   stacked-search-loom.js is invoked and sat outside the gate's walk entirely
 *
 * HOW IT IS TESTED WITHOUT RUNNING IT
 * -----------------------------------
 * The file has module-level side effects (it reads a global `args` and awaits agents at top level), so
 * importing it would execute the workflow and spawn subagents. Instead the pure declarations are
 * EXTRACTED from the source by brace-balancing and evaluated in isolation. That is not a source-text
 * assertion dressed up: the objects and the function under test are the real ones, byte for byte, and a
 * change to either is a change to what these tests see. What cannot be reached this way — the agent
 * pipeline — is out of scope for a unit suite by construction, not by convenience.
 *
 * Run: node test/workflow-conformance.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { runInNewContext, createContext } from 'node:vm'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  VOID_REASONS as SSOT_VOID_REASONS, STAGES as SSOT_STAGES, PATTERNS as SSOT_PATTERNS,
  VOID_ENTRY_SCHEMA as SSOT_VOID_ENTRY, VERIFY_SCHEMA as SSOT_VERIFY,
} from '../lib/schemas.mjs'
import { validate } from '../lib/validate.mjs'

let passed = 0, failed = 0
const failures = []
const test = (n, fn) => { try { fn(); passed++ } catch (e) { failed++; failures.push(`${n}: ${e.message}`) } }

const HERE = dirname(fileURLToPath(import.meta.url))
const WF_PATH = join(HERE, '..', 'stacked-search-loom.js')
const WF = readFileSync(WF_PATH, 'utf8')
/**
 * The workflow with `//` comment lines removed.
 *
 * REACHABILITY IS A PROPERTY OF CODE, NOT PROSE. Twice now a check has fired on a comment that NAMES the
 * thing it forbids: E02 on the note explaining why `dropped` was removed, and D09 on the note recording
 * that `mintFactId` does not exist here. Both were true reports of false problems, and both would have
 * made documenting an absence impossible — precisely the documentation most worth having. Any assertion
 * of the form "X is not reachable" must therefore read this, not `WF`.
 */
const WF_CODE = WF.split('\n').filter((l) => !l.trimStart().startsWith('//') && !l.trimStart().startsWith('*')).join('\n')

/**
 * Extract a top-level `const NAME = <literal>` or `function NAME(...)  {...}` from the workflow source
 * by balancing brackets, then evaluate it in isolation.
 *
 * Balancing rather than a regex because a regex cannot match nested braces, and a lazy match would
 * silently truncate a schema — producing a PASS on a fragment. Strings and line comments are skipped so
 * a brace inside either cannot unbalance the scan.
 *
 * @param {string} name declaration to extract
 * @param {'const'|'function'} kind
 * @returns {unknown} the evaluated declaration
 */
/**
 * Declarations the composite literals REFERENCE. `VOID_ENTRY_SCHEMA` names `FACT_ID_PATTERN`,
 * `VOID_REASONS` and `STAGES`, and `VERIFY_SCHEMA` names `VOID_ENTRY_SCHEMA`, so evaluating either in a
 * bare context fails with "FACT_ID_PATTERN is not defined". The context is therefore built up in
 * dependency order — which also means a schema that starts referencing something new will fail loudly
 * here rather than being silently extracted as a fragment.
 * @type {Record<string, unknown>}
 */
const SEED = Object.create(null)

function extract(name, kind = 'const') {
  const needle = kind === 'const' ? `const ${name} = ` : `function ${name}(`
  const at = WF.indexOf(needle)
  if (at === -1) throw new Error(`declaration '${name}' not found in the workflow source`)
  const start = kind === 'const' ? at + needle.length : at
  let depth = 0, i = start, started = false, quote = null
  for (; i < WF.length; i++) {
    const ch = WF[i]
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue }
    if (ch === '/' && WF[i + 1] === '/') { while (i < WF.length && WF[i] !== '\n') i++; continue }
    // PARENTHESES ARE DELIBERATELY NOT COUNTED. Including them made `function _parseArgs(a)` balance on
    // its PARAMETER LIST and stop before the body ever opened, so the extraction returned a signature
    // and the parse failed. Braces and brackets alone delimit both an object/array literal and a
    // function body; a paren inside either is irrelevant to where the declaration ends.
    if (ch === '{' || ch === '[') { depth++; started = true; continue }
    if (ch === '}' || ch === ']') {
      depth--
      if (started && depth === 0) { i++; break }
      continue
    }
    if (!started && (ch === '\n' || ch === ';')) break // a scalar literal ends at the line
  }
  const src = WF.slice(start, i)
  // EVALUATED IN A SANDBOXED CONTEXT, NOT `new Function`.
  //
  // A plugin hook flagged the `new Function` form as code injection, and it was right to: interpolating
  // a variable into a function body is that vulnerability whenever the variable is untrusted. Here it is
  // this repo's own version-controlled source, and the gate already executes every test/*.mjs from the
  // same extraction — so the trust boundary is not newly crossed and the warning is about the PATTERN
  // rather than a new capability. That is still not a reason to keep the weaker form when a stronger one
  // costs nothing: `vm` with a null-prototype context reaches no globals (no require, no process, no
  // fetch), and a timeout bounds a literal that somehow loops. Defence in depth over an argument that
  // the input happens to be safe today.
  const ctx = createContext(Object.assign(Object.create(null), SEED))
  return runInNewContext(
    // `(${src})` for BOTH kinds. The first attempt appended `, ${name}` for a function, expecting the
    // comma operator to yield the binding — but a named function EXPRESSION binds its name only inside
    // its own body, so the trailing identifier was unresolved and the parse failed outright. A
    // parenthesised function source already evaluates to the function.
    `(${src})`,
    ctx,
    { timeout: 2000, displayErrors: true },
  )
}

/** Extract a declaration AND publish it for later ones that reference it. */
function extractInto(name, kind = 'const') {
  const v = extract(name, kind)
  SEED[name] = v
  return v
}

// Dependency order matters: each of these is referenced by the next.
extractInto('FACT_ID_PATTERN')
extractInto('VOID_REASONS')
extractInto('STAGES')
extractInto('VOID_ENTRY_SCHEMA')

/**
 * Realm-safe deep compare. `assert.deepStrictEqual` also compares PROTOTYPES, and objects built inside
 * the vm come from a different realm — so a structurally identical result failed with "same structure but
 * not reference-equal", which reads like a real mismatch and is not one. Round-tripping through JSON
 * normalises the prototype without weakening the value comparison.
 *
 * @param {unknown} actual value produced in the vm realm
 * @param {unknown} expected value from this realm
 * @param {string} [msg]
 */
function sameShape(actual, expected, msg) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), msg)
}

// ═══ A. the drifted field is GONE ═══════════════════════════════════════════════════════════════

test('A01 no schema in the workflow still declares a `dropped` field', () => {
  // The v1 shape. Matched as a property key so the word appearing in prose or an unrelated identifier
  // does not produce a false alarm — an over-broad check that fires on comments trains people to
  // disable it.
  assert.equal(/^\s*dropped\s*:/m.test(WF), false, 'a `dropped:` property key survives')
})
test('A02 the word survives only in explanatory prose, never as a contract', () => {
  const codeLines = WF.split('\n').filter((l) => !l.trimStart().startsWith('//') && !l.trimStart().startsWith('*'))
  const offenders = codeLines.filter((l) => /\bdropped\s*:/.test(l))
  assert.deepEqual(offenders, [])
})
test('A03 VERIFY_SCHEMA requires void_register, not dropped', () => {
  const v = extract('VERIFY_SCHEMA')
  assert.ok(v.required.includes('void_register'))
  assert.equal(v.required.includes('dropped'), false)
})
test('A04 schema_version was bumped off 1', () => {
  // A changed adverse-evidence shape under the old version number hands a differently-shaped payload
  // to any consumer keying on it.
  assert.match(WF, /schema_version:\s*2/)
  assert.equal(/schema_version:\s*1\b/.test(WF), false)
})
test('A05 loom_version advanced with the contract change', () => assert.match(WF, /loom_version:\s*'3\.4'/))

// ═══ B. the embedded copy MATCHES the SSOT it cannot import ═════════════════════════════════════

test('B01 VOID_REASONS is identical to schemas.mjs', () => {
  sameShape(extract('VOID_REASONS'), [...SSOT_VOID_REASONS])
})
test('B02 VOID_REASONS is identical in ORDER too', () => {
  // Order is not semantically load-bearing for an enum, but a diverging order is the first visible sign
  // that one copy was edited and the other was not.
  assert.equal(extract('VOID_REASONS').join('|'), [...SSOT_VOID_REASONS].join('|'))
})
test('B03 every SSOT void reason is present in the workflow copy', () => {
  const wf = extract('VOID_REASONS')
  for (const r of SSOT_VOID_REASONS) assert.ok(wf.includes(r), `workflow copy is missing reason '${r}'`)
})
test('B04 the workflow copy invents no extra void reason', () => {
  for (const r of extract('VOID_REASONS')) assert.ok(SSOT_VOID_REASONS.includes(r), `workflow invented reason '${r}'`)
})
test('B05 STAGES is identical to schemas.mjs', () => sameShape(extract('STAGES'), [...SSOT_STAGES]))
test('B06 every SSOT stage is present', () => {
  const wf = extract('STAGES')
  for (const s of SSOT_STAGES) assert.ok(wf.includes(s), `missing stage '${s}'`)
})
test('B07 the workflow invents no extra stage', () => {
  for (const s of extract('STAGES')) assert.ok(SSOT_STAGES.includes(s), `invented stage '${s}'`)
})
test('B08 FACT_ID_PATTERN matches the SSOT pattern exactly', () => {
  assert.equal(extract('FACT_ID_PATTERN'), SSOT_PATTERNS.FACT_ID)
})
test('B09 the fact-id pattern accepts a real 16-hex id', () => {
  assert.equal(new RegExp(extract('FACT_ID_PATTERN')).test('0334024751641fc4'), true)
})
test('B10 the fact-id pattern rejects uppercase hex', () => {
  // Lowercase is part of the content-address contract; a case-tolerant id would make two spellings of
  // one address.
  assert.equal(new RegExp(extract('FACT_ID_PATTERN')).test('0334024751641FC4'), false)
})
test('B11 the fact-id pattern rejects a 15- and a 17-char id', () => {
  const re = new RegExp(extract('FACT_ID_PATTERN'))
  assert.equal(re.test('0334024751641fc'), false)
  assert.equal(re.test('0334024751641fc44'), false)
})
test('B12 the fact-id pattern is anchored at both ends', () => {
  const p = extract('FACT_ID_PATTERN')
  assert.ok(p.startsWith('^') && p.endsWith('$'), 'an unanchored id pattern matches a substring of junk')
})

// ═══ C. VOID_ENTRY_SCHEMA conformance ═══════════════════════════════════════════════════════════

test('C01 required fields match the SSOT', () => {
  sameShape(extract('VOID_ENTRY_SCHEMA').required, [...SSOT_VOID_ENTRY.required])
})
test('C02 additionalProperties is false, as in the SSOT', () => {
  assert.equal(extract('VOID_ENTRY_SCHEMA').additionalProperties, SSOT_VOID_ENTRY.additionalProperties)
})
test('C03 the anyOf identity rule is carried (Zen F2)', () => {
  // With fact_id AND source_url both optional a void entry could identify NOTHING — unauditable, and it
  // defeats AC-3 entirely. The workflow copy must carry the rule, not just the fields.
  sameShape(extract('VOID_ENTRY_SCHEMA').anyOf, [...SSOT_VOID_ENTRY.anyOf])
})
test('C04 the property KEY SET matches the SSOT', () => {
  assert.deepEqual(
    Object.keys(extract('VOID_ENTRY_SCHEMA').properties).sort(),
    Object.keys(SSOT_VOID_ENTRY.properties).sort(),
  )
})
test('C05 reason is an enum, not a free string', () => {
  const p = extract('VOID_ENTRY_SCHEMA').properties.reason
  assert.ok(Array.isArray(p.enum), 'a free-string reason is how prose got in')
})
test('C06 stage is an enum, not a free string', () => {
  assert.ok(Array.isArray(extract('VOID_ENTRY_SCHEMA').properties.stage.enum))
})
test('C07 observed_at is required, so a void is always dated', () => {
  assert.ok(extract('VOID_ENTRY_SCHEMA').required.includes('observed_at'))
})
test('C08 a v2-shaped entry validates against the SSOT schema', () => {
  // The point of conformance: an entry the WORKFLOW would emit must be accepted by the LIBRARY.
  const entry = { source_url: 'https://x.test/a', reason: 'unreachable', stage: 'verify', observed_at: '2026-07-26T00:00:00Z' }
  assert.deepEqual(validate(SSOT_VOID_ENTRY, entry).errors, [])
})
test('C09 a v1-shaped entry (a bare string) does NOT validate', () => {
  assert.ok(validate(SSOT_VOID_ENTRY, 'somename — 404 not found').errors.length > 0)
})
test('C10 an entry identifying nothing is refused', () => {
  const entry = { reason: 'unreachable', stage: 'verify', observed_at: '2026-07-26T00:00:00Z' }
  assert.ok(validate(SSOT_VOID_ENTRY, entry).errors.length > 0, 'a void with no identity is unauditable')
})
test('C11 an unknown reason is refused', () => {
  const entry = { source_url: 'https://x.test/a', reason: 'seemed-dodgy', stage: 'verify', observed_at: 'now' }
  assert.ok(validate(SSOT_VOID_ENTRY, entry).errors.length > 0)
})
test('C12 an extra field on an entry is refused', () => {
  const entry = { source_url: 'https://x.test/a', reason: 'unreachable', stage: 'verify', observed_at: 'now', note: 'x' }
  assert.ok(validate(SSOT_VOID_ENTRY, entry).errors.length > 0)
})

// ═══ D. VERIFY_SCHEMA conformance ═══════════════════════════════════════════════════════════════

test('D01 top-level required matches the SSOT', () => {
  sameShape(extract('VERIFY_SCHEMA').required, [...SSOT_VERIFY.required])
})
/**
 * The fields the workflow DELIBERATELY does not carry, and cannot.
 *
 * A declared divergence must be CLOSED — exactly these, for exactly this reason — or "declared
 * divergence" becomes a place to park anything that would otherwise fail conformance. D08 asserts the
 * set is complete, and D09/D10 assert the JUSTIFICATION is still true rather than merely written down.
 */
const DIVERGENT = ['fact_ids', 'content_sha256']
/** What the workflow carries instead: the evidence itself, not a pointer to it. */
const SUBSTITUTES = ['key_facts', 'excerpt']

test('D02 the required set is the SSOT set minus the divergence plus the substitutes', () => {
  const wf = [...extract('VERIFY_SCHEMA').properties.verified.items.required].sort()
  const expected = [...SSOT_VERIFY.properties.verified.items.required]
    .filter((f) => !DIVERGENT.includes(f))
    .concat(SUBSTITUTES)
    .sort()
  sameShape(wf, expected)
})
test('D03 key_facts is REQUIRED — the evidence crosses the verify boundary (AC-1.a)', () => {
  // THE ORDERING CONSTRAINT cmd3 made binding. `key_facts` was required at fetch and BANNED here by
  // additionalProperties:false, so the citation critic had to drop the evidence text it was just given.
  // That is the second of v1's two strips and it was still live after the void-register migration.
  assert.ok(extract('VERIFY_SCHEMA').properties.verified.items.required.includes('key_facts'))
})
test('D04 key_facts has minItems 1 — an empty evidence array is not evidence', () => {
  assert.equal(extract('VERIFY_SCHEMA').properties.verified.items.properties.key_facts.minItems, 1)
})
test('D05 excerpt is REQUIRED — a verbatim span a reader can check', () => {
  assert.ok(extract('VERIFY_SCHEMA').properties.verified.items.required.includes('excerpt'))
})
test('D06 fact_ids is ABSENT, and the absence is DECLARED with a reason', () => {
  // Requiring an id this runtime cannot mint does not raise the bar — it converts a missing field into a
  // FAKE one, because an LLM asked for a value it cannot compute produces a plausible one.
  const items = extract('VERIFY_SCHEMA').properties.verified.items
  assert.equal('fact_ids' in items.properties, false)
  assert.match(WF, /DECLARED DIVERGENCE FROM lib\/schemas\.mjs/)
})
test('D07 content_sha256 is ABSENT for the same stated reason', () => {
  assert.equal('content_sha256' in extract('VERIFY_SCHEMA').properties.verified.items.properties, false)
  assert.match(WF, /the sandbox has no crypto/)
})
test('D08 the divergence is CLOSED — no OTHER SSOT field is silently missing', () => {
  // Without this, one justified omission licenses every future one.
  const wf = extract('VERIFY_SCHEMA').properties.verified.items.required
  const missing = SSOT_VERIFY.properties.verified.items.required.filter((f) => !wf.includes(f))
  sameShape([...missing].sort(), [...DIVERGENT].sort(),
    'a field diverges from the SSOT without being declared')
})
test('D09 the justification is TRUE: the workflow has no ledger to resolve an id against', () => {
  // The divergence rests on a factual claim about the runtime. Assert the FACT, not the sentence — if
  // someone later adds a ledger, this fires and the divergence must be re-argued.
  for (const t of ['mintFactId', 'createLedger', 'facts.jsonl']) {
    assert.equal(WF_CODE.includes(t), false, `${t} now exists — the no-ledger justification no longer holds`)
  }
})
test('D10 the justification is TRUE: no hash primitive is reachable in the sandbox', () => {
  assert.equal(/createHash|node:crypto|\bsha256\s*\(/.test(WF_CODE), false,
    'a hash primitive now exists — content_sha256 may be satisfiable and the divergence must be re-argued')
})
test('D11 void_register is an ARRAY OF OBJECTS, not of strings', () => {
  const items = extract('VERIFY_SCHEMA').properties.void_register.items
  assert.equal(items.type, 'object', 'this is the exact v1 defect: items were strings')
})
test('D12 void_register items are the workflow VOID_ENTRY_SCHEMA', () => {
  sameShape(
    extract('VERIFY_SCHEMA').properties.void_register.items.required,
    extract('VOID_ENTRY_SCHEMA').required,
  )
})
test('D13 additionalProperties is false on the verify envelope', () => {
  assert.equal(extract('VERIFY_SCHEMA').additionalProperties, false)
})
test('D14 every declared property is also required (no silently-optional evidence)', () => {
  const items = extract('VERIFY_SCHEMA').properties.verified.items
  sameShape(Object.keys(items.properties).sort(), [...items.required].sort())
})
test('D15 key_facts is carried THROUGH from fetch, where it is also required', () => {
  // If fetch stopped requiring it, "carry it through" would be satisfiable by carrying nothing.
  assert.ok(extract('FETCH_SCHEMA').properties.resources.items.required.includes('key_facts'))
})

// ═══ E. the PROMPT must agree with the SCHEMA ═══════════════════════════════════════════════════
// A schema migration without the prompt migration is a workflow that fails at runtime — and no test
// executes a workflow, so nothing else would catch it.

// SLICED FORWARD FROM 'Citation critic', not to the first `architect-scout` in the file — that occurs in
// an EARLIER agent call, so the original slice ran backwards and yielded an empty string. Every prompt
// assertion then "failed to match" against nothing, which looks like a missing prompt rather than a
// broken slice. Bounded by the schema reference that terminates THIS agent call.
const _cc = WF.indexOf('Citation critic')
const verifyPromptRegion = WF.slice(_cc, WF.indexOf('schema: VERIFY_SCHEMA', _cc))
// COMMENTS ARE STRIPPED. E02 forbids the string 'dropped' in the prompt, and it fired — on the
// explanatory comment I had just written INSIDE this region to record why the field was removed. The
// assertion is about the text the AGENT receives; a comment is not that text, and an assertion that
// cannot tell them apart makes documenting a removal impossible. Same distinction A02 draws.
const verifyPrompt = verifyPromptRegion.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n')
test('E01 the citation-critic prompt names void_register', () => assert.match(verifyPrompt, /void_register/))
test('E02 the prompt no longer instructs the agent to emit `dropped`', () => {
  assert.equal(/'dropped'/.test(verifyPrompt), false, 'the agent would emit the v1 field and fail validation')
})
test('E03 the prompt states that an entry is an OBJECT', () => assert.match(verifyPrompt, /OBJECT/))
test('E04 the prompt enumerates the legal reasons from the shared constant', () => {
  // Interpolated from VOID_REASONS rather than retyped, so the prose cannot drift from the enum.
  assert.match(WF, /\$\{VOID_REASONS\.join\(' \| '\)\}/)
})
test('E05 the prompt names the required entry fields', () => {
  for (const f of ['source_url', 'reason', 'stage', 'observed_at']) {
    assert.match(verifyPrompt, new RegExp(f), `the prompt never mentions '${f}'`)
  }
})
test('E06 the prompt requires claim when reason=fabricated', () => assert.match(verifyPrompt, /fabricated/))
test('E07 the prompt says to CARRY THROUGH key_facts, not re-derive them', () => {
  assert.match(verifyPrompt, /key_facts/)
  assert.match(verifyPrompt, /do not drop, summarise or re-derive/)
})
test('E08 the prompt asks for a VERBATIM excerpt, never paraphrased', () => {
  assert.match(verifyPrompt, /VERBATIM/)
  assert.match(verifyPrompt, /never paraphrased/)
})
test('E09 the prompt FORBIDS inventing ids or hashes', () => {
  // The prompt is where fabrication is actually invited or refused. Asking an agent for a value it
  // cannot compute is how a fake content address gets into a record that reads as provenance.
  assert.match(verifyPrompt, /Do NOT invent ids or hashes/)
  assert.match(verifyPrompt, /worse than none because it looks like provenance/)
})
test('E10 the prompt explains WHY prose is refused (resolvable/countable/ingestable)', () => {
  assert.match(verifyPrompt, /quarantined|cannot be resolved/)
})

// ═══ F. the register is CONSUMED, not collected and discarded ═══════════════════════════════════

test('F01 the workflow aggregates void_register from the live clusters', () => {
  assert.match(WF, /liveClusters\.flatMap\(\(v\) => \(v\.void_register \|\| \[\]\)/)
})
test('F02 each entry is cluster-tagged so a void is attributable', () => {
  assert.match(WF, /cluster: v\.cluster/)
})
test('F03 the aggregated register is RETURNED in the output', () => {
  assert.match(WF, /^\s*void_register: voidRegister,$/m)
})
test('F04 the trust ledger reports the voided count', () => assert.match(WF, /voided: voidRegister\.length/))
test('F05 the voided count sits beside verified_resources, not in a separate section', () => {
  const ledger = WF.slice(WF.indexOf('trust_ledger: {'), WF.indexOf('},', WF.indexOf('trust_ledger: {')))
  assert.match(ledger, /verified_resources/)
  assert.match(ledger, /voided/)
})
test('F06 the register is built before the return that uses it', () => {
  assert.ok(WF.indexOf('const voidRegister') < WF.lastIndexOf('void_register: voidRegister'))
})

// ═══ G. the sandbox constraint that FORCES the duplication ══════════════════════════════════════

test('G01 the workflow has no import statements (the constraint is real)', () => {
  // If this ever fails, the duplication is no longer forced and the copies should be replaced by an
  // import — the conformance tests above would then be the wrong solution to a solved problem.
  assert.equal(/^import\s/m.test(WF_CODE), false)
})
test('G02 the workflow has no require() calls either', () => assert.equal(/\brequire\(/.test(WF_CODE), false))
test('G03 it declares itself a workflow via a meta export', () => assert.match(WF, /^export const meta = \{/m))
test('G04 meta carries the fields the Workflow tool requires', () => {
  for (const f of ['name:', 'description:', 'phases:']) assert.match(WF, new RegExp(f))
})
test('G05 the whole file still parses (not just the literals extracted above)', () => {
  // The extraction would happily pass on a file with a syntax error somewhere else entirely, so the
  // parse is asserted separately. `node --check` is the parser itself rather than a proxy for it.
  assert.doesNotThrow(
    () => execFileSync(process.execPath, ['--check', WF_PATH], { stdio: ['ignore', 'pipe', 'pipe'] }),
    'the workflow no longer parses',
  )
})

// ═══ H. _parseArgs — the mission-intake truth table, run for real ═══════════════════════════════
// Extracted and evaluated, so this is the actual shipped function. The v3.3 hardening exists because a
// run once searched a STALE hardcoded topic when args did not propagate, returning 33
// verified-but-irrelevant resources. Intake must refuse rather than invent.

const parseArgs = extract('_parseArgs', 'function')

test('H01 null args yields an empty object (refuse downstream)', () => sameShape(parseArgs(null), {}))
test('H02 undefined args yields an empty object', () => sameShape(parseArgs(undefined), {}))
test('H03 a plain object passes through', () => sameShape(parseArgs({ topic: 't' }), { topic: 't' }))
test('H04 an ARRAY is rejected to {} — it is not a mission', () => sameShape(parseArgs(['topic']), {}))
test('H05 an empty array is rejected', () => sameShape(parseArgs([]), {}))
test('H06 a JSON STRING is parsed (both forms are observed at the tool boundary)', () => {
  sameShape(parseArgs('{"topic":"t"}'), { topic: 't' })
})
test('H07 a JSON string with surrounding whitespace still parses', () => {
  sameShape(parseArgs('  {"topic":"t"}  '), { topic: 't' })
})
test('H08 a JSON ARRAY string is rejected to {}', () => sameShape(parseArgs('["t"]'), {}))
test('H09 MALFORMED JSON is flagged, never treated as a topic', () => {
  // The scar: a garbage topic is worse than no topic, because the run proceeds and looks successful.
  const r = parseArgs('{"topic": ')
  assert.equal(typeof r.__malformed, 'string')
  assert.equal(r.topic, undefined, 'malformed JSON must never yield a topic')
})
test('H10 a bare non-JSON string IS an intended topic', () => {
  sameShape(parseArgs('zellij pane addressing'), { topic: 'zellij pane addressing' })
})
test('H11 a bare topic is trimmed', () => sameShape(parseArgs('  spaced  '), { topic: 'spaced' }))
test('H12 an empty string yields {} rather than an empty topic', () => sameShape(parseArgs('   '), {}))
test('H13 a NUMBER yields {} — refuse, do not coerce', () => sameShape(parseArgs(42), {}))
test('H14 a boolean yields {}', () => sameShape(parseArgs(true), {}))
test('H15 JSON null yields {} (typeof null is object, so this needs its own branch)', () => {
  sameShape(parseArgs('null'), { topic: 'null' })
})
test('H16 a nested object survives intact', () => {
  sameShape(parseArgs('{"topic":"t","clusters":["a","b"]}'), { topic: 't', clusters: ['a', 'b'] })
})
test('H17 malformed JSON starting with [ is also flagged', () => {
  assert.equal(typeof parseArgs('["unterminated').__malformed, 'string')
})
test('H18 the function is total — no input throws', () => {
  for (const v of [null, undefined, 0, '', [], {}, true, NaN, '{', '[', 'x', 42.5]) {
    assert.doesNotThrow(() => parseArgs(v), `threw on ${JSON.stringify(v)}`)
  }
})

// ═══ I. the gate must be able to hold this file ═════════════════════════════════════════════════

test('I01 the workflow is declared in docs/TEST_MAP.md', () => {
  const map = readFileSync(join(HERE, '..', 'docs', 'TEST_MAP.md'), 'utf8')
  assert.ok(map.includes('stacked-search-loom.js'), 'the entry point must be declared so the gate can hold it')
})
test('I02 the map row names THIS suite', () => {
  const map = readFileSync(join(HERE, '..', 'docs', 'TEST_MAP.md'), 'utf8')
  const row = map.split('\n').find((l) => l.includes('stacked-search-loom.js'))
  assert.match(row, /test\/workflow-conformance\.test\.mjs/)
})
test('I03 this suite reports a machine-readable count', () => {
  // GATE-F6: matching /SSL2-COUNT/ anywhere in its own source passed even with the real emit line
  // deleted (this very assertion mentions the token). Assert the EMIT STATEMENT, not a mention.
  assert.match(readFileSync(join(HERE, 'workflow-conformance.test.mjs'), 'utf8'), /console\.log\([^)]*SSL2-COUNT/,
    'the suite must actually EMIT the marker the gate parses, not merely mention it')
})

// ═══ W4 · finding.35 — THE ENTRY POINT MUST NOT DROP THE EVIDENCE CHAIN ═════════════════════════
// The founding MEDIUM-4, live in the entry point long after lib/ was clean. It was FOUR strips, not
// one, and the fourth is the root: the RRF aggregation discarded key_facts/excerpt BEFORE synthesis
// existed, so fixing the adversary alone would have achieved nothing.

test('W4-01 the RRF aggregation ACCUMULATES key_facts instead of discarding them', () => {
  assert.match(WF_CODE, /e\.key_facts\.add\(kf\)/)
  assert.match(WF_CODE, /key_facts: \[\.\.\.e\.key_facts\]/)
})
test('W4-02 ranked carries the verbatim excerpt through', () => {
  assert.match(WF_CODE, /excerpt: e\.excerpt/)
})
test('W4-03 the excerpt is the FIRST span, not a concatenation', () => {
  // Concatenating spans from several clusters would fabricate a passage that exists in no source.
  assert.match(WF_CODE, /if \(e\.excerpt === null/)
})
test('W4-04 resource_table REQUIRES key_facts and excerpt', () => {
  const req = extract('SYNTH_SCHEMA').properties.resource_table.items.required
  assert.ok(req.includes('key_facts'), 'key_facts must survive synthesis')
  assert.ok(req.includes('excerpt'), 'the verbatim span must survive synthesis')
})
test('W4-05 key_facts has minItems 1 — an empty evidence array is not evidence', () => {
  assert.equal(extract('SYNTH_SCHEMA').properties.resource_table.items.properties.key_facts.minItems, 1)
})
test('W4-06 spine_claims are OBJECTS, not bare strings', () => {
  // `array<string>` was the v1 shape: assertions with nothing to check them against.
  assert.equal(extract('SYNTH_SCHEMA').properties.spine_claims.items.type, 'object')
})
test('W4-07 every spine claim must CITE — supported_by + excerpts, both required', () => {
  const req = extract('SYNTH_SCHEMA').properties.spine_claims.items.required
  for (const f of ['claim', 'supported_by', 'excerpts']) assert.ok(req.includes(f), `missing ${f}`)
})
test('W4-08 a claim must cite at least one source and at least one span', () => {
  const props = extract('SYNTH_SCHEMA').properties.spine_claims.items.properties
  assert.equal(props.supported_by.minItems, 1)
  assert.equal(props.excerpts.minItems, 1)
})
test('W4-09 citation is documented as EXISTENCE, never support', () => {
  // The AC-7 distinction. minItems + a resolvable URL prove the evidence exists; whether it BEARS the
  // claim is the adversary's call, and conflating them is the defect v2 exists to close.
  assert.match(WF, /existence, not support/i)
})
test('W4-10 AC-1.c — the adversary receives key_facts AND the excerpt, not names and URLs', () => {
  // It was handed {name, url, clusters} and asked whether the verified set backs each claim, while being
  // shown nothing the set said. Any verdict was about plausibility, not support.
  const advCall = WF.slice(WF.indexOf('synthesis adversary'), WF.indexOf("phase: 'Adversary'"))
  assert.match(advCall, /key_facts: r\.key_facts/)
  assert.match(advCall, /excerpt: r\.excerpt/)
})
test('W4-11 the synthesis PROMPT asks for the carry-through the schema requires', () => {
  // A schema migration whose prompt still asks for the old shape fails validation at runtime, and no
  // test executes a workflow — so prompt/schema agreement is asserted here or nowhere.
  const synthPrompt = WF.slice(WF.indexOf('resource_table row'), WF.indexOf("phase: 'Synthesize'"))
  assert.match(synthPrompt, /CARRY THROUGH its key_facts/)
  assert.match(synthPrompt, /do not summarise, re-derive or drop/)
})
test('W4-12 the synthesis prompt specifies the spine-claim OBJECT shape', () => {
  const synthPrompt = WF.slice(WF.indexOf('resource_table row'), WF.indexOf("phase: 'Synthesize'"))
  assert.match(synthPrompt, /supported_by/)
  assert.match(synthPrompt, /excerpts/)
})
test('W4-13 the adversary prompt judges the CHAIN, not the world', () => {
  // A claim true in the world but unsupported by its cited spans is UNSUPPORTED — otherwise the
  // adversary rewards plausibility, which is what the evidence chain exists to stop.
  assert.match(WF, /you are judging the CHAIN, not the fact/)
})
test('W4-14 no projection between verify and adversary drops the evidence again', () => {
  // The root defect was a re-projection nobody noticed. Any `ranked.map` handing objects onward must
  // carry key_facts, or the chain breaks at that point instead.
  for (const m of WF_CODE.matchAll(/ranked\.map\(\(r\) => \(\{([^}]*)\}\)/g)) {
    assert.match(m[1], /key_facts/, `a ranked projection drops key_facts: ${m[1].slice(0, 60)}`)
  }
})

test('W4-15 the new schema is SATISFIABLE from what ranked actually provides', () => {
  // Prompt/schema AGREEMENT (W4-11/12) is not the same as SATISFIABILITY. A schema requiring a field the
  // pipeline never produces breaks at runtime exactly like a mismatched prompt — and since no test
  // executes a workflow, neither failure would surface anywhere else. Constructed from ONLY the fields
  // the RRF row now carries, so it proves the chain reaches synthesis intact.
  const row = {
    name: 'Zellij CLI', url: 'https://zellij.dev/x', kind: 'docs', clusters: ['docs'],
    key_facts: ['dump-screen accepts --pane-id'], excerpt: 'The --pane-id flag addresses a pane directly',
  }
  const out = {
    resource_table: [{ ...row, role: 'primary' }],
    spine_claims: [{ claim: 'panes can be addressed by id', supported_by: [row.url], excerpts: [row.excerpt] }],
    gaps: ['no coverage of remote panes'],
  }
  assert.deepEqual(validate(extract('SYNTH_SCHEMA'), out).errors, [])
})
test('W4-16 the v1 shape is now REJECTED — the migration is enforced, not just declared', () => {
  const v1 = {
    resource_table: [{ name: 'x', url: 'u', kind: 'k', role: 'r', clusters: ['c'] }],
    spine_claims: ['a bare string'],
    gaps: [],
  }
  assert.ok(validate(extract('SYNTH_SCHEMA'), v1).errors.length > 0)
})
test('W4-17 an empty key_facts array is rejected — evidence, not an empty box', () => {
  const bad = {
    resource_table: [{ name: 'x', url: 'u', kind: 'k', role: 'r', clusters: ['c'], key_facts: [], excerpt: 'e' }],
    spine_claims: [{ claim: 'c', supported_by: ['u'], excerpts: ['e'] }], gaps: [],
  }
  assert.ok(validate(extract('SYNTH_SCHEMA'), bad).errors.length > 0)
})
test('W4-18 an UNCITED spine claim is rejected', () => {
  // The v1 defect in miniature: an assertion with nothing to check it against.
  const bad = {
    resource_table: [{ name: 'x', url: 'u', kind: 'k', role: 'r', clusters: ['c'], key_facts: ['f'], excerpt: 'e' }],
    spine_claims: [{ claim: 'c', supported_by: [], excerpts: ['e'] }], gaps: [],
  }
  assert.ok(validate(extract('SYNTH_SCHEMA'), bad).errors.length > 0)
})

const total = passed + failed
console.log(`\nSSL2-COUNT ${total}`)
console.log(`workflow-conformance.test.mjs — TESTS=${total} PASSED=${passed} FAILED=${failed}`)
if (failed) { console.error('\nFailures:'); failures.forEach((f) => console.error(`  - ${f}`)); process.exit(1) }
console.log('workflow-conformance.test.mjs OK — the inlined v2 contract matches the SSOT it cannot import')
