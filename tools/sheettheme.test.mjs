// A template may change how a sheet LOOKS and nothing else.
//
// Chris, 19 December 2026: "Can the HyTek App Demo use a different
// template without breaking anything in the Havilah App?" It can, on
// one condition -- that Havilah is the DEFAULT and the demo is the
// exception that has to ask for itself. Then a missing column, a typo
// or a branch nobody configured all land on the statement Havilah has
// always printed, and no demo setting can reach a Havilah invoice.
//
// This file is what holds that true. It pins Havilah's ink to the
// values it has had since the sheets were written, so any future
// template work that would restyle the live statement fails here
// before it reaches a university.
import { themeFor, sponsorStatementPdf } from '../src/lib/pdfSheet.js'

let pass = 0, fail = 0
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g === w) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}\n       got  ${g}\n       want ${w}`) }
}

// ---------- Havilah's ink, pinned ----------
// These are the literal values from the day the sheets were written.
// If a change makes this fail, the live statement is about to look
// different: that is the question to answer, not the test to edit.
const HAVILAH = { ink: [17, 17, 17], soft: [95, 95, 95],
                  rule: [170, 170, 170], band: [238, 238, 238],
                  // Null on purpose: these are what a template may add,
                  // and Havilah adds none of them, so its masthead and
                  // closing figure are drawn by the original code.
                  headFill: null, headOn: null, bandOn: null }
eq('Havilah ink is what it has always been', themeFor('havilah'), HAVILAH)

// ---------- everything unset or unknown IS Havilah ----------
for (const [what, v] of [['nothing', undefined], ['null', null], ['empty', ''],
                         ['a name nobody knows', 'nonsense'],
                         ['a number', 0], ['false', false],
                         ['the wrong case', 'HAVILAH']]) {
  eq(`${what} gives the Havilah sheet`, themeFor(v), HAVILAH)
}

// ---------- the demo has to ask, and gets something different ----------
const hytek = themeFor('hytek')
eq('hytek is a theme of its own', hytek.ink !== HAVILAH.ink, true)
eq('and its ink really differs', JSON.stringify(hytek.ink) !== JSON.stringify(HAVILAH.ink), true)
eq('upper case still finds it', themeFor('HyTek'), hytek)
for (const k of ['ink', 'soft', 'rule', 'band']) {
  eq(`every theme defines ${k}`, Array.isArray(hytek[k]), true)
}
eq('Havilah asks for no banded masthead', themeFor('havilah').headFill, null)
eq('the demo does', Array.isArray(hytek.headFill), true)

// ---------- and the sheet actually obeys it ----------
// A PDF carries a creation date and a file id, which differ between
// two documents made a moment apart. Everything else is the drawing.
const drawing = (s) => String(s)
  .replace(/\/CreationDate\s*\([^)]*\)/g, '')
  .replace(/\/ID\s*\[[^\]]*\]/g, '')

const sheet = async (theme) => {
  const doc = await sponsorStatementPdf({
    theme, business: 'Test Ltd', branchName: 'Awka', accountName: 'An account',
    paidTotal: 100000, drawnTotal: 94000, balance: 6000,
    paidIn: [{ date: '2026-12-01', method: 'Transfer', note: 'deposit', amount: 100000 }],
    groups: [{ dates: '9 Dec - 11 Dec', guest: 'Mrs Dipeolu Selimot', roomNo: '204',
               nights: 2, total: 94000,
               lines: [{ label: 'Accommodation - 2 nights', amount: 90000 },
                       { label: 'Service charge - 2 nights', amount: 4000 }] }],
  })
  return drawing(doc.output())
}

const plain = await sheet(undefined)
eq('an unset template draws exactly the Havilah sheet', await sheet('havilah') === plain, true)
eq('and so does a name nobody knows', await sheet('nonsense') === plain, true)
eq('the demo template draws a different sheet', await sheet('hytek') !== plain, true)

console.log(`\nsheettheme: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
