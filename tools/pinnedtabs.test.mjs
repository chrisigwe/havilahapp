// A login pinned to a few pages (staff.only_pages) must get those pages
// and nothing else — on the bar, in More, and on the page it lands on.
//
// 18 December 2026: the HR demo login has to be an admin, because
// Payroll is gm/admin only. That handed a prospective client the whole
// admin surface. The pinning fixes that, and these tests hold the two
// halves that matter: pinned logins are narrowed, and every login
// WITHOUT pinning is completely unaffected.
import { tabsFor, pinnedTabs, landingTabFor } from '../src/lib/tabs.js'

let pass = 0, fail = 0
const ok  = n => { pass++; console.log(`  ok   ${n}`) }
const bad = (n, w) => { fail++; console.log(`  FAIL ${n} — ${w}`) }
const eq  = (n, got, want) => JSON.stringify(got) === JSON.stringify(want)
  ? ok(n) : bad(n, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)

const HR = ['payroll', 'attendance', 'activity']

eq('the HR demo gets exactly its three pages',
   tabsFor('admin', { onlyPages: HR }).map(([k]) => k), HR)
eq('and they are labelled for a human',
   tabsFor('admin', { onlyPages: HR }).map(([, l]) => l),
   ['Payroll', 'Attendance', 'Staff activity'])
eq('no More tab — three pages have nothing to hide behind one',
   tabsFor('admin', { onlyPages: HR }).some(([k]) => k === 'more'), false)
eq('it lands on the first of them',
   landingTabFor('admin', { onlyPages: HR }), 'payroll')
eq('order is the order written', pinnedTabs(['credit', 'payroll']).map(([k]) => k),
   ['credit', 'payroll'])
eq('a key naming no page is dropped, not drawn',
   pinnedTabs(['payroll', 'nonsense']).map(([k]) => k), ['payroll'])

// Overflow: a long pinned list keeps a phone bar usable, and never goes
// wider than FOUR — the width front desk and bar already use. The Store
// manager demo was five across while every other demo login was four.
const STORE = ['store','stock','count','dailysales','supplies','myweek','mypay','fix']
eq('a long list keeps three and adds More',
   tabsFor('storekeeper', { onlyPages: STORE }).map(([k]) => k),
   ['store', 'stock', 'count', 'more'])
eq('exactly four all fit, with no More',
   tabsFor('storekeeper', { onlyPages: STORE.slice(0, 4) }).map(([k]) => k),
   STORE.slice(0, 4))
eq('no pinned bar is ever wider than four',
   [2, 3, 4, 5, 8].every(n => tabsFor('storekeeper',
     { onlyPages: STORE.slice(0, n) }).length <= 4), true)
eq('and it still lands on the first one',
   landingTabFor('storekeeper', { onlyPages: STORE }), 'store')

// The half that protects everybody else: without only_pages, nothing
// about any role changes.
const unpinned = r => JSON.stringify(tabsFor(r))
for (const role of ['gm', 'admin', 'bar', 'front_desk', 'storekeeper',
                    'manager', 'auditor', 'housekeeper']) {
  const nullish = JSON.stringify(tabsFor(role, { onlyPages: null }))
  const empty   = JSON.stringify(tabsFor(role, { onlyPages: [] }))
  if (nullish === unpinned(role) && empty === unpinned(role)) ok(`${role} is untouched`)
  else bad(`${role} is untouched`, 'pinning changed a role that has none')
}

console.log(`\npinnedtabs: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
