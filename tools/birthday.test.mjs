// The banner's sentence. Plural names are where a greeting like this
// goes wrong, and it is read by everyone at the branch, all day.
import { calledBy, joinNames, birthdayLine } from '../src/lib/birthday.js'

let pass = 0, fail = 0
const eq = (name, got, want) => {
  if (got === want) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
}

// People are greeted by what they are called, not by a payroll record.
eq('a plain name', calledBy('Kate Nwosu'), 'Kate')
eq('one word', calledBy('Ikenna'), 'Ikenna')
eq('surname first, with a comma', calledBy('ONWUDIOFU, SEBASTIAN CHINEDU'), 'Sebastian')
eq('all caps does not shout', calledBy('JOSEPH EZE'), 'Joseph')
eq('a title stays with the name it came with', calledBy('Mr Hillary Ezeilo'), 'Mr')
eq('spare spaces', calledBy('   Chidera   Obi  '), 'Chidera')
eq('nothing', calledBy(''), '')
eq('null', calledBy(null), '')

// One, two, many — three different sentences.
eq('one', joinNames(['Kate Nwosu']), 'Kate')
eq('two take "and", not a comma', joinNames(['Kate Nwosu', 'Joseph Eze']), 'Kate and Joseph')
eq('three', joinNames(['Kate Nwosu', 'Joseph Eze', 'Chidera Obi']), 'Kate, Joseph and Chidera')
eq('five', joinNames(['A x', 'B x', 'C x', 'D x', 'E x']), 'A, B, C, D and E')
eq('empty list', joinNames([]), '')
eq('no list at all', joinNames(undefined), '')
// A blank name in the list must not leave a dangling comma.
eq('a blank among them', joinNames(['Kate Nwosu', '', 'Joseph Eze']), 'Kate and Joseph')

eq('the whole line', birthdayLine(['Kate Nwosu']), 'Happy Birthday, Kate!')
eq('two of them', birthdayLine(['Kate Nwosu', 'Joseph Eze']), 'Happy Birthday, Kate and Joseph!')
// Nobody's birthday: the banner must render nothing rather than
// "Happy Birthday, !"
eq('nobody', birthdayLine([]), '')
eq('nobody, no list', birthdayLine(null), '')

console.log(`\nbirthday: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
