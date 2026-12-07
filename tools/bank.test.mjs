// A wrong account number on a statement is somebody else's money, so
// the only thing worth testing here is that a branch we do not know
// gets nothing at all.
import { bankFor, bankRows } from '../src/lib/bank.js'

let pass = 0, fail = 0
const eq = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
}

const AWKA = '8fc1e8e4-0522-5142-9fed-a1d7f02c374d'
const NNEWI = '76218ba0-3263-544c-a1c5-d068c83e555d'

eq('Awka has an account', bankFor(AWKA),
  { name: 'HAVILAH SUITE LTD AWKA', number: '2005430045', bank: 'FCMB' })
eq('Awka prints three lines', bankRows(AWKA),
  [['Account name', 'HAVILAH SUITE LTD AWKA'],
   ['Account number', '2005430045'],
   ['Bank', 'FCMB']])

// The whole point of the file.
eq('Nnewi has none yet', bankFor(NNEWI), null)
eq('and prints nothing rather than Awka s', bankRows(NNEWI), [])
eq('an unknown branch prints nothing', bankRows('nonsense'), [])
eq('no branch at all prints nothing', bankRows(undefined), [])
eq('null prints nothing', bankRows(null), [])

console.log(`\nbank: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
