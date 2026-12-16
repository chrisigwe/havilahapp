// The bottom tab bar must not sit on top of a full-screen sheet.
//
// 16 December 2026: Chris filmed the Catalog item editor with the nav
// capsule drawn over "Save changes". index.css removes the overlap with
// one rule keyed on the signature every sheet already carries. That
// makes two things load-bearing, and neither is obvious from the file
// it lives in:
//
//   1. the rule itself, and the class name it hangs on;
//   2. that every full-screen overlay is written "fixed inset-0", not
//      spelled out some other way that the rule would never match.
//
// A new sheet written as "fixed top-0 left-0 right-0 bottom-0" would
// look identical and quietly bring the bug back. This fails instead.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

let pass = 0, fail = 0
const ok = (name) => { pass++; console.log(`  ok   ${name}`) }
const bad = (name, why) => { fail++; console.log(`  FAIL ${name} — ${why}`) }
const eq = (name, got, want) => got === want ? ok(name) : bad(name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)

const css = readFileSync('src/index.css', 'utf8')
const shell = readFileSync('src/components/Shell.jsx', 'utf8')

// 1. The rule is there, and it hides rather than merely moves the bar:
//    a bar slid off-screen still answers taps on iOS.
const rule = /body:has\(\.fixed\.inset-0\)\s+\.hv-tabbar\s*\{([^}]*)\}/.exec(css)
if (!rule) bad('the rule exists', 'no "body:has(.fixed.inset-0) .hv-tabbar" rule in src/index.css')
else {
  ok('the rule exists')
  const hidesIt = /display:\s*none/.test(rule[1])
  hidesIt
    ? ok('it hides the bar outright')
    : bad('it hides the bar outright', `rule body is "${rule[1].trim()}"`)
}

// 2. The class the rule hangs on is still the one Shell renders.
shell.includes('hv-tabbar')
  ? ok('Shell still renders .hv-tabbar')
  : bad('Shell still renders .hv-tabbar', 'the tab bar class was renamed; index.css did not follow')

// 3. Every full-bleed fixed overlay carries the signature.
function jsxFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...jsxFiles(p))
    else if (name.endsWith('.jsx')) out.push(p)
  }
  return out
}

// Every class list in the file: className="…" and className={`…`}.
const CLASS_LISTS = /className=(?:"([^"]*)"|\{`([^`]*)`\})/g
const SIDES = ['top-0', 'left-0', 'right-0', 'bottom-0']

const escapers = []
let sheets = 0
for (const file of jsxFiles('src')) {
  const text = readFileSync(file, 'utf8')
  for (const m of text.matchAll(CLASS_LISTS)) {
    const cls = (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, ' ')
    const has = (c) => new RegExp(`(^|\\s)${c.replace(/[[\]]/g, '\\$&')}(\\s|$)`).test(cls)
    if (!has('fixed')) continue
    if (has('inset-0')) { sheets++; continue }
    // Full-bleed written the long way, or as two axes: same element,
    // different words, and the rule would not see it.
    const fullBleed = SIDES.every(has) || (has('inset-x-0') && has('inset-y-0'))
    if (fullBleed) {
      const line = text.slice(0, m.index).split('\n').length
      escapers.push(`${file}:${line}`)
    }
  }
}

escapers.length === 0
  ? ok(`no full-screen overlay escapes the rule (${sheets} carry the signature)`)
  : bad('no full-screen overlay escapes the rule',
        `write these as "fixed inset-0": ${escapers.join(', ')}`)

// A floor, so the scan silently matching nothing cannot read as a pass.
sheets >= 40
  ? ok('the scan found the sheets it should')
  : bad('the scan found the sheets it should', `only ${sheets} matched; the scan is probably broken`)

console.log(`\nsheetnav: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
