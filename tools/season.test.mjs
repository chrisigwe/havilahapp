// A seasonal theme that cannot switch itself off is a theme the app
// wears in March. The date range IS the feature, so it is the thing
// with tests.
import { isChristmas } from '../src/lib/season.js'

let pass = 0, fail = 0
const eq = (name, got, want) => {
  if (got === want) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
}

eq('1 December, on', isChristmas('2026-12-01'), true)
eq('Christmas Day, on', isChristmas('2026-12-25'), true)
eq('Boxing Day, the last day', isChristmas('2026-12-26'), true)

// The whole point of the file.
eq('27 December, off', isChristmas('2026-12-27'), false)
eq('New Year, off', isChristmas('2026-12-31'), false)
eq('March, off', isChristmas('2027-03-14'), false)
eq('30 November, not yet', isChristmas('2026-11-30'), false)

// Any year, not just this one. A range hard-coded to 2026 would come
// back on in December 2027 and nobody would know why it had not.
eq('next year too', isChristmas('2027-12-10'), true)

// Rubbish in, theme off. A date that failed to load must not leave the
// app in an undefined dress.
eq('empty', isChristmas(''), false)
eq('null', isChristmas(null), false)
eq('undefined', isChristmas(undefined), false)
eq('not a date', isChristmas('December'), false)
eq('a timestamp is not a date string', isChristmas('2026-12-05T11:00:00Z'), false)

console.log(`\nseason: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
