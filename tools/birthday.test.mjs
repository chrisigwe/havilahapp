// The banner's sentence. Plural names are where a greeting like this
// goes wrong, and it is read by everyone at the branch, all day.
import { calledBy, withoutStaffTag, nameOf, joinNames, birthdayLine } from '../src/lib/birthday.js'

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

// Staff nobody knows by their full name are greeted by their AKA, which
// is the name their credit account carries — so it arrives tagged.
eq('the ledger tag comes off', withoutStaffTag('Manager Jeff (staff)'), 'Manager Jeff')
eq('tagged in capitals', withoutStaffTag('Excel (STAFF)'), 'Excel')
eq('no tag to take off', withoutStaffTag('Excel'), 'Excel')
eq('a tag and nothing else', withoutStaffTag('(staff)'), '')
eq('no aka at all', withoutStaffTag(null), '')

// An AKA is used whole. Cutting it to a first name would greet
// "Manager Jeff" as "Manager".
eq('an aka is not shortened', nameOf({ full_name: 'OKEKE, JEFFERSON', aka: 'Manager Jeff (staff)' }), 'Manager Jeff')
eq('no aka falls back to the record', nameOf({ full_name: 'ONWUDIOFU, SEBASTIAN CHINEDU', aka: null }), 'Sebastian')
eq('a blank aka falls back too', nameOf({ full_name: 'Kate Nwosu', aka: '   ' }), 'Kate')
eq('an aka of only the tag falls back', nameOf({ full_name: 'Kate Nwosu', aka: '(staff)' }), 'Kate')
eq('the old bare-name shape still works', nameOf('JOSEPH EZE'), 'Joseph')
eq('nothing at all', nameOf(null), '')

// Mixed rows, which is what a day with two birthdays actually sends.
eq('an aka and a full name together',
   joinNames([{ full_name: 'OKEKE, JEFFERSON', aka: 'Manager Jeff (staff)' },
              { full_name: 'Kate Nwosu', aka: null }]),
   'Manager Jeff and Kate')
eq('the line, from rows',
   birthdayLine([{ full_name: 'OKEKE, JEFFERSON', aka: 'Manager Jeff (staff)' }]),
   'Happy Birthday, Manager Jeff!')

eq('the whole line', birthdayLine(['Kate Nwosu']), 'Happy Birthday, Kate!')
eq('two of them', birthdayLine(['Kate Nwosu', 'Joseph Eze']), 'Happy Birthday, Kate and Joseph!')
// Nobody's birthday: the banner must render nothing rather than
// "Happy Birthday, !"
eq('nobody', birthdayLine([]), '')
eq('nobody, no list', birthdayLine(null), '')

console.log(`\nbirthday: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
