// FOLDING A LONG LIST OF DAYS (Chris, 29 October 2026).
//
// Every day-grouped list in the app grew one row per day for ever.
// Corrections reaches back six months — a hundred and eighty headings
// to scroll past to reach March. A finished month does not need a row
// each; it needs one row that opens.
//
// The rule: the month in progress still shows its days, because that is
// the part anyone is actually working in. A month that has ended folds
// into one row. A year that has ended folds into one row of months.
//
// Pure: takes [day, items][] and returns nodes. No React, so it can be
// tested on its own and cannot drift between the screens that use it.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
                'July', 'August', 'September', 'October', 'November', 'December']

// '2026-03' -> 'March 2026'
export function monthLabel(ym) {
  const [y, m] = String(ym).split('-')
  return `${MONTHS[Number(m) - 1] || m} ${y}`
}

// foldCurrentMonth (Chris, 29 November 2026): the month in progress is
// normally left loose, because it is the part anyone is working in. On
// a page read as a history rather than worked in -- an organisation's
// draws, where November is forty rows nobody is editing -- it should
// fold like any other month. It is a per-screen option, not a change
// to the rule, because Corrections and Store really are worked in.
//
// The current month's node carries current: true so the screen can
// start it OPEN. Folded away by default it would hide today's work.
export function foldDays(byDay, today, { foldCurrentMonth = false } = {}) {
  const curMonth = String(today).slice(0, 7)
  const curYear = String(today).slice(0, 4)
  const loose = []
  const months = new Map()                 // '2026-09' -> day nodes
  const years = new Map()                  // '2025'    -> Map(ym -> day nodes)

  for (const [day, items] of (byDay || [])) {
    const d = String(day)
    const ym = d.slice(0, 7), y = d.slice(0, 4)
    const node = { kind: 'day', key: d, label: d, items }
    if (ym === curMonth && !foldCurrentMonth) { loose.push(node); continue }
    if (ym === curMonth) {
      if (!months.has(ym)) months.set(ym, [])
      months.get(ym).push(node); continue
    }
    if (y === curYear) {
      if (!months.has(ym)) months.set(ym, [])
      months.get(ym).push(node); continue
    }
    if (!years.has(y)) years.set(y, new Map())
    const mm = years.get(y)
    if (!mm.has(ym)) mm.set(ym, [])
    mm.get(ym).push(node)
  }

  const desc = (a, b) => String(b.key).localeCompare(String(a.key))
  const monthNode = (ym, kids) => ({
    kind: 'month', key: ym, label: monthLabel(ym),
    current: ym === curMonth,
    children: [...kids].sort(desc),
    days: kids.length,
    items: kids.flatMap(k => k.items),
  })

  const out = [...loose].sort(desc)
  out.push(...[...months.entries()].map(([ym, kids]) => monthNode(ym, kids)).sort(desc))
  out.push(...[...years.entries()].map(([y, mm]) => {
    const kids = [...mm.entries()].map(([ym, ds]) => monthNode(ym, ds)).sort(desc)
    return { kind: 'year', key: y, label: y, children: kids,
             days: kids.reduce((t, k) => t + k.days, 0),
             items: kids.flatMap(k => k.items) }
  }).sort(desc))
  return out
}
