// Guest statements, receipts and account statements as a REAL PDF file.
//
// Why not the browser's print: on a phone the app runs from the home screen,
// where iOS has no print screen at all and Chrome's shell has none either —
// the button did nothing. Printing a copy of the web page in a new tab worked
// no better: the app's own screen styling came with it, so the sheet came out
// distorted, and "Save as PDF" from an about:blank tab often saves nothing.
//
// So we draw the sheet ourselves, from the same figures the screen uses, and
// hand the phone a finished PDF: share sheet first (iOS saves to Files or
// sends it to the guest on WhatsApp), then an ordinary download, and as a last
// resort the file opens in a tab so it can be saved from there.

// Loaded only when someone actually asks for a PDF, so the app itself stays
// small and quick to open on a phone.
import { bankRows } from './bank.js'

let jsPDF = null
async function loadPdfEngine() {
  if (!jsPDF) ({ jsPDF } = await import('jspdf'))
  return jsPDF
}

import { LOGOS } from './brand.js'

const A4 = { w: 595.28, h: 841.89 }   // points
const M = 44                          // page margin
const INK = [17, 17, 17]
const SOFT = [95, 95, 95]
const RULE = [170, 170, 170]
const BAND = [238, 238, 238]

// A sheet's LOOK, and nothing else. Figures, wording, sections and
// arithmetic are the same for every template; only the ink changes.
// That line matters: one body of code works out what is owed, and a
// template may only decide how it is drawn. A template that could
// change a figure would let a demo show a client a number the real app
// would never produce.
//
// Havilah is the DEFAULT and every other value falls back to it, so a
// missing column, a typo or a branch nobody configured all land on the
// statement Havilah has always printed. The demo has to ask for itself;
// Havilah never does.
// headFill is the whole difference in feel. Null means the masthead is
// drawn the way it always has been -- dark text on white, a rule under
// it -- and every Havilah sheet takes that path unchanged. Give it a
// colour and the masthead becomes a solid band with the name reversed
// out of it, which is what makes the demo read as a different product
// from across a desk rather than as the same invoice with a tint.
const THEMES = {
  havilah: { ink: INK, soft: SOFT, rule: RULE, band: BAND,
             headFill: null, headOn: null, bandOn: null },
  // HyTek's own colour, taken from hytekhub.com's theme-color: #0B1220.
  hytek: { ink: [11, 18, 32], soft: [90, 102, 118],
           rule: [185, 194, 206], band: [11, 18, 32],
           headFill: [11, 18, 32], headOn: [255, 255, 255],
           bandOn: [255, 255, 255], logo: LOGOS.hytek, logoH: 26 },
}

export const themeFor = (name) => THEMES[String(name || '').toLowerCase()] || THEMES.havilah

// Inside tables the column heading carries the currency, so the figures stay
// plain and never wrap onto a second line in a narrow column. The headline
// balance spells it out.
const num = (n) => Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const money = (n) => 'NGN ' + num(n)

// jsPDF's built-in fonts are single-byte. One character above 0xFF and it
// writes the WHOLE string as UCS-2BE with no marker, so the reader draws
// every other byte as a blank glyph: the line comes out spaced apart, at
// roughly twice the width jsPDF measured it at, which is why it is never
// wrapped and runs clean across the next column, and the character itself
// lands as junk. Measured on a real statement, 22 November 2026:
// "Star (₦1,300 of ₦1,300 already paid)" went out as
// 00 53 00 74 00 61 00 72 ... with the naira sign a stray broken bar, and
// the line printed over the Served by column on top of the server's name.
//
// Figures here carry NGN in the column heading, so nothing needs a
// currency sign. Anything that still reaches us — a naira sign from a
// screen label, an em dash placeholder, a curly quote off a phone
// keyboard — is folded to characters the font can actually draw, at
// the one place every string passes on its way to the page.
const FOLD = [
  [/\u20a6\s*/g, 'NGN '],             // naira sign, spaced as the headings are
  [/[\u2013\u2014\u2212]/g, '-'],     // en dash, em dash, minus
  [/[\u2018\u2019\u201b]/g, "'"],
  [/[\u201c\u201d\u201e]/g, '"'],
  [/\u2026/g, '...'],
  [/\u2022/g, '-'],
  [/\u00a0/g, ' '],                   // non-breaking space
]
export const plain = (v) => {
  let s = String(v ?? '')
  for (const [re, to] of FOLD) s = s.replace(re, to)
  // Anything left above 0xFF would take the same path, so it is dropped
  // rather than drawn as noise. Accented letters sit below it and stay.
  return s.replace(/[^\u0000-\u00ff]/g, '')
}

// Patched onto the document itself, over both methods that take text, so
// that no call site here or later can forget: splitTextToSize measures,
// text draws, and they must agree on the same characters.
function foldText(doc) {
  const draw = doc.text.bind(doc)
  doc.text = (t, ...rest) => draw(Array.isArray(t) ? t.map(plain) : plain(t), ...rest)
  const split = doc.splitTextToSize.bind(doc)
  doc.splitTextToSize = (t, ...rest) => split(plain(t), ...rest)
  return doc
}

// Everything is drawn through this little cursor so page breaks happen in one
// place: any block that will not fit starts a new page instead of being cut.
class Sheet {
  constructor(title, theme) {
    this.doc = foldText(new jsPDF({ unit: 'pt', format: 'a4', compress: true }))
    this.doc.setProperties({ title })
    this.y = M
    this.page = 1
    this.title = title
    this.t = themeFor(theme)
  }
  get width() { return A4.w - M * 2 }
  room(h) {
    if (this.y + h <= A4.h - M - 24) return
    this.footer()
    this.doc.addPage()
    this.page += 1
    this.y = M
  }
  footer() {
    const d = this.doc
    d.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...this.t.soft)
    d.text(this.title, M, A4.h - 28)
    d.text(`Page ${this.page}`, A4.w - M, A4.h - 28, { align: 'right' })
    d.setTextColor(...this.t.ink)
  }
  gap(h) { this.y += h }

  heading(text, size = 11) {
    this.room(size + 12)
    this.doc.setFont('helvetica', 'bold').setFontSize(size).setTextColor(...this.t.ink)
    this.doc.text(text, M, this.y + size)
    this.y += size + 8
  }

  rule(weight = 0.6, color = this.t.rule) {
    this.doc.setDrawColor(...color).setLineWidth(weight)
    this.doc.line(M, this.y, A4.w - M, this.y)
    this.y += 1
  }

  // Letterhead: business, branch, document name and a reference number.
  head({ business, subtitle, ref }) {
    const d = this.doc
    if (this.t.headFill) {
      // A banded masthead, bled to both page edges. Same name, same
      // subtitle, same reference in the same places -- only the ground
      // it sits on changes, so nothing below it has to move.
      const h = 64
      d.setFillColor(...this.t.headFill)
      d.rect(0, 0, A4.w, h, 'F')
      // A logo stands in the name's place; with none, the name IS the
      // wordmark. Either way the subtitle and everything under the band
      // sit where they always do, so one template cannot shift another.
      let nameAt = M
      if (this.t.logo) {
        try {
          const hh = this.t.logoH || 26
          const props = d.getImageProperties(this.t.logo)
          const ww = hh * (props.width / props.height)
          d.addImage(this.t.logo, M, (h - hh) / 2 - 8, ww, hh)
          nameAt = M + ww + 12
        } catch { /* an unreadable logo must not cost the sheet its name */ }
      }
      d.setFont('helvetica', 'bold').setFontSize(18).setTextColor(...this.t.headOn)
      d.text(business, nameAt, 30)
      if (ref) {
        d.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...this.t.headOn)
        d.text(ref, A4.w - M, 30, { align: 'right' })
      }
      d.setFont('helvetica', 'normal').setFontSize(10).setTextColor(...this.t.headOn)
      d.text(subtitle, nameAt, 48)
      this.y = h + 18
      d.setTextColor(...this.t.ink)
      return
    }
    d.setFont('helvetica', 'bold').setFontSize(18).setTextColor(...this.t.ink)
    d.text(business, M, this.y + 18)
    if (ref) {
      d.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...this.t.soft)
      d.text(ref, A4.w - M, this.y + 18, { align: 'right' })
    }
    this.y += 26
    d.setFont('helvetica', 'normal').setFontSize(10).setTextColor(...this.t.soft)
    d.text(subtitle, M, this.y + 10)
    this.y += 18
    this.rule(1.2, this.t.ink)
    this.y += 14
    d.setTextColor(...this.t.ink)
  }

  // Two columns of label/value lines: who the sheet is for, and when it was made.
  meta(left = [], right = []) {
    const d = this.doc
    const colW = this.width / 2 - 10
    const draw = (rows, x, align) => {
      let y = this.y
      for (const [label, value, big] of rows) {
        if (label) {
          d.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...this.t.soft)
          d.text(label, x, y + 8, { align })
          y += 12
        }
        d.setFont('helvetica', big ? 'bold' : 'normal').setFontSize(big ? 13 : 10).setTextColor(...this.t.ink)
        for (const line of d.splitTextToSize(String(value ?? ''), colW)) {
          d.text(line, x, y + (big ? 11 : 9), { align })
          y += big ? 16 : 13
        }
        y += 4
      }
      return y
    }
    const a = draw(left, M, 'left')
    const b = draw(right, A4.w - M, 'right')
    this.y = Math.max(a, b) + 6
  }

  // A table. cols: [{ label, align, w }] with w as a share of the width.
  table(cols, rows, foot = []) {
    const d = this.doc
    const total = cols.reduce((s, c) => s + c.w, 0)
    const widths = cols.map(c => (c.w / total) * this.width)
    const x = (i) => M + widths.slice(0, i).reduce((s, w) => s + w, 0)
    const cellX = (i) => cols[i].align === 'right' ? x(i) + widths[i] : x(i) + 4

    const header = () => {
      this.room(26)
      d.setFillColor(...this.t.band)
      d.rect(M, this.y, this.width, 20, 'F')
      d.setFont('helvetica', 'bold').setFontSize(9)
        .setTextColor(...(this.t.bandOn || this.t.ink))
      cols.forEach((c, i) => d.text(c.label, cellX(i) - (c.align === 'right' ? 4 : 0), this.y + 14,
        { align: c.align === 'right' ? 'right' : 'left' }))
      this.y += 20
    }
    header()

    // Measured the same way it is drawn, so the look-ahead below and the
    // drawing below agree about how tall a row is.
    const linesOf = (row) => cols.map((c, i) =>
      d.setFont('helvetica', row.bold ? 'bold' : 'normal').setFontSize(9.5)
      && d.splitTextToSize(String(row.cells[i] ?? ''), widths[i] - 8))
    const heightOf = (row) => Math.max(...linesOf(row).map(c => c.length)) * 12 + 8
    const limit = A4.h - M - 30

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]
      const next = rows[r + 1]
      const cells = linesOf(row)
      const h = Math.max(...cells.map(c => c.length)) * 12 + 8

      // A bold row heading a group of soft rows must not be left alone at
      // the foot of a page. On the UNIZIK statement of 19 December that
      // put a guest's NAME on page 1 and her charges on page 2 under no
      // name at all -- the very confusion this grouping exists to remove.
      // So a group header carries its first two lines over with it.
      let need = h
      if (row.bold) {
        for (let k = r + 1; k < rows.length && k <= r + 2; k++) {
          if (!rows[k].soft) break
          need += heightOf(rows[k])
        }
      }
      if (this.y + need > limit) { this.footer(); d.addPage(); this.page += 1; this.y = M; header() }

      d.setTextColor(...(row.soft ? this.t.soft : this.t.ink))
      cells.forEach((lines, i) => {
        d.setFont('helvetica', row.bold ? 'bold' : 'normal').setFontSize(9.5)
        lines.forEach((line, k) => d.text(line, cellX(i) - (cols[i].align === 'right' ? 4 : 0),
          this.y + 12 + k * 12, { align: cols[i].align === 'right' ? 'right' : 'left' }))
      })
      this.y += h
      // Rule between GROUPS, not between the lines inside one, so a guest
      // and their charges read as a single block. A table with no soft
      // rows -- every other table in this file -- is ruled as it always
      // was, because the rule only ever drops before a soft row.
      if (!next || !next.soft) {
        d.setDrawColor(222, 222, 222).setLineWidth(0.5)
        d.line(M, this.y, A4.w - M, this.y)
      }
      d.setTextColor(...this.t.ink)
    }

    if (foot.length) {
      this.room(foot.length * 16 + 8)
      d.setDrawColor(...this.t.ink).setLineWidth(1)
      d.line(M, this.y, A4.w - M, this.y)
      this.y += 2
      for (const f of foot) {
        d.setFont('helvetica', f.bold ? 'bold' : 'normal').setFontSize(f.bold ? 10.5 : 9.5).setTextColor(...this.t.ink)
        d.text(f.label, x(cols.length - 1) - 12, this.y + 12, { align: 'right' })
        d.text(f.value, A4.w - M - 4, this.y + 12, { align: 'right' })
        this.y += 16
      }
    }
    this.y += 10
  }

  // The headline figure, boxed so it is the first thing anyone looks at.
  balance(label, value) {
    this.room(42)
    const d = this.doc
    if (this.t.headFill) {
      d.setFillColor(...this.t.headFill)
      d.rect(M, this.y, this.width, 34, 'F')
      d.setFont('helvetica', 'bold').setFontSize(14).setTextColor(...this.t.headOn)
      d.text(label, M + 10, this.y + 22)
      d.text(value, A4.w - M - 10, this.y + 22, { align: 'right' })
      this.y += 44
      d.setTextColor(...this.t.ink)
      return
    }
    d.setDrawColor(...this.t.ink).setLineWidth(1.4)
    d.line(M, this.y, A4.w - M, this.y)
    this.y += 6
    d.setFont('helvetica', 'bold').setFontSize(14).setTextColor(...this.t.ink)
    d.text(label, M, this.y + 16)
    d.text(value, A4.w - M, this.y + 16, { align: 'right' })
    this.y += 30
  }

  // Small label/amount list, e.g. "Included above — other departments".
  lines(title, rows) {
    if (!rows?.length) return
    this.room(rows.length * 14 + 28)
    const d = this.doc
    d.setDrawColor(...this.t.rule).setLineWidth(0.5)
    d.line(M, this.y, A4.w - M, this.y)
    this.y += 10
    d.setFont('helvetica', 'bold').setFontSize(9.5).setTextColor(...this.t.ink)
    d.text(title, M, this.y + 8)
    this.y += 16
    for (const [l, r] of rows) {
      d.setFont('helvetica', 'normal').setFontSize(9.5)
      d.text(String(l), M, this.y + 8)
      d.text(String(r), A4.w - M, this.y + 8, { align: 'right' })
      this.y += 14
    }
    this.y += 6
  }

  note(text) {
    this.room(40)
    const d = this.doc
    d.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...this.t.soft)
    for (const line of d.splitTextToSize(text, this.width)) {
      d.text(line, M, this.y + 9)
      this.y += 12
    }
    this.y += 6
    d.setTextColor(...this.t.ink)
  }

  finish() { this.footer(); return this.doc }
}

const stamp = () => new Date().toLocaleString('en-NG', {
  timeZone: 'Africa/Lagos', day: 'numeric', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit',
})

// Date wide enough for "2026-10-01 14:20", amount for the largest figure,
// and the rest to the description so an ordinary line does not wrap.
const COLS = [
  { label: 'Date', align: 'left', w: 17 },
  { label: 'Description', align: 'left', w: 62 },
  { label: 'Amount (NGN)', align: 'right', w: 21 },
]

// ---------- the guest's stay statement ----------
export async function guestStatementPdf(d) {
  await loadPdfEngine()
  const s = new Sheet(`Guest statement — ${d.guestName || 'Guest'}`, d.theme)
  s.head({
    business: d.business || 'Havilah Suite Ltd',
    subtitle: `${d.branchName || ''} · Guest Statement`,
    ref: d.ref ? `No. ${d.ref}` : '',
  })
  s.meta(
    [['Guest', d.guestName || 'Guest', true],
     ['', [`Room ${d.roomNumber ?? '—'}`, d.stayDates, d.nightsText].filter(Boolean).join(' · ')]],
    [['Printed', stamp()]],
  )

  const rows = [{ cells: [d.checkInLabel || '', d.accommodationLabel || 'Accommodation', num(d.roomCharge)] }]
  if (Number(d.overstay) > 0) rows.push({ cells: ['', 'Over-stay charge', num(d.overstay)] })
  // Room changes sit with the room charge, not among the bar lines —
  // they are accommodation, and a negative one is a refund (576).
  for (const mv of d.moveLines || []) {
    rows.push({ cells: [mv.date || '', mv.label,
      mv.amount < 0 ? `- ${num(-mv.amount)}` : num(mv.amount)] })
  }
  for (const li of d.orderLines || []) {
    // Served by, on the line itself rather than a column of its own:
    // the charge column has the room for it and a sixth narrow column
    // would truncate the item names (Chris, 25 October 2026).
    const served = li.servedName ? `  ·  served by ${li.servedName}` : ''
    rows.push({ cells: [li.date || '', `${li.description} x ${li.qty}  ·  ${li.where}${served}`, num(li.amount)] })
  }
  s.table(COLS, rows, [
    { label: 'Room and over-stay', value: num(Number(d.roomCharge) + Number(d.overstay || 0)) },
    { label: 'Food, drinks and minimart', value: num(d.orderTotal) },
    { label: 'Total charges', value: num(d.totalDue), bold: true },
  ])

  if (d.freeLines?.length) {
    s.heading('Complimentary / not charged')
    s.table(
      [COLS[0], { label: 'Item', align: 'left', w: 62 }, { label: 'Value (NGN)', align: 'right', w: 21 }],
      d.freeLines.map(li => ({ soft: true, cells: [li.date || '', `${li.description} x ${li.qty}`, `${num(li.amount)} — no charge`] })),
    )
  }

  if (d.payments?.length) {
    s.heading('Payments received')
    s.table(
      [COLS[0], { label: 'Method', align: 'left', w: 62 }, { label: 'Amount (NGN)', align: 'right', w: 21 }],
      d.payments.map(p => ({ cells: [p.date || '', p.method, num(p.amount)] })),
      [{ label: 'Total paid', value: num(d.paid), bold: true }],
    )
  }

  s.balance(Number(d.balance) > 0 ? 'Balance due' : 'Balance', money(Math.abs(Number(d.balance) || 0)))
  s.lines('Included above — other departments:', (d.departmentCredit || []).map(x => [x.name, money(x.balance)]))
  s.lines('Rooms billed to this guest:', (d.billedToYou || []).map(x => [x.name, x.label || money(x.amount)]))
  s.gap(10)
  s.note('Thank you for staying with us.')
  s.gap(14)
  s.note('Received by _______________________________')
  return s.finish()
}

// ---------- a credit customer's statement of account ----------
export async function accountStatementPdf(d) {
  await loadPdfEngine()
  const s = new Sheet(`Statement — ${d.customerName || 'Account'}`, d.theme)
  s.head({ business: d.business || 'Havilah Suite Ltd', subtitle: `${d.branchName || ''}${d.where ? ` · ${d.where}` : ''} · Statement of Account` })
  s.meta([['Account', d.customerName || 'Account', true]], [['Date', stamp()]])

  // Served by / Taken by, as columns of their own (Chris, 25 October
  // 2026). Widths re-cut from the existing ones rather than added to:
  // they total 100 and a column past that is silently clipped.
  s.heading('Still owed')
  s.table(
    // Qty 6 and Charged 13 put "Qty" hard against "Charged (NGN)" in the
    // header — they printed as "QtyCharged" (7 December 2026). Three
    // points taken out of Item, which has the slack. The widths total
    // 100 and anything past that is clipped in silence.
    [{ label: 'Date', align: 'left', w: 10 }, { label: 'Department', align: 'left', w: 14 },
     { label: 'Item', align: 'left', w: 22 }, { label: 'Served by', align: 'left', w: 16 },
     { label: 'Qty', align: 'right', w: 7 },
     { label: 'Charged (NGN)', align: 'right', w: 15 }, { label: 'Still owing (NGN)', align: 'right', w: 16 }],
    (d.creditRows || []).map(r => ({
      cells: [r.date, r.department, r.item, r.servedBy || '—', String(r.qty), num(r.unit), num(r.amount)] })),
    [{ label: 'Total still owed', value: num(d.creditTotal), bold: true }],
  )

  // Where a payment was taken, now that a statement can span several
  // departments (25 October 2026). Widths re-cut from the existing ones:
  // they total 100 and a column past that is silently clipped.
  s.heading('Payments received')
  s.table(
    [{ label: 'Date', align: 'left', w: 11 }, { label: 'Method', align: 'left', w: 16 },
     { label: 'Where', align: 'left', w: 17 }, { label: 'Taken by', align: 'left', w: 17 },
     { label: 'Note', align: 'left', w: 19 }, { label: 'Amount (NGN)', align: 'right', w: 20 }],
    (d.payments || []).map(r => ({ cells: [r.date, r.method, r.where || '—', r.takenBy || '—', r.note || '', num(r.amount)] })),
    [{ label: 'Paid to date', value: num(d.paidTotal), bold: true }],
  )

  s.balance('Balance owing', money(d.balance))

  // How to actually pay it (Chris, 7 December 2026). Only when
  // something IS owing — a settled account does not need an account
  // number on it — and only for a branch whose account is known, so a
  // Nnewi statement can never carry Awka's. See src/lib/bank.js.
  const remit = Number(d.balance || 0) > 0.009 ? bankRows(d.branchId) : []
  if (remit.length) s.lines('Where to send the money', remit)

  s.gap(4)
  s.note(d.footer || 'Only unpaid items are listed; anything already settled is left off. '
    + 'Money paid is applied to the oldest item still owing first. '
    + (remit.length
        ? 'Pay at the front desk, or transfer to the account above and send us the teller '
          + 'or transfer reference so it can be matched to this statement.'
        : 'Please settle at the front desk or with the store manager.'))
  return s.finish()
}

// ---------- a sales receipt ----------
export async function receiptPdf(d) {
  await loadPdfEngine()
  const s = new Sheet(`Receipt — ${d.business || 'Havilah Suite'}`, d.theme)
  s.head({ business: d.business || 'Havilah Suite Ltd', subtitle: `${d.branchName || ''}${d.where ? ` · ${d.where}` : ''} · Receipt` })
  s.meta([[d.customerName ? 'Customer' : '', d.customerName || '']].filter(r => r[1]),
    [['Served', [d.served, d.when].filter(Boolean).join(' · ')]])
  s.table(
    [{ label: 'Item', align: 'left', w: 56 }, { label: 'Qty', align: 'right', w: 14 }, { label: 'Amount (NGN)', align: 'right', w: 30 }],
    (d.lines || []).map(l => ({ cells: [l.description, String(l.qty), num(l.amount)] })),
    [{ label: 'Total', value: num(d.total), bold: true },
     ...(d.payments || []).map(p => ({ label: p.method, value: num(p.amount) }))],
  )
  s.gap(4)
  s.note('Thank you.')
  return s.finish()
}

// ---------- an organisation's account ----------
// One document for both states. While the organisation is in funds it
// reads as a statement; once the balance goes the other way the same
// sheet is the invoice, with only the closing line changing its words.
// Building two documents would guarantee that one of them drifted.
export async function sponsorStatementPdf(d) {
  await loadPdfEngine()
  const owing = Number(d.balance || 0) < -0.009
  const s = new Sheet(`Statement — ${d.accountName || 'Account'}`, d.theme)
  s.head({ business: d.business || 'Havilah Suite Ltd',
           subtitle: `${d.branchName || ''} · Statement of Account` })
  s.meta([['Account', d.accountName || 'Account', true],
          ['Covers', d.covers || 'Accommodation, meals and over-stay']],
         [['Date', stamp()], ['Period', d.period || 'All to date']])

  s.heading('Payments received')
  s.table(
    [{ label: 'Date', align: 'left', w: 14 }, { label: 'Method', align: 'left', w: 16 },
     { label: 'Note', align: 'left', w: 44 }, { label: 'Amount (NGN)', align: 'right', w: 26 }],
    (d.paidIn || []).map(r => ({ cells: [r.date, r.method || '', r.note || '', num(r.amount)] })),
    [{ label: 'Paid to date', value: num(d.paidTotal), bold: true }],
  )

  // One guest, one entry. Until 19 December this table carried one row
  // per CHARGE, so a guest who slept and ate on the same day appeared
  // twice with the same date and the same name -- Chris: "At first
  // glance, it seems like a duplicate entry." The charges are the same
  // charges; what changed is that they now sit UNDER the guest's stay
  // instead of beside it, so the name and the dates are written once
  // and the feeding is visibly part of the same visit.
  //
  // Widths total 100 and anything past that is clipped in silence.
  s.heading('Drawn against the account')
  s.table(
    [{ label: 'Stay', align: 'left', w: 16 }, { label: 'Guest and charges', align: 'left', w: 45 },
     { label: 'Room', align: 'left', w: 8 }, { label: 'Nights', align: 'right', w: 9 },
     { label: 'Amount (NGN)', align: 'right', w: 22 }],
    (d.groups || []).flatMap(g => [
      { bold: true,
        cells: [g.dates || '', g.guest, g.roomNo || '-', String(g.nights || ''), num(g.total)] },
      // The sub-lines carry their own date inside the label, not in the
      // Stay column: a date column repeating down a group is exactly
      // the thing that read as a duplicate.
      // A line with no amount is a remark, not a charge: printing 0.00
      // against "Room is drawn when the guest checks out" invites the
      // reader to add a zero-naira charge into their own total.
      ...(g.lines || []).map(l => ({ soft: true,
        cells: ['', '   ' + l.label, '', '',
                l.amount == null ? '' : num(l.amount)] })),
    ]),
    [{ label: 'Drawn to date', value: num(d.drawnTotal), bold: true }],
  )

  s.balance(owing ? 'Balance owing' : 'Balance in hand', money(Math.abs(Number(d.balance || 0))))

  // The same block, on the same terms: only when the account has been
  // drawn past what was paid in, and only where the branch's account
  // is known. This sheet IS the invoice in that state, so it is the
  // one document that most needs somewhere to send the money.
  const remit = owing ? bankRows(d.branchId) : []
  if (remit.length) s.lines('Where to send the money', remit)

  s.gap(4)
  s.note(d.footer || ((owing
    ? 'The account has been drawn past what was paid in. The balance above is due. '
    : 'Stays still in progress are drawn only once the guest has checked out. ')
    + 'Drinks and minimart purchases are settled by the guest and are not drawn '
    + 'from this account.'
    + (remit.length
        ? ' Please transfer to the account above and send the transfer reference so it '
          + 'can be matched to this statement.' : '')
    + (d.serviceNote ? ' ' + d.serviceNote : '')))
  return s.finish()
}

// Hand the finished file to the phone: share sheet (Files, WhatsApp, Mail),
// then a plain download, then a tab it can be saved from.
export async function savePdf(docOrPromise, filename) {
  const doc = await docOrPromise
  const name = `${String(filename).replace(/[^\w .-]/g, '').trim() || 'statement'}.pdf`
  const blob = doc.output('blob')
  try {
    const file = new File([blob], name, { type: 'application/pdf' })
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: name })
      return 'shared'
    }
  } catch (e) {
    if (e?.name === 'AbortError') return 'cancelled'
  }
  try {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 20000)
    return 'downloaded'
  } catch { /* fall through */ }
  const url = URL.createObjectURL(blob)
  window.open(url, '_blank')
  return 'opened'
}
