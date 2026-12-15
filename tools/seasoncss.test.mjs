// A SEASONAL THEME MAY CHANGE COLOURS. IT MAY NOT CHANGE LAYOUT.
//
// Written for Christmas; generalised on 15 December 2026 when Easter
// was added. The class list comes from src/lib/season.js, so a season
// added there without a guard here fails this file rather than
// slipping past it — the whole value of this test is that it covers
// the theme nobody has written yet.
//
// Chris, 2 December 2026: "Staff of the month banner is detached from
// the header."
//
// The cause was one declaration: `.xmas .hv-nav { position: relative }`,
// added so a ribbon could be hung off ::after. .hv-nav is
// `position: sticky`, so that override stopped the header sticking for
// the whole of December, while the banner — sticky at top:
// var(--hv-bar) — went on pinning and floated in mid-air with the sales
// list sliding behind it. Nothing failed; it just came apart.
//
// So: under .xmas, a rule that targets an element already on the page
// may set colour and nothing else. A ::before/::after rule is exempt,
// because that element does not exist until the theme creates it and it
// cannot reposition anything that was already there.
import { readFileSync } from 'fs'

// Comments are stripped FIRST. Left in, they ride along into the
// selector text and the declaration list, and a comment that merely
// mentions ::after would exempt the real rule beneath it — the guard
// would pass by explaining itself.
const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')

// What a theme is allowed to say about an element that already exists.
const ALLOWED = /^(--|background$|background-color$|background-image$|color$|border(-(top|right|bottom|left))?-color$|outline-color$|box-shadow$|fill$|stroke$)/

const season = readFileSync(new URL('../src/lib/season.js', import.meta.url), 'utf8')
const listed = (season.match(/export const SEASON_CLASSES\s*=\s*\[([^\]]*)\]/) || [, ''])[1]
const CLASSES = [...listed.matchAll(/'([^']+)'/g)].map(m => m[1])
if (!CLASSES.length) { console.log('seasoncss: SEASON_CLASSES not found in season.js'); process.exit(1) }
console.log(`guarding: ${CLASSES.map(c => '.' + c).join(' ')}`)

let rules = []
for (const cls of CLASSES) {
  const found = [...css.matchAll(new RegExp(`(^|\\})\\s*([^{}]*\\.${cls}[^{}]*)\\{([^}]*)\\}`, 'gm'))]
  if (!found.length) { console.log(`  FAIL .${cls} is a season in season.js with no rules in index.css`); process.exit(1) }
  rules = rules.concat(found)
}

let fail = 0
for (const [, , selRaw, body] of rules) {
  const sel = selRaw.trim().replace(/\s+/g, ' ')
  if (/::(before|after)/.test(sel)) { console.log(`  skip ${sel} — a pseudo-element the theme itself creates`); continue }
  const bad = body
    .split(';')
    .map(d => d.split(':')[0].trim())
    .filter(Boolean)
    .filter(prop => !ALLOWED.test(prop))
  if (bad.length) {
    fail++
    console.log(`  FAIL ${sel} — sets ${bad.join(', ')}; a theme may only set colour on an element that already exists`)
  } else {
    console.log(`  ok   ${sel}`)
  }
}

console.log(`\nseasoncss: ${rules.length - fail} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
