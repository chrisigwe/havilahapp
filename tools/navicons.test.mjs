// Every tab in the nav must have an icon.
//
// Chris, 2 December 2026: "sponsor page doesn't have an icon."
//
// NavIcon ends `if (!path) return null` — a key it does not know draws
// nothing at all, no warning, no gap in the console. So when a page is
// renamed and its key changes (organizations -> sponsors), the icon does
// not break loudly, it just quietly stops being there, and the row sits
// in the sidebar with a blank where every neighbour has a picture.
//
// This reads the real key lists out of the real files, so the next
// rename either brings its icon along or fails here.
import { readFileSync } from 'fs'

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')

// The icons NavIcon can actually draw: the keys of PATHS, which is the
// object every lookup falls back to (FILLED is only the active state).
const icons = new Set(
  [...read('src/components/NavIcon.jsx')
      .split('const FILLED')[0]
      .matchAll(/^ {2}([a-z_]+):/gm)].map(m => m[1])
)

// Every key that gets rendered with <NavIcon tab={...} />: the More list
// and the bottom-bar/sidebar tabs.
const keys = new Set([
  ...[...read('src/pages/More.jsx').matchAll(/key: '([a-z_]+)'/g)].map(m => m[1]),
  // A tab is a ['key', 'Label'] pair, and every label is capitalised.
  // The capital is what tells them apart from the role lists in the
  // same file, which are lowercase throughout: ['storekeeper',
  // 'manager', ...] is who may see a tab, not a tab.
  ...[...read('src/lib/tabs.js').matchAll(/\['([a-z_]+)',\s*'[A-Z]/g)].map(m => m[1]),
])

let fail = 0
for (const k of [...keys].sort()) {
  if (icons.has(k)) console.log(`  ok   ${k}`)
  else { fail++; console.log(`  FAIL ${k} — no icon in NavIcon, the row will draw nothing`) }
}

console.log(`\nnavicons: ${keys.size - fail} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
