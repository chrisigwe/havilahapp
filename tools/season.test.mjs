// A seasonal theme that cannot switch itself off is a theme the app
// wears in March. The date range IS the feature, so it is the thing
// with tests.
import { isChristmas, easterSunday, isEaster, seasonFor, greetingFor } from '../src/lib/season.js'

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


// ---------------------------------------------------------------
// EASTER. It moves, so the arithmetic is the thing being tested.
// ---------------------------------------------------------------

// Four years anybody can check against a calendar. If the computus is
// wrong these are what say so, not the window around it.
eq('Easter 2024', easterSunday(2024), '2024-03-31')
eq('Easter 2025', easterSunday(2025), '2025-04-20')
eq('Easter 2026', easterSunday(2026), '2026-04-05')
eq('Easter 2027', easterSunday(2027), '2027-03-28')
// The two ends of the five-week swing, which is the part a hard-coded
// date would get wrong first.
eq('Easter 2038 is the latest it can fall', easterSunday(2038), '2038-04-25')
eq('Easter 2035 is early', easterSunday(2035), '2035-03-25')

// The Nigerian holiday: Good Friday and Easter Monday, and the
// weekend between. Easter 2027 is Sunday 28 March.
eq('Thursday before, off', isEaster('2027-03-25'), false)
eq('Good Friday, on', isEaster('2027-03-26'), true)
eq('Holy Saturday, on', isEaster('2027-03-27'), true)
eq('Easter Sunday, on', isEaster('2027-03-28'), true)
eq('Easter Monday, on', isEaster('2027-03-29'), true)
eq('the Tuesday after, off', isEaster('2027-03-30'), false)

// A different year, with Easter in April rather than March: the window
// has to follow the feast and not a month.
eq('Good Friday 2025', isEaster('2025-04-18'), true)
eq('Easter Monday 2025', isEaster('2025-04-21'), true)
eq('the Tuesday after, 2025', isEaster('2025-04-22'), false)

// Easter crossing the end of a month, which is where date arithmetic
// done with string slicing goes wrong. Easter 2032 is Sunday 28 March,
// so Good Friday is 26 March; 2035 is 25 March, so Good Friday is the
// 23rd and the window stays inside March.
eq('Good Friday 2032', isEaster('2032-03-26'), true)
eq('Good Friday 2035', isEaster('2035-03-23'), true)
eq('the Thursday before, 2035', isEaster('2035-03-22'), false)

// Rubbish in, theme off — the same contract as Christmas.
eq('easter: empty', isEaster(''), false)
eq('easter: null', isEaster(null), false)
eq('easter: not a date', isEaster('Easter'), false)

// One class or none, never two, and nothing left over in between.
eq('December picks Christmas', seasonFor('2026-12-05'), 'xmas')
eq('Good Friday picks Easter', seasonFor('2027-03-26'), 'easter')
eq('an ordinary Tuesday picks nothing', seasonFor('2027-06-15'), '')
eq('27 December picks nothing', seasonFor('2026-12-27'), '')
eq('the greeting follows', greetingFor('2026-12-05'), 'Merry Christmas')
eq('the greeting follows at Easter', greetingFor('2027-03-28'), 'Happy Easter')
eq('and says nothing otherwise', greetingFor('2027-06-15'), '')

console.log(`\nseason: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
