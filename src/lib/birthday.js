// What the birthday banner says (Chris, 15 December 2026: "Just like
// Staff of the Month, can we have Happy Birthday for Staff? We don't
// have to upload their photos, just names").
//
// Pure and import-free so node can test it, like season.js and
// payments.js. The names come from birthdays_today(), which returns
// names and nothing else — payroll_employee holds salaries and bank
// accounts, and the whole branch reads this banner.
//
// The list is the whole job. One name, two names and five names are
// three different sentences in English, and a banner that says
// "Happy Birthday, Kate, Joseph," is the kind of thing a person sees
// every time they open the app.

// Nigerian usage: people are greeted by the name they are called by,
// which for most staff here is the first one. "Happy Birthday,
// ONWUDIOFU, SEBASTIAN CHINEDU" is a payslip, not a greeting. A name
// with a comma in it is a surname-first record, so the part after the
// comma is what they are called.
export function calledBy(fullName) {
  const n = String(fullName || '').trim()
  if (!n) return ''
  const afterComma = n.includes(',') ? n.slice(n.indexOf(',') + 1).trim() : n
  const first = afterComma.split(/\s+/)[0] || ''
  // Left as it is if it is already a normal name; an all-caps payroll
  // entry is title-cased so the greeting does not shout.
  return first === first.toUpperCase() && first.length > 1
    ? first[0] + first.slice(1).toLowerCase()
    : first
}

// Some staff are not known by any part of their full name at all
// (Chris, 15 December 2026: "some of the staff are not known with their
// full names, lets use Also Know as"). The payroll record already
// carries that name: "Known as (for their credit account)", which is
// also what their credit account is called, so it usually arrives with
// "(staff)" on the end. That suffix belongs on a ledger, not on a
// greeting.
//
// An AKA is the whole name, not a first name: "Manager Jeff" must stay
// "Manager Jeff" and never be cut down to "Manager". So it is used as
// typed, with only the suffix taken off.
export function withoutStaffTag(aka) {
  return String(aka || '').replace(/\(staff\)/ig, '').trim()
}

// A row is { full_name, aka }. A plain string is still accepted so that
// the banner keeps working against the older birthdays_today(), which
// returned bare names — between deploying this and replacing that
// function, the app reads the old shape for a while.
export function nameOf(row) {
  if (typeof row === 'string') return calledBy(row)
  if (!row) return ''
  return withoutStaffTag(row.aka) || calledBy(row.full_name)
}

export function joinNames(names) {
  const xs = (names || []).map(nameOf).filter(Boolean)
  if (!xs.length) return ''
  if (xs.length === 1) return xs[0]
  if (xs.length === 2) return `${xs[0]} and ${xs[1]}`
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
}

export function birthdayLine(names) {
  const who = joinNames(names)
  return who ? `Happy Birthday, ${who}!` : ''
}
