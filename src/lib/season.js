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

// EASTER (Chris, 15 December 2026: "Also add Easter holiday
// template").
//
// Christmas is 26 fixed days and can be written down. Easter cannot:
// it is the first Sunday after the first full moon on or after the
// equinox, so it swings five weeks between 22 March and 25 April and
// has to be WORKED OUT every year. A date typed into this file would
// be wrong by the following spring, which is the same failure as a
// switch nobody remembers to flip.
//
// The anonymous Gregorian computus (Meeus/Jones/Butcher). Integer
// arithmetic only, no clock, no Date — so "when is Easter in 2031" is
// a test and not a hope.
export function easterSunday(year) {
  const a = year % 19
  const b = Math.floor(year / 100), c = year % 100
  const d = Math.floor(b / 4), e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// Civil date arithmetic without a Date object, so no timezone can
// reach in and move a day. Days since an arbitrary epoch and back.
function toDays(iso) {
  let y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7))
  const d = Number(iso.slice(8, 10))
  if (m <= 2) { y -= 1; m += 12 }
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const doy = Math.floor((153 * (m - 3) + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe
}

// THE NIGERIAN EASTER HOLIDAY, which is what Chris asked for when I
// had drafted the whole of Holy Week: Good Friday and Easter Monday
// are the public holidays here, so the season is those two days and
// the weekend between them. Four days.
//
// Against Christmas's twenty-six. Christmas starts when decorations
// go up; Easter has none, and the holiday IS the season. A theme that
// outstays the holiday is the thing the note at the top of this file
// is about.
const EASTER_FROM = -2   // Good Friday
const EASTER_TO = 1      // Easter Monday
export function isEaster(today) {
  const d = String(today || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const n = toDays(d)
  const e = toDays(easterSunday(Number(d.slice(0, 4))))
  return n >= e + EASTER_FROM && n <= e + EASTER_TO
}

// The class the whole look hangs off. One class on <html>, and every
// token below it changes at once — no screen is edited, and nothing can
// be left behind in January because nothing was changed in December.
//
// Christmas wins if the two ever met, which they cannot. Returns ''
// for most of the year, and App.jsx sets exactly one class or none.
export const SEASON_CLASS = 'xmas'
export const SEASON_CLASSES = ['xmas', 'easter']
export function seasonFor(today) {
  if (isChristmas(today)) return 'xmas'
  if (isEaster(today)) return 'easter'
  return ''
}

// What the bar says beside the person's name. Empty outside a season,
// so nothing has to be stripped out afterwards.
export function greetingFor(today) {
  const s = seasonFor(today)
  return s === 'xmas' ? 'Merry Christmas' : s === 'easter' ? 'Happy Easter' : ''
}
