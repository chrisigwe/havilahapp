// A BRANCH TEMPLATE MAY CHANGE COLOURS. IT MAY NOT CHANGE ANYTHING ELSE.
//
// The same rule the seasons live under (tools/seasoncss.test.mjs), for
// the same reason. There the cause was one declaration --
// `.xmas .hv-nav { position: relative }` -- which stopped the header
// sticking for the whole of December while nothing failed; it just
// came apart. A branch template is worse placed than a season: a
// season is wrong for everyone at once and somebody says so, while a
// template is wrong only on a branch nobody is watching.
//
// Chris, 19 December 2026, asked whether the demo could look different
// "without breaking anything in the Havilah App". These are the terms
// on which the answer is yes.
import { readFileSync } from 'fs'

let pass = 0, fail = 0
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g === w) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}\n       got  ${g}\n       want ${w}`) }
}

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const body = strip(css)

// ---------- Havilah's palette, pinned ----------
//
// These are the values every Havilah screen has rendered from. A
// template cannot reach them -- but an edit to the @theme block can,
// and that edit would repaint both branches at once. If this fails,
// that is the question to answer, not the test to update.
const theme = /@theme\s*\{([^}]*)\}/.exec(body)
eq('the @theme block is still there', !!theme, true)
const vars = Object.fromEntries([...theme[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)]
  .map(m => [m[1], m[2].trim()]))
eq('Havilah background', vars['--color-bg'], '#101613')
eq('Havilah surface', vars['--color-surface'], '#1b241f')
eq('Havilah raise', vars['--color-raise'], '#243029')
eq('Havilah line', vars['--color-line'], '#2c3a32')
eq('Havilah ink', vars['--color-ink'], '#ede9dc')
eq('Havilah dim', vars['--color-dim'], '#96a49b')
eq('Havilah amber', vars['--color-amber'], '#e8a13d')
eq('Havilah amber-deep', vars['--color-amber-deep'], '#b97e2b')
eq('Havilah leaf', vars['--color-leaf'], '#7fb08a')
eq('Havilah clay', vars['--color-clay'], '#d96c5a')

// ---------- what a template is allowed to say ----------
const rules = [...body.matchAll(/([^{}]*data-template[^{}]*)\{([^}]*)\}/g)]
eq('at least one template is defined', rules.length > 0, true)

for (const [, selector, decls] of rules) {
  const sel = selector.trim().replace(/\s+/g, ' ')

  // Scoped to the root element itself. A descendant selector would let
  // a template reach inside a page and move something.
  eq(`"${sel}" dresses the root and nothing inside it`,
     /^html\[data-template="[a-z0-9-]+"\]$/.test(sel), true)

  const props = [...decls.matchAll(/([\w-]+)\s*:/g)].map(m => m[1])
  const notAColour = props.filter(p => !p.startsWith('--color-'))
  eq(`"${sel}" sets colour variables only`, notAColour, [])
  eq(`"${sel}" sets something`, props.length > 0, true)

  // Every name it sets must be one Havilah already defines, or it is
  // a variable no page reads -- a palette with a typo in it.
  const unknown = props.filter(p => !(p in vars))
  eq(`"${sel}" names no variable the app does not have`, unknown, [])
}

// ---------- the default direction ----------
// Havilah must not be a template. The moment it is written as one, an
// unset branch stops being Havilah by definition and starts being
// Havilah by configuration, which is the whole difference.
eq('Havilah is not itself a template', /data-template="havilah"/.test(body), false)

console.log(`\napptheme: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
