// ONE SENTENCE FOR A SALE THAT WAS PART PAID ON THE SPOT.
//
// A sale can be settled partly at the counter and partly put on
// credit. The credit screens carry the CREDIT amount, which is right,
// beside the whole quantity, which is also right — and together they
// quote a unit price nobody charges.
//
// Nnewi, 28 November 2026: "16 × ₦500 · OpenBar · Kelvin — ₦1,500".
// Aquafina is ₦500 and sixteen of them is ₦8,000; the guest paid
// ₦5,500 by POS and ₦1,000 in cash at the counter and ₦1,500 went on
// credit. Every figure on the line was correct and the line was still
// wrong, which is the hard kind to notice. Chris spotted it because
// ₦1,500 for sixteen bottles is a price that has never existed.
//
// It appears in four places — the day list, the guest's account, the
// printed statement and the WhatsApp text — so it is written once
// here. Four copies of a sentence become four different sentences.
//
// `money` is passed in rather than imported: format.js uses
// extensionless imports and cannot be loaded by a test, and a wording
// helper nothing can test is how the wrong sentence survives.
export function partOnCreditNote(qty, unitPrice, credit, money) {
  const r2 = n => Math.round(Number(n || 0) * 100) / 100
  const sale = r2(Number(qty || 0) * Number(unitPrice || 0))
  const owed = r2(credit)
  // Only when they differ. A sale wholly on credit keeps the line it
  // has always had, and nobody reads an explanation of the ordinary.
  if (!(sale > 0.009) || !(owed > 0.009) || sale <= owed + 0.009) return null
  return `${money(owed)} on credit of ${money(sale)} · the rest was paid at the time`
}

// The same fact where a line has to stay short — the WhatsApp export.
export function partOnCreditShort(qty, unitPrice, credit, money) {
  const r2 = n => Math.round(Number(n || 0) * 100) / 100
  const sale = r2(Number(qty || 0) * Number(unitPrice || 0))
  const owed = r2(credit)
  if (!(sale > 0.009) || !(owed > 0.009) || sale <= owed + 0.009) return null
  return `of ${money(sale)}, rest paid at the time`
}
