/**
 * Minimal JSON-Schema validator for the SSL2 subset.
 *
 * WHY THIS EXISTS (it is not test scaffolding)
 * -------------------------------------------
 * v1 relied entirely on the Claude Code Workflow tool to enforce schemas at the agent boundary.
 * That works for live runs — but **offline fixture mode has no Workflow runtime**, so replayed
 * payloads would pass through completely unvalidated. Offline mode would be silently unenforced,
 * which is worse than unenforced: the receipt would look identical.
 *
 * So the loom needs to own validation for the one path where nothing else can do it.
 *
 * SUPPORTED SUBSET (exactly what lib/schemas.mjs uses — deliberately not more):
 *   type: object | array | string | number | boolean
 *   object: properties, required, additionalProperties:false
 *   array:  items, minItems
 *   string: enum
 *
 * Anything outside this subset is a schema-authoring error and is reported as such, rather than
 * being silently ignored. A validator that quietly skips constructs it does not understand is a
 * fail-open gate, which is the defect class this whole sprint exists to remove.
 */

/** Sentinel for "this schema uses a construct the validator does not implement". */
export class SchemaSupportError extends Error {}

const typeOf = (v) => {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

const KNOWN_KEYS = new Set([
  'type', 'properties', 'required', 'additionalProperties',
  'items', 'minItems', 'enum', 'description',
])

/**
 * Validate `value` against `schema`.
 *
 * @param {object} schema  a schema from lib/schemas.mjs
 * @param {unknown} value  the payload to check
 * @param {string} [path]  dotted path used in error messages
 * @returns {{valid: boolean, errors: string[]}} never throws on bad DATA
 * @throws {SchemaSupportError} when the SCHEMA uses an unsupported construct
 */
export function validate(schema, value, path = '$') {
  const errors = []
  walk(schema, value, path, errors)
  return { valid: errors.length === 0, errors }
}

function walk(schema, value, path, errors) {
  if (!schema || typeOf(schema) !== 'object') {
    throw new SchemaSupportError(`${path}: schema is not an object`)
  }
  for (const k of Object.keys(schema)) {
    if (!KNOWN_KEYS.has(k)) {
      throw new SchemaSupportError(`${path}: unsupported schema keyword '${k}'`)
    }
  }

  const t = schema.type
  const actual = typeOf(value)

  if (t === 'object') {
    if (actual !== 'object') {
      errors.push(`${path}: expected object, got ${actual}`)
      return
    }
    for (const req of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, req)) {
        errors.push(`${path}.${req}: missing required property`)
      }
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties || {}))
      for (const k of Object.keys(value)) {
        if (!allowed.has(k)) errors.push(`${path}.${k}: additional property not permitted`)
      }
    }
    for (const [k, sub] of Object.entries(schema.properties || {})) {
      if (Object.prototype.hasOwnProperty.call(value, k)) {
        walk(sub, value[k], `${path}.${k}`, errors)
      }
    }
    return
  }

  if (t === 'array') {
    if (actual !== 'array') {
      errors.push(`${path}: expected array, got ${actual}`)
      return
    }
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${path}: expected at least ${schema.minItems} item(s), got ${value.length}`)
    }
    if (schema.items) {
      value.forEach((v, i) => walk(schema.items, v, `${path}[${i}]`, errors))
    }
    return
  }

  if (t === 'string' || t === 'number' || t === 'boolean') {
    if (actual !== t) {
      errors.push(`${path}: expected ${t}, got ${actual}`)
      return
    }
    if (schema.enum && !schema.enum.includes(value)) {
      errors.push(`${path}: '${value}' not in enum [${schema.enum.join(', ')}]`)
    }
    return
  }

  throw new SchemaSupportError(`${path}: unsupported or missing type '${t}'`)
}

/**
 * Recursively assert structural invariants that must hold for EVERY SSL2 schema.
 *
 * These are contract-authoring invariants, not payload checks. They exist because the v1 defect
 * was a *schema* bug (an omitted field), which no amount of payload validation would ever catch.
 *
 * @param {object} schema
 * @param {string} [path]
 * @returns {string[]} violations; empty array means the schema is well-formed
 */
export function auditSchema(schema, path = '$') {
  const violations = []
  auditWalk(schema, path, violations)
  return violations
}

function auditWalk(schema, path, violations) {
  if (!schema || typeOf(schema) !== 'object') return

  if (schema.type === 'object') {
    // Strictness is non-negotiable: an object schema that permits additional properties is how
    // unvalidated data enters the pipeline.
    if (schema.additionalProperties !== false) {
      violations.push(`${path}: object schema must set additionalProperties:false`)
    }
    const props = schema.properties || {}
    // A `required` naming a property that does not exist can never be satisfied — it is a latent
    // bug that makes the stage permanently unsatisfiable, and it is invisible until runtime.
    for (const req of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(props, req)) {
        violations.push(`${path}: required '${req}' is not declared in properties`)
      }
    }
    for (const [k, sub] of Object.entries(props)) auditWalk(sub, `${path}.${k}`, violations)
    return
  }

  if (schema.type === 'array') {
    if (schema.items) auditWalk(schema.items, `${path}[]`, violations)
  }
}

/** Field names from v1 whose reappearance would mean the evidence regression came back. */
export const V1_REGRESSION_FIELDS = Object.freeze(['key_facts', 'dropped'])

/**
 * Search a schema tree for any v1 evidence-losing field name.
 *
 * @param {object} schema
 * @returns {string[]} paths at which a banned v1 field was found
 */
export function findV1RegressionFields(schema, path = '$') {
  const hits = []
  const seek = (s, p) => {
    if (!s || typeOf(s) !== 'object') return
    for (const [k, sub] of Object.entries(s.properties || {})) {
      if (V1_REGRESSION_FIELDS.includes(k)) hits.push(`${p}.${k}`)
      seek(sub, `${p}.${k}`)
    }
    if (s.items) seek(s.items, `${p}[]`)
  }
  seek(schema, path)
  return hits
}
