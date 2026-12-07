// A payment sheet must never save a number different from the one the
// person typed. Before 12 November 2026 a split only had to add up to
// something, so N3,000 split 1,000/500 saved N1,500 in silence.
import { paymentParts, paymentAllocated, paymentReady,
         toggleMethod, setSplitAmount } from '../src/lib/payments.js'

let pass = 0, fail = 0
const ok = (name, got, want) => {
  const same = JSON.stringify(got) === JSON.stringify(want)
  if (same) pass++
  else { fail++; console.log('FAIL', name, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)) }
}

const single = m => ({ method: m, split: null })
const split = (pos, cash) => ({ method: 'pos', split: { pos, cash } })

// ── what gets written ───────────────────────────────────────────────
ok('single method writes one row', paymentParts(single('cash'), '3000'),
   [{ method: 'cash', amount: 3000 }])
ok('split writes one row per method', paymentParts(split('2000', '1000'), '3000'),
   [{ method: 'pos', amount: 2000 }, { method: 'cash', amount: 1000 }])
ok('blank side of a split is zero', paymentParts(split('3000', ''), '3000'),
   [{ method: 'pos', amount: 3000 }, { method: 'cash', amount: 0 }])
ok('allocated is the sum of the rows', paymentAllocated(split('2000', '1000'), '3000'), 3000)
ok('allocated ignores the typed total when split', paymentAllocated(split('1000', '500'), '3000'), 1500)

// ── what may be saved ───────────────────────────────────────────────
ok('a method and an amount is ready', paymentReady(single('pos'), '3000'), true)
ok('no method is not ready', paymentReady({ method: null, split: null }, '3000'), false)
ok('no amount is not ready', paymentReady(single('pos'), ''), false)
ok('zero is not ready', paymentReady(single('pos'), '0'), false)
ok('negative is not ready', paymentReady(single('pos'), '-500'), false)

ok('split that adds up is ready', paymentReady(split('2000', '1000'), '3000'), true)
ok('short split is refused', paymentReady(split('1000', '500'), '3000'), false)
ok('over split is refused', paymentReady(split('2000', '2000'), '3000'), false)
ok('empty split is refused', paymentReady(split('', ''), '3000'), false)
ok('one-sided split that adds up is ready', paymentReady(split('3000', ''), '3000'), true)
ok('split with no amount typed is refused', paymentReady(split('1000', '2000'), ''), false)

// kobo: a split may land on the amount to within a kobo, not a naira
ok('a kobo under is allowed', paymentReady(split('1999.995', '1000'), '2999.995'), true)
ok('ten kobo under is refused', paymentReady(split('1999.90', '1000'), '3000'), false)
ok('ten kobo over is refused', paymentReady(split('2000.10', '1000'), '3000'), false)

// a three-way split, in case a method is ever added
ok('three-way split that adds up is ready',
   paymentReady({ method: 'pos', split: { pos: '1000', cash: '1000', transfer: '1000' } }, '3000'), true)
ok('three-way split that does not is refused',
   paymentReady({ method: 'pos', split: { pos: '1000', cash: '1000', transfer: '900' } }, '3000'), false)

// the old behaviour, named so it cannot come back unnoticed
ok('the N3,000 that saved N1,500 is now refused', paymentReady(split('1000', '500'), '3000'), false)

// ---- a split started with no amount typed (6 December 2026) ----
//
// Chris: "POS and Cash Split is not working." He left Amount blank,
// typed N5,000 on POS, and the screen said N5,000 OVER — the target
// was zero, so anything was over it. At a desk you know the terminal
// slip and the notes before you know the sum.
{
  const t = (name, got, want) => {
    if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  ok   ${name}`) }
    else { fail++; console.log(`  FAIL ${name} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
  }

  // Blank amount: tapping a second chip starts a FREE split.
  let v = toggleMethod({ method: null, split: null }, 'pos', '')
  t('one chip, no amount, not free yet', v.free, false)
  v = toggleMethod(v, 'cash', '')
  t('second chip with blank amount is free', v.free, true)
  t('free split starts both boxes empty', v.split, { pos: '', cash: '' })

  // The parts drive the total, and nothing absorbs.
  v = setSplitAmount(v, 'pos', '5000', v.amount)
  t('POS 5000 does not push cash about', v.split.cash, '')
  t('total follows the parts', v.amount, '5000')
  v = setSplitAmount(v, 'cash', '2000', v.amount)
  t('cash 2000 leaves POS alone', v.split.pos, '5000')
  t('total is the sum', v.amount, '7000')
  t('a free split is ready', paymentReady(v, v.amount), true)
  t('parts are what gets saved', paymentParts(v, v.amount),
    [{ method: 'pos', amount: 5000 }, { method: 'cash', amount: 2000 }])

  // Dropping back to one method keeps that method's own figure.
  const one = toggleMethod(v, 'cash', v.amount)
  t('removing cash leaves POS carrying 5000', one.amount, '5000')
  t('and it is no longer a free split', one.free, false)

  // A TYPED total still divides, and still has to land on it exactly —
  // the 12 November guard is untouched.
  let d = toggleMethod({ method: null, split: null }, 'pos', '25000')
  d = toggleMethod(d, 'cash', '25000')
  t('typed total is not free', d.free, false)
  t('first method takes the whole bill', d.split.pos, '25000')
  d = setSplitAmount(d, 'cash', '5000', '25000')
  t('typing cash absorbs the remainder onto POS', d.split.pos, '20000')
  t('a divided split that adds up is ready', paymentReady(d, '25000'), true)
  const short = setSplitAmount(d, 'pos', '1000', '25000')
  t('and one that does not add up is refused',
    paymentReady({ ...short, split: { pos: '1000', cash: '500' } }, '25000'), false)
}

console.log(`payments: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)