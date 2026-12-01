// The line that quoted a price nobody charges (Nnewi, 28 Nov 2026).
import { partOnCreditNote, partOnCreditShort } from '../src/lib/credittext.js'

let pass = 0, fail = 0
const eq = (name, got, want) => {
  if (got === want) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`) }
}
const money = n => 'N' + Number(n).toLocaleString('en-NG')

// The real one: 16 bottles at N500 is N8,000, of which N1,500 went on
// credit after N5,500 POS and N1,000 cash at the counter.
eq('the Aquafina line',
   partOnCreditNote(16, 500, 1500, money),
   'N1,500 on credit of N8,000 · the rest was paid at the time')
eq('and its short form',
   partOnCreditShort(16, 500, 1500, money),
   'of N8,000, rest paid at the time')

// Wholly on credit says nothing. Explaining the ordinary case on every
// line is how people stop reading the lines that matter.
eq('a sale wholly on credit', partOnCreditNote(16, 500, 8000, money), null)
eq('one item wholly on credit', partOnCreditNote(1, 500, 500, money), null)

// Nothing to divide by, nothing to say.
eq('no quantity', partOnCreditNote(0, 500, 1500, money), null)
eq('no price', partOnCreditNote(16, 0, 1500, money), null)
eq('no credit', partOnCreditNote(16, 500, 0, money), null)
eq('nulls throughout', partOnCreditNote(null, null, null, money), null)

// Figures arriving as text, which is what a database row gives.
eq('strings from the database',
   partOnCreditNote('16.00', '500.00', '1500.00', money),
   'N1,500 on credit of N8,000 · the rest was paid at the time')

// Kobo. A sale of 3 × 333.33 is 999.99, and 999.99 against 999.99 is
// not a part payment — it is rounding, and must stay silent.
eq('rounding is not a part payment',
   partOnCreditNote(3, 333.33, 999.99, money), null)
// The sale total is printed as it computes, to the kobo. Rounding it
// to a friendlier figure would make the line disagree with the receipt.
eq('a real part payment in kobo',
   partOnCreditNote(3, 333.33, 500, money),
   'N500 on credit of N999.99 · the rest was paid at the time')

console.log(`\ncredittext: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
