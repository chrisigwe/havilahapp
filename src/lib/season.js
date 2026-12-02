// Christmas, and the date it stops.
//
// Chris, 2 December 2026: "Give the app an Xmas look and feel."
//
// A DATE RANGE, not a setting. A seasonal theme behind a switch is one
// somebody has to remember to turn off, and nobody does — the app would
// still be wearing a ribbon in March. This ends by itself on the 27th.
//
// Pure and import-free so node can test it, like payments.js and
// conversion.js. The caller passes the Lagos date; this file owns no
// clock, which is also what makes "does it stop on the 27th" a test
// rather than a hope.
//
// 1 to 26 December. It starts when the decorations go up and stops the
// day after Christmas, rather than running to the 31st: by the 27th the
// staff are working New Year and the ribbon is last week's.
export function isChristmas(today) {
  const d = String(today || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const month = d.slice(5, 7)
  const day = Number(d.slice(8, 10))
  return month === '12' && day >= 1 && day <= 26
}

// The class the whole look hangs off. One class on <html>, and every
// token below it changes at once — no screen is edited, and nothing can
// be left behind in January because nothing was changed in December.
export const SEASON_CLASS = 'xmas'
