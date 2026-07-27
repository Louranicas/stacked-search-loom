#!/usr/bin/env node
// export-reachability.mjs — SSL2 unused-export audit instrument (S1010921 open lead).
//
// Static ESM import-graph walk over the repo. For every export of every lib/bin/root
// module it answers: WHO imports this, and is any importer reachable from a real
// entrypoint (bin CLIs, test files, workflow script, instruments)?
//
// Classifications (per export):
//   USED-PROD          imported by a reachable non-test, non-instrument module
//   USED-TEST-ONLY     imported ONLY by test files (API surface without prod consumer)
//   USED-INSTRUMENT    imported only by docs/assessment-instruments tooling
//   UNUSED             no static importer anywhere in the graph
//   UNREACHABLE-MODULE the defining module is not reachable from any entrypoint
//
// Honest limitations (regex extraction, no AST): comments are stripped before scanning,
// but import-shaped text inside template literals would still count; `import * as NS`
// followed by NS escaping the file degrades ALL exports of the target to
// "potentially used (namespace escape)" rather than guessing per-name. Dynamic
// import() is honoured only for string-literal specifiers.
//
// usage: node docs/assessment-instruments/export-reachability.mjs [--json]
// exit:  0 always (a reporting instrument, not a gate)

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCAN_DIRS = ['lib', 'bin', 'test', join('docs', 'assessment-instruments')]
const ROOT_FILES = ['stacked-search-loom.js']

const files = []
for (const d of SCAN_DIRS) {
  const abs = join(ROOT, d)
  if (!existsSync(abs)) continue
  for (const f of readdirSync(abs)) {
    if (/\.(mjs|js)$/.test(f) && statSync(join(abs, f)).isFile()) files.push(join(abs, f))
  }
}
for (const f of ROOT_FILES) if (existsSync(join(ROOT, f))) files.push(join(ROOT, f))

const rel = (p) => relative(ROOT, p)
const isTest = (p) => rel(p).startsWith('test/') || /\.test\.mjs$/.test(p)
const isInstrument = (p) => rel(p).startsWith('docs/assessment-instruments/')
const isEntry = (p) => isTest(p) || isInstrument(p) || rel(p).startsWith('bin/') || ROOT_FILES.includes(rel(p))

const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1')

// mod: { exports:Set, importsOf:Map(targetRel -> Set(names)), nsImports:Map(alias->targetRel), edges:Set(targetRel), starFrom:Set(targetRel), body }
const mods = new Map()
const resolveSpec = (from, spec) => {
  if (!spec.startsWith('.')) return null // node: builtins / bare specifiers — out of scope
  const abs = resolve(dirname(from), spec)
  for (const cand of [abs, abs + '.mjs', abs + '.js']) if (existsSync(cand)) return rel(cand)
  return `MISSING:${spec}`
}

for (const f of files) {
  const body = stripComments(readFileSync(f, 'utf8'))
  const m = { exports: new Set(), importsOf: new Map(), nsImports: new Map(), edges: new Set(), starFrom: new Set(), body }

  for (const [, name] of body.matchAll(/^\s*export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm))
    m.exports.add(name)
  if (/^\s*export\s+default\b/m.test(body)) m.exports.add('default')
  for (const [, names, spec] of body.matchAll(/^\s*export\s*\{([^}]*)\}\s*(?:from\s*['"]([^'"]+)['"])?/gm)) {
    for (const piece of names.split(',').map(s => s.trim()).filter(Boolean)) {
      const [orig, alias] = piece.split(/\s+as\s+/).map(s => s.trim())
      m.exports.add(alias || orig)
      if (spec) { // re-export = a USE of orig in the target
        const t = resolveSpec(f, spec)
        if (t) { m.edges.add(t); if (!m.importsOf.has(t)) m.importsOf.set(t, new Set()); m.importsOf.get(t).add(orig) }
      }
    }
  }
  for (const [, spec] of body.matchAll(/^\s*export\s*\*\s*from\s*['"]([^'"]+)['"]/gm)) {
    const t = resolveSpec(f, spec); if (t) { m.edges.add(t); m.starFrom.add(t) }
  }
  for (const [, names, spec] of body.matchAll(/^\s*import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
    const t = resolveSpec(f, spec); if (!t) continue
    m.edges.add(t)
    if (!m.importsOf.has(t)) m.importsOf.set(t, new Set())
    for (const piece of names.split(',').map(s => s.trim()).filter(Boolean))
      m.importsOf.get(t).add(piece.split(/\s+as\s+/)[0].trim())
  }
  for (const [, alias, spec] of body.matchAll(/^\s*import\s*\*\s*as\s+([\w$]+)\s+from\s*['"]([^'"]+)['"]/gm)) {
    const t = resolveSpec(f, spec); if (!t) continue
    m.edges.add(t); m.nsImports.set(alias, t)
  }
  for (const [, dflt, spec] of body.matchAll(/^\s*import\s+([\w$]+)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"]([^'"]+)['"]/gm)) {
    const t = resolveSpec(f, spec); if (!t) continue
    m.edges.add(t)
    if (!m.importsOf.has(t)) m.importsOf.set(t, new Set())
    m.importsOf.get(t).add('default')
  }
  for (const [, spec] of body.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const t = resolveSpec(f, spec); if (t) { m.edges.add(t); m.starFrom.add(t) } // dynamic = conservative all-use
  }
  for (const [, spec] of body.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) {
    const t = resolveSpec(f, spec); if (t) m.edges.add(t) // side-effect import
  }
  mods.set(rel(f), m)
}

// reachability from entrypoints
const reachable = new Set()
const queue = [...mods.keys()].filter(k => isEntry(join(ROOT, k)))
while (queue.length) {
  const k = queue.pop()
  if (reachable.has(k)) continue
  reachable.add(k)
  const m = mods.get(k)
  if (m) for (const t of m.edges) if (mods.has(t)) queue.push(t)
}

// usage fold: for each (module, export) collect consumers
const rows = []
for (const [modKey, m] of mods) {
  if (isTest(join(ROOT, modKey)) || isInstrument(join(ROOT, modKey))) continue // audit prod surface only
  for (const ex of [...m.exports].sort()) {
    const consumers = { prod: [], test: [], instrument: [], ns: [] }
    for (const [otherKey, o] of mods) {
      if (otherKey === modKey) continue
      const named = o.importsOf.get(modKey)
      let uses = !!(named && named.has(ex))
      // namespace / star / dynamic: does any alias of modKey get member-accessed with ex, or escape?
      if (!uses) {
        for (const [alias, t] of o.nsImports) if (t === modKey) {
          if (new RegExp(`\\b${alias}\\s*\\.\\s*${ex}\\b`).test(o.body)) uses = true
          else if (new RegExp(`\\b${alias}\\b(?!\\s*\\.)`).test(o.body.replace(new RegExp(`import\\s*\\*\\s*as\\s+${alias}[^\\n]*`), ''))) { uses = true; consumers.ns.push(otherKey) }
        }
        if (!uses && o.starFrom.has(modKey)) { uses = true; consumers.ns.push(otherKey) }
      }
      if (!uses) continue
      const p = join(ROOT, otherKey)
      if (isTest(p)) consumers.test.push(otherKey)
      else if (isInstrument(p)) consumers.instrument.push(otherKey)
      else consumers.prod.push(otherKey)
    }
    let cls
    if (!reachable.has(modKey)) cls = 'UNREACHABLE-MODULE'
    else if (consumers.prod.length) cls = 'USED-PROD'
    else if (consumers.test.length) cls = 'USED-TEST-ONLY'
    else if (consumers.instrument.length) cls = 'USED-INSTRUMENT'
    else cls = 'UNUSED'
    const internal = new RegExp(`\\b${ex}\\b`, 'g')
    const internalUses = ex === 'default' ? 0 : Math.max(0, (m.body.match(internal) || []).length - 1)
    rows.push({ module: modKey, export: ex, class: cls, prod: consumers.prod.length, test: consumers.test.length,
                instrument: consumers.instrument.length, nsEscape: consumers.ns.length > 0, internalRefs: internalUses })
  }
}

rows.sort((a, b) => a.class.localeCompare(b.class) || a.module.localeCompare(b.module) || a.export.localeCompare(b.export))

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ generated: 'export-reachability.mjs', root: ROOT, modules: mods.size,
    reachable: reachable.size, entrypoints: [...mods.keys()].filter(k => isEntry(join(ROOT, k))).length, rows }, null, 2))
} else {
  const counts = {}
  for (const r of rows) counts[r.class] = (counts[r.class] || 0) + 1
  console.log(`modules=${mods.size} reachable=${reachable.size} exports-audited=${rows.length}`)
  console.log('class counts:', JSON.stringify(counts))
  console.log('')
  const pad = (s, n) => String(s).padEnd(n)
  console.log(pad('CLASS', 20), pad('MODULE', 26), pad('EXPORT', 28), 'prod/test/instr', 'ns-escape')
  for (const r of rows)
    console.log(pad(r.class, 20), pad(r.module, 26), pad(r.export, 28), pad(`${r.prod}/${r.test}/${r.instrument}`, 15), r.nsEscape ? 'YES' : '')
}
