// .js so plain node can load this file too — tools/pinnedtabs.test.mjs
// imports it directly. Vite is happy either way.
import { MANAGEMENT } from './roles.js'

const STOCK_ROLES = ['storekeeper', 'manager', 'gm', 'admin']

// Each role's bottom bar — the ONE place it is defined.
//
// The bar, the More menu and the landing screen used to decide this
// separately: Shell built the bar, More excluded duplicates with a
// hand-written list per role, and App picked the landing tab by its own
// rules. Moving a tab onto a bar meant three coordinated edits, and when
// one was missed an item appeared twice (the auditor's Counts and
// Variances were in both the bar and More) or a badge pointed at a tab
// that no longer held the thing it counted.
//
// Now: the bar comes from here; More hides anything that is on the bar;
// and a role lands on its FIRST tab. Change a role's tabs here and all
// three follow.
// RECORDING SALES IS FOR THE PEOPLE WHO SERVE (Chris, 6 November 2026).
// Store manager, manager and auditor no longer have the Sales page at
// either branch — not on the bar and not in More. They have Daily sales,
// which is what the job needs: the day's figures by department, for any
// past day, read-only.
//
// Why: the store manager was keying 168 OpenBar sales a quarter on
// behalf of Ikenna and Joseph, which is what made their entries
// impossible to tell apart. Removing the page removes the need for
// anyone to key another person's work at all.
//
// recordsSales and canRecordSales are still threaded through from Shell
// and are deliberately no longer consulted here — staff.can_record_sales
// grants nothing on its own any more. Left in place rather than ripped
// out so the change is one decision in one file.
// A LOGIN PINNED TO A FEW PAGES, whatever its role (staff.only_pages).
//
// Built for the demo logins, 18 December 2026. The HR demo has to be an
// admin because Payroll is gm/admin only -- and that handed it the whole
// admin surface: Store, Stock, Catalog, Sponsors, Staff accounts, Needs
// a look. Chris, watching a client walk through it: "HR should only see
// Payroll, Attendance and Staff Activity."
//
// Null or empty means behave exactly as the role says, which is every
// login that exists today. Nothing moves for anybody until a row sets
// it.
//
// Pinned pages become the bar itself rather than hiding behind More: a
// login with three pages has nothing to put under a More tab. Same
// reasoning as the housekeeper bar above.
const PINNED_LABELS = {
  payroll: 'Payroll', attendance: 'Attendance', activity: 'Staff activity',
  mypay: 'My pay', myweek: 'My week', dailysales: 'Daily sales',
  roomboard: 'Rooms', credit: 'Credit', recovery: 'Recovered',
  sales: 'Sales', store: 'Store', stock: 'Stock', supplies: 'Supplies',
  count: 'Counts',   // what the storekeeper and auditor bars call it catalog: 'Catalog', tillchecks: 'Till checks',
  variance: 'Variances', review: 'Needs a look', fix: 'Corrections',
  staffaccounts: 'Staff accounts', sponsors: 'Sponsors',
  staysettings: 'Stay settings', more: 'More',
}

// The pinned list, in the order it was written, keeping only keys that
// name a real page. An unknown key is dropped rather than drawn as a
// tab that leads nowhere.
export function pinnedTabs(onlyPages) {
  return (onlyPages || []).filter(k => PINNED_LABELS[k]).map(k => [k, PINNED_LABELS[k]])
}

export function tabsFor(role, { recordsSales = false, canRecordSales = false,
                                onlyPages = null } = {}) {
  const pinned = pinnedTabs(onlyPages)
  // Five fits a phone bar — the GM's is five. Beyond that the first
  // four keep the bar and the rest go under More, which is what every
  // unpinned role already does. Without this the Store demo, left with
  // eight pages after Chris took five off it, would have had eight tabs
  // across a 390px screen.
  // THREE and More, so a pinned bar is four wide — the width front desk
  // and bar already use. It was four and More, which made the Store
  // manager demo five across while the other demo logins were four, and
  // Chris asked for it to match: "Store Manager demo account should
  // have its menu squeezed let it like others."
  //
  // Which three is the order of the pinned list, so it is set per login
  // in the database and needs no code: Store, Stock, Counts on the bar,
  // Daily sales and the rest under More.
  if (pinned.length > 4) return [...pinned.slice(0, 3), ['more', 'More']]
  if (pinned.length) return pinned

  if (role === 'housekeeper') {
    // Housekeepers and laundry attendants hold supplies and record what they
    // use — that is the whole job, so Supplies is first and they land on it.
    // Stock is gone: supplies are kept apart from sale stock, so the Stock
    // page only held drinks and minimart goods they never touch. My pay comes
    // second.
    // No More tab: with two pages there is nothing to hide behind one, and
    // the version line sits at the foot of Supplies instead.
    // My pay is always here now (Chris, 24 October 2026). It used to
    // appear only once a GM had linked the login to a payroll employee,
    // so an unlinked person saw no page at all and had no way to tell
    // whether their pay was missing or the app was broken. The page
    // itself says when nothing is set up yet, which is an answer; a
    // missing tab is not.
    return [['supplies', 'Supplies'], ['mypay', 'My pay']]
  }
  if (role === 'manager') {
    // The manager runs the day. Daily sales first for the whole-branch
    // picture on arrival. Sales second: it opens on their default,
    // Reception, where the close of day and the room-charge approvals
    // box live — managers approve room charges, and previously had to go
    // More -> Sales -> Reception to see them. Then Rooms and Credit.
    // Counts stays in More: verifying adjusted counts is occasional, and
    // the pending badge still points them there.
    return [['dailysales', 'Daily sales'], ['roomboard', 'Rooms'],
            ['credit', 'Credit'], ['more', 'More']]
  }
  if (MANAGEMENT.includes(role)) {
    // GM and admin (managers are handled above): oversight of the whole
    // business across both branches. Daily sales first; Rooms and Credit;
    // then Recovered — money actually collected against old debt, which
    // is the daily question once Credit has told you who owes.
    // Variances swapped out to More on 6 November 2026 at Chris's
    // request: it is the deeper check rather than the daily one, and the
    // badge still carries anything waiting.
    // Sales (approvals, close of day) stays in More: front desk and
    // managers handle approvals day to day, the GM is the backstop.
    return [['dailysales', 'Daily sales'], ['roomboard', 'Rooms'], ['credit', 'Credit'],
            ['recovery', 'Recovered'], ['more', 'More']]
  }
  if (role === 'storekeeper') {
    // Receive and transfer, see what's on hand, count. Sales only if they
    // are assigned to a sales department.
    return [['store', 'Store'], ['stock', 'Stock'], ['count', 'Counts'],
            ['dailysales', 'Daily sales'], ['more', 'More']]
  }
  if (role === 'auditor') {
    // Ordered by the auditor's work: verify submitted counts (their one
    // sign-off, and where the alert points), investigate the variances
    // those counts reveal, review the day's sales, then History — every
    // edit and deletion at the branch, the evidence that shows tampering.
    // Stock moves to More, which auditors can now reach.
    // An auditor GM/admin has switched on for recording (staff.can_record_sales,
    // per person, not per role) also gets the Sales page.
    return [['count', 'Counts'], ['variance', 'Variances'], ['dailysales', 'Daily sales'],
            ['fix', 'History'], ['more', 'More']]
  }
  if (role === 'front_desk') {
    // Guests are the job: Rooms holds bookings, folios, payments and
    // checkout, so they land there rather than on Sales. Sales is second
    // (it opens on Reception — close of day, and they sell from the
    // minimart too). Credit third: they now handle guest balances and
    // the bar accounts not linked to a guest. Stock moves to More — they
    // can only look at it.
    return [['roomboard', 'Rooms'], ['sales', 'Sales'], ['credit', 'Credit'], ['more', 'More']]
  }
  if (role === 'bar') {
    // Selling is the whole job, so Sales stays first and they land on
    // it. Credit replaces Stock: they take credit all shift and chase
    // repayments, and it was buried in More — while Stock is read-only
    // for them and rarely needed mid-service.
    // Covers the restaurant too: Chef and Kitchen Assistant are 'bar'
    // defaulting to Restaurant, and the job has the same shape.
    return [['sales', 'Sales'], ['credit', 'Credit'], ['recovery', 'Recovered'], ['more', 'More']]
  }
  const t = [['sales', 'Sales']]
  if (STOCK_ROLES.includes(role)) t.push(['store', 'Store'])
  return [...t, ['stock', 'Stock'], ['more', 'More']]
}

// Where a role lands on sign-in: its first tab.
export const landingTabFor = (role, opts) => tabsFor(role, opts)[0][0]

// Which tab carries the "counts awaiting verification" badge: Counts if
// it's on this role's bar, otherwise More (where Counts then lives).
export const countBadgeTabFor = (role, opts) =>
  tabsFor(role, opts).some(([k]) => k === 'count') ? 'count' : 'more'
