// Folding a long list of days. Five screens share this -- Credit,
// Recovery, Corrections, Store and Sponsors -- and until 29 November
// 2026 nothing tested it, so a change for one screen could quietly
// reorder another's history.
//
// The rule: the month in progress shows its days, a finished month
// folds into one row, a finished YEAR folds into one row of months.
// foldCurrentMonth is the per-screen exception, for a page that is
// read rather than worked in.
import { foldDays, monthLabel } from '../src/lib/datefold.js'

let pass = 0, fail = 0
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g === w) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}\n       got  ${g}\n       want ${w}`) }
}
const shape = ns => ns.map(n => [n.kind, n.key])
// Every day given must still be reachable, whatever the folding.
const leaves = (ns) => ns.flatMap(n =>
  n.kind === 'day' ? [n.key] : leaves(n.children))

const DAYS = [
  ['2026-11-28', [{ a: 1 }]],
  ['2026-11-27', [{ a: 2 }]],
  ['2026-10-06', [{ a: 3 }]],
  ['2026-09-14', [{ a: 4 }]],
  ['2025-12-31', [{ a: 5 }]],
  ['2025-03-02', [{ a: 6 }]],
]
const TODAY = '2026-11-29'

eq('month label', monthLabel('2026-09'), 'September 2026')

const plain = foldDays(DAYS, TODAY)
eq('November is loose, finished months fold, last year folds to one row',
   shape(plain),
   [['day', '2026-11-28'], ['day', '2026-11-27'],
    ['month', '2026-10'], ['month', '2026-09'], ['year', '2025']])
eq('nobody is lost', leaves(plain).sort(),
   ['2025-03-02', '2025-12-31', '2026-09-14', '2026-10-06',
    '2026-11-27', '2026-11-28'])

const folded = foldDays(DAYS, TODAY, { foldCurrentMonth: true })
eq('with the option, November folds like the rest',
   shape(folded),
   [['month', '2026-11'], ['month', '2026-10'], ['month', '2026-09'],
    ['year', '2025']])
eq('and still loses nobody', leaves(folded).sort(),
   ['2025-03-02', '2025-12-31', '2026-09-14', '2026-10-06',
    '2026-11-27', '2026-11-28'])
// The flag the screen reads to start it open. A folded current month
// that started closed would hide today's work behind a tap.
eq('only the current month is marked current',
   folded.map(n => [n.key, !!n.current]),
   [['2026-11', true], ['2026-10', false], ['2026-09', false], ['2025', false]])
eq('a month inside a finished year is never current',
   foldDays([['2025-11-04', [{}]]], TODAY, { foldCurrentMonth: true })[0]
     .children.map(m => !!m.current),
   [false])
eq('newest first, inside a month too',
   foldDays([['2026-10-02', [{}]], ['2026-10-30', [{}]]], TODAY)[0]
     .children.map(d => d.key),
   ['2026-10-30', '2026-10-02'])
eq('nothing at all', foldDays([], TODAY), [])
eq('undefined is not a crash', foldDays(undefined, TODAY), [])

console.log(`\ndatefold: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
