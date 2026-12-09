// Calendar-date arithmetic, pure and import-free so node can test it.
// Re-exported from format.js, so every existing import site is
// unchanged.
//
// Done ENTIRELY IN UTC, so no device timezone can shift the result. An
// earlier addDays parsed the date at LOCAL midnight and then converted
// to UTC to print it — on a Lagos phone (UTC+1) local midnight is 23:00
// the previous day in UTC, so every call came back one day EARLY:
// addDays('2026-10-05', 1) returned '2026-10-05'. That made the default
// check-out on every new booking the same day as check-in, and
// shortened the "rooms sold this month" window by a day. It only showed
// on UTC+ devices, which is why testing in UTC never caught it.
export const addDays = (iso, n) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

// Walking a date picker forward or back a day at a time, never past a
// ceiling (Chris, 17 November 2026 — "next and previous buttons for
// easy moving through dates").
//
// Shared by the Credit and Recovered pickers so the two cannot disagree
// about what "next" means at the boundary. An empty date steps nowhere:
// there is no day to move from until one is chosen.
// The ceiling stops you going FURTHER forward; it never traps you. A
// date already past it — typed by hand, or left over from a device
// whose clock was wrong — must still step backwards, or the arrows go
// dead and the only way out is the calendar.
//
// `min` is the same idea at the other end, added 9 December 2026 for the
// Sales page, where how far back you may post is a real limit and not a
// preference: a staff member gets STAFF_BACKDATE_DAYS, everyone is
// stopped at the opening balance date. It is deliberately symmetric,
// including the not-trapping part — a date already BELOW the floor must
// still step forward, or a page that loads on a stale date has two dead
// arrows instead of one.
export const stepDate = (iso, by, max, min) => {
  if (!iso) return iso
  const next = addDays(iso, by)
  if (max && by > 0 && next > max) return iso
  if (min && by < 0 && next < min) return iso
  return next
}

// The same, a month at a time, on 'YYYY-MM'. Day-of-month is pinned to
// the 1st before stepping, so going back from the 31st cannot land on a
// month that has no 31st and roll into the next one.
export const stepMonth = (ym, by, max) => {
  if (!ym) return ym
  const [y, m] = String(ym).slice(0, 7).split('-').map(Number)
  const next = new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7)
  if (max && by > 0 && next > max) return ym
  return next
}
