import { supabase } from './supabase'
import { lagosDaysAgo, lagosToday, addDays, chargeCategoryFor } from './format'
import { normalizeCustomerName } from './customerName'
import { tidyName } from './names'
import { nightsInWindow } from './nights'
import { SUPERVISOR } from './roles'
import { tracked } from './activity'
import { partRef, splitRepaymentByCredit } from './creditsplit'
import { noteLoadFailure } from './loadfail'
import { sponsorMarker } from './sponsor'

export async function loadBranches() {
  const { data, error } = await supabase.from('branches')
    .select('id, slug, name').eq('is_active', true).order('slug')
  if (error) return []
  return data
}

// viewBranchId lets GM/admin work in either branch; everyone else
// is pinned to their own by RLS regardless of what is passed.
//
// Split in two so switching branches doesn't re-run the identity
// check: loadStaffIdentity() (auth + staff row) only needs to run
// once per sign-in, not once per branch switch. loadBranchData()
// is the part that actually changes when the viewed branch changes.
export async function loadStaffIdentity() {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return undefined  // no session — distinct from "session but no staff row"
  // accept both identity mappings: explicit auth_user_id link,
  // or innflow-style staff.id === auth uid
  const { data: staff, error } = await supabase
    .from('staff').select('*')
    .or(`auth_user_id.eq.${user.id},id.eq.${user.id}`)
    .eq('is_active', true).limit(1).maybeSingle()
  if (error) throw error
  return staff  // null = session exists but not linked to a staff record
}

export async function loadBranchData(staff, viewBranchId) {
  if (!staff) return { staff: null }
  const seesAllBranches = SUPERVISOR.includes(staff.role)
  const b = (seesAllBranches && viewBranchId) ? viewBranchId : staff.branch_id
  const [locs, tiers, methods, items, assigned, branchRow] = await Promise.all([
    supabase.from('stock_locations').select('*').eq('branch_id', b).order('sort_order'),
    supabase.from('branch_price_tiers').select('tier').eq('branch_id', b),
    supabase.from('branch_payment_methods').select('method').eq('branch_id', b),
    supabase.from('stock_items').select('*').eq('branch_id', b).eq('is_active', true).order('name'),
    supabase.from('staff_locations').select('location_id').eq('staff_id', staff.id),
    supabase.from('branches')
      .select('name, slug, business_name, statement_template, room_charge_approval_limit, restaurant_price_from_stock')
      .eq('id', b).maybeSingle(),
  ])
  for (const r of [locs, tiers, methods, items]) if (r.error) throw r.error

  // The branch row was the one read here whose error nobody checked, so
  // a failure — a missing column, a permissions change — left
  // branchRow.data null and TWO settings silently off: the restaurant
  // pricing rule and the room-charge approval limit, which decides when
  // a charge needs a manager (29 October 2026).
  //
  // Not fatal: the app still works on its defaults, and failing boot
  // outright would lock everyone out over one optional row. But it must
  // SAY so, on the banner that already exists for exactly this, rather
  // than quietly behaving as though the settings were switched off.
  if (branchRow?.error) noteLoadFailure('Branch settings', branchRow.error)

  // Departments this person works. Storekeepers and managers see all;
  // so does anyone with no assignment yet. The store itself is only
  // shown to roles that handle it.
  const OVERSEER = ['storekeeper', 'manager', 'gm', 'admin']
  const mine = new Set((assigned?.data || []).map(r => r.location_id))
  const seesAll = OVERSEER.includes(staff.role) || mine.size === 0
  const visible = seesAll
    ? locs.data
    : locs.data.filter(l => mine.has(l.id))

  // A safe default location for THIS branch: the person's stored
  // default, but only if it actually exists among the locations they
  // can see here. A cross-branch or stale default (e.g. pointing at
  // the other branch's OpenBar) would otherwise blank every stock
  // total until they manually tap a tab — so fall back to their
  // first visible sales point instead.
  let validDefault = visible.some(l => l.id === staff.default_location_id)
    ? staff.default_location_id : null
  // Viewing ANOTHER branch (only GM/admin can): the stored default belongs
  // to the home branch, so use the department with the same name here. A
  // GM whose default is Awka's Reception opens on Nnewi's Reception, not
  // on whichever department happens to come first. One small query, and
  // only in that case; everyone else's default is always in their branch.
  if (!validDefault && staff.default_location_id) {
    const { data: home } = await supabase.from('stock_locations')
      .select('name').eq('id', staff.default_location_id).maybeSingle()
    const twin = home && visible.find(l => l.name === home.name)
    if (twin) validDefault = twin.id
  }
  if (!validDefault) {
    validDefault = visible.find(l => l.is_sales_point && !l.is_store)?.id || visible[0]?.id || null
  }

  return {
    // pages read staff.branch_id everywhere, so point it at the branch
    // being viewed; realBranchId keeps the person's home branch
    staff: { ...staff, branch_id: b, realBranchId: staff.branch_id,
             default_location_id: validDefault },
    seesAllBranches,
    branchName: branchRow?.data?.name || '',
    // WHOSE BUSINESS THIS IS, per branch (branches.business_name).
    //
    // Chris, 18 December 2026, for the demo branch: "can we call it
    // HyTek App and the statements/invoice changed to HyTek App,
    // everything." Null for Awka and Nnewi, which keeps the names that
    // were hard-coded in ten places until now — so nothing on a real
    // statement, receipt or payslip moves.
    //
    // Two forms because the app used two: "Havilah Suite Ltd" heads a
    // statement, "Havilah" is the app's own name on the bar and the
    // install prompt. A branch that sets one name uses it for both.
    businessName: branchRow?.data?.business_name || 'Havilah Suite Ltd',
    appName: branchRow?.data?.business_name || 'Havilah',
    // Which LOOK the printed sheets wear (branches.statement_template).
    // Null on every real branch, so Havilah is what you get unless a
    // branch has asked for something else. themeFor() in pdfSheet.js
    // falls back the same way, so an unknown name is Havilah too.
    statementTemplate: branchRow?.data?.statement_template || null,
    // null = room-charge approvals are off for this branch (migration
    // 270). Drives whether the approval screens mount at all, so they
    // are not polling every 15s for something that cannot happen — and
    // setting a number brings the whole feature back with no code change.
    roomChargeApprovalLimit: branchRow?.data?.room_charge_approval_limit ?? null,
    // A restaurant order priced by the stock that went into it, instead
    // of a figure typed per plate (Chris, 29 October 2026). On for Nnewi,
    // off for Awka until their catalogue carries selling prices — one
    // column, so turning Awka on later is an update and not a deploy.
    restaurantPriceFromStock: !!branchRow?.data?.restaurant_price_from_stock,
    viewBranchId: b,
    seesAll,
    allLocations: locs.data,
    locations: visible,
    tiers: tiers.data.map(t => t.tier),
    methods: methods.data.map(m => m.method),
    // supplies (used up, not sold) are kept apart from sale stock: they are
    // received into the Store and issued out as "supplies used"
    items: items.data.filter(i => !i.is_consumable),
    supplyItems: items.data.filter(i => i.is_consumable),
  }
}

// kept for anything still calling the combined form directly (sign-in,
// first load) — does the identity check every time, so branch switches
// should call loadBranchData() instead once identity is already known
export async function loadBootstrap(viewBranchId) {
  const staff = await loadStaffIdentity()
  if (staff === undefined) return null
  return loadBranchData(staff, viewBranchId)
}

export async function loadStockMap(branchId) {
  const { data, error } = await supabase
    .from('v_stock_on_hand')
    .select('stock_item_id, location_id, qty_on_hand')
    .eq('branch_id', branchId)
  if (error) throw error
  const map = {}
  for (const r of data) map[`${r.stock_item_id}:${r.location_id}`] = Number(r.qty_on_hand)
  return map
}

// most-sold item ids over the last 14 days, for picker ordering
export async function loadPopular(branchId) {
  const { data, error } = await supabase
    .from('v_item_popularity').select('stock_item_id, qty_sold')
    .eq('branch_id', branchId)
  if (error) throw error
  const c = {}
  for (const r of data) c[r.stock_item_id] = Number(r.qty_sold)
  return c
}

export async function loadToday(branchId, date, locationId) {
  const cols = `id, stock_item_id, description, location_id, tier, qty, unit_price, amount, created_at,
             receipt_id, business_date, recorded_by, on_behalf_of, order_type, damage_reason, writeoff_note, pr_meal,
             no_stock_declared,
             recorder:recorded_by(full_name), stood_in_for:on_behalf_of(full_name),
             sale_payments(method, amount)`
  const run = (extra) => {
    let q = supabase.from('sales').select(cols + extra)
      .eq('branch_id', branchId).eq('business_date', date)
    if (locationId) q = q.eq('location_id', locationId)
    return q.order('created_at', { ascending: false })
  }
  // "Stock used" rows ride along when the database has them (migration 340b);
  // if it does not yet, the list must still load exactly as before.
  const first = await run(', order_stock_used(qty, stock_items(name))')
  if (!first.error) return first.data
  const { data, error } = await run('')
  if (error) throw error
  return data
}

// The same basket, keyed twice (Chris, 27 October 2026).
//
// A Gala for the Supervisor was recorded at 17:02 and again at 17:02 on
// 12 September — nobody sells, records, sells and records inside one
// minute. A doubled sale is the mirror of a doubled recovery: one
// overstates what a person owes, the other wipes it out.
//
// Only for sales on a NAMED account. A bar sells the same beer to two
// different people a minute apart all evening, so matching an anonymous
// cash line would cry wolf every night; tied to one customer it does
// not. Checked against the live data: at two minutes this would have
// fired once in seven weeks, on the Gala.
//
// Same customer, same item, same quantity, same price. A second round
// at a different price or quantity is a different sale and passes
// without comment.
export async function checkRepeatSale({ branchId, customerId, lines }) {
  if (!branchId || !customerId || !lines?.length) return null
  const since = new Date(Date.now() - 2 * 60 * 1000).toISOString()
  const { data, error } = await supabase.from('sales')
    .select('id, stock_item_id, description, qty, unit_price, occurred_at, stock_items(name)')
    .eq('branch_id', branchId).eq('customer_id', customerId)
    .gte('occurred_at', since)
  if (error) return null                   // never block a sale over this
  const recent = data || []
  if (!recent.length) return null
  for (const l of lines) {
    const hit = recent.find(r =>
      (l.item?.id ? r.stock_item_id === l.item.id
                  : (r.description || '') === (l.description || ''))
      && Math.abs(Number(r.qty) - Number(l.qty)) < 0.0001
      && Math.abs(Number(r.unit_price) - Number(l.unitPrice)) < 0.009)
    if (hit) {
      return { item: l.item?.name || hit.stock_items?.name || l.description || 'that item',
               qty: Number(hit.qty), amount: Number(hit.qty) * Number(hit.unit_price) }
    }
  }
  return null
}

// True only for "this function does not exist" — PostgREST answers a
// missing RPC with PGRST202, Postgres itself with SQLSTATE 42883. Kept
// deliberately narrow: any other error from record_sale_line is a real
// one and must not be swallowed.
// The eight names the customer box offers before anybody types. It used
// to show the branch's first eight customers alphabetically, which told
// a barman nothing: the people he serves on credit are not the people
// whose names begin with A.
//
// Chris, 17 December 2026: "suggest 4 recent customers and 4 staff".
// The ranking is in credit_picker_suggestions() -- this counter's
// regulars first, by when they last took credit, with staff found
// through their payroll link rather than a "(staff)" suffix.
//
// Returns null, not an empty list, when the function is not installed
// yet. Null means "no suggestions available, show what you used to";
// an empty list would mean "this counter has nobody", which is a
// different thing and a real answer.
export async function loadPickerSuggestions(branchId, locationId) {
  if (!branchId) return null
  const { data, error } = await supabase.rpc('credit_picker_suggestions', {
    p_branch: branchId, p_location: locationId || null,
  })
  if (error) {
    // Deployed ahead of the migration. Falling back quietly is right
    // here: nothing is wrong that the next SQL run will not fix, and a
    // reported failure would outlive the cause.
    if (isMissingFunction(error)) return null
    throw error
  }
  return { recent: data?.recent || [], staff: data?.staff || [] }
}

function isMissingFunction(error) {
  return error?.code === 'PGRST202' || error?.code === '42883'
    || /could not find the function|does not exist/i.test(error?.message || '')
}

// The pre-584 path: two separate inserts, which can leave a sale with
// no payment if the connection dies between them. Only reached when the
// migration has not been run yet, and deleted once both branches are on
// 584.
async function _saveSaleLineUnsafely(a, payRows) {
  const { data: sale, error } = await supabase.from('sales').insert({
    branch_id: a.p_branch, business_date: a.p_business_date,
    occurred_at: a.p_occurred_at, stock_item_id: a.p_stock_item,
    description: a.p_description, location_id: a.p_location, tier: a.p_tier,
    qty: a.p_qty, unit_price: a.p_unit_price, customer_id: a.p_customer,
    backdate_reason: a.p_backdate_reason, receipt_id: a.p_receipt,
    on_behalf_of: a.p_on_behalf_of, recorded_by: a.p_recorded_by,
    order_type: a.p_order_type, writeoff_note: a.p_writeoff_note,
    client_line_id: a.p_client_line_id || null,
  }).select('id').single()
  if (error) throw error
  if (payRows.length) {
    const { error: e2 } = await supabase.from('sale_payments')
      .insert(payRows.map(r => ({ sale_id: sale.id, ...r })))
    if (e2) throw e2
  }
  return sale.id
}

// Records a basket: one sales row per line, with the basket's payment
// split allocated across those lines in order.
async function _saveBasket({ staff, locationId, lines, payments, date, customerId, backdateReason, receiptId, onBehalfOf }) {
  const receipt = receiptId || crypto.randomUUID()
  const buckets = payments.filter(p => Number(p.amount) > 0)
    .map(p => ({ method: p.method, left: Number(p.amount) }))
  for (const line of lines) {
    const amount = Number((line.qty * line.unitPrice).toFixed(2))
    // The sale and its payment split are ONE database step. They used
    // to be two client calls — insert the sale, then insert its
    // payments — with nothing holding them together, so a connection
    // that dropped in the gap left a sale on the books with no payment
    // method and no error anyone would ever see. That is exactly the
    // reasoning behind edit_sale() in migration 257; it was applied to
    // editing a sale and never to creating one. One such orphan was
    // found on 5 November 2026 (Nnewi Minimart, N1,000), out of 5,880
    // sales. record_sale_line() (migration 584) does both inserts in a
    // single transaction and returns the new sale's id.
    //
    // It runs as the caller, not as a privileged definer, so every row
    // policy that governed the two direct inserts still governs these.
    const payRows = []
    let owing = amount
    for (const b of buckets) {
      if (owing <= 0.001 || b.left <= 0.001) continue
      const take = Math.min(owing, b.left)
      payRows.push({ method: b.method, amount: Number(take.toFixed(2)) })
      b.left -= take; owing -= take
    }
    if (owing > 0.001 && buckets.length) {
      payRows.push({ method: buckets[0].method, amount: Number(owing.toFixed(2)) })
    }

    const args = {
      p_branch: staff.branch_id,
      p_business_date: date,
      p_occurred_at: new Date().toISOString(),
      // typed restaurant orders have no catalog item (a plate of food
      // isn't a countable stock unit) — item is null, description
      // carries the typed text instead
      p_stock_item: line.item?.id || null,
      p_description: line.item ? null : (line.description || null),
      // a cross-department pick (e.g. a Restaurant item sold at OpenBar)
      // carries its own sourcing location — that's what both the
      // stock deduction AND the daily takings attribute to, so a
      // walk-in food order counts toward Restaurant's figures, not the
      // bar's, per the explicit decision on how that should work
      p_location: line.locationId || locationId,
      p_tier: line.tier,
      p_qty: line.qty,
      p_unit_price: line.unitPrice,
      p_customer: customerId || null,
      p_backdate_reason: backdateReason || null,
      p_receipt: receipt,
      p_on_behalf_of: onBehalfOf || null,
      p_recorded_by: staff.id,
      // only ever non-'standard' for a typed Staff order carried
      // through the basket — every other line (the vast majority)
      // gets the column's own default
      p_order_type: line.orderType || 'standard',
      p_writeoff_note: line.writeoffNote || null,
      p_payments: payRows,
      // The line's own id, made on the phone the moment the item went
      // into the basket and unchanged through every retry. The database
      // accepts it once (migration 600), so a second tap and a resend
      // of something that already landed both write nothing. A genuine
      // repeat round is a new line with a new id and is unaffected.
      //
      // Near-instant repeat saves had been running at about two a day
      // for at least three weeks before this, almost all at OpenBar
      // (6 November 2026).
      p_client_line_id: line.key || null,
    }

    let saleId
    let created = true
    const { data: rpcResult, error } = await supabase.rpc('record_sale_line', args)
    if (error) {
      // Only when the function itself is not there yet — i.e. the app
      // was deployed before migration 584 was run. Anything else is a
      // real failure and must surface, not be quietly retried a second
      // way. Without this, deploying in the wrong order would stop
      // every till in both branches.
      if (!isMissingFunction(error)) throw error
      saleId = await _saveSaleLineUnsafely(args, payRows)
    } else if (rpcResult && typeof rpcResult === 'object') {
      saleId = rpcResult.id
      created = rpcResult.created !== false
    } else {
      // Pre-600, the function returned a bare id. Read both shapes so
      // it does not matter whether the migration or the deploy lands
      // first.
      saleId = rpcResult
    }
    const sale = { id: saleId }
    // Stock used with this order (water, extra chicken ...): comes off the
    // department's stock and is tied to the order — migration 340b. Done
    // last so a failure here can never leave a half-saved sale; if it does
    // fail, say clearly that the order itself WAS saved.
    //
    // Skipped when the line was already on the book: deducting the same
    // bottle of water twice is exactly the duplicate this change exists
    // to stop.
    if (created && line.stockUsed?.length) {
      try { await recordStockUsed(sale.id, line.stockUsed) }
      catch (e) {
        throw partialStockError(e)
      }
    }
  }
  return receipt
}

export async function recordOrderItemStockUsed(orderItemId, used) {
  const { error } = await supabase.rpc('record_order_item_stock_used', {
    p_item: orderItemId,
    p_lines: used.map(u => ({ item: u.item.id, qty: Number(u.qty) })),
  })
  if (error) throw error
}

// The order WAS saved; only the stock-used part failed — say so plainly so
// nobody enters the charge twice.
const partialStockError = (e) => Object.assign(new Error(
  `The order WAS saved, but the stock used was not recorded (${e.message}). Do not enter it again — tell your manager.`),
  { partial: true })

export async function recordStockUsed(saleId, used) {
  const { error } = await supabase.rpc('record_stock_used', {
    p_sale: saleId,
    p_lines: used.map(u => ({ item: u.item.id, qty: Number(u.qty) })),
  })
  if (error) throw error
}

async function _saveWriteoff({ staff, item, locationId, kind, qty, unitValue, note, date, damageReason }) {
  const { error } = await supabase.from('stock_movements').insert({
    branch_id: staff.branch_id,
    stock_item_id: item.id,
    movement_type: kind, // 'complimentary' | 'damage'
    from_location: locationId,
    to_location: null,
    qty, unit_cost: unitValue,
    business_date: date,
    occurred_at: new Date().toISOString(),
    recorded_by: staff.id,
    is_migrated: false,
    damage_reason: kind === 'damage' ? (damageReason || null) : null,
    note: note || (kind === 'damage' ? 'damaged' : 'PR / complimentary'),
  })
  if (error) throw error
}

// ---------- corrections (manager / gm / admin only) ----------

// Recent activity across sales and stock movements, newest first.
export async function loadActivity(branchId, days = 14, ownOnlyStaffId = null, locationId = null) {
  // own-only matches app_owns_recent7() in the database exactly: today
  // and the six days before, by Lagos calendar date (migration 389)
  const since = ownOnlyStaffId ? lagosDaysAgo(6) : lagosDaysAgo(days)
  const own = (q) => ownOnlyStaffId ? q.eq('recorded_by', ownOnlyStaffId) : q
  // a movement's "location" is from_location OR to_location, same
  // convention rowLocationId already uses for display — filtering by
  // department has to match either side, not one fixed column
  const atLocation = (q, col) => locationId
    ? (col === 'sale' ? q.eq('location_id', locationId)
                       : q.or(`from_location.eq.${locationId},to_location.eq.${locationId}`))
    : q
  // Who recorded it, by name. A corrections list that cannot say whose
  // entry this is makes every judgement about it guesswork, and the
  // page already decides what you may do by comparing recorded_by to
  // your own id — it just never showed it (18 October 2026). Both joins
  // are the ones loadToday and the Store screen already use, so they
  // resolve over the same foreign keys and the same policies.
  // stock_items(name): the name comes from the ROW, not from a list held
  // in the browser (Chris, 25 October 2026 — "the store shows unknown
  // items").
  //
  // The screen used to look every name up in boot.items, which is the
  // SALE items: loadBranchData splits the catalogue in two and keeps
  // supplies in boot.supplyItems. So every supply the storekeeper
  // disbursed came back "Unknown item" — three of them to the Restaurant
  // on 24 October alone. It reads like lost data and is only a lookup in
  // the wrong list.
  //
  // Fixing the list alone would leave the other half: boot also drops
  // is_active = false, so retiring an item would blank its whole history
  // here. Reading the name off the row covers both, and cannot drift
  // from however the catalogue is split in future.
  const saleCols = 'id, business_date, stock_item_id, description, location_id, tier, qty, unit_price, amount,'
    + ' recorded_by, on_behalf_of, created_at, customers(name), stock_items(name),'
    + ' recorder:recorded_by(full_name), stood_in_for:on_behalf_of(full_name)'
  const moveCols = 'id, business_date, stock_item_id, movement_type, from_location, to_location, qty,'
    + ' unit_cost, note, damage_reason, recorded_by, created_at, stock_items(name), staff:recorded_by(full_name)'
  const [sales, moves] = await Promise.all([
    // a sale recorded on someone's behalf belongs on THEIR list, not
    // the recorder's, so match either column
    atLocation(
      (ownOnlyStaffId
        ? supabase.from('sales')
            .select(saleCols)
            .eq('branch_id', branchId).gte('business_date', since)
            .or(`recorded_by.eq.${ownOnlyStaffId},on_behalf_of.eq.${ownOnlyStaffId}`)
        : supabase.from('sales')
            .select(saleCols)
            .eq('branch_id', branchId).gte('business_date', since)
      ), 'sale'
    ).order('created_at', { ascending: false }).limit(300),
    atLocation(own(supabase.from('stock_movements')
      .select(moveCols)
      .eq('branch_id', branchId).gte('business_date', since)
      .is('reference_id', null)          // sale deductions are shown as their sale
      ), 'movement').order('created_at', { ascending: false }).limit(300),
  ])
  if (sales.error) throw sales.error
  if (moves.error) throw moves.error
  return [
    ...sales.data.map(r => ({ ...r, kind: 'sale' })),
    ...moves.data.map(r => ({ ...r, kind: 'movement' })),
  ].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
}

async function _deleteEntry(entry) {
  if (entry.kind === 'sale') {
    // One database step, GM/admin only: payments and sale are removed
    // together or not at all. Two client calls (payments, then sale)
    // could strip a sale's payments and then fail on the sale itself,
    // leaving a sale with no payment — silently gone from the cash-up.
    const { error } = await supabase.rpc('delete_sale', { p_sale: entry.id })
    if (error) throw error
  } else {
    const { error } = await supabase.from('stock_movements').delete().eq('id', entry.id)
    if (error) throw error
  }
}

// Putting a movement in the right department (571).
//
// updateEntry changes the quantity and the cost and nothing else, so
// stock keyed into the wrong place could only be deleted and re-entered
// — losing who recorded it and when. Reception sat at −5 "A Plate of
// Groundnut" because a conversion on 18 October was recorded there
// instead of where the groundnut actually is.
//
// A function rather than a column update: a movement created BY a sale
// must not be moved (the goods would end up somewhere the sale never
// happened), both ends must be at the same branch, and stock cannot come
// from and go to the same place. log_movement_change writes the before
// and after once 571 is in.
export async function correctMovementPlace(movementId, { from, to, date } = {}) {
  const { data, error } = await supabase.rpc('correct_movement_place', {
    p_movement: movementId,
    p_from: from === undefined ? null : from,
    p_to: to === undefined ? null : to,
    p_date: date || null,
  })
  if (error) throw error
  return data
}

export async function updateEntry(entry, { qty, unitPrice }) {
  // Stock movements only. The sale branch that used to be here collapsed
  // every payment into ONE row of the first method found (or 'cash') — so
  // correcting the quantity on a part-cash, part-credit sale would have
  // erased the credit, and the customer's debt with it. Nothing called it
  // for sales (Corrections uses updateSaleWithPayments), and direct sale
  // edits are now refused by the database (257) — so it is removed rather
  // than left as a trap.
  if (entry.kind === 'sale') {
    throw new Error('Sales are edited with updateSaleWithPayments, which keeps the payment split.')
  }
  const patch = { qty }
  if (unitPrice !== undefined && unitPrice !== null && unitPrice !== '') patch.unit_cost = unitPrice
  const { error } = await supabase.from('stock_movements').update(patch).eq('id', entry.id)
  if (error) throw error
}

export async function loadAudit(branchId, limit = 100) {
  const { data, error } = await supabase
    .from('inventory_audit')
    .select('id, happened_at, action, entity, summary, done_by_name, business_date')
    .eq('branch_id', branchId)
    .order('happened_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return data
}

// ---------- daily financials: one round trip, not four ----------
// Replaces the old loadReconciliation + loadDailySummary pair, which
// each fired their own Promise.all internally — four separate
// requests total, all genuinely concurrent already, so combining
// them in JS alone would have changed nothing. This calls one
// database function that computes everything server-side instead.
// Money a guest paid AT a department (e.g. "charge to a room" settled at
// MainBar) is that department's money: it collects a debt the department
// raised when it charged the room. Reception's own payments are excluded;
// they have their own dashboard. One department when locationId is given,
// every non-Reception department otherwise.
export async function loadGuestCollections(branchId, date, locationId = null) {
  let q = supabase.from('payments')
    .select(`id, method, amount, location_id, created_at,
             collected:stock_locations!location_id(name),
             staff:received_by(full_name),
             stays(rooms(room_number), guests!guest_id(full_name))`)
    .eq('branch_id', branchId).eq('business_date', date)
    .not('location_id', 'is', null)
  if (locationId) q = q.eq('location_id', locationId)
  const { data, error } = await q.order('created_at', { ascending: false })
  if (error) throw error
  return (data || []).filter(p => !/reception|front/i.test(p.collected?.name || ''))
}

export async function loadDailyFinancials(branchId, date, locationId) {
  const { data, error } = await supabase.rpc('get_daily_financials', {
    p_branch: branchId, p_date: date, p_location: locationId || null,
  })
  if (error) throw error
  return {
    byMethod: data.byMethod || {},
    nonRevenue: data.nonRevenue || [],
    // Debt settled WITHOUT money changing hands: deducted from wages
    // (276) or written off (296). Both are excluded from debtRecovered
    // and totalMoneyIn, so they must be shown separately or a large
    // settlement happens with nothing on screen to say so.
    debtClearedByPayroll: Number(data.debtClearedByPayroll || 0),
    debtWrittenOff: Number(data.debtWrittenOff || 0),
    grossSales: Number(data.grossSales || 0),
    received: Number(data.received || 0),
    creditRaised: Number(data.creditRaised || 0),
    unqualifiedCredit: Number(data.unqualifiedCredit || 0),
    // Debt recovered now covers BOTH kinds, because they are the same
    // thing (531): a customer paying off an account, and a guest paying
    // off what a department let them charge to their room. Kept split
    // underneath so the day can still say which was which.
    //
    // recoveredBy carries both, and it is what the POS/Cash figures are
    // built from — the app must NOT add room-bill money on top of it
    // any more, or the same naira is counted twice.
    debtRecovered: Number(data.debtRecovered || 0),
    recoveredBy: data.recoveredBy || {},
    recoveredFromCustomers: Number(data.recoveredFromCustomers || 0),
    recoveredFromRooms: Number(data.recoveredFromRooms || 0),
    customerRecoveredBy: data.customerRecoveredBy || {},
    roomRecoveredBy: data.roomRecoveredBy || {},
    roomChargedCountedAsSales: Number(data.roomChargedCountedAsSales || 0),
    totalMoneyIn: Number(data.totalMoneyIn || 0),
  }
}

export async function loadVariances(branchId, days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('v_sale_variances')
    .select('sale_id, business_date, item_name, qty, unit_price, expected, allocated, difference, recorded_by_name')
    .eq('branch_id', branchId).gte('business_date', since)
    .order('business_date', { ascending: false })
  if (error) throw error
  return data
}

export async function loadOpeningDate(branchId) {
  const { data, error } = await supabase.from('branches')
    .select('opening_balance_date').eq('id', branchId).maybeSingle()
  if (error) return null
  return data?.opening_balance_date || null
}



// ---------- customers & credit ----------
export async function loadCustomers(branchId) {
  const { data, error } = await supabase.from('customers')
    .select('id, name, phone, served_by, no_more_credit').eq('branch_id', branchId)
    .eq('is_active', true).order('name')
  if (error) throw error
  return data
}

// Accounts that have been pointed at a guest, and who that guest is.
//
// Linking routes the money onto the right folio but renames nothing, so
// a credit account somebody opened as "Main bar" or "Suite" keeps that
// name on every list — and the list exists to tell you who to ask.
// "Suite" is Sir Ben Etiaba owing ₦46,000 (17 November 2026).
export async function loadLinkedGuestNames(branchId) {
  const { data, error } = await supabase.from('customers')
    .select('id, linked_guest_id, guests!linked_guest_id(full_name)')
    .eq('branch_id', branchId).not('linked_guest_id', 'is', null)
  if (error) return {}
  const out = {}
  for (const r of data || []) {
    const n = r.guests?.full_name
    if (n) out[r.id] = n
  }
  return out
}

// Which customers are on no credit. A tiny read of its own, so the
// Credit page does not pull the whole customer table to learn about a
// handful of flags.
export async function loadNoCreditIds(branchId) {
  const { data, error } = await supabase.from('customers')
    .select('id').eq('branch_id', branchId).eq('no_more_credit', true)
  if (error) return []
  return (data || []).map(r => r.id)
}

// "This person gets nothing more" — a decision about one customer, which
// a branch-wide figure cannot express. ₦50,000 cannot say Chike is cut
// off while leaving a good customer his ₦40,000.
//
// It does not block anything at the save button, and it is not meant to:
// the drink is poured, written on paper, and keyed the next morning, so
// by the time the app sees it the credit was given hours ago. What the
// flag does is put the name in front of whoever opens the sales page,
// and onto the list that goes to the bar.
export async function setCustomerNoCredit(customerId, on) {
  const { data, error } = await supabase.from('customers')
    .update({ no_more_credit: !!on }).eq('id', customerId).select('id')
  if (error) throw error
  // Same blind spot as the guest link (24 November 2026): a refused
  // update is silent, and this one decides whether a name is flagged to
  // the whole bar. Reporting "done" over a write that did not happen is
  // worse here than an error.
  if (!data?.length) throw new Error('That did not save. Your role may not be allowed to change customer records.')
}

export async function createCustomer(branchId, name, servedBy) {
  const { data, error } = await supabase.from('customers')
    .insert({ branch_id: branchId, name: tidyName(name), served_by: servedBy || null })
    .select('id, name, served_by').single()
  if (error) {
    // the unique index caught a duplicate spelling — reuse the record
    // that already exists instead of failing the sale
    if (String(error.code) === '23505') {
      const { data: found } = await supabase.from('customers')
        .select('id, name, served_by').eq('branch_id', branchId)
        .eq('name_key', normalizeCustomerName(name)).maybeSingle()
      if (found) return found
    }
    throw error
  }
  return data
}

// staffId narrows to one person's debtors; RLS already hides other
// people's rows from bar staff, so this is for managers filtering
// Whose entry is this? One rule, used everywhere a person filter is
// applied, copied from v_customer_balances_by_staff rather than
// reinvented: a sale the storekeeper keyed on behalf of the barman was
// SERVED by the barman. The filters below and the main balances list
// therefore always agree about what "Ikenna's" means — which matters
// more than any one of them being clever on its own.
const servedByFilter = (staffId, ownColumn) =>
  `${ownColumn}.eq.${staffId},and(${ownColumn}.is.null,recorded_by.eq.${staffId})`

// What a customer owes across the WHOLE branch, and the branch's limit.
//
// Deliberately not per department. Mr Chike Ifeadi's N56,700 was split
// between OpenBar and the Restaurant and neither half looked alarming;
// the limit is about one person's exposure, so the warning has to be
// measured the same way the database measures it (14 November 2026).
export async function loadBranchOwed(branchId) {
  const [bal, br] = await Promise.all([
    supabase.from('v_customer_balances_by_staff')
      .select('customer_id, balance').eq('branch_id', branchId),
    supabase.from('branches').select('credit_limit').eq('id', branchId).maybeSingle(),
  ])
  if (bal.error) throw bal.error
  const owed = {}
  for (const r of bal.data || []) {
    owed[r.customer_id] = (owed[r.customer_id] || 0) + Number(r.balance || 0)
  }
  return { owed, limit: br.data?.credit_limit != null ? Number(br.data.credit_limit) : null }
}

export async function loadBalances(branchId, locationId, staffId) {
  let q = supabase.from('v_customer_balances_by_staff')
    .select('customer_id, location_id, staff_id, staff_name, name, phone, served_by, credit_taken, repaid, balance, first_credit_date, last_credit_date')
    .eq('branch_id', branchId)
  if (locationId) q = q.eq('location_id', locationId)
  if (staffId) q = q.eq('staff_id', staffId)
  // Most recent credit activity first — applies uniformly across
  // every department's view, since they all call this same function.
  const { data, error } = await q.order('last_credit_date', { ascending: false })
  if (error) throw error
  return data
}

// Who served each line on a customer's statement (Chris, 25 October
// 2026). A customer querying a line asks "who gave me this?", and until
// now the invoice could not say — the name was on the record all along,
// just never printed.
//
// on_behalf_of first, then recorded_by: a sale keyed by the storekeeper
// on behalf of the barman was SERVED by the barman. That is the same
// precedence credit_chain uses (570), so the statement and the chain
// name the same person.
//
// The names are fetched in one separate lookup rather than embedded in
// the select. on_behalf_of is a second staff column on the same table
// and an embed needs a foreign key PostgREST can see; guessing one is
// exactly what broke the Recently-added feed on both branches on
// 24 October. A plain lookup by id cannot fail that way.
export async function loadCustomerLedger(branchId, customerId, locationId, staffId) {
  let sq = supabase.from('sales')
    .select('id, business_date, qty, unit_price, stock_item_id, description, location_id, tier, recorded_by, on_behalf_of, sale_payments(method, amount)')
    .eq('branch_id', branchId).eq('customer_id', customerId)
  let rq = supabase.from('credit_repayments')
    .select('id, paid_on, method, amount, note, location_id, credit_staff_id, recorded_by')
    .eq('branch_id', branchId).eq('customer_id', customerId)
  if (locationId) { sq = sq.eq('location_id', locationId); rq = rq.eq('location_id', locationId) }
  if (staffId) {
    sq = sq.or(`recorded_by.eq.${staffId},on_behalf_of.eq.${staffId}`)
    rq = rq.eq('credit_staff_id', staffId)
  }
  const [sales, repays] = await Promise.all([
    sq.order('business_date', { ascending: false }),
    rq.order('paid_on', { ascending: false }),
  ])
  if (sales.error) throw sales.error
  if (repays.error) throw repays.error
  const credit = sales.data
    .map(s => ({ ...s, credit: (s.sale_payments || [])
      .filter(p => p.method === 'credit')
      .reduce((a, p) => a + Number(p.amount), 0) }))
    .filter(s => s.credit > 0)

  // One lookup for every name on the statement, both tables at once.
  const ids = [...new Set([
    ...credit.flatMap(r => [r.on_behalf_of, r.recorded_by]),
    ...repays.data.flatMap(r => [r.credit_staff_id, r.recorded_by]),
  ].filter(Boolean))]
  let names = {}
  if (ids.length) {
    const { data: who } = await supabase.from('staff').select('id, full_name').in('id', ids)
    for (const w of (who || [])) names[w.id] = w.full_name
  }
  // A missing name is left empty, never guessed at. A statement that
  // prints the wrong server is worse than one that prints none.
  const nameOf = (...maybe) => {
    for (const id of maybe) if (id && names[id]) return names[id]
    return ''
  }
  return {
    credit: credit.map(r => ({ ...r, served_by: nameOf(r.on_behalf_of, r.recorded_by) })),
    repayments: repays.data.map(r => ({ ...r, taken_by: nameOf(r.credit_staff_id, r.recorded_by) })),
  }
}

// clientRef is the payment's own id, made on the phone before the first
// attempt and unchanged through every retry (migration 621). The database
// accepts it once, so a resend of something that already landed writes
// nothing.
//
// This is the same fault sales had and migration 600 fixed. A repayment
// queued by the outbox is retried when the signal returns - but a
// connection can drop AFTER the row was written, the reply simply lost on
// the way back, and the retry then wrote it again. The Tailor's N1,200
// went in four times that way at Nnewi OpenBar on 28 October, N3,600 of
// recovered debt that never came in. A genuine second payment of the same
// amount carries its own ref and is unaffected.
async function _saveRepayment({ staff, customerId, amount, method, paidOn, note, locationId, creditStaffId, clientRef, settlesSaleId }) {
  const row = {
    branch_id: staff.branch_id, customer_id: customerId, location_id: locationId || null,
    credit_staff_id: creditStaffId || staff.id,
    amount, method, paid_on: paidOn, note: note || null, recorded_by: staff.id,
    // Which one credit this payment is aimed at, when the customer is
    // clearing something particular. Null is the ordinary case.
    settles_sale_id: settlesSaleId || null,
  }
  // Runs as the caller, not as a privileged definer, so every row policy
  // that governed the direct insert still governs this.
  const { error } = await supabase.rpc('record_repayment', {
    p_branch: row.branch_id, p_customer: row.customer_id, p_location: row.location_id,
    p_credit_staff: row.credit_staff_id, p_amount: amount, p_method: method,
    p_paid_on: paidOn, p_note: row.note, p_recorded_by: staff.id,
    p_client_ref: clientRef || null, p_settles_sale: settlesSaleId || null,
  })
  if (!error) return
  // Only when the function is not there yet - i.e. the app was deployed
  // before migration 621 was run. Anything else is a real failure and
  // must surface rather than be quietly retried a second way.
  if (!isMissingFunction(error)) throw error
  const { error: direct } = await supabase.from('credit_repayments').insert(row)
  if (direct) throw direct
}

// ---------- held for the GM ----------
//
// A repayment refused because the day is closed is not lost and not
// silently dropped: it is held, and the GM lets it in or turns it away.
// With no GM valve on the collect screen this queue is the ONLY route
// late money has, so it has to be dependable rather than a corner of the
// app nobody opens.

// The trigger's own sentence, recognised rather than guessed at. Any
// other refusal - a future date, your own account, far above the debt -
// has no route in and must surface to the person instead.
export function isClosedDayRefusal(err) {
  // The error CODE decides, not the sentence. Matching on wording meant a
  // reworded message would silently stop offering the GM — money that
  // should have been held would simply be refused, with nothing failing
  // loudly. The text match stays as a fallback for an app build newer
  // than the database.
  if (err?.code === 'CLSDY') return true
  return /is closed/i.test(String(err?.message || ''))
}

export async function submitPendingRepayment({ staff, customerId, amount, method, paidOn,
                                               note, locationId, creditStaffId, clientRef, reason }) {
  const { data, error } = await supabase.rpc('submit_pending_repayment', {
    p_branch: staff.branch_id, p_customer: customerId, p_location: locationId || null,
    p_credit_staff: creditStaffId || null, p_amount: amount, p_method: method,
    p_paid_on: paidOn, p_note: note || null, p_client_ref: clientRef || null,
    p_reason: reason || null, p_submitted_by: staff.id,
  })
  if (error) throw error
  return data
}

export async function loadPendingRepayments(branchId, viewerId, days = 60) {
  const { data, error } = await supabase.rpc('pending_repayments_for',
    { p_branch: branchId, p_viewer: viewerId, p_days: days })
  if (error) throw error
  return data || []
}

export async function approvePendingRepayment(id, decidedBy, note) {
  const { data, error } = await supabase.rpc('approve_pending_repayment',
    { p_id: id, p_decided_by: decidedBy, p_note: note || null })
  if (error) throw error
  return data
}

export async function rejectPendingRepayment(id, decidedBy, reason) {
  const { error } = await supabase.rpc('reject_pending_repayment',
    { p_id: id, p_decided_by: decidedBy, p_reason: reason })
  if (error) throw error
}

// A repayment taken at the front desk belongs to whoever gave the credit,
// not to whoever happened to be standing at the desk (Chris, 9 November
// 2026).
//
// Mr Michael's N3,000 went in under Daniel, who never served him. It
// cleared nobody: Chidera's N1,500 and Prosper's N1,000 still read unpaid,
// and Daniel's new minus N3,000 dragged MainBar's column below zero, so
// the guest disappeared from the bar's own list of who owes. Prosper
// reported it as credit that would not show. Four accounts and N19,700
// were sitting that way when it was found.
//
// So the money is split across the people actually owed at that
// department, oldest credit first, and written as one row each. Anything
// above the debt is a real overpayment and goes to whoever served the
// customer there last, because that is who will serve them next - never to
// someone who gave no credit, which is the fault this replaces.
async function _saveRepaymentByCredit({ staff, customerId, amount, method, paidOn, note, locationId, clientRef }) {
  // The base reference is made by the caller BEFORE the first attempt and
  // is the same on every retry; partRef turns it into one stable
  // reference per part. Required, and loudly: it used to be minted with
  // crypto.randomUUID() inside the loop below, which meant a collection
  // that failed halfway and was tapped again wrote the parts that had
  // already landed a second time. A missing base has to fail here, where
  // it is obvious, rather than quietly duplicate money later.
  if (!clientRef) throw new Error('A repayment split needs a clientRef made before the first attempt')
  // No department means no slices to split across - the row is written as
  // it always was rather than guessed at.
  let slices = []
  if (locationId) {
    const { data, error } = await supabase.from('v_customer_balances_by_staff')
      .select('staff_id, balance, first_credit_date, last_credit_date')
      .eq('branch_id', staff.branch_id)
      .eq('customer_id', customerId)
      .eq('location_id', locationId)
    if (error) throw error
    slices = (data || []).map(r => ({
      staffId: r.staff_id, balance: r.balance,
      firstCreditDate: r.first_credit_date, lastCreditDate: r.last_credit_date,
    }))
  }
  // The arithmetic lives in creditsplit.js, on its own and under test.
  const parts = splitRepaymentByCredit(slices, amount, staff.id)
  for (let i = 0; i < parts.length; i++) {
    await _saveRepayment({
      staff, customerId, amount: parts[i].amount, method, paidOn, note, locationId,
      creditStaffId: parts[i].staffId, clientRef: partRef(clientRef, i),
    })
  }
}

// ---------- stock counts ----------
export async function loadCounts(branchId) {
  const { data, error } = await supabase.from('stock_counts')
    .select(`id, count_date, status, location_id, counted_by, verified_by, submitted_at, verified_at, note,
             counter:counted_by(full_name), verifier:verified_by(full_name)`)
    .eq('branch_id', branchId).order('created_at', { ascending: false }).limit(40)
  if (error) throw error
  return data
}

export async function loadCountLines(countId) {
  const { data, error } = await supabase.from('stock_count_lines')
    .select('stock_item_id, system_qty, counted_qty, auditor_adjusted, adjusted_by, variance_reason')
    .eq('count_id', countId)
  if (error) throw error
  return data
}

export async function saveCountLine(countId, itemId, qty) {
  const { error } = await supabase.from('stock_count_lines')
    .update({ counted_qty: qty }).eq('count_id', countId).eq('stock_item_id', itemId)
  if (error) throw error
}

// Why this line differs from the book (migration 545). Carried onto the
// stock movement when the count posts, so the item's history says why
// the figure moved and not merely that it did. verify_stock_count and
// post_opening_balance both refuse to post without it — this is the
// pleasant way to supply it, not the rule itself.
export async function saveCountReason(countId, itemId, reason) {
  const { error } = await supabase.from('stock_count_lines')
    .update({ variance_reason: reason || null })
    .eq('count_id', countId).eq('stock_item_id', itemId)
  if (error) throw error
}

async function _submitCount(countId) {
  const { error } = await supabase.rpc('submit_stock_count', { p_count: countId })
  if (error) throw error
}

export async function startCountOfType({ staff, locationId, stockMap, items, countType, countDate }) {
  const { data: count, error } = await supabase.from('stock_counts').insert({
    branch_id: staff.branch_id, location_id: locationId,
    counted_by: staff.id, status: 'draft',
    count_type: countType, count_date: countDate,
  }).select('id').single()
  if (error) throw error
  const lines = items.map(i => ({
    count_id: count.id, stock_item_id: i.id,
    system_qty: stockMap[`${i.id}:${locationId}`] ?? 0, counted_qty: null,
  }))
  const { error: e2 } = await supabase.from('stock_count_lines').insert(lines)
  if (e2) throw e2
  return count.id
}

export async function postOpeningBalance(countId) {
  const { error } = await supabase.rpc('post_opening_balance', { p_count: countId })
  if (error) throw error
}

async function _verifyCount(countId) {
  const { error } = await supabase.rpc('verify_stock_count', { p_count: countId })
  if (error) throw error
}

async function _deleteCount(countId) {
  const { error: e1 } = await supabase.from('stock_count_lines').delete().eq('count_id', countId)
  if (e1) throw e1
  const { error } = await supabase.from('stock_counts').delete().eq('id', countId)
  if (error) throw error
}


// ---------- catalog ----------
export async function loadAllCatalogItems(branchId) {
  const { data, error } = await supabase.from('stock_items')
    .select('*').eq('branch_id', branchId).order('name')
  if (error) throw error
  return data
}

export async function deleteCatalogItem(itemId) {
  const { error } = await supabase.rpc('delete_stock_item', { p_item: itemId })
  if (error) throw error
}

export async function saveItemPrices(itemId, patch) {
  const { error } = await supabase.from('stock_items').update(patch).eq('id', itemId)
  if (error) throw error
}

export async function createItem(branchId, fields) {
  // code has a per-branch unique constraint and is auto-generated
  // (no longer user-entered), so on the rare chance of a collision,
  // retry once with a fresh suffix rather than surface a constraint
  // error the person can't act on
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await supabase.from('stock_items')
      .insert({ branch_id: branchId, ...fields }).select('*').single()
    if (!error) return data
    const isDup = error.code === '23505' || /duplicate|unique/i.test(error.message || '')
    if (isDup && attempt === 0) {
      fields = { ...fields, code: (fields.code || 'ITEM').split('-')[0]
        + '-' + Math.random().toString(36).slice(2, 6).toUpperCase() }
      continue
    }
    throw error
  }
}

// ---------- split-payment aware corrections ----------
export async function loadSalePayments(saleId) {
  const { data, error } = await supabase.from('sale_payments')
    .select('id, method, amount').eq('sale_id', saleId)
  if (error) throw error
  return data
}

// Edit a sale's quantity, price and payment split in ONE database step.
// Previously three client calls — update the sale, delete its payments,
// re-add them — which meant everyone who could edit also held the right
// to delete payment rows directly, and a failure between the calls could
// leave a sale with no payment. edit_sale() (migration 257) does it
// atomically and applies the same who-may-edit rule itself.
export async function updateSaleWithPayments(saleId, { qty, unitPrice, payments, businessDate }) {
  const { error } = await supabase.rpc('edit_sale', {
    p_sale: saleId, p_qty: qty, p_unit_price: unitPrice,
    p_payments: payments.map(p => ({ method: p.method, amount: Number(p.amount) || 0 })),
    // null = leave the date as it is. The database refuses a date change
    // from anyone not allowed to make one, and the usual date rules
    // (no future dates, nothing before opening, backdate window) apply.
    p_business_date: businessDate || null,
  })
  if (error) throw error
}

export async function loadRecovery(branchId, locationId, days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  // Write-offs are not recoveries: nothing was collected, the debt was
  // forgiven. Including them would show N250,100 "recovered" on the day
  // it was written off. Payroll deductions DO stay — that money is
  // genuinely recovered, just from wages rather than a till.
  //
  // A sponsor settlement is out for the same reason (28 November 2026).
  // Three UNIZIK guests' meals came off their tabs because the
  // university owes them, not because anybody paid: N30,000 keyed as
  // POS at the Restaurant that no terminal ever took. The debt moved to
  // the organisation's account, where it is a draw and will be invoiced.
  // Counting it here would report it as collected twice over — once as
  // recovery, once again when the university actually pays.
  let q = supabase.from('v_debt_recovery')
    .select('id, paid_on, method, amount, note, customer_name, location_name, recovered_by_name, credit_staff_name, location_id, first_credit_date, last_credit_date')
    .eq('branch_id', branchId).gte('paid_on', since)
    .not('method', 'in', '("writeoff","sponsor")')
  if (locationId) q = q.eq('location_id', locationId)
  const { data, error } = await q.order('paid_on', { ascending: false })
  if (error) throw error
  return data
}

// Editing an already-recorded repayment — Auditor/Admin/Manager/GM
// only (enforced by RLS regardless of what the UI shows).
export async function updateRepayment(id, patch) {
  const { error } = await supabase.from('credit_repayments')
    .update(patch).eq('id', id)
  if (error) throw error
}

// Deleting one — narrower than editing: Admin/GM only, enforced by
// its own RLS policy (repay_remove), confirmed and narrowed
// specifically for this rather than assumed to already match.
async function _deleteRepayment(id) {
  const { error } = await supabase.from('credit_repayments').delete().eq('id', id)
  if (error) throw error
}

// The two legs of a conversion live in their own file so node can test
// them — see src/lib/conversion.js. Re-exported here so every caller
// keeps importing from data.js and no import site had to change.
export { conversionRows } from './conversion'

async function _saveMovements(rows) {
  // A reference per row, stamped BEFORE the first attempt and onto the
  // row objects themselves — the outbox keeps this same array, so a
  // retry arrives carrying the same references.
  //
  // A connection that drops AFTER the write leaves the app believing it
  // failed; without this the retry wrote a second set of movements
  // nobody could tell from the first, and a stock figure can sit wrong
  // for weeks before anyone counts (103 groundnut plates, 12 November).
  // Sales got this in migration 600, repayments in 621; stock was the
  // last write without it.
  for (const r of rows) if (!r.client_ref) r.client_ref = crypto.randomUUID()
  const { error } = await supabase.from('stock_movements')
    .upsert(rows, { onConflict: 'client_ref', ignoreDuplicates: true })
  if (error) throw error
}


// ---------- receipts ----------
export async function loadReceipt(receiptId) {
  const { data, error } = await supabase.from('sales')
    .select(`id, business_date, qty, unit_price, tier, stock_item_id, description, location_id,
             customer_id, recorded_by, created_at,
             sale_payments(method, amount),
             customers(name, phone),
             stock_items(name),
             staff:recorded_by(full_name)`)
    .eq('receipt_id', receiptId)
    .order('created_at')
  if (error) throw error
  return data
}

// people who record sales at this branch, for the manager's filter
// Staff who work a specific location — for "recording on behalf of".
// A person with NO staff_locations rows sees every department (same
// rule the app uses everywhere else), so they show up regardless of
// which location is passed in; someone assigned elsewhere does not.
export async function loadStaffForLocation(branchId, locationId) {
  const { data, error } = await supabase.from('staff')
    .select(`id, full_name, role, staff_locations(location_id)`)
    .eq('branch_id', branchId).eq('is_active', true)
    .in('role', ['bar', 'front_desk'])
    .order('full_name')
  if (error) return []
  return data
    .filter(s => !locationId || !(s.staff_locations || []).length
                 || (s.staff_locations || []).some(l => l.location_id === locationId))
    .map(({ staff_locations, ...s }) => s)
}
export async function deleteCustomer(customerId) {
  const { error } = await supabase.rpc('delete_customer', { p_customer: customerId })
  if (error) throw error
}

export async function deactivateCustomer(customerId) {
  const { data, error } = await supabase.from('customers')
    .update({ is_active: false }).eq('id', customerId).select('id')
  if (error) throw error
  if (!data?.length) throw new Error('That account was not switched off. Your role may not be allowed to change customer records.')
}

// Everything that has ARRIVED anywhere, newest first (Chris, 24 October
// 2026). The Stock page could say what is on a shelf but never how it
// got there — so stock added to the wrong department looked exactly like
// stock that had always been there, and the only clue was a figure going
// below zero somewhere else.
//
// Every movement with a to_location: supplies received into the store,
// transfers and issues out to departments, and the incoming half of a
// conversion. from_location says where it came from, which is what makes
// a wrong department obvious at a glance.
export async function loadRecentlyAdded(branchId, locationId = null, days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  let q = supabase.from('stock_movements')
    // received_by is the receiver's NAME, typed into the box on the Store
    // page — not a link to a staff row. Asking PostgREST to join it broke
    // the whole feed on both branches (25 October 2026). recorded_by IS a
    // staff id, and keeps its join.
    .select(`id, business_date, created_at, qty, movement_type, note,
             from_location, to_location, received_by,
             stock_items(name), staff:recorded_by(full_name)`)
    .eq('branch_id', branchId)
    .not('to_location', 'is', null)
    .gte('business_date', since)
  if (locationId) q = q.eq('to_location', locationId)
  const { data, error } = await q
    .order('business_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(300)
  if (error) throw error
  return data || []
}

// what a department has received from the store — transfers and
// issues, newest first. Used on the Store screen's history section.
export async function loadDepartmentHistory(branchId, locationId, days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('stock_movements')
    .select(`business_date, qty, received_by, movement_type, created_at, note, stock_item_id,
             stock_items(name), staff:recorded_by(full_name)`)
    .eq('branch_id', branchId).eq('to_location', locationId)
    .in('movement_type', ['transfer', 'issue'])
    .gte('business_date', since)
    .order('business_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(150)
  if (error) throw error
  return data
}

// Receive (IN): stock arriving into the store from suppliers.
export async function loadReceiveHistory(branchId, storeId, days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('stock_movements')
    // note carries the pack arithmetic a receive was keyed with — "5
    // crates × 12" — so the history can show what was actually carried
    // in, not only the 60 it became (575).
    .select(`business_date, qty, received_by, created_at, note, stock_item_id,
             stock_items(name), staff:recorded_by(full_name)`)
    .eq('branch_id', branchId).eq('to_location', storeId)
    .eq('movement_type', 'restock')
    .gte('business_date', since)
    .order('business_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(150)
  if (error) throw error
  return data
}

// Move Between Depts: transfers leaving a specific department for
// another (filtered by the FROM department, since that's what the
// user picks first in Move mode).
export async function loadMoveHistory(branchId, fromLocationId, days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('stock_movements')
    .select(`business_date, qty, received_by, created_at, from_location, to_location, note, stock_item_id,
             stock_items(name), staff:recorded_by(full_name)`)
    .eq('branch_id', branchId).eq('from_location', fromLocationId)
    .eq('movement_type', 'transfer')
    .gte('business_date', since)
    .order('business_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(150)
  if (error) throw error
  return data
}

// Convert: conversions at a specific department. A conversion is two
// linked rows (one out, one in) sharing a note; we show the "in"
// side (to_location set) so each conversion appears once with its
// produced item, and the note carries the full "X → Y" detail.
export async function loadConvertHistory(branchId, locationId, days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('stock_movements')
    .select(`business_date, qty, note, created_at, stock_item_id,
             stock_items(name), staff:recorded_by(full_name)`)
    .eq('branch_id', branchId).eq('to_location', locationId)
    .eq('movement_type', 'conversion')
    .gte('business_date', since)
    .order('business_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(150)
  if (error) throw error
  return data
}

// how many counts are sitting in 'submitted', waiting on an auditor —
// used for the in-app badge shown to auditor/storekeeper/manager/gm/admin
export async function loadPendingVerifications(branchId) {
  const { count, error } = await supabase.from('stock_counts')
    .select('id', { count: 'exact', head: true })
    .eq('branch_id', branchId).eq('status', 'submitted')
  if (error) return 0
  return count || 0
}

// Draft counts — started but never submitted. These are the classic
// "incomplete task left rotting" case: someone began a count and
// walked away. Returns who started each and how long ago, so the
// banner can name it. Scoped by RLS, so a bar hand only sees their
// own drafts; a manager/gm sees the branch's.
export async function loadUnfinishedCounts(branchId) {
  const { data, error } = await supabase.from('stock_counts')
    .select('id, location_id, count_date, counted_by, created_at, counter:counted_by(full_name)')
    .eq('branch_id', branchId).eq('status', 'draft')
    .order('created_at', { ascending: true })
  if (error) return []
  return data || []
}

// Auditor corrects one line of a submitted count before verifying —
// overwrites the counted quantity and flags the line as
// auditor-adjusted. Only works on a submitted (not verified) count,
// enforced in the database function.
export async function auditorAdjustCountLine(countId, itemId, qty, reason) {
  const { error } = await supabase.rpc('auditor_adjust_count_line', {
    p_count: countId, p_item: itemId, p_qty: qty, p_reason: reason,
  })
  if (error) throw error
}

// ---------- Reception & Order: charging items to a hotel room ----------
// Shares the front-desk app's schema (stays/orders/order_items) in the
// same Supabase project — not a separate system. RLS on those tables
// is already open to any authenticated staff on their own branch, so
// no new security is needed here, only the queries themselves.

// Live stays (reserved/occupied) matching a room number or guest name.
// How long a guest stays on the Room guest list after they check out
// (Chris, 26 November 2026). A man settles his room at midday and is
// still in the bar at four; dropping him off the list the moment the
// front desk closes his stay means the bar cannot put his drinks on
// his own name, and the tab gets opened under something invented.
export const RECENTLY_OUT_HOURS = 12

export async function searchLiveStays(branchId, query) {
  const q = (query || '').trim()
  // Checked out within the last RECENTLY_OUT_HOURS counts as live here
  // too (Chris, 26 November 2026). A charge missed while the guest was
  // still at the table is put on the room he actually had, not on a
  // name somebody invents afterwards. The list says "Checked out"
  // beside him so the choice is made with eyes open: the front desk
  // has closed that stay, so anything added to it is money still to
  // collect rather than money waiting at the desk.
  const since = new Date(Date.now() - RECENTLY_OUT_HOURS * 3600e3).toISOString()
  let req = supabase.from('stays')
    .select(`id, status, check_in_date, scheduled_out, checked_out_at,
             guests!guest_id(full_name, phone), rooms(room_number)`)
    .eq('branch_id', branchId)
    .or(`status.in.(reserved,occupied),and(status.eq.checked_out,checked_out_at.gte.${since})`)
    .order('check_in_date', { ascending: false })
    .limit(30)
  const { data, error } = await req
  if (error) throw error
  if (!q) return data
  const needle = q.toLowerCase()
  return data.filter(s =>
    s.rooms?.room_number?.toLowerCase().includes(needle) ||
    s.guests?.full_name?.toLowerCase().includes(needle) ||
    s.guests?.phone?.includes(q))
}

// One item charged to a room = one order + one order_item, matching
// exactly how the front-desk's own folio drawer adds a charge — so a
// room's bill looks identical whether it was added there or from a
// bar's till here. location_id is what the new stock-decrement
// trigger (108b) uses to know which department's stock to pull from;
// category is inferred from that same location's name.
// item + locationId for a catalog pick (drinks/minimart, real stock);
// OR description (no item, no locationId) for a typed restaurant
// order — always category 'food', no stock link, matching how
// walk-in restaurant orders work in the normal Sales flow.
// Every room charge must name a department that actually sells something.
//
// Reception sells nothing of its own — it charges on another department's
// behalf — so a line attributed to Reception belongs to nobody: it shows
// on no department's list and the department that provided the goods never
// sees it. Before migration 503 such a line saved with no department at
// all and fell back to Restaurant by category, which was right by luck for
// food and wrong for anything else.
//
// Refusing here rather than at one screen means every path is covered: the
// room-charge sheet, a single charge, and a basket.
const assertSellingDept = (locationName) => {
  if (!locationName) {
    throw new Error('This charge has no department. Pick the department whose goods these are.')
  }
  if (/reception/i.test(locationName)) {
    throw new Error('Reception cannot be the department on a room charge — '
      + 'it sells nothing of its own. Choose the department the goods came from '
      + '(Restaurant, MainBar, Minimart and so on).')
  }
}

async function _chargeItemToRoom({ staff, stayId, item, locationId, locationName,
                                          description, qty, unitPrice, businessDate,
                                          orderType, writeoffNote, stockUsed }) {
  assertSellingDept(locationName)
  // Category follows the DEPARTMENT, for a typed line as much as a
  // catalogue one. It used to be hardcoded 'food' on anything typed,
  // which filed a typed bar charge as Restaurant food.
  const category = chargeCategoryFor(locationName)
  const { data: order, error: oErr } = await supabase.from('orders').insert({
    branch_id: staff.branch_id, stay_id: stayId, business_date: businessDate,
    settlement: 'charged_to_room', served_by: staff.id,
  }).select('id').single()
  if (oErr) throw oErr
  const { data: oi, error: iErr } = await supabase.from('order_items').insert({
    order_id: order.id, category,
    stock_item_id: item?.id || null,
    // The department this charge came from, recorded on a TYPED line too.
    // It used to be left null on those to keep the stock trigger quiet,
    // but sync_order_item_stock_movement returns early when
    // `stock_item_id is null OR location_id is null` — the stock_item_id
    // half already stops it, confirmed against the live trigger body.
    // So a typed line can say where it came from and still move no stock,
    // which is what lets the restaurant's bill be settled on its own.
    location_id: locationId || null,
    description: item ? item.name : description, qty, unit_price: unitPrice,
    order_type: orderType === 'staff' ? 'staff' : 'standard', writeoff_note: writeoffNote || null,
  }).select('id').single()
  if (iErr) {
    await supabase.from('orders').delete().eq('id', order.id)
    throw iErr
  }
  if (stockUsed?.length) {
    try { await recordOrderItemStockUsed(oi.id, stockUsed) } catch (e) { throw partialStockError(e) }
  }
  return order.id
}

// ---------- Room Board — read-only view of every room's live status ----------
// v_occupancy_today lives in the same shared schema as the room-charge
// tables. Columns confirmed directly against the live database before
// building this, not inferred from the front-desk app's own code.
export async function loadOccupancy(branchId) {
  const { data, error } = await supabase.from('v_occupancy_today')
    .select('*').eq('branch_id', branchId)
  if (error) throw error
  return (data || []).sort((a, b) =>
    String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true }))
}

// Everything a department (or, with no location, every department of the
// branch) has charged to rooms: unpaid and part-paid lines however old, plus
// recently settled ones. See migration 337 for how a line is judged.
export async function loadDepartmentRoomCharges(branchId, locationId = null, days = 14) {
  const { data, error } = await supabase.rpc('department_room_charges', {
    p_branch: branchId, p_location: locationId || null, p_days: days,
  })
  if (error) throw error
  return data || []
}

// Money Reception collected today against a department's room charges.
//
// Goods that left MainBar on a guest's room bill are MainBar's goods, and
// when the front desk collects for them the money is MainBar's. It keeps
// the form it was paid in: a guest settling ₦30,000 on POS leaves ONE slip
// at the front desk with each department's share written on it, so that
// share is POS to the department too. Only cash actually changes hands.
// Either way it belongs in that department's Total Sales check — and if it
// is missing, that gap is the point.
//
// Only answerable since migration 505: before a payment recorded WHICH
// charges it settled, there was no way to say whose money it was.
//
// Returns one row per ticked charge with its payment method, and the
// department left for the caller to resolve through roomChargeDept — the
// same rule the day's list and the tracker use, stated once.
export async function loadRoomBillHandover(branchId, date) {
  const { data, error } = await supabase.from('payment_items')
    .select(`amount,
             order_items!inner(location_id, category, description),
             payments!inner(business_date, branch_id, method, location_id,
                            stays(rooms(room_number), guests!guest_id(full_name)))`)
    .eq('payments.branch_id', branchId)
    .eq('payments.business_date', date)
    // Money only. A write-off clears a debt without anyone paying, and a
    // payroll deduction never reaches a till either — counting those as
    // handover put ₦54,000 of written-off Restaurant food on the
    // Restaurant's POS figure on 14 October and took it off Reception's.
    .in('payments.method', ['pos', 'cash'])
  if (error) return []
  return (data || []).map(r => ({
    amount: Number(r.amount || 0),
    // How the guest paid decides WHERE the department's share shows up.
    // POS money is in the bank and the departments' shares are written on
    // the one physical slip; cash actually changes hands at close.
    method: r.payments?.method || null,
    // WHERE the money was taken. Null is the front desk; anything else
    // is a department's own till. Reception may only be debited for
    // shares that actually passed through Reception — see SalesEntry.
    paymentLocationId: r.payments?.location_id || null,
    location_id: r.order_items?.location_id || null,
    category: r.order_items?.category || null,
    // Only the GM's Daily sales page reads these three; the department
    // card needs the amount and the method and nothing else.
    charge: r.order_items?.description || null,
    room: r.payments?.stays?.rooms?.room_number || null,
    guest: r.payments?.stays?.guests?.full_name || null,
  }))
}

// Stock used with restaurant orders on one day (migration 340b/341), for the
// daily report: every item taken from stock, and the order it was used with.
export async function loadStockUsedOnDay(branchId, date, locationId = null) {
  let q = supabase.from('order_stock_used')
    .select(`id, qty, location_id, stock_items(name),
             sales(description, order_type, writeoff_note, recorder:recorded_by(full_name)),
             order_items(description, order_type, orders(served:served_by(full_name), stays(rooms(room_number))))`)
    .eq('branch_id', branchId).eq('business_date', date).order('created_at', { ascending: true })
  if (locationId) q = q.eq('location_id', locationId)
  const { data, error } = await q
  if (error) throw error
  return data || []
}

// Reservations not yet arrived (status 'reserved'), soonest first, with the
// room and guest — so front desk can see them BEFORE selling the room.
// Includes ones already due (check_in_date <= today) that nobody has
// checked in yet. `days` limits how far ahead; omit for all.
export async function loadUpcomingReservations(branchId, days = null) {
  let q = supabase.from('stays')
    .select(`id, room_id, check_in_date, scheduled_out,
             rooms(room_number, is_internal), guests!guest_id(full_name, phone)`)
    .eq('branch_id', branchId).eq('status', 'reserved')
    .order('check_in_date', { ascending: true })
  if (days != null) q = q.lte('check_in_date', addDays(lagosToday(), days))
  const { data, error } = await q
  if (error) throw error
  return (data || [])
    .filter(s => !s.rooms?.is_internal)
    .map(s => ({
      stayId: s.id, roomId: s.room_id, roomNumber: s.rooms?.room_number,
      guest: s.guests?.full_name || 'Guest', phone: s.guests?.phone || null,
      checkIn: s.check_in_date, scheduledOut: s.scheduled_out,
    }))
    .sort((a, b) => a.checkIn.localeCompare(b.checkIn) ||
      String(a.roomNumber).localeCompare(String(b.roomNumber), undefined, { numeric: true }))
}

// ---------- Check-in & new bookings ----------
// Same shared front-desk schema as Room Board and room charges —
// stays/guests/rooms/room_categories, confirmed directly against the
// live database (constraints, generated columns, RLS) before writing
// any of this, not inferred from the reference app's frontend code.

// A room is available for a REQUESTED date range if no existing
// reserved/occupied stay on it overlaps that range — not "no stay at
// all", which is what made any future reservation block a room for
// every night before it too. Mirrors the DB constraint's own logic:
// an occupied stay blocks indefinitely (open-ended, since an
// overstay means we don't actually know when it ends), a reserved
// stay only blocks its own planned window.
// A room is available for a REQUESTED date range if no existing
// reserved/occupied stay on it overlaps that range — not "no stay at
// all", which is what made any future reservation block a room for
// every night before it too. Mirrors the DB constraint's own logic
// (daterange(check_in_date, scheduled_out)), with one addition the
// constraint itself can't make: an occupied stay whose scheduled_out
// has already passed (an overstay, not yet checked out) still needs
// to block at least through today, even though its stored
// scheduled_out says otherwise — this app-side check can compare
// against "today" dynamically; a database constraint can't.
// exceptStayId: when moving a guest who is ALREADY in a room, their own
// stay is what blocks their current room — counting it would hide every
// room they could move to, including the one they are leaving (576).
export async function loadFreeRooms(branchId, checkIn, scheduledOut, exceptStayId = null) {
  const [{ data: liveStays, error: e1 }, { data: rooms, error: e2 }] = await Promise.all([
    supabase.from('stays')
      .select('id, room_id, status, check_in_date, scheduled_out')
      .eq('branch_id', branchId).in('status', ['reserved', 'occupied']),
    supabase.from('rooms')
      .select('id, room_number, rate_standard, rate_alternate, rate_short, rate_special, out_of_service, room_categories(name)')
      .eq('branch_id', branchId).eq('is_active', true),
  ])
  if (e1) throw e1
  if (e2) throw e2

  const today = new Date(lagosToday())
  const reqStart = new Date(checkIn), reqEnd = new Date(scheduledOut)
  const blockedRoomIds = new Set()
  for (const s of liveStays || []) {
    if (exceptStayId && s.id === exceptStayId) continue
    const start = new Date(s.check_in_date)
    let end = new Date(s.scheduled_out)
    if (s.status === 'occupied' && end <= today) end = new Date(today.getTime() + 864e5)   // still blocks at least through today
    const overlaps = start < reqEnd && reqStart < end
    if (overlaps) blockedRoomIds.add(s.room_id)
  }

  return (rooms || [])
    .filter(r => !r.out_of_service && !blockedRoomIds.has(r.id))
    .sort((a, b) => String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true }))
}

export async function loadBranchStaySettings(branchId) {
  const { data, error } = await supabase.from('branches')
    .select('allowed_cycles, label_rate_standard, label_rate_alternate, label_rate_short, label_rate_special, overstay_fee')
    .eq('id', branchId).maybeSingle()
  if (error) throw error
  return {
    allowedCycles: data?.allowed_cycles || null,
    overstayDefault: data?.overstay_fee != null ? Number(data.overstay_fee) : null,
    // The first three always exist and fall back to a default name.
    // The fourth is different ON PURPOSE (574): a branch that has not
    // named its special rate is not offering one, so the key is absent
    // rather than present with a default. Every screen builds its rate
    // list from this object, so leaving the key out is what keeps the
    // rate off Awka's screens without a branch test anywhere in the UI.
    rateLabels: {
      standard: data?.label_rate_standard || 'Standard',
      alternate: data?.label_rate_alternate || 'Discounted',
      short: data?.label_rate_short || 'Short-time',
      ...(data?.label_rate_special ? { special: data.label_rate_special } : {}),
    },
  }
}

// Same guest-matching rule as the reference front-desk app: same
// phone at the same branch is the same person; failing that, the
// same normalized name (so "Mr. Alphonso" and "alphonso" match)
// reuses the existing record rather than creating a duplicate, and
// backfills a phone number the earlier visit didn't capture.
// A lightweight "similar guests already exist" search, so staff
// typing a slightly different spelling (Alphonso vs Alphonsus) sees
// the existing guest instead of silently creating a duplicate. Plain
// substring match — this app's guest list is small enough that it
// doesn't need real fuzzy matching, and a simple ILIKE reliably
// catches the shared-prefix misspellings that actually happen in
// practice.
// Who is RESPONSIBLE for a checked-out stay's unpaid balance: the guest it
// is BILLED TO when one is linked, otherwise whoever stayed. The front
// desk's rule is that the warning points at the person billed — so when
// Mr Alphonso is billed for Mr Anthony's stay, it is Alphonso who is warned
// when he books, and Anthony is not.
//
// Only a LINKED guest (stays.bill_to_guest_id) can be pointed at. Where
// staff typed a name into "Bill to" without linking it, the app cannot tell
// who that is, so the occupant keeps the warning and the typed text is shown
// beside it. Linking it in the folio's Bill To editor moves the warning.
//
// Returns { guestId: { amount, notes: [...] } } for the guests asked about.
export async function loadOwedByGuests(guestIds) {
  const ids = [...new Set((guestIds || []).filter(Boolean))]
  const out = {}
  if (!ids.length) return out
  const cols = 'id, guest_id, bill_to, bill_to_guest_id, rooms(room_number), guests!guest_id(full_name)'
  const [own, billed] = await Promise.all([
    supabase.from('stays').select(cols).in('guest_id', ids).eq('status', 'checked_out'),
    supabase.from('stays').select(cols).in('bill_to_guest_id', ids).eq('status', 'checked_out'),
  ])
  const stays = new Map()
  for (const st of [...(own.data || []), ...(billed.data || [])]) stays.set(st.id, st)
  if (!stays.size) return out
  const { data: folios } = await supabase.from('v_stay_folio')
    .select('stay_id, outstanding').in('stay_id', [...stays.keys()]).gt('outstanding', 0.009)
  for (const f of (folios || [])) {
    const st = stays.get(f.stay_id)
    if (!st) continue
    const responsible = st.bill_to_guest_id || st.guest_id
    if (!ids.includes(responsible)) continue      // someone we were not asked about
    const slot = out[responsible] || (out[responsible] = { amount: 0, notes: [] })
    slot.amount += Number(f.outstanding)
    if (responsible !== st.guest_id) {
      const room = st.rooms?.room_number ? `, Room ${st.rooms.room_number}` : ''
      slot.notes.push(`billed to them for ${st.guests?.full_name || 'a guest'}${room}`)
    } else if (st.bill_to) {
      slot.notes.push(`billed to ${st.bill_to}`)  // typed text only — no guest to point at
    }
  }
  return out
}

// Saves ONLY who a stay is billed to. The full editor re-sends the rate,
// cycle and dates with it, which can fire the rate-adjustment trigger; a
// change to Bill To alone should never touch those columns.
export async function updateStayBillTo({ stayId, billTo, billToGuestId }) {
  const { error } = await supabase.from('stays')
    .update({ bill_to: billTo || null, bill_to_guest_id: billToGuestId || null })
    .eq('id', stayId)
  if (error) throw error
}

export async function searchSimilarGuests(branchId, query) {
  const q = query.trim()
  if (q.length < 3) return []
  // MATCHED IN THE DATABASE, not by substring. A substring search cannot
  // see a misspelling: on 27 November 2026 one man's six consecutive
  // nights in Room 205 at Nnewi sat under three spellings --
  // "Chinemerum Okoli", "chinemelum okoli", "chinaemerum okoli" -- none
  // of which contains either of the others, so this dropdown, which
  // already says "Similar guest already exists", stayed empty every
  // time. search_similar_guests keeps the substring arm (typing "okoli"
  // must still list the Okolis) and adds a trigram arm at 0.5.
  //
  // 0.5 came off the real Nnewi list, not a guess: the two missed
  // spellings score 0.70 and 0.75 against the survivor, the closest
  // name that is NOT a match scores 0.45, and a control name with no
  // twin at the branch returns nothing at all.
  //
  // RETIRED records are excluded in the function. The merge tool does
  // not delete the losing guest, it RENAMES it "[merged into Mr Onyeka]
  // Mr Onyeka" -- and that name contains the survivor's, so a search
  // for "Mr Onyeka" matched every retired duplicate.
  const { data, error } = await supabase.rpc('search_similar_guests',
    { p_branch: branchId, p_q: q })
  // Was `return []` (24 November 2026). A failed search and a search
  // that found nobody looked identical -- an empty list, no message --
  // and every caller wraps this in tracked(), which never fired because
  // resolving with [] is not a failure. "Link to a guest doesn't work"
  // was exactly this: type a name, nothing appears, nothing says why.
  if (error) throw error
  const rows = data || []
  const owed = await loadOwedByGuests(rows.map(r => r.id))
  for (const r of rows) {
    r.owing = owed[r.id]?.amount || 0
    r.billedTo = owed[r.id]?.notes.length ? owed[r.id].notes.join('; ') : null
  }
  // Anyone who owes comes first, then by how close the name is, then by
  // name -- ranked AFTER fetching a wider pool, so a common name cannot
  // hide the person who owes.
  rows.sort((x, y) => ((y.owing > 0) - (x.owing > 0)) || (y.owing - x.owing)
    || ((y.score || 0) - (x.score || 0))
    || String(x.full_name).localeCompare(String(y.full_name)))
  return rows.slice(0, 6)
}

// For the merge-guests tool — the substring search, PLUS the near-name
// search, because the records most worth merging are exactly the ones
// substring cannot reach. Nobody could have found Chinemerum /
// chinemelum / chinaemerum in this sheet: searching any one spelling
// returned only itself, so the tool built for duplicates was blind to
// the kind of duplicate that actually happens.
//
// Retired records are deliberately NOT filtered out here (unlike the
// check-in dropdown): this is the tool that made them, and staff need
// to see where a name already went.
//
// Each row carries its stay count, so staff can see at a glance which
// record has the real history worth keeping.
export async function searchGuestsForMerge(branchId, query) {
  const q = query.trim()
  if (q.length < 2) return []
  const cols = 'id, full_name, phone, stays!guest_id(count)'
  const [sub, near] = await Promise.all([
    supabase.from('guests').select(cols)
      .eq('branch_id', branchId).ilike('full_name', `%${q}%`)
      .order('full_name').limit(10),
    // The function needs three characters; below that the substring
    // arm alone is what this tool has always done.
    q.length >= 3
      ? supabase.rpc('search_similar_guests', { p_branch: branchId, p_q: q })
      : Promise.resolve({ data: [], error: null }),
  ])
  if (sub.error) return []
  const withCount = g => ({ ...g, stayCount: g.stays?.[0]?.count ?? 0 })
  const rows = (sub.data || []).map(withCount)
  // A failure of the near-name arm leaves the tool exactly as useful as
  // it was before this was added, which is why it is not fatal here —
  // but it must never silently swallow the arm that IS the tool.
  const have = new Set(rows.map(r => r.id))
  const extra = (near.data || []).map(r => r.id).filter(id => !have.has(id))
  if (extra.length) {
    const { data: more } = await supabase.from('guests').select(cols).in('id', extra)
    for (const g of (more || [])) rows.push(withCount(g))
  }
  rows.sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)))
  return rows.slice(0, 12)
}

export async function mergeGuests(survivorId, duplicateIds) {
  const { error } = await supabase.rpc('merge_guests', {
    survivor_id: survivorId, duplicate_ids: duplicateIds,
  })
  if (error) throw error
}

// Option B — bridges the workaround customer-credit system to a
// guest's real, stable identity, now that guest dedup means one
// guest is one clean record. Linked to guests, not a specific stay,
// so the connection survives checkout and any future re-checkin.
// .select() is not decoration. An update that matches no row -- because
// row security refused it, or the id is not a customer -- returns no
// error and no rows, and both callers toast "Linked to X" on the
// strength of there being no error. Chris, 24 November 2026: "trying to
// link the guest from guest account doesn't work", with nothing on
// screen to say why. A write that changed nothing now says so.
export async function linkCustomerToGuest(customerId, guestId) {
  // Through a function, not a direct update (26 November 2026).
  // customers_amend requires app_is_editor(), which is storekeeper,
  // manager, GM and admin — so a bar or front-desk account could
  // CREATE a tab for a room guest and then not link it, and "Open the
  // tab" failed on Room 202 with nothing wrong but the policy.
  //
  // Widening that policy would also hand them renaming, no-credit and
  // deactivation. This door is one column wide: it sets
  // linked_guest_id and refuses to move a tab already linked to
  // somebody else.
  const { error } = await supabase.rpc('link_customer_guest', {
    p_customer: customerId, p_guest: guestId,
  })
  if (error) throw new Error(error.message
    || 'That account was not linked. Either the record is not there any more, '
       + 'or your role cannot change customer records.')
}

// Undoes the above. Until now there was only a way to CREATE the link,
// so a wrong one — a department account pointed at the wrong guest —
// could only be undone by hand in the database. That happened on
// 5 November 2026: an account named for room 208 was pointed at the
// guest in 204, and putting it right took a preview query and a
// migration for what should be two taps.
//
// Clearing the link moves nothing. The balance stays exactly where it
// is, on the customer account; it simply stops appearing on that
// guest's folio and goes back to being chased through Credit.
export async function unlinkCustomerFromGuest(customerId) {
  const { data, error } = await supabase.from('customers')
    .update({ linked_guest_id: null }).eq('id', customerId).select('id')
  if (error) throw error
  if (!data?.length) throw new Error(
    'The link was not removed. Either the record is not there any more, '
    + 'or your role cannot change customer records.')
}

// Converts a linked customer's balance at this one department into a
// real room charge on their current live stay, zeroing out the
// workaround balance — the RPC itself enforces the link exists and
// the guest has a live stay, and handles a balance split across
// multiple staff-attribution rows correctly.
export async function moveWorkaroundToRoom(customerId, locationId) {
  const { error } = await supabase.rpc('move_workaround_credit_to_room', {
    p_customer_id: customerId, p_location_id: locationId,
  })
  if (error) throw error
}

export async function loadGuestDepartmentCredit(guestId) {
  if (!guestId) return []
  const { data, error } = await supabase.from('v_guest_department_credit')
    .select('location_id, location_name, balance')
    .eq('guest_id', guestId)
  if (error) return []
  const rows = data || []
  if (!rows.length) return rows

  // Which customer account holds it. The view reports a balance per
  // guest and department, but a repayment has to name a CUSTOMER, so the
  // folio cannot offer to settle this without one.
  //
  // Checked across the whole book (498): every guest with a linked
  // account has exactly one, carrying all their departments. Where that
  // is not true the account is deliberately left off — splitting a
  // payment between two accounts on a guess is how money lands on the
  // wrong one, and Credit can still settle it by hand.
  const { data: accounts } = await supabase.from('customers')
    .select('id, name').eq('linked_guest_id', guestId).eq('is_active', true)
  const only = (accounts || []).length === 1 ? accounts[0] : null
  return rows.map(r => ({ ...r, customerId: only?.id || null, customerName: only?.name || null }))
}

// Other stays whose bill_to_guest_id points at this guest — the
// structured half of Bill To (see createStay/updateStayDetails).
// Only stays with a real outstanding balance are worth surfacing;
// an already-settled one billed-to someone doesn't need chasing.
export async function loadBilledToYou(guestId) {
  if (!guestId) return []
  const { data: stays, error: e1 } = await supabase.from('stays')
    .select('id, status, check_in_date, guests!guest_id(full_name), rooms(room_number)')
    .eq('bill_to_guest_id', guestId)
  if (e1 || !stays?.length) return []

  // Every stay billed to this guest, whatever it comes to. A complimentary
  // or PR room adds up to nothing, and filtering those out by their balance
  // hid the arrangement entirely: the statement never showed that the room
  // had been put in this guest's name. The amount still drives the balance,
  // so a zero one changes no figure — it is simply on the record now.
  const { data: folios, error: e2 } = await supabase.from('v_stay_folio')
    .select('stay_id, total_due, total_paid, outstanding').in('stay_id', stays.map(s => s.id))
  if (e2) return []
  const folioByStay = Object.fromEntries((folios || []).map(f => [f.stay_id, f]))

  return stays
    .map(s => ({
      stay_id: s.id,
      guest_name: s.guests?.full_name,
      room_number: s.rooms?.room_number,
      check_in_date: s.check_in_date,
      checked_out: s.status === 'checked_out',
      total_due: Number(folioByStay[s.id]?.total_due || 0),
      total_paid: Number(folioByStay[s.id]?.total_paid || 0),
      outstanding: Number(folioByStay[s.id]?.outstanding || 0),
    }))
    .sort((a, b) => String(b.check_in_date).localeCompare(String(a.check_in_date)))
}

// How a billed-to stay reads when it is not money owing: a complimentary or
// PR room costs nothing, and a settled one has already been paid.
export function billedToLabel(b) {
  if (Number(b.outstanding) > 0.009) return null
  return Number(b.total_due) > 0.009 ? 'settled' : 'no charge'
}

// What a guest owes from a PAST stay, if anything — looked up while
// typing, BEFORE any stay is created, so front desk sees it while there
// is still time to settle it or decide to carry it forward.
//
// READ-ONLY, deliberately separate from findOrCreateGuest: that function
// CREATES a guest record on no match, which typing a new person's phone
// number into this box would have triggered on every keystroke, for
// people who might never actually check in.
//
// A guest cannot be "paused" across a resale of their room — the nights
// would overlap someone else's stay and corrupt both bills — so a
// returning guest is always a new stay; this is what carries their old
// balance into view rather than into the room record.
// WHICH GUEST IS THIS, from a name and a phone number, without creating
// one. Pulled out of loadPriorBalance on 22 November 2026 so the PR check
// below resolves a guest EXACTLY as the prior-balance warning does.
//
// Two rules for the same question drift apart, and this one is not
// obvious: a merged record keeps its phone number (a merge renames, it
// does not delete), so a phone match can land on a retired record and
// has to be followed to the survivor. A second copy of this that forgot
// that would quietly fail for every merged guest.
export async function resolveGuestId(branchId, name, phone) {
  const live = q => q.not('full_name', 'ilike', '[merged into%')
  const digits = (phone || '').replace(/\D/g, '')
  let guestId = null
  if (digits) {
    const { data } = await supabase.from('guests')
      .select('id, full_name').eq('branch_id', branchId).eq('phone_norm', digits).maybeSingle()
    if (data) {
      const m = /^\[merged into (.+?)\]/i.exec(data.full_name || '')
      if (m) {
        const { data: survivor } = await live(supabase.from('guests')
          .select('id').eq('branch_id', branchId).eq('full_name', m[1].trim())).limit(1)
        guestId = survivor?.[0]?.id || null
      } else guestId = data.id
    }
  }
  if (!guestId) {
    const key = guestKey(name)
    if (!key) return null
    const { data } = await live(supabase.from('guests')
      .select('id').eq('branch_id', branchId).eq('name_key', key))
      .order('created_at').limit(1)
    guestId = data?.[0]?.id || null
  }
  return guestId
}

// guests.name_key is a generated column, and the expression is
// normalize_customer_name(full_name) -- the very same function the
// customer list uses. It keeps the spaces between words.
//
// format.js exported a second normaliser called nameKey whose comment
// claimed it mirrored the database and did not: it stripped every
// space, so "chinemelum okoli" became "chinemelumokoli". Three guest
// lookups used it, so they could not find a guest who was sitting
// there, inserted a second row, and the unique index refused it. The
// recovery written for exactly that case re-queried with the same
// wrong key and missed too, which is how a raw
// "duplicate key value violates unique constraint
// guests_branch_name_key_uniq" reached a front-desk screen on
// 26 November 2026 while booking a man who already existed.
//
// One normaliser now, the one that is actually mirrored.
const guestKey = (name) => normalizeCustomerName(name)

// IS THIS GUEST ALREADY ON PR FOR THESE NIGHTS (Chris, 22 November 2026).
//
// Sir Ben Etiaba stayed on PR in the Suite, 105, 203 and 204 on 20-21
// November. Room 207 — the same guest, the same nights — went in as a
// one-off at a special rate of N38,000 and sat outstanding until he
// asked why. It was keyed five days earlier by somebody who had not
// been told the booking was complimentary.
//
// So the desk is asked, at the moment it can still be answered: this
// guest is already on PR for these nights, is this room PR too? Never
// refused, only asked — the booking saves either way.
//
// Reservations count. Every PR room in that group existed as a
// reservation days before anyone arrived, so a check that only looked
// at people already in house would have seen nothing.
//
// Stays BILLED to the guest count as well: Sir Ben's driver stayed on
// PR under his own name with bill_to pointing at Sir Ben.
export async function loadPrStaysOverlapping(branchId, guestId, fromDate, toDate) {
  if (!guestId || !fromDate || !toDate) return []
  const { data, error } = await supabase.from('stays')
    .select('id, check_in_date, scheduled_out, actual_out, billing_cycle, status, rooms(room_number)')
    .eq('branch_id', branchId)
    .eq('billing_cycle', 'pr')
    .neq('status', 'cancelled')
    .or(`guest_id.eq.${guestId},bill_to_guest_id.eq.${guestId}`)
    // Overlap: it starts before this one ends, and ends after this one
    // starts. A same-day checkout is not an overlap.
    .lt('check_in_date', toDate)
  if (error) return []
  return (data || []).filter(r => {
    const out = r.actual_out || r.scheduled_out
    return out && out > fromDate
  })
}

export async function loadPriorBalance(branchId, name, phone) {
  const live = q => q.not('full_name', 'ilike', '[merged into%')
  const digits = (phone || '').replace(/\D/g, '')
  let guestId = null
  if (digits) {
    // A retired record KEEPS its phone number (the merge only renames it),
    // so a phone match can land on one. Follow the "[merged into X]" tag to
    // the surviving record instead of reporting "no debt" for it.
    const { data } = await supabase.from('guests')
      .select('id, full_name').eq('branch_id', branchId).eq('phone_norm', digits).maybeSingle()
    if (data) {
      const m = /^\[merged into (.+?)\]/i.exec(data.full_name || '')
      if (m) {
        const { data: survivor } = await live(supabase.from('guests')
          .select('id').eq('branch_id', branchId).eq('full_name', m[1].trim())).limit(1)
        guestId = survivor?.[0]?.id || null
      } else guestId = data.id
    }
  }
  if (!guestId) {
    const key = guestKey(name)
    if (!key) return { amount: 0, billedTo: null }
    const { data } = await live(supabase.from('guests')
      .select('id').eq('branch_id', branchId).eq('name_key', key))
      .order('created_at').limit(1)
    guestId = data?.[0]?.id || null
  }
  if (!guestId) return { amount: 0, billedTo: null }
  const o = (await loadOwedByGuests([guestId]))[guestId]
  return { amount: o?.amount || 0, billedTo: o?.notes.length ? o.notes.join('; ') : null }
}

export async function findOrCreateGuest(branchId, name, phone) {
  // A merge does not delete the losing record, it RENAMES it
  // "[merged into Mr Onyeka] Mr Onyeka". Such a record keeps its phone
  // number and its name key, so either lookup below can land on one and
  // attach tonight's stay to a guest who was retired months ago. Every
  // match here has to step over them.
  const live = q => q.not('full_name', 'ilike', '[merged into%')
  const survivorOf = async fullName => {
    const m = /^\[merged into (.+?)\]/i.exec(fullName || '')
    if (!m) return null
    const { data } = await live(supabase.from('guests')
      .select('id').eq('branch_id', branchId).eq('full_name', m[1].trim())).limit(1)
    return data?.[0]?.id || null
  }

  const digits = (phone || '').replace(/\D/g, '')
  if (digits) {
    const { data: byPhone } = await supabase.from('guests')
      .select('id, full_name').eq('branch_id', branchId)
      .eq('phone_norm', digits).maybeSingle()
    if (byPhone?.id) {
      const moved = await survivorOf(byPhone.full_name)
      if (moved) return moved
      if (!/^\[merged into/i.test(byPhone.full_name || '')) return byPhone.id
    }
  }

  const key = guestKey(name)
  if (key) {
    const { data: byName } = await live(supabase.from('guests')
      .select('id, phone').eq('branch_id', branchId).eq('name_key', key))
      .order('created_at').limit(1)
    if (byName?.length) {
      if (digits && !byName[0].phone) {
        await supabase.from('guests').update({ phone: phone.trim() }).eq('id', byName[0].id)
      }
      return byName[0].id
    }
  }

  const { data: created, error } = await supabase.from('guests')
    .insert({ branch_id: branchId, full_name: tidyName(name), phone: phone?.trim() || null })
    .select('id').single()
  if (!error) return created.id
  // Two phones checked in under one name at the same moment, or a spelling
  // the key says is the same person. The unique index refuses the second
  // row; reuse the record that won rather than failing the check-in.
  if (String(error.code) === '23505') {
    if (key) {
      const { data: found } = await live(supabase.from('guests')
        .select('id').eq('branch_id', branchId).eq('name_key', key)).order('created_at').limit(1)
      if (found?.length) return found[0].id
    }
    // Last resort, so a future drift between the two normalisers can
    // never again put a constraint name in front of the front desk.
    const { data: byExact } = await live(supabase.from('guests')
      .select('id').eq('branch_id', branchId).ilike('full_name', tidyName(name)))
      .order('created_at').limit(1)
    if (byExact?.length) return byExact[0].id
    throw new Error(`"${tidyName(name)}" is already a guest at this branch, `
      + 'but the existing record could not be found to reuse. Search the guest list for them.')
  }
  throw error
}

export async function createStay({ staff, guestId, roomId, rateType, dailyRate,
                                    reserve, billingCycle, checkIn, scheduledOut, billTo, billToGuestId }) {
  const { error } = await supabase.from('stays').insert({
    branch_id: staff.branch_id, guest_id: guestId, room_id: roomId,
    rate_applied: rateType, daily_rate: dailyRate,
    status: reserve ? 'reserved' : 'occupied',
    billing_cycle: billingCycle, check_in_date: checkIn, scheduled_out: scheduledOut,
    created_by: staff.id, bill_to: billTo || null, bill_to_guest_id: billToGuestId || null,
  })
  if (error) throw error
}

// ---------- Folio, payments, checkout ----------
// Same verified-not-inferred discipline as check-in. checkout itself
// has no special trigger (any staff on the branch can check a live
// stay out); reopening one is genuinely enforced server-side by
// enforce_checkout_reversal() — same-day undo is open to anyone
// active, an older one needs manager/gm/admin. This app's own
// prediction of canReopen mirrors that trigger exactly so the button
// doesn't invite an attempt that's certain to fail, but the trigger
// is what actually protects it either way.

export async function loadFolio(stayId) {
  const [{ data: orders, error: e1 }, { data: payments, error: e2 }, { data: folio, error: e3 },
         { data: stay, error: e4 }] = await Promise.all([
    supabase.from('orders')
      // served: the name, not just the id — the guest's invoice names who
      // served each line (Chris, 25 October 2026). This embed is already
      // proven on orders elsewhere in this file, so it is not a guess.
      .select('id, business_date, served_by, served:served_by(full_name), settlement, approval_status, decision_note, order_items(id, category, location_id, description, qty, unit_price, amount, order_type, damage_reason, writeoff_note, pr_meal)')
      .eq('stay_id', stayId).order('business_date', { ascending: false }),
    supabase.from('payments')
      .select('id, business_date, method, amount, is_overstay, remark, location_id, applied_to, applied_location_id, received_by, collected:stock_locations!location_id(name)')
      .eq('stay_id', stayId).order('business_date', { ascending: false }),
    supabase.from('v_stay_folio').select('*').eq('stay_id', stayId).maybeSingle(),
    // v_stay_folio has daily_rate/billing_cycle but not the raw
    // overstay_fee or rate_applied (the rate type) — both needed to
    // pre-fill the editing form correctly.
    supabase.from('stays').select('overstay_fee, rate_applied, bill_to, bill_to_guest_id, guest_id, checked_in_at, pre_reopen_actual_out, reopen_count, is_migrated').eq('id', stayId).maybeSingle(),
  ])
  if (e1) throw e1
  if (e2) throw e2
  if (e3) throw e3
  if (e4) throw e4
  // Option B — department credit recorded through the workaround
  // customer system, for departments that linked their customer
  // record to this same guest. Kept as a clearly separate figure,
  // never folded into total_due — a room bill and department credit
  // settle through completely different mechanisms (room payments
  // vs credit_repayments), and conflating them would be misleading
  // for reconciliation even though they're the same person's debt.
  const [departmentCredit, billedToYou] = await Promise.all([
    loadGuestDepartmentCredit(stay?.guest_id),
    loadBilledToYou(stay?.guest_id),
  ])
  // What has already been ticked off, charge by charge (migration 505).
  // Keyed by order_item_id, with the room charge under 'room' — the one
  // payable thing on a folio that is not an order line.
  const paidByItem = { room: 0 }
  // And WHO recorded it (564). A charge settled by the department that
  // sold it carries that department's name and the person's, so the
  // front desk can see on the bill that the money reached them —
  // which is the whole point of the department recording it.
  const receiptByItem = {}
  const { data: ticked } = await supabase.from('payment_items')
    .select(`order_item_id, amount, recorded_at, payments!inner(stay_id),
             dept:received_location_id(name), who:recorded_by(full_name)`)
    .eq('payments.stay_id', stayId)
  for (const t of (ticked || [])) {
    const k = t.order_item_id || 'room'
    paidByItem[k] = (paidByItem[k] || 0) + Number(t.amount || 0)
    if (t.dept?.name) {
      receiptByItem[k] = {
        dept: t.dept.name,
        by: t.who?.full_name || null,
        at: t.recorded_at || null,
      }
    }
  }

  return { orders: orders || [], payments: payments || [], folio: folio || null, stay: stay || null,
           departmentCredit, billedToYou, paidByItem, receiptByItem }
}

// Was this same money already put on this same bill a moment ago?
//
// Ifeanyi Emmanuel's room 403 on 15 September took ₦20,000 at 13:41:28
// and ₦20,000 again at 13:47:17 — one night at ₦20,000, from the same
// person at the same desk. The existing guards could not catch it. The
// "more than the bill" one needs the new payment to EXCEED what is
// owing, and ₦20,000 against ₦20,000 does not; the "already settled"
// one reads the screen's own figure, which still showed ₦20,000 owing
// because the first payment had not come back yet. That is the whole
// problem: on a slow connection the attendant cannot see that it
// landed, so they do the sensible thing and enter it again.
//
// So this asks the database rather than the screen. Any payment on
// this stay in the last quarter of an hour that adds up to exactly
// what is about to be saved is treated as a probable repeat. Exactly,
// not approximately — two genuine payments of the same round figure
// within fifteen minutes are rare, and the person is asked rather than
// stopped, so a real second payment costs one tap.
// The same guard, for money recovered against a customer's credit
// (Chris, 27 October 2026). Joseph collected the same debt from Oga Obi
// twice, and nothing said a word.
//
// checkRepeatPayment below covers ROOM payments only — it reads the
// payments table by stay. A credit repayment is a different table
// entirely, and had no guard at all.
//
// Wider than 15 minutes on purpose: a room bill is settled in one sitting
// at a desk, but a debt is collected at a bar, written down, and keyed
// later — the second entry can land the next day. Same customer, same
// amount, within three days is the shape of a debt recovered twice.
// It warns; it never blocks. A customer really can pay the same round
// figure twice in a week, and refusing that would send staff looking for
// a way around the app.
export async function checkRepeatRepayment(branchId, customerId, amount) {
  const want = Math.round(Number(amount) * 100) / 100
  if (!branchId || !customerId || !(want > 0)) return null
  const since = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('credit_repayments')
    .select('id, amount, paid_on, method, credit_staff_id, recorded_by')
    .eq('branch_id', branchId).eq('customer_id', customerId)
    .gte('paid_on', since)
    .order('paid_on', { ascending: false })
  if (error) return null                   // never block a payment over this
  const hit = (data || []).find(r => Math.abs(Number(r.amount) - want) < 0.009)
  if (!hit) return null

  let who = ''
  const whoId = hit.credit_staff_id || hit.recorded_by
  if (whoId) {
    const { data: st } = await supabase.from('staff')
      .select('full_name').eq('id', whoId).maybeSingle()
    who = st?.full_name || ''
  }
  return { amount: Number(hit.amount), paidOn: hit.paid_on, method: hit.method, who }
}

export async function checkRepeatPayment(stayId, amount) {
  const want = Math.round(Number(amount) * 100) / 100
  if (!stayId || !(want > 0)) return null
  const since = new Date(Date.now() - 15 * 60 * 1000).toISOString()
  const { data, error } = await supabase.from('payments')
    .select('id, amount, created_at, received_by')
    .eq('stay_id', stayId).gte('created_at', since)
    .order('created_at', { ascending: false })
  if (error) return null                   // never block a payment over this
  const rows = data || []
  if (!rows.length) return null

  const sum = rows.reduce((s, p) => s + Number(p.amount || 0), 0)
  const single = rows.find(p => Math.abs(Number(p.amount) - want) < 0.009)
  const hit = single || (Math.abs(sum - want) < 0.009 ? rows[0] : null)
  if (!hit) return null

  let who = ''
  if (hit.received_by) {
    const { data: st } = await supabase.from('staff')
      .select('full_name').eq('id', hit.received_by).maybeSingle()
    who = st?.full_name || ''
  }
  const mins = Math.max(1, Math.round((Date.now() - new Date(hit.created_at).getTime()) / 60000))
  return { amount: Number(single ? hit.amount : sum), minutesAgo: mins, who }
}

// Which charges a payment settles, when nobody said.
//
// The rule is the folio's own, stated once more here because the save
// path cannot see the screen: untagged money covers the ROOM first,
// then charges oldest first. Money already paid and already ticked is
// accounted for before this payment gets a look, so the same charge is
// never settled twice.
//
// Returns [{ orderItemId | null, amount }] — a null id being the room.
// On any failure it returns nothing: the payment itself is already
// saved and correct, and a missing allocation is a smaller wrong than
// a wrong one.
async function _autoAllocate(stayId, amount) {
  try {
    const pay = Number(amount || 0)
    if (!stayId || !(pay > 0)) return []
    const [{ data: folio }, { data: orders }, { data: ticked }] = await Promise.all([
      supabase.from('v_stay_folio')
        .select('room_charge, overstay_charge, total_paid').eq('stay_id', stayId).maybeSingle(),
      supabase.from('orders')
        .select('id, business_date, created_at, settlement, approval_status, order_items(id, amount, order_type)')
        .eq('stay_id', stayId),
      supabase.from('payment_items')
        .select('order_item_id, amount, payments!inner(stay_id)').eq('payments.stay_id', stayId),
    ])
    if (!folio) return []

    const tickedOn = {}
    for (const t of (ticked || [])) {
      const k = t.order_item_id || 'room'
      tickedOn[k] = (tickedOn[k] || 0) + Number(t.amount || 0)
    }

    // Same filter as v_stay_folio.orders_charge: charged to the room,
    // approved, and neither a write-off nor a staff order.
    const lines = (orders || [])
      .filter(o => o.settlement === 'charged_to_room' && (o.approval_status || 'approved') === 'approved')
      .flatMap(o => (o.order_items || [])
        .filter(li => li.order_type !== 'pr_damage' && li.order_type !== 'staff')
        .map(li => ({ key: li.id, amount: Number(li.amount || 0), at: `${o.business_date} ${o.created_at}` })))
      .sort((a, b) => a.at.localeCompare(b.at))

    const inOrder = [{
      key: 'room',
      amount: Number(folio.room_charge || 0) + Number(folio.overstay_charge || 0),
    }].concat(lines)

    // Money already on the bill that named no charge — everything paid
    // BEFORE this payment, less everything ticked.
    const tickedTotal = Object.values(tickedOn).reduce((t, v) => t + v, 0)
    let older = Math.max(0, Number(folio.total_paid || 0) - pay - tickedTotal)

    const out = []
    let pot = pay
    for (const x of inOrder) {
      let owed = Math.max(0, x.amount - Number(tickedOn[x.key] || 0))
      if (owed <= 0.009) continue
      const byOlder = Math.min(older, owed)
      older -= byOlder
      owed -= byOlder
      if (owed <= 0.009 || pot <= 0.009) continue
      const take = Math.min(pot, owed)
      pot -= take
      out.push({ orderItemId: x.key === 'room' ? null : x.key, amount: Math.round(take * 100) / 100 })
      if (pot <= 0.009) break
    }
    return out
  } catch { return [] }
}

// A guest paying part POS and part cash (or transfer) is one
// settlement but several tenders in the ledger — same split-row
// pattern as Credit's split repayments. parts is [{method, amount}],
// already filtered to non-zero entries by the caller.
async function _recordStayPayment({ staff, stayId, businessDate, cycle, parts, isOverstay,
                                    locationId = null, appliedTo = null, appliedLocationId = null,
                                    items = null }) {
  // Two different questions, deliberately kept apart (migration 496):
  //   location_id  — whose POS or cash drawer TOOK the money
  //   applied_to   — which part of the bill it CLEARS
  // A guest can settle the restaurant bill in cash at Reception, so the
  // answers are often different and neither implies the other.
  const applied = appliedTo === 'department' && appliedLocationId ? 'department'
    : appliedTo === 'room' ? 'room' : null
  const rows = parts.filter(p => Number(p.amount) > 0).map(p => ({
    branch_id: staff.branch_id, stay_id: stayId, business_date: businessDate,
    method: p.method, amount: Number(p.amount), is_overstay: !!isOverstay, cycle,
    received_by: staff.id,
    // Department whose POS/cash took the money; empty = Reception (migration 336).
    location_id: locationId || null,
    applied_to: applied,
    applied_location_id: applied === 'department' ? appliedLocationId : null,
  }))
  if (!rows.length) return
  const { data: saved, error } = await supabase.from('payments').insert(rows).select('id, amount')
  if (error) throw error

  // What the front desk TICKED (migration 505). items is
  // [{ orderItemId | null, amount }] — a null id means the room charge.
  //
  // Spread across the payment rows in order, each row taking what it is
  // worth and no more.
  //
  // These used to all go on the FIRST row, on the reasoning that a
  // settlement split across POS and cash is one event and which tender
  // paid which charge is not a thing anybody knows. The total was right
  // and every department figure was right — but it left rows like
  // chigozie promise's ₦26,000 in Nnewi 207 carrying a single ₦30,000
  // tick, which breaks the one rule that makes the ticks worth reading:
  // a payment can never settle more than it is worth. Splitting a tick
  // across two tenders invents nothing, because the two tenders were
  // one settlement to begin with.
  //
  // Written after the payment, so a failure here cannot leave money
  // unrecorded. If it fails the payment still stands — said plainly,
  // the same way a part-saved stock order is, so nobody enters it twice.
  // Nothing ticked? Work it out rather than leaving it unrecorded.
  //
  // A department only gets its money when the charges it sold are known
  // to be settled, and Reception can only hand over what it can see. If
  // an untitcked payment settled nothing in particular, every department
  // figure downstream would quietly understate — and it would depend on
  // the desk remembering to tick, which is not a system.
  //
  // So an untagged payment covers the bill in the same order the folio
  // already shows on screen: the room first, then charges oldest first.
  // The record and the screen therefore say the same thing, and nobody
  // has to do anything they were not already doing.
  const picked = (items || []).filter(i => Number(i.amount) > 0).length
    ? items.filter(i => Number(i.amount) > 0)
    : await _autoAllocate(stayId, Number(rows.reduce((t, r) => t + Number(r.amount), 0)))
  if (picked.length && saved?.length) {
    const spread = []
    let row = 0
    let roomLeft = Number(saved[0].amount || 0)
    for (const i of picked) {
      let left = Number(i.amount)
      while (left > 0.009 && row < saved.length) {
        const take = Math.min(left, roomLeft)
        if (take > 0.009) {
          spread.push({
            payment_id: saved[row].id,
            order_item_id: i.orderItemId || null,
            branch_id: staff.branch_id,
            amount: Math.round(take * 100) / 100,
          })
          left -= take
          roomLeft -= take
        }
        if (roomLeft <= 0.009) { row += 1; roomLeft = Number(saved[row]?.amount || 0) }
      }
    }
    const { error: e2 } = await supabase.from('payment_items').insert(spread)
    if (e2) {
      throw Object.assign(new Error(
        `The payment WAS recorded, but which charges it settles was not (${e2.message}). `
        + 'Do not enter it again — open the payment and set it there, or tell your manager.'),
        { partial: true })
    }
  }
}

async function _checkOutStay(stayId, actualOut) {
  const { error } = await supabase.from('stays')
    .update({ status: 'checked_out', actual_out: actualOut, updated_at: new Date().toISOString() })
    .eq('id', stayId)
  if (error) throw error
}

// Deliberately minimal — the trigger (enforce_checkout_reversal) sets
// reopened_by/reopened_at/reopen_count and clears actual_out on its
// own; sending anything more here would just be overwritten anyway.
export async function reopenStay(stayId) {
  const { error } = await supabase.from('stays').update({ status: 'occupied' }).eq('id', stayId)
  if (error) throw error
}

// ---------- Closing the two Folio gaps: reopen search, rate/overstay editing ----------

// Checked-out stays don't appear in v_occupancy_today (a checked-out
// room just reverts to vacant there), so reopening one needs its own
// search against stays directly — same shape as CheckIn's room search
// and RoomChargeSheet's guest search. Limited to a recent window so
// the list stays short and relevant; genuinely old stays are a
// data-correction job, not a same-day "undo".
// Checked-out guests who still OWE something — no time limit, because a
// debt does not expire. "Recently checked out" only searches 14 days and
// caps at 30 results, with nothing marking who owes: a guest who left
// three weeks ago with a balance falls off that search even though their
// folio, room history and balance are all still sitting there untouched.
// Oldest departure first, since that is the debt most at risk of being
// forgotten. Uses the same folio a live stay does — payment can already
// be recorded on it without reopening anything.
export async function loadCheckoutsStillOwing(branchId) {
  // The view carries status, actual_out, guest_id and room_id itself, so
  // fetch the owing folios from it alone, then look rooms and guests up
  // by id. Previously embedded `stays` into the view, which cannot be
  // resolved (no foreign key from a view back to its own source table),
  // and the caller swallows errors — so the list would have stayed empty
  // with nothing to say why.
  const { data: folios, error } = await supabase.from('v_stay_folio')
    .select('stay_id, actual_out, outstanding, room_id, guest_id')
    .eq('branch_id', branchId).eq('status', 'checked_out')
    .gt('outstanding', 0.009)
    .order('actual_out', { ascending: true })
  if (error) throw error
  const rows = folios || []
  if (!rows.length) return []

  // Who each balance is BILLED TO — the person the front desk should chase.
  const { data: billing } = await supabase.from('stays')
    .select('id, bill_to, bill_to_guest_id').in('id', rows.map(r => r.stay_id))
  const billBy = Object.fromEntries((billing || []).map(b => [b.id, b]))
  const roomIds = [...new Set(rows.map(r => r.room_id).filter(Boolean))]
  const guestIds = [...new Set([
    ...rows.map(r => r.guest_id), ...(billing || []).map(b => b.bill_to_guest_id),
  ].filter(Boolean))]
  const [{ data: rooms }, { data: guests }] = await Promise.all([
    roomIds.length ? supabase.from('rooms').select('id, room_number').in('id', roomIds)
                   : Promise.resolve({ data: [] }),
    guestIds.length ? supabase.from('guests').select('id, full_name, phone').in('id', guestIds)
                    : Promise.resolve({ data: [] }),
  ])
  const roomBy = Object.fromEntries((rooms || []).map(r => [r.id, r]))
  const guestBy = Object.fromEntries((guests || []).map(g => [g.id, g]))
  return rows.map(r => ({
    stay_id: r.stay_id, actual_out: r.actual_out, outstanding: Number(r.outstanding),
    room_number: roomBy[r.room_id]?.room_number,
    guest_name: guestBy[r.guest_id]?.full_name,
    guest_phone: guestBy[r.guest_id]?.phone,
    // the linked guest's name if there is one, otherwise whatever was typed
    billed_to: (billBy[r.stay_id]?.bill_to_guest_id
      && billBy[r.stay_id].bill_to_guest_id !== r.guest_id
      ? guestBy[billBy[r.stay_id].bill_to_guest_id]?.full_name : null)
      || billBy[r.stay_id]?.bill_to || null,
  }))
}

export async function searchRecentCheckouts(branchId, query) {
  const since = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10)
  const COLS = `id, check_in_date, scheduled_out, actual_out, checked_in_at, checked_out_at,
             rooms(room_number), guests!guest_id(full_name)`
  const recent = (sel) => supabase.from('stays').select(sel)
    .eq('branch_id', branchId).eq('status', 'checked_out')
    .gte('actual_out', since)
    .order('actual_out', { ascending: false }).limit(30)

  const q = String(query || '').trim()
  if (!q) {
    const { data, error } = await recent(COLS)
    if (error) throw error
    return data || []
  }

  // THE SEARCH IS ASKED OF THE DATABASE, not of the newest thirty rows.
  //
  // It used to fetch 30 and filter them here, so a stay older than the
  // thirtieth most recent checkout could not be found by any search --
  // while the screen said "last two weeks". On 30 November 2026 Pst.
  // Joseph Nwafor, checked out of Awka on the 21st with a wrong
  // departure date to correct, simply was not in the list. Awka passes
  // thirty checkouts in well under a fortnight.
  //
  // Two queries rather than one, because the name and the room live in
  // different embedded tables and PostgREST cannot OR across both in a
  // single request. Each is limited in its own right, so a common
  // needle still cannot drag the whole fortnight back.
  const [byName, byRoom] = await Promise.all([
    recent(COLS.replace('guests!guest_id(full_name)', 'guests!guest_id!inner(full_name)'))
      .ilike('guests.full_name', `%${q}%`),
    recent(COLS.replace('rooms(room_number)', 'rooms!inner(room_number)'))
      .ilike('rooms.room_number', `%${q}%`),
  ])
  if (byName.error) throw byName.error
  if (byRoom.error) throw byRoom.error

  const seen = new Map()
  for (const r of [...(byName.data || []), ...(byRoom.data || [])]) {
    if (!seen.has(r.id)) seen.set(r.id, r)
  }
  return [...seen.values()]
    .sort((a, b) => String(b.actual_out).localeCompare(String(a.actual_out)))
    .slice(0, 30)
}

// A reserved guest has arrived: the stay becomes Occupied now. The database
// trigger (set_checked_in_at) stamps the real check-in time. Reads the row
// back so a blocked update (no rights) is reported instead of looking done.
export async function checkInReservation(stayId) {
  const { data, error } = await supabase.from('stays')
    .update({ status: 'occupied' }).eq('id', stayId).eq('status', 'reserved').select('id')
  if (error) throw error
  if (!data?.length) throw new Error('Could not check this guest in. It may already be checked in, or you may not have the right to do it.')
}

// Deliberately minimal, same reasoning as reopenStay — the trigger
// (stamp_rate_adjustment) stamps who and when on its own if daily_rate
// changed; sending it here would just be overwritten.
export async function updateStayDetails({ stayId, dailyRate, billingCycle, scheduledOut, rateReason, billTo, billToGuestId }) {
  const { error } = await supabase.from('stays').update({
    daily_rate: dailyRate, billing_cycle: billingCycle,
    scheduled_out: scheduledOut, rate_reason: rateReason || null,
    bill_to: billTo || null, bill_to_guest_id: billToGuestId || null,
  }).eq('id', stayId)
  if (error) throw error
}

// Rooms that are not really rooms — the GM's office and anything else
// flagged is_internal. Read from the flag rather than a room number, so
// a genuine room 209 at another branch is never hidden by accident.
export async function loadInternalRoomIds(branchId) {
  const { data, error } = await supabase.from('rooms')
    .select('id').eq('branch_id', branchId).eq('is_internal', true)
  if (error) return []
  return (data || []).map(r => r.id)
}

// Put a BOOKING in a different room. Not a guest — a booking.
//
// The busy-season problem (Chris, 13 November 2026): a guest will not
// check out, another is at the desk with a reservation for that room,
// and there is nothing the desk can do but refuse one of them. The room
// board already shows the collision — the occupied room names who is
// arriving into it — and then stops.
//
// Deliberately NOT move_stay_room, which is for a guest already in a
// room: it adjusts the bill for nights at the old rate, writes a move
// record and can put the old room out of service. A booking that has
// not started has no bill, no nights and no room to service. Changing
// its room is changing its room.
//
// Guarded on status so this can never touch a guest who has checked in,
// and the row is read back so a move the database refused — the
// exclusion constraint on overlapping dates does the real checking —
// is reported rather than looking done.
export async function moveReservationRoom(stayId, toRoomId) {
  const { data, error } = await supabase.from('stays')
    .update({ room_id: toRoomId })
    .eq('id', stayId).eq('status', 'reserved')
    .select('id')
  if (error) throw error
  if (!data?.length) {
    throw new Error('That booking could not be moved. It may already be checked in, '
      + 'or you may not have the right to move it.')
  }
}

// Move a stay's leaving date and NOTHING else.
//
// updateStayDetails writes the rate, the cycle, the reason and the
// bill-to alongside the date, so calling it to change one field means
// re-sending the other five correctly or quietly wiping them. This is
// for the one case where only the date is wrong: the guest has paid
// for nights beyond the date on the board.
//
// That case was everywhere. On 16 October three of the four rooms
// showing "Past due" at Awka were paid up — Mr Ilowu's 203 and 204 and
// Mr Ngoka's 105 — because paying has never moved the date and nobody
// had thought to move it by hand. Only Mr Obitex in 207 was really
// overstaying, and he was indistinguishable from the other three.
export async function extendStayTo(stayId, scheduledOut) {
  const { error } = await supabase.from('stays')
    .update({ scheduled_out: scheduledOut }).eq('id', stayId)
  if (error) throw error
}

// How far each occupied room's ROOM money actually reaches, so the board
// can tell a guest who is paid up from one who is overstaying. Room
// money is the allocation with no order_item_id — nights, not food.
export async function loadPaidThrough(branchId) {
  const { data: folios, error } = await supabase.from('v_stay_folio')
    .select('stay_id, daily_rate, check_in_date, scheduled_out')
    .eq('branch_id', branchId).eq('status', 'occupied')
  if (error) return {}
  const rows = folios || []
  if (!rows.length) return {}
  const { data: ticks } = await supabase.from('payment_items')
    .select('amount, payments!inner(stay_id, branch_id)')
    .eq('payments.branch_id', branchId).is('order_item_id', null)
  const roomMoney = {}
  for (const t of (ticks || [])) {
    const k = t.payments?.stay_id
    if (k) roomMoney[k] = (roomMoney[k] || 0) + Number(t.amount || 0)
  }
  const out = {}
  for (const f of rows) {
    const rate = Number(f.daily_rate || 0)
    if (!(rate > 0) || !f.check_in_date) continue
    const nights = Math.floor((roomMoney[f.stay_id] || 0) / rate)
    out[f.stay_id] = addDays(f.check_in_date, nights)
  }
  return out
}

// Same reasoning again — enforce_overstay_fee stamps overstay_set_by/
// at itself, and is the actual enforcement of who can set a
// non-default amount or remove one; this just sends the value.
export async function updateOverstayFee(stayId, amount) {
  const { error } = await supabase.from('stays')
    .update({ overstay_fee: amount }).eq('id', stayId)
  if (error) throw error
}

// Reception's "Today" — the closest real parallel to a bar's daily
// sales list is money actually collected at the desk, not items sold
// (Reception has no sales rows at all, by design: check-in/checkout/
// payment are all stays/payments, never sales). Joins to the guest
// and room for display, same way the folio itself shows a payment.
export async function loadReceptionActivity(branchId, date) {
  const { data, error } = await supabase.from('payments')
    .select(`id, method, amount, is_overstay, remark, created_at, received_by,
             staff:received_by(full_name), location_id,
             collected:stock_locations!location_id(name),
             stays(id, rooms(room_number), guests!guest_id(full_name))`)
    .eq('branch_id', branchId).eq('business_date', date)
    .order('created_at', { ascending: false })
  if (error) throw error
  // Money a guest paid at another department's till (e.g. "charge to a
  // room" settled at MainBar) belongs to THAT department's sales and
  // cash-up. Showing it here counted it twice and inflated Front Desk.
  // Payments with no department, or taken at Reception/Front Desk, stay.
  return (data || []).filter(p => !p.location_id || /reception|front/i.test(p.collected?.name || ''))
}

// Deletes an entire training booking — stay, its orders/order_items,
// and its payments, in one RPC. Already enforces GM/Admin at the
// database level (is_supervisor()), confirmed against its real body
// rather than assumed; the app-side role check below is just for
// showing the right UI, not the actual security.
// A guest who booked and never came (Chris, 1 December 2026).
//
// The overnight job activates reservations, so a no-show is already
// `occupied` by the time anybody notices: the room cannot be sold, and
// the folio bills it another night every day. Marking it closes both.
// mark_no_show refuses before the arrival day and refuses if anything
// was charged to the room -- food on the bill means somebody was in it,
// and that is the only evidence there is.
export async function markNoShow({ stayId, reason }) {
  const { data, error } = await supabase.rpc('mark_no_show', {
    p_stay: stayId, p_reason: reason || null,
  })
  if (error) throw error
  return data
}

// He did not arrive, and he said which day he is coming instead.
//
// Not a no-show followed by a second booking followed by a carry: the
// booking itself moves, so the money never travels, because it never
// leaves the stay. Chris, 14 December 2026: "two is easier, just one
// step we dont need to create a new booking and then putting the money
// to the new booking".
//
// Same nights, same room, same rate. The database refuses a clash on
// the new dates and names the room, because moving somebody to a
// different room stays a deliberate act of its own.
export async function postponeStay({ stayId, newCheckIn, reason }) {
  const { data, error } = await supabase.rpc('postpone_stay', {
    p_stay: stayId, p_new_check_in: newCheckIn, p_reason: reason || null,
  })
  if (error) throw error
  return data
}

// The house keeps a no-show's money (Chris: no refunds). For a regular
// it can go onto their next booking instead. Whatever is NOT moved
// stays on the no-show, which bills exactly what it holds -- so "keep
// it" and "carry it forward" are the same operation with a different
// amount, and a part-carry needs no third rule.
//
// The money keeps its own date, method and receiver wherever it lands.
// It arrived when it arrived and that till is closed; only what it
// settles changes.
export async function carryDepositForward({ fromStayId, toStayId, amount }) {
  const { data, error } = await supabase.rpc('carry_deposit_forward', {
    p_from: fromStayId, p_to: toStayId, p_amount: amount,
  })
  if (error) throw error
  return data
}

// This guest's other bookings that are still open, with what each
// owes, for the screen that asks where the money should go.
//
// Two queries: v_stay_folio is a VIEW and PostgREST cannot resolve an
// embed from a view back to its source, so the room numbers are looked
// up separately rather than joined.
// This guest's no-shows that are still holding money.
//
// Nothing in the app lists a no_show stay. The room board drops it —
// that is the point of marking one, the room goes back on sale — and
// the recent-checkouts search filters on status 'checked_out'. So the
// folio of a no-show cannot be opened again once the sheet is closed,
// and the money on it is unreachable.
//
// Mr Okongwu Charles, 14 December 2026: N80,000 paid in advance, rang
// to say he was coming a day late, marked a no-show. The next booking
// was made and room 105 read "N80,000 due · tap to take payment" — on
// a man who had already paid. The deposit was four taps away in the
// database and nowhere at all in the app.
//
// So it is offered where the need actually arises: on the folio of the
// booking that is owed money, at the moment somebody is about to ask
// him for it again.
// Whose birthday it is today at this branch (Chris, 15 December 2026).
//
// Through an RPC and never the table: payroll_employee holds salaries
// and bank accounts, and every member of staff at the branch reads
// this banner. birthdays_today() returns a list of names and nothing
// else, and it is the function, not the caller, that decides what
// leaves that table.
export async function loadBirthdaysToday(branchId) {
  const { data, error } = await supabase.rpc('birthdays_today', { p_branch: branchId })
  if (error) throw error
  return data || []
}

export async function loadGuestHeldNoShows(branchId, guestId, exceptStayId) {
  if (!branchId || !guestId) return []
  const { data, error } = await supabase.from('v_stay_folio')
    .select('stay_id, room_id, check_in_date, scheduled_out, total_paid')
    .eq('branch_id', branchId).eq('guest_id', guestId).eq('status', 'no_show')
    .order('check_in_date', { ascending: false })
  if (error) return []            // never empty the folio over this
  return (data || [])
    .filter(r => r.stay_id !== exceptStayId && Number(r.total_paid || 0) > 0.009)
}

export async function loadGuestOpenBookings(branchId, guestId, exceptStayId) {
  if (!branchId || !guestId) return []
  const { data, error } = await supabase.from('v_stay_folio')
    .select('stay_id, room_id, check_in_date, scheduled_out, status, total_due, total_paid, outstanding')
    .eq('branch_id', branchId).eq('guest_id', guestId)
    .in('status', ['reserved', 'occupied'])
    .order('check_in_date', { ascending: true })
  if (error) throw error
  const rows = (data || []).filter(r => r.stay_id !== exceptStayId)
  if (!rows.length) return []
  const ids = [...new Set(rows.map(r => r.room_id).filter(Boolean))]
  const { data: rooms } = ids.length
    ? await supabase.from('rooms').select('id, room_number').in('id', ids)
    : { data: [] }
  const byId = new Map((rooms || []).map(r => [r.id, r.room_number]))
  return rows.map(r => ({ ...r, room_number: byId.get(r.room_id) || null }))
}

// A booking cancelled, with the guest's money handed back.
//
// Chris, 30 November 2026: "During busy periods it is common for guests
// to book a room only to find that the current occupant, who was
// scheduled to check out, refuses to leave. In such cases, most guests
// choose to request a refund."
//
// NOT a deletion. Deleting loses the fact that it happened, to whom,
// which room, and what it cost — and if it is common in busy periods it
// is worth counting. The stay becomes `cancelled`, which also releases
// the room: the double-booking rule only covers reserved and occupied.
//
// THE REFUND IS DATED TODAY, never the day the money arrived. These
// bookings are made weeks and months ahead and that day's till closed
// and matched long ago. Money out belongs to the day it leaves, the
// same rule as "cash belongs to the day it was taken".
//
// One call, so a cancellation cannot half-happen: the database sets the
// status, the reason and the refunds together or does none of it.
export async function cancelStay({ stayId, reason, refunds = [] }) {
  const { data, error } = await supabase.rpc('cancel_stay', {
    p_stay: stayId, p_reason: reason, p_refunds: refunds,
  })
  if (error) throw error
  return data
}

// What went back out of a till today. Reception's in-hand drops by it,
// or the drawer reads over against the app at close.
export async function loadRefundsOnDay(branchId, date) {
  const { data, error } = await supabase.from('stay_refunds')
    .select('id, amount, method, paid_on')
    .eq('branch_id', branchId).eq('paid_on', date)
  if (error) throw error
  const out = { pos: 0, cash: 0, transfer: 0, total: 0 }
  for (const r of data || []) {
    const amt = Number(r.amount || 0)
    if (r.method in out) out[r.method] += amt
    out.total += amt
  }
  return out
}

async function _deleteStay(stayId) {
  const { error } = await supabase.rpc('delete_stay', { target: stayId })
  if (error) throw error
}

// ---------- Settings: room rates and the branch overstay default ----------
// rooms UPDATE and branches UPDATE are both genuinely enforced at the
// database level (can_manage_rooms(), is_supervisor()) — confirmed
// directly, not assumed from the reference app's client-side checks.

export async function loadRoomsForSettings(branchId) {
  const { data, error } = await supabase.from('rooms')
    .select('id, room_number, rate_standard, rate_alternate, rate_short, rate_special, is_active, room_categories(name)')
    .eq('branch_id', branchId)
  if (error) throw error
  return (data || []).sort((a, b) =>
    String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true }))
}

export async function updateRoomRates(roomId, patch) {
  const { error } = await supabase.from('rooms').update(patch).eq('id', roomId)
  if (error) throw error
}

// Bookings already made on a room, with the rate each one captured
// (Chris, 26 October 2026).
//
// A stay stores its own daily rate at the moment it is created, and that
// is deliberate: without it, changing a room's rate today would silently
// re-price every booking ever made on it. The cost of that rule is that
// changing a rate does NOT reach a reservation already on the books, and
// nothing said so — two rooms were reserved one evening and the rate
// raised the next morning, and the gap only surfaced when the balances
// looked wrong.
//
// Reserved only. An occupied or checked-out stay is a guest already in
// the building whose rate was agreed when they arrived; re-opening that
// question is a different act from correcting a booking nobody has
// turned up for yet.
export async function loadReservationsOnRoom(roomId) {
  const { data, error } = await supabase.from('stays')
    .select('id, check_in_date, scheduled_out, daily_rate, rate_applied, guests!guest_id(full_name)')
    .eq('room_id', roomId).eq('status', 'reserved')
    .order('check_in_date')
  if (error) throw error
  return data || []
}

export async function updateBranchOverstayDefault(branchId, amount) {
  const { error } = await supabase.from('branches')
    .update({ overstay_fee: amount }).eq('id', branchId)
  if (error) throw error
}

// ---------- Reception's debt: guest room balances, not customer credit ----------
// A completely different schema from the customers/credit_repayments
// system every other department uses — guest debt lives in
// stays/payments, tracked per stay rather than per named customer.
// Credit and Recovery had never queried this before; these are what
// let those two screens represent it without merging two genuinely
// different data models into one query.
// Room-rate period progress across every occupied, multi-night stay —
// nights consumed vs remaining against the planned check-in→scheduled-
// out window, purely time-based. Deliberately independent of payment
// status, same reasoning as the per-guest version of this on Folio: it
// tracks the room rate's own consumption of the booked period, not
// whether it's been paid for or what else has been charged.
export async function loadRoomRateProgress(branchId) {
  const { data: folios, error: e1 } = await supabase.from('v_stay_folio')
    .select('stay_id, check_in_date, scheduled_out, daily_rate, nights, room_charge')
    .eq('branch_id', branchId).eq('status', 'occupied').gt('nights', 1)
  if (e1) throw e1
  if (!folios?.length) return []

  const { data: stays, error: e2 } = await supabase.from('stays')
    .select('id, rooms(room_number, is_internal), guests!guest_id(full_name)')
    .in('id', folios.map(f => f.stay_id))
  if (e2) throw e2
  const stayById = Object.fromEntries((stays || []).map(s => [s.id, s]))

  const today = lagosToday()
  return folios.map(f => {
    const totalNights = Number(f.nights)
    const dailyRate = Number(f.daily_rate)
    const rawElapsed = Math.round((new Date(today) - new Date(f.check_in_date)) / 864e5)
    const nightsElapsed = Math.max(0, Math.min(totalNights, rawElapsed))
    const nightsLeft = Math.max(0, totalNights - nightsElapsed)
    const consumed = nightsElapsed * dailyRate
    const remaining = Math.max(0, Number(f.room_charge) - consumed)
    return {
      stay_id: f.stay_id,
      room_number: stayById[f.stay_id]?.rooms?.room_number,
      is_internal: !!stayById[f.stay_id]?.rooms?.is_internal,
      guest_name: stayById[f.stay_id]?.guests?.full_name,
      scheduled_out: f.scheduled_out,
      totalNights, nightsElapsed, nightsLeft, consumed, remaining,
      pctElapsed: totalNights > 0 ? Math.min(100, Math.round((nightsElapsed / totalNights) * 100)) : 0,
    }
  }).sort((a, b) => String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true }))
}

// Reception's own daily-close dashboard — POS/cash collected today,
// the full deferred (outstanding) picture, room-rate period progress
// for multi-night stays, and a roster of everyone actually in-house
// right now. That last part matters: deferred only lists guests with
// a positive balance, so a guest sitting at exactly zero (fully
// settled — an advance guest mid-stay with no new charges, or someone
// who simply made no payment or order today) would otherwise be
// invisible on this screen, easily mistaken for having checked out.
export async function loadReceptionDashboard(branchId, date) {
  const [{ data: todayPayments, error: e1 }, { data: occ, error: e5 },
         { data: handedOver, error: e6 }] = await Promise.all([
    supabase.from('payments')
      .select('method, amount, stay_id, location_id').eq('branch_id', branchId).eq('business_date', date),
    supabase.from('v_occupancy_today')
      .select('stay_id, room_number, guest_name, outstanding')
      .eq('branch_id', branchId).eq('status', 'occupied'),
    // What departments have recorded being physically handed out of the
    // money the guest paid at this desk (564). Joined through payments so
    // only this branch and this day's takings come back.
    supabase.from('payment_items')
      .select('amount, dept:received_location_id(name), payments!inner(method, business_date, branch_id, location_id)')
      .not('received_location_id', 'is', null)
      .eq('payments.branch_id', branchId)
      .eq('payments.business_date', date),
  ])
  if (e1) throw e1
  if (e5) throw e5
  // Loudly, not silently. If this one query fails the desk is shown MORE
  // money than it holds, which is the error that ends in someone being
  // asked to account for cash they handed over hours earlier.
  if (e6) throw e6

  // Room payments taken through ANOTHER department's POS/cash (location_id set)
  // belong to that department's total, not Reception's (migration 336).
  const atFrontDesk = (todayPayments || []).filter(p => !p.location_id)
  const took = (m) => atFrontDesk.filter(p => p.method === m)
    .reduce((s, p) => s + Number(p.amount), 0)

  // Chris, 20 October 2026: "The reception only keeps money paid for
  // room/stays, and the other departments take their own payments."
  //
  // So a guest's payment is Reception's only until the slip and the cash
  // are handed over. Before this, recording a handover settled the charge
  // and moved the money onto the department's figure but left it on
  // Reception's as well — the same naira counted on two tills, which is
  // the exact discrepancy 564 was built to end.
  //
  // Deducted on the PAYMENT's day, not the day it was recorded, so both
  // sides move together: get_daily_financials credits the department on
  // p.business_date too. A handover recorded late therefore changes the
  // day the money was taken, which is the honest answer — and the reason
  // a handover left unconfirmed belongs on Needs a look.
  const given = (handedOver || []).filter(h => !h.payments?.location_id)
  const gave = (m) => given.filter(h => h.payments?.method === m)
    .reduce((s, h) => s + Number(h.amount || 0), 0)
  const posGiven = gave('pos')
  const cashGiven = gave('cash')
  const pos = took('pos') - posGiven
  const cash = took('cash') - cashGiven

  // Who it went to, so a figure that dropped can be explained without
  // opening a second screen.
  const handoverByDept = {}
  for (const h of given) {
    const name = h.dept?.name || 'a department'
    handoverByDept[name] = (handoverByDept[name] || 0) + Number(h.amount || 0)
  }
  const handedToDepartments = {
    pos: posGiven, cash: cashGiven, total: posGiven + cashGiven,
    byDept: Object.entries(handoverByDept)
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount),
  }

  const paidTodayByStay = {}
  for (const p of (todayPayments || [])) {
    if (!p.stay_id) continue
    paidTodayByStay[p.stay_id] = (paidTodayByStay[p.stay_id] || 0) + Number(p.amount)
  }
  // 'paid' — settled something today. 'credit' — still owes and paid
  // nothing today (silently accruing). 'settled' — zero balance and
  // no activity today (e.g. mid-stay on an advance); still shown, not
  // dropped, precisely so the room doesn't read as vacant.
  const inHouse = (occ || []).map(o => {
    const paidToday = paidTodayByStay[o.stay_id] || 0
    const outstanding = Number(o.outstanding || 0)
    const status = paidToday > 0 ? 'paid' : outstanding > 0.009 ? 'credit' : 'settled'
    return { stay_id: o.stay_id, room_number: o.room_number, guest_name: o.guest_name, outstanding, paidToday, status }
  }).sort((a, b) => String(a.room_number).localeCompare(String(b.room_number), undefined, { numeric: true }))

  const [deferred, roomRateProgress] = await Promise.all([
    loadGuestBalances(branchId),
    loadRoomRateProgress(branchId),
  ])
  const deferredTotal = deferred.reduce((s, g) => s + g.outstanding + g.departmentCredit + g.billedToYou, 0)
  const roomRateRemainingTotal = roomRateProgress.reduce((s, r) => s + r.remaining, 0)

  return { pos, cash, handedToDepartments, deferred, deferredTotal, roomRateProgress, roomRateRemainingTotal, inHouse }
}

// Rooms booked but not yet arrived, with what the booking COMES TO.
// loadUpcomingReservations (above) answers "who is coming"; this answers
// "what is it worth and has any of it been paid". Kept out of the owing
// figures, and shown on its own so an unpaid group booking is still
// visible while a deposit can still be asked for.
export async function loadReservedValue(branchId) {
  const { data, error } = await supabase.from('v_stay_folio')
    .select('stay_id, check_in_date, scheduled_out, total_due, total_paid, outstanding, room_id, guest_id')
    .eq('branch_id', branchId).eq('status', 'reserved')
    .order('check_in_date', { ascending: true })
  if (error) return []
  const rows = data || []
  if (!rows.length) return []
  const [rooms, guests] = await Promise.all([
    supabase.from('rooms').select('id, room_number').in('id', rows.map(r => r.room_id).filter(Boolean)),
    supabase.from('guests').select('id, full_name').in('id', rows.map(r => r.guest_id).filter(Boolean)),
  ])
  const roomById = Object.fromEntries((rooms.data || []).map(r => [r.id, r.room_number]))
  const guestById = Object.fromEntries((guests.data || []).map(g => [g.id, g.full_name]))
  return rows.map(r => ({
    stayId: r.stay_id,
    room: roomById[r.room_id] || '—',
    guest: guestById[r.guest_id] || 'Guest',
    arrives: r.check_in_date,
    leaves: r.scheduled_out,
    total: Number(r.total_due || 0),
    paid: Number(r.total_paid || 0),
    unpaid: Number(r.outstanding || 0),
  }))
}

export async function loadGuestBalances(branchId, staffId) {
  // Reserved rooms are NOT debt. A booking's whole stay shows as due with
  // nothing paid, because the guest has not arrived — eleven PSN rooms
  // held for November were reading as ₦1,650,000 owed, five times every
  // real balance put together, which made the figure useless. A
  // reservation becomes owed when the guest checks in; until then it is
  // expected business and is reported separately
  // (loadReservedValue).
  const { data: folios, error: e1 } = await supabase.from('v_stay_folio')
    .select('stay_id, billing_cycle, outstanding')
    .eq('branch_id', branchId).gt('outstanding', 0.009)
    .neq('status', 'reserved')
  if (e1) throw e1

  const stayIds = (folios || []).map(f => f.stay_id)
  const { data: stays, error: e2 } = stayIds.length
    ? await supabase.from('stays')
        .select('id, guest_id, bill_to, created_by, rooms(room_number), guests!guest_id(full_name)')
        .in('id', stayIds)
    : { data: [] }
  if (e2) throw e2
  const stayById = Object.fromEntries((stays || []).map(s => [s.id, s]))
  const coveredGuestIds = new Set((stays || []).map(s => s.guest_id).filter(Boolean))

  // Every guest at this branch with linked department credit — not
  // just the ones already picked up above with an outstanding room
  // balance. Filters on branch_id directly (a plain column on the
  // view) rather than embedding guests from it, which PostgREST
  // can't reliably do from a view (no foreign key to follow).
  const { data: deptRows } = await supabase.from('v_guest_department_credit')
    .select('guest_id, balance').eq('branch_id', branchId)
  const deptTotalByGuest = {}
  for (const d of deptRows || []) {
    deptTotalByGuest[d.guest_id] = (deptTotalByGuest[d.guest_id] || 0) + Number(d.balance)
  }

  // Other stays whose bill_to_guest_id points at a guest — the
  // structured half of Bill To. Same reasoning as department credit:
  // this list is where staff actually look for who owes what, so it
  // needs the full picture, not just what shows on a folio someone
  // has to think to open.
  const { data: billToStays } = await supabase.from('stays')
    .select('id, bill_to_guest_id').eq('branch_id', branchId).not('bill_to_guest_id', 'is', null)
    .neq('status', 'reserved')   // same reasoning as above: not owed yet
  const billToTotalByGuest = {}
  if (billToStays?.length) {
    const { data: billToFolios } = await supabase.from('v_stay_folio')
      .select('stay_id, outstanding').in('stay_id', billToStays.map(s => s.id)).gt('outstanding', 0.009)
    const folioByStay = Object.fromEntries((billToFolios || []).map(f => [f.stay_id, f]))
    for (const s of billToStays) {
      const f = folioByStay[s.id]
      if (!f) continue
      billToTotalByGuest[s.bill_to_guest_id] = (billToTotalByGuest[s.bill_to_guest_id] || 0) + Number(f.outstanding)
    }
  }

  const rows = folios.map(f => ({
    stay_id: f.stay_id, billing_cycle: f.billing_cycle, outstanding: Number(f.outstanding),
    room_number: stayById[f.stay_id]?.rooms?.room_number,
    guest_name: stayById[f.stay_id]?.guests?.full_name,
    bill_to: stayById[f.stay_id]?.bill_to,
    created_by: stayById[f.stay_id]?.created_by,
    departmentCredit: deptTotalByGuest[stayById[f.stay_id]?.guest_id] || 0,
    billedToYou: billToTotalByGuest[stayById[f.stay_id]?.guest_id] || 0,
  }))

  // A guest whose own room is fully paid but who still owes via
  // department credit or someone else's bill shouldn't silently
  // disappear from this list — find their most recent stay just for
  // display (room number, name).
  const extraGuestIds = [...new Set([...Object.keys(deptTotalByGuest), ...Object.keys(billToTotalByGuest)])]
    .filter(gid => !coveredGuestIds.has(gid))
  if (extraGuestIds.length) {
    const { data: extraStays } = await supabase.from('stays')
      .select('id, guest_id, bill_to, created_by, created_at, rooms(room_number), guests!guest_id(full_name)')
      .in('guest_id', extraGuestIds).order('created_at', { ascending: false })
    const seen = new Set()
    for (const s of extraStays || []) {
      if (seen.has(s.guest_id)) continue   // only the most recent stay per guest
      seen.add(s.guest_id)
      rows.push({
        stay_id: s.id, billing_cycle: null, outstanding: 0,
        room_number: s.rooms?.room_number, guest_name: s.guests?.full_name,
        bill_to: s.bill_to, created_by: s.created_by,
        departmentCredit: deptTotalByGuest[s.guest_id] || 0,
        billedToYou: billToTotalByGuest[s.guest_id] || 0,
      })
    }
  }

  // Total (room + department + other bills) decides both what's
  // shown and the sort order, per explicit correction — a guest
  // owing heavily elsewhere shouldn't rank behind one who owes a
  // small room balance just because the room figure alone used to be
  // the sort key.
  return rows
    .filter(r => !staffId || r.created_by === staffId)
    .sort((a, b) => (b.outstanding + b.departmentCredit + b.billedToYou) - (a.outstanding + a.departmentCredit + a.billedToYou))
}

// Recent room payments across the branch — Recovery's Reception view,
// same idea as its customer-repayment history but sourced from
// payments/stays instead of credit_repayments/customers.
export async function loadRoomPayments(branchId, days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('payments')
    .select(`id, stay_id, branch_id, business_date, method, amount, is_overstay, remark, received_by,
             staff:received_by(full_name),
             stays(check_in_date, scheduled_out, actual_out, rooms(room_number), guests!guest_id(full_name))`)
    .eq('branch_id', branchId).gte('business_date', since)
    .order('business_date', { ascending: false })
  if (error) throw error
  return data || []
}

// Change what an EXISTING payment clears (migration 496).
//
// Money paid forward for the room should stay against the room, not be
// quietly absorbed by a bar tab that arrives afterwards. New payments
// say so when they are taken; this is for the ones already on the book
// — Mr Michael Ike's ₦60,000 of 14 October among them, which was a
// fortnight paid in advance and read as an overpayment because nothing
// recorded what it was for.
//
// Only the allocation moves. The amount, the date, the method and whose
// till took it are all left exactly as they are.
// Not wired to any screen since 20 October 2026 — the control was removed
// from the folio. Kept because it is the repair for a payment pointed at
// the wrong part of a bill, and that repair is made by id, not by a
// dropdown on a live guest's bill.
async function _setPaymentAllocation(paymentId, appliedTo, appliedLocationId = null) {
  const applied = appliedTo === 'department' && appliedLocationId ? 'department'
    : appliedTo === 'room' ? 'room' : null
  const { error } = await supabase.from('payments')
    .update({
      applied_to: applied,
      applied_location_id: applied === 'department' ? appliedLocationId : null,
    })
    .eq('id', paymentId)
  if (error) throw error
}

// A department records the money it was physically handed for its room
// charges (564). Chris's decision, 20 October 2026: the front desk no
// longer allocates a guest's payment against charges — the department
// that is owed records what it actually received, and that entry is
// what settles the charge and what its till counts.
//
// The function ties the money to that department's oldest unpaid
// charges on that stay and to the guest's real payments, so nothing can
// be recorded that the guest never paid, and nothing twice.
async function _recordDepartmentReceipt({ stayId, locationId, pos, cash }) {
  const { data, error } = await supabase.rpc('record_department_receipt', {
    p_stay: stayId, p_location: locationId,
    p_pos: Number(pos) || 0, p_cash: Number(cash) || 0,
  })
  if (error) throw error
  return data
}

// Migration 508's department_handovers table was never created — the
// table does not exist in the database, and the three functions that
// read and wrote it were never wired to a screen. They are removed
// here rather than left to be found and used (20 October 2026). The
// handover is recorded by the department itself now, against the
// charges, by record_department_receipt.


// Move a room payment to the department whose till took the money, or back to
// Reception (locationId = null). Server decides who may (migration 336).
// Not wired to any screen since 20 October 2026 (see above): a room payment
// at the front desk is Reception's by definition now, and a department's own
// money comes in through record_department_receipt, which also ties it to the
// charge it settles. Moving one of those with this would have left the till
// figure and the settled charge naming different departments.
async function _setPaymentDepartment(paymentId, locationId) {
  const { error } = await supabase.rpc('set_payment_department', {
    p_payment: paymentId, p_location: locationId || null })
  if (error) throw error
}

// Move only PART of a lump payment to a department (migration 339); the
// guest's total paid does not change.
async function _splitPaymentToDepartment(paymentId, amount, locationId) {
  const { error } = await supabase.rpc('split_payment_to_department', {
    p_payment: paymentId, p_amount: amount, p_location: locationId })
  if (error) throw error
}

// What was taken, when, and how it was recovered (570).
//
// WHICH SALES A REPAYMENT PAID OFF — now recorded, not worked out.
//
// Until 19 November 2026 nothing stored this: credit_chain rebuilt it at
// read time by running every payment against every debt, oldest first,
// which is why deleting one payment moved months that had nothing to do
// with it. credit_allocations holds it as a fact — one row per payment
// per item — written by a trigger as each repayment lands.
//
// This is what lets a statement say what a payment was FOR, rather than
// only that it arrived.
export async function loadCreditAllocations(branchId, customerId) {
  const { data, error } = await supabase.from('credit_allocations')
    .select(`amount, repayment_id,
             credit_repayments!inner(paid_on, method, customer_id),
             sales!inner(business_date, location_id, description, stock_items(name))`)
    .eq('branch_id', branchId)
    .eq('credit_repayments.customer_id', customerId)
  if (error) throw error
  return (data || []).map(a => ({
    repaymentId: a.repayment_id,
    amount: Number(a.amount || 0),
    paidOn: a.credit_repayments?.paid_on || '',
    method: a.credit_repayments?.method || '',
    takenOn: a.sales?.business_date || '',
    locationId: a.sales?.location_id || null,
    item: a.sales?.stock_items?.name || a.sales?.description || 'Item',
  }))
}

// Nothing records which sales a repayment paid off — credit_repayments
// only moves a balance. The function rebuilds the chain at read time by
// running repayments against that customer's credit sales oldest first,
// grouped the same way the balance itself is kept, so the two can never
// disagree.
export async function loadCreditChain(branchId, customerId, days = 120) {
  const { data, error } = await supabase.rpc('credit_chain', {
    p_branch: branchId, p_customer: customerId || null, p_days: days,
  })
  if (error) throw error
  return data || []
}

// A guest's bill put on credit, against a named account (567).
//
// Chris, 21 October 2026. A guest who leaves owing was only ever an
// implicit balance on a banner; the app's whole debt machinery —
// customer accounts, the Credit page, Recovery, debtRecovered — could
// not see room debt at all. This moves the debt off the bill and onto
// an account that machinery already understands.
//
// One RPC, not three writes, deliberately: it clears the folio, books
// the sale and records the credit line together. Three separate writes
// could clear a bill and then fail to record the debt, which is a
// guest's money erased by a dropped connection.
export async function recordStayCredit({ stayId, amount, customerId, customerName, note }) {
  const { data, error } = await supabase.rpc('record_stay_credit', {
    p_stay: stayId,
    p_amount: Number(amount),
    p_customer: customerId || null,
    p_customer_name: customerId ? null : (customerName || null),
    p_note: note || null,
  })
  if (error) throw error
  return data
}

// GROUP SETTLEMENT (578). One payment on the payer's folio, spread
// across every room billed to them — oldest booking first, whole rooms,
// the remainder on the last one reached.
//
// One RPC, not a loop of writes from here: eleven rooms settled by a
// loop that fails on the seventh leaves four rooms paid, four not, and
// nothing on screen saying which. Inside the function it is one
// transaction — every room or none.
//
// It refuses to take more than the rooms owe. A single room accepts an
// overpayment because a deposit against later nights is normal; a group
// payment cannot, because the surplus would have no room to land on and
// would simply not be recorded. Money taken and not recorded is the one
// outcome worth refusing outright.
export async function settleBilledToStays({ payerStayId, amount, method, date, note }) {
  const { data, error } = await supabase.rpc('settle_billed_to_stays', {
    p_payer_stay: payerStayId,
    p_amount: Number(amount),
    p_method: method,
    p_date: date || null,
    p_note: note || null,
  })
  if (error) throw error
  return data
}

// The day room nights became Reception's own sales (578).
export const NIGHTS_AS_SALES_FROM = '2026-11-01'

// Folds the night figures into a day's financials. Lives here, not on a
// page, because DailySales and SalesEntry both draw the same Gross sales
// tile — the last time a total was recomputed on one of them the two
// screens disagreed, and nobody could say which was right.
//
// Total Sales only. The night's value is not money that moved today, so
// Received and the till are left alone; otherwise "Match your till" would
// be reconciling against revenue nobody handed over. Late money IS cash
// in today, so it goes where the day's other recoveries go.
export function withRoomNights(f, nights, recovered) {
  const n = Number(nights?.total || 0)
  const rec = Number(recovered?.total || 0)
  if (!(n > 0.009) && !(rec > 0.009)) return f
  return {
    ...f,
    roomNights: nights || null,
    roomNightsRecovered: recovered || null,
    grossSales: Number(f.grossSales || 0) + n,
    debtRecovered: Number(f.debtRecovered || 0) + rec,
    totalMoneyIn: Number(f.totalMoneyIn || 0) + rec,
  }
}

// ROOM NIGHTS AS RECEPTION'S OWN SALES, from 1 November 2026 (578).
//
// Until now a room night was counted nowhere. get_daily_financials only
// ever sees room money through payment_items joined to order_items, so
// the department half of a folio reached the department and the night
// itself reached nobody — ₦3.1m at Awka and ₦1.6m at Nnewi in nine days
// of October alone.
//
// The night's value, spread evenly over the nights of the stay, capped
// by money received by noon the next day. That cut-off is not invented
// here: it is the one get_daily_financials already applies to goods
// charged to a room, so a night behaves like every other department's
// credit instead of being the one thing that rewrites a closed day.
//
// Total Sales only. The spread is not money that moved today, so the
// till figures keep counting exactly what was physically handed over.
export async function loadReceptionRoomSales(branchId, date) {
  const { data, error } = await supabase.rpc('reception_room_sales', {
    p_branch: branchId, p_date: date,
  })
  if (error) throw error
  return { total: Number(data?.total || 0), rows: data?.rows || [] }
}

// The counterpart: room money that arrived today but bought no night,
// because the nights it was owed for had already closed. Without it,
// late money would simply vanish from the day.
export async function loadRoomDebtRecovered(branchId, date) {
  const { data, error } = await supabase.rpc('room_debt_recovered', {
    p_branch: branchId, p_date: date,
  })
  if (error) throw error
  return { total: Number(data?.total || 0), rows: data?.rows || [] }
}

// Room-rate debt recovered (565). Chris, 20 October 2026: a guest who
// checked out owing for the ROOM and pays weeks later is recovering a
// debt, and nothing said so. get_daily_financials only ever counted the
// department side — payment_items against order_items — so Sir Ben's
// ₦62,300 landed in Reception's takings and appeared nowhere as money
// coming back.
//
// This is the room side: money on a stay that had already checked out,
// paid on a later day, less any part already tied to a department's
// charge (that part is counted by get_daily_financials and must not be
// counted twice). It belongs to Reception, so the caller only adds it
// when looking at the whole branch.
//
// Kept as its own function rather than folded into get_daily_financials:
// that one decides every department's Total Sales, and a transcription
// slip inside it would be a slip in everybody's money.
export async function loadStayDebtRecovered(branchId, date) {
  const { data, error } = await supabase.rpc('stay_debt_recovered', {
    p_branch: branchId, p_date: date,
  })
  if (error) throw error
  return {
    total: Number(data?.total || 0),
    byMethod: data?.byMethod || {},
    rows: data?.rows || [],
  }
}

// What a department collected on room folios on a day: {pos, cash}. Part of
// that department's Match Total Sales.
export async function loadFolioCollectedAt(branchId, date, locationId) {
  const { data, error } = await supabase.rpc('folio_collected_at', {
    p_branch: branchId, p_date: date, p_location: locationId })
  if (error) throw error
  return { pos: Number(data?.pos || 0), cash: Number(data?.cash || 0) }
}

// GM/admin cleanup for a practice payment — a single, self-contained
// delete. Unlike deleting a whole training booking (delete_stay),
// this never touches the stay itself: if training happened against a
// real, live room, the room's actual booking and every other real
// charge/payment on it are completely untouched — only the one
// erroneous payment row goes.
// Correcting a room payment that was keyed wrong (568).
//
// The amount, the method and the DATE. The date is the one that was
// invisible until 568 taught log_room_payment_change to record it —
// a payment moved to another day shifts which day's takings it counts
// towards, which is how ₦24,800 came to sit in September on a stay
// that ran in October.
//
// A plain update: the trigger writes the before and after to the audit
// trail with the mover's name, and RLS decides who may. Nothing is
// recomputed here — the folio reads payments directly, so the bill
// follows on its own.
async function _updateRoomPayment(paymentId, { amount, method, businessDate }) {
  const patch = {}
  if (amount != null && amount !== '') patch.amount = Number(amount)
  if (method) patch.method = method
  if (businessDate) patch.business_date = businessDate
  if (!Object.keys(patch).length) return
  const { error } = await supabase.from('payments').update(patch).eq('id', paymentId)
  if (error) throw error
}

async function _deleteRoomPayment(paymentId) {
  const { error } = await supabase.from('payments').delete().eq('id', paymentId)
  if (error) throw error
}

// ---------- Editing/deleting a room-charge order line ----------
// No new stock logic needed — sync_order_item_stock_movement (built
// when room charges were first added) already handles update/delete
// symmetrically, adjusting or removing the associated stock movement
// on its own. Delete also cleans up the parent order if this was its
// only line, so a single-item order doesn't leave an empty orphan
// behind — every order/order_item pair here is 1:1, matching how the
// front-desk app itself always created them.

export async function updateOrderItem(orderItemId, patch) {
  const { error } = await supabase.from('order_items').update(patch).eq('id', orderItemId)
  if (error) throw error
}

async function _deleteOrderItem(orderItemId, orderId) {
  const { error: e1 } = await supabase.from('order_items').delete().eq('id', orderItemId)
  if (e1) throw e1
  const { data: remaining, error: e2 } = await supabase.from('order_items')
    .select('id').eq('order_id', orderId).limit(1)
  if (e2) throw e2
  if (!remaining?.length) {
    const { error: e3 } = await supabase.from('orders').delete().eq('id', orderId)
    if (e3) throw e3
  }
}

// Restaurant food charged to a room lives in orders/order_items, not
// sales — a room-charged order was never shown on Restaurant's own
// Today list at all, since that list only ever queried sales. Joins
// through to the guest/room for display, same context the folio
// itself shows.
// Every room charge on one day, whichever department made it.
//
// This used to take a CATEGORY and filter on it. Category is only ever
// 'food', 'minimart' or 'drink' — so every bar resolved to 'drink' and
// MainBar and OpenBar were served the same combined list, each reading
// the other's charges as its own. OpenBar's ₦12,600 had been showing on
// MainBar since 3 October.
//
// So the day's rows come back whole and the DEPARTMENT is resolved per
// line by roomChargeDept() below, the same way department_room_charges
// does it in SQL. One rule, two places, stated once.
export async function loadRoomCharges(branchId, date) {
  const { data, error } = await supabase.from('order_items')
    .select(`id, description, qty, unit_price, amount, order_id, order_type, damage_reason, writeoff_note, pr_meal,
             no_stock_declared, category, location_id,
             orders!inner(id, business_date, branch_id, served_by, created_at, occurred_at,
                          served:served_by(full_name),
                          stays(id, status, actual_out, rooms(room_number), guests!guest_id(full_name)))`)
    .eq('orders.branch_id', branchId).eq('orders.business_date', date)
  if (error) throw error
  const rows = data || []

  // How much has been put against each of these charges. Since 505 a
  // payment records WHICH charges it settled, so a line can finally say
  // what is still owed on it rather than only what the whole bill owes.
  // The department's Credit figure is built from this: goods charged to
  // a room and not yet settled are goods it let go on trust, exactly
  // like a credit sale.
  const itemIds = rows.map(r => r.id).filter(Boolean)
  if (itemIds.length) {
    const { data: paid } = await supabase.from('payment_items')
      .select('order_item_id, amount').in('order_item_id', itemIds)
    const byItem = {}
    for (const t of (paid || [])) {
      byItem[t.order_item_id] = (byItem[t.order_item_id] || 0) + Number(t.amount || 0)
    }
    for (const r of rows) r.paidOnLine = Number(byItem[r.id] || 0)
  } else {
    for (const r of rows) r.paidOnLine = 0
  }

  // Whether the guest's bill has been settled. Restaurant staff asked
  // for this: a meal on the list says the food left the kitchen, not
  // that anyone paid for it. A payment is recorded against the WHOLE
  // stay, so this is the folio's position — not that line's — which is
  // why it is labelled "this guest's bill", not "this meal".
  const stayIds = [...new Set(rows.map(r => r.orders?.stays?.id).filter(Boolean))]
  if (stayIds.length) {
    const { data: folios } = await supabase.from('v_stay_folio')
      .select('stay_id, outstanding, total_due').in('stay_id', stayIds)
    const by = Object.fromEntries((folios || []).map(f => [f.stay_id, f]))
    for (const r of rows) {
      const f = by[r.orders?.stays?.id]
      r.folioOutstanding = f ? Number(f.outstanding) : null
      r.stayStatus = r.orders?.stays?.status || null
    }
    // This LINE's own status (paid / unpaid / settled at Reception), so a
    // Restaurant meal is not flagged because of a bar item on the same bill.
    try {
      const { data: judged } = await supabase.rpc('department_room_charges', {
        p_branch: branchId, p_location: null, p_days: 90 })
      const byId = Object.fromEntries((judged || []).map(l => [l.id, l.status]))
      for (const r of rows) r.lineStatus = byId[r.id] || null
    } catch { /* falls back to the guest-bill wording */ }
  }
  return rows
}
// ---------- Restaurant order type: PR/Damage and Staff write-offs ----------
// Standard orders are unchanged — they go through the normal basket/
// payment flow. PR/Damage and Staff never collect payment at all, so
// they're a direct save, the same way the existing catalog PR/Damage
// write-off (saveWriteoff) bypasses the sales basket entirely rather
// than trying to thread "no payment required" through it.

async function _saveRestaurantWriteoff({ staff, locationId, businessDate,
                                                description, qty, unitPrice,
                                                orderType, damageReason, writeoffNote, prMeal, stockUsed,
                                                noStockDeclared }) {
  const { data: row, error } = await supabase.from('sales').insert({
    branch_id: staff.branch_id, business_date: businessDate, occurred_at: new Date().toISOString(),
    stock_item_id: null, description, location_id: locationId, tier: 'general',
    qty, unit_price: unitPrice, recorded_by: staff.id,
    order_type: orderType, damage_reason: damageReason || null, writeoff_note: writeoffNote || null,
    pr_meal: prMeal || null,
    // Only meaningful with no stock lines, and only for PR/damage
    // (migration 434) — everything else is blocked without stock.
    no_stock_declared: !stockUsed?.length && !!noStockDeclared,
  }).select('id').single()
  if (error) throw error
  if (stockUsed?.length) {
    try { await recordStockUsed(row.id, stockUsed) }
    catch (e) {
      throw partialStockError(e)
    }
  }
}

async function _chargeWriteoffToRoom({ staff, stayId, businessDate,
                                              description, qty, unitPrice,
                                              orderType, damageReason, writeoffNote, prMeal, stockUsed,
                                              noStockDeclared, locationId = null, locationName = null }) {
  assertSellingDept(locationName)
  const { data: order, error: oErr } = await supabase.from('orders').insert({
    branch_id: staff.branch_id, stay_id: stayId, business_date: businessDate,
    settlement: 'charged_to_room', served_by: staff.id,
  }).select('id').single()
  if (oErr) throw oErr
  const { data: oi, error: iErr } = await supabase.from('order_items').insert({
    // Department recorded, no stock item, so no stock moves — same
    // reasoning as _chargeItemToRoom above. Category follows the
    // department rather than being hardcoded food.
    order_id: order.id, category: chargeCategoryFor(locationName), stock_item_id: null,
    location_id: locationId || null,
    description, qty, unit_price: unitPrice,
    order_type: orderType, damage_reason: damageReason || null, writeoff_note: writeoffNote || null,
    pr_meal: prMeal || null,
    no_stock_declared: !stockUsed?.length && !!noStockDeclared,
  }).select('id').single()
  if (iErr) {
    await supabase.from('orders').delete().eq('id', order.id)
    throw iErr
  }
  if (stockUsed?.length) {
    try { await recordOrderItemStockUsed(oi.id, stockUsed) } catch (e) { throw partialStockError(e) }
  }
}

// Out-of-service toggle for maintenance — the RPC itself already
// enforces can_manage_rooms() and refuses to take an occupied room
// out of service (naming the guest), confirmed against its real body
// rather than assumed. This just calls it.
export async function setRoomServiceStatus(roomId, outOfService, reason) {
  const { error } = await supabase.rpc('set_room_service_status', {
    target: roomId, out_of_svc: outOfService, reason: reason || null,
  })
  if (error) throw error
}

// Things worth asking about — deletions after a day has closed, money
// edits, blank counts, self-verified counts, reopened stays never
// re-dated, and so on (migration 460). The RPC decides nothing about
// intent; it only surfaces what would otherwise sit unseen.
// Credit repaid two days or more after its day, into a day already
// matched. Kept beside review_flags rather than inside it: that function
// carries ten working checks and is not worth editing to add an
// eleventh. Returns the same row shape and shares review_handled, so
// these tick off like any other row.
//
// A failure here must not take the page down — the other ten checks are
// worth more than this one.
export async function loadLateRepaymentFlags(branchId, days = 14) {
  const { data, error } = await supabase.rpc('review_late_repayments', {
    p_branch: branchId, p_days: days,
  })
  if (error) return []
  return data || []
}

// Credit given to somebody already past the limit. Written by the
// trigger at the moment it was keyed, so owed_before is what they
// actually owed then — today's balance cannot tell you that once
// anything has been paid off.
export async function loadOverLimitCreditFlags(branchId, days = 14) {
  const { data, error } = await supabase.rpc('review_over_limit_credit', {
    p_branch: branchId, p_days: days,
  })
  if (error) return []
  return data || []
}

// Stays whose departure date looks wrong: checked out BEFORE the booked
// day and overpaid by whole nights, or AFTER it and owing whole nights
// (Chris, 30 November 2026: "can I be alerted when guests are checked
// out on the wrong dates?").
//
// Needs a look already carried both of ours under "Paid more than the
// bill" and they were passed over twice, because that sentence reads as
// a guest who paid too much rather than a date keyed a day out. This
// says the thing worth acting on instead.
//
// GM and admin only, in the function itself as well as on the page.
// Returns [] rather than throwing, like the other extra flag loaders:
// one detector failing must not empty the whole page.
export async function loadWrongCheckoutFlags(branchId, days = 14) {
  const { data, error } = await supabase.rpc('review_wrong_checkout', {
    p_branch: branchId, p_days: days,
  })
  if (error) return []
  return data || []
}

// A count saved with a gap (Chris, 9 December 2026: "I will like to get
// a notification on a gap as soon as it happens. Needs a look page").
//
// Match your Total Sales does not refuse a gap and should not — the
// Save button is disabled only while saving. A short till is a fact to
// record, not an entry to block at nine at night. But till_check_done
// asks only whether a row EXISTS, so a day saved ₦13,400 short closes
// exactly as a matched one does, and the debt-recovery lock starts
// running on it. Nothing said so anywhere until this.
//
// GM and admin only, in the function as well as on the page, like
// review_wrong_checkout: a department's shortfall is not everybody's
// reading.
//
// Returns [] rather than throwing, like the other extra flag loaders:
// one detector failing must not empty the whole page.
export async function loadTillGapFlags(branchId, days = 14) {
  const { data, error } = await supabase.rpc('review_till_gap', {
    p_branch: branchId, p_days: days,
  })
  if (error) return []
  return data || []
}

export async function loadReviewFlags(branchId, days = 14) {
  const { data, error } = await supabase.rpc('review_flags', {
    p_branch: branchId, p_days: days,
  })
  if (error) throw error
  return data || []
}

// Entries belonging to one day that were changed or deleted afterwards,
// for the day's close. The audit table already held this; nothing read
// it, which is how a deleted charge could quietly return stock to a
// shelf after it had been counted.
export async function loadCorrectionsOnDate(branchId, date, locationId = null) {
  let q = supabase.from('inventory_audit')
    .select('id, happened_at, action, entity, summary, done_by_name, stock_item_id')
    .eq('branch_id', branchId)
    .eq('business_date', date)
    .in('action', ['deleted', 'edited'])
    .order('happened_at', { ascending: false })
  const { data, error } = await q
  if (error) return []
  const rows = data || []
  // inventory_audit has no location of its own, so a department view
  // narrows by the items that department actually sells rather than
  // pretending to know more than the row carries.
  if (!locationId) return rows
  const ids = [...new Set(rows.map(r => r.stock_item_id).filter(Boolean))]
  if (!ids.length) return rows
  const { data: moved } = await supabase.from('stock_movements')
    .select('stock_item_id')
    .in('stock_item_id', ids)
    .or(`from_location.eq.${locationId},to_location.eq.${locationId}`)
  const here = new Set((moved || []).map(m => m.stock_item_id))
  return rows.filter(r => !r.stock_item_id || here.has(r.stock_item_id))
}

// Mark one "Needs a look" entry as dealt with, or put it back
// (migration 463). Hides nothing — the sale, payment or count it points
// at is untouched; it only stops the same item being counted every day.
export async function setReviewHandled(branchId, key, handled) {
  const { data, error } = await supabase.rpc('set_review_handled', {
    p_branch: branchId, p_key: key, p_handled: !!handled,
  })
  if (error) throw error
  return data
}

// ---------- Staff of the Month ----------
// Per branch — each branch recognizes its own winner independently,
// not one shared across both. The banner only shows for 7 days after
// being posted; older rows stay in the table as history but the app
// treats them as expired, not deleted. Prize amount is editable per
// post (not a standing branch setting) so a past post keeps showing
// whatever was actually paid at the time, even if the amount changes later.
// How long a Staff of the Month post stays on the wall, from the day it
// was posted. One number, used by the loader, the editor and the banner.
export const SOM_DAYS = 3

export async function loadStaffOfMonth(branchId) {
  const { data, error } = await supabase.from('staff_of_month')
    .select('id, staff_name, photo_url, posted_at, prize_amount')
    .eq('branch_id', branchId)
    .order('posted_at', { ascending: false }).order('created_at', { ascending: false })
    .limit(1).maybeSingle()
  if (error) throw error
  if (!data) return null
  // Three days, counted from the day it was POSTED and from nothing
  // else (Chris, 29 October 2026). Editing the name, the prize or the
  // photo must not buy the post another day on the wall.
  const daysSince = Math.round((new Date(lagosToday()) - new Date(data.posted_at)) / 864e5)
  return { ...data, isActive: daysSince >= 0 && daysSince < SOM_DAYS, daysSince,
           daysLeft: Math.max(0, SOM_DAYS - daysSince) }
}

// Uploads a new photo if one was given, then either edits the post that
// is already on the wall or creates a fresh one.
//
// WHAT RESTARTS THE THREE DAYS (29 October 2026). Only naming a
// different winner. It used to be "was it posted today?", which meant
// adding a photo on day two inserted a new row and quietly bought the
// same person three more days — the post would never come down while
// anyone kept tidying it. Now a live post belongs to its winner: any
// change to that person's post edits it in place and the countdown runs
// from when they were first put up. A different name is a different
// winner, and that is a new post with its own three days.
// Scoped to branchId throughout, so each branch's own latest post is
// what gets found and updated, never the other branch's.
export async function postStaffOfMonth({ branchId, staffId, staffName, prizeAmount, photoFile, removePhoto, currentPhotoUrl }) {
  let photoUrl = removePhoto ? null : (currentPhotoUrl || null)
  if (photoFile) {
    const ext = (photoFile.name.split('.').pop() || 'jpg').toLowerCase()
    const path = `${branchId}/${Date.now()}.${ext}`
    const { error: upErr } = await supabase.storage.from('staff-photos')
      .upload(path, photoFile, { upsert: true })
    if (upErr) throw upErr
    const { data: pub } = supabase.storage.from('staff-photos').getPublicUrl(path)
    photoUrl = pub.publicUrl
  }

  const today = lagosToday()
  const { data: existing, error: e1 } = await supabase.from('staff_of_month')
    .select('id, posted_at, staff_name').eq('branch_id', branchId)
    .order('posted_at', { ascending: false }).order('created_at', { ascending: false })
    .limit(1).maybeSingle()
  if (e1) throw e1

  // Returns the post's id: the prize is linked to payroll by it, so a
  // same-day correction can replace the prize instead of doubling it.
  const liveDays = existing
    ? Math.round((new Date(today) - new Date(existing.posted_at)) / 864e5) : null
  const stillUp = existing && liveDays >= 0 && liveDays < SOM_DAYS
  const sameWinner = existing && (existing.staff_name || '') === staffName

  if (stillUp && sameWinner) {
    const { error } = await supabase.from('staff_of_month')
      .update({ staff_name: staffName, photo_url: photoUrl, prize_amount: prizeAmount }).eq('id', existing.id)
    if (error) throw error
    return existing.id
  } else {
    const { data: created, error } = await supabase.from('staff_of_month')
      .insert({ branch_id: branchId, staff_name: staffName, photo_url: photoUrl,
                prize_amount: prizeAmount, posted_at: today, posted_by: staffId })
      .select('id').single()
    if (error) throw error
    return created.id
  }
}

// Removes a post outright — e.g. a test entry — rather than letting
// it expire on its own. Only GM/admin can call this (is_supervisor()
// on the table); deleting the CURRENT post means the banner for that
// branch simply goes back to showing nothing until a new one is posted.
export async function deleteStaffOfMonth(id) {
  const { error } = await supabase.from('staff_of_month').delete().eq('id', id)
  if (error) throw error
}

// ---------- Rooms sold in a month (GM/admin only, enforced in the UI) ----------
// Counts bookings whose check-in falls in the same calendar month as
// the given date — the whole month if it's already fully past, or up
// to today if it's the current, still-ongoing month. Excludes GM
// Office (room 209, wherever it exists at this branch) since that's a
// permanent zero-rate placeholder stay blocking the room for internal
// use, not an actual booking — counting it would overstate real sales.
function firstOfNextMonth(dateStr) {
  const [y, m] = dateStr.split('-').map(Number)
  const nextY = m === 12 ? y + 1 : y
  const nextM = m === 12 ? 1 : m + 1
  return `${nextY}-${String(nextM).padStart(2, '0')}-01`
}
export async function loadRoomsSoldInMonth(branchId, date) {
  const monthStart = date.slice(0, 7) + '-01'
  const today = lagosToday()
  const upperBoundExclusive = date.slice(0, 7) === today.slice(0, 7)
    ? addDays(today, 1) : firstOfNextMonth(monthStart)

  // Internal rooms (GM Office) are placeholders, not sales. Read from
  // rooms.is_internal rather than a hardcoded number, so a genuine
  // room 209 at another branch is counted normally.
  const { data: internalRooms } = await supabase.from('rooms')
    .select('id').eq('branch_id', branchId).eq('is_internal', true)

  // Every stay that could TOUCH the month, not only those that began in
  // it. A guest who arrived on 28 September and left on 4 October sold
  // three nights of October, and the old query could not see them at
  // all. The lower bound is a year back, which covers any real stay
  // while keeping the query bounded.
  let q = supabase.from('stays')
    .select('check_in_date, scheduled_out, actual_out, status, room_id, pre_reopen_actual_out')
    .eq('branch_id', branchId)
    .lt('check_in_date', upperBoundExclusive)
    .gte('check_in_date', addDays(monthStart, -366))
  const internalIds = (internalRooms || []).map(r => r.id)
  if (internalIds.length) q = q.not('room_id', 'in', `(${internalIds.join(',')})`)
  const { data, error } = await q
  if (error) throw error

  return (data || []).reduce(
    (total, st) => total + nightsInWindow(st, monthStart, upperBoundExclusive, today), 0)
}

// ---------- Corrections: Reception (live guests) ----------
// Live = anyone currently in-house or booked in, i.e. exactly the
// stays that still have a folio someone could need corrected.
// Deliberately NOT read from v_occupancy_today: that view is keyed on
// rooms and would hide a second stay sharing a room, and it omits the
// rate/cycle fields the correction sheet has to pre-fill.
export async function loadLiveStays(branchId) {
  const since = new Date(Date.now() - RECENTLY_OUT_HOURS * 3600e3).toISOString()
  const { data, error } = await supabase.from('stays')
    .select(`id, status, check_in_date, scheduled_out, checked_in_at, checked_out_at,
             actual_out, daily_rate, billing_cycle,
             guest_id, rooms(room_number, is_internal), guests!guest_id(id, full_name, phone)`)
    .eq('branch_id', branchId)
    .or(`status.in.(occupied,reserved),and(status.eq.checked_out,checked_out_at.gte.${since})`)
    .order('check_in_date', { ascending: false })
  if (error) throw error
  // Flagged, not hidden. Whoever is choosing needs to know the man has
  // already settled his room — the tab they open is the department's
  // own to collect, and nobody at the front desk will be seeing him
  // again.
  return (data || []).map(r => ({ ...r, recentlyOut: r.status === 'checked_out' }))
}

// A misspelled name belongs to the GUEST record, not the stay, so it
// is corrected once here and every past and future stay for that
// person shows the fix — renaming per-stay would fork their history.
export async function updateGuestIdentity(guestId, { fullName, phone }) {
  const patch = { full_name: fullName }
  if (phone !== undefined) patch.phone = phone || null
  const { error } = await supabase.from('guests').update(patch).eq('id', guestId)
  if (error) throw error
}

// Correcting a check-in date is exactly what this page exists for, so
// unlike updateStayDetails (which never touches it) this one can move
// it. The stays_no_date_overlap exclusion constraint still guards the
// room, so a correction that would double-book comes back as a
// database error rather than silently corrupting the board.
// Correcting a stay's dates and arrival time (568/569).
//
// This replaced a bare UPDATE on stays. The Reception tab told the clerk
// "Moving the dates is checked against the room's other bookings — if it
// would clash, the save is refused and nothing changes." Nothing checked
// anything: there was no overlap trigger on the table and the update
// went straight through. The screen had been promising a guard it did
// not have, which is worse than having none — a clerk told the app will
// catch a clash stops looking for one.
//
// correct_check_in does the checking, refuses without a reason, and
// returns what the move does to the nights and the bill. Call it with
// preview: true first and nothing is written.
export async function correctStay({ stayId, checkIn, scheduledOut, time, reason, preview = false }) {
  const { data, error } = await supabase.rpc('correct_check_in', {
    p_stay: stayId,
    p_date: checkIn || null,
    p_out: scheduledOut || null,
    p_time: time || null,
    p_reason: reason || null,
    p_preview: !!preview,
  })
  if (error) throw error
  return data
}

// Duplicate guest candidates — see migration 229. Returns PAIRS with a
// reason ('same phone' / 'initials match' / 'similar name'); nothing
// is merged automatically, because a shared phone can legitimately
// mean two people in one family.
// "Not the same person" — two records that merely look alike (PSN [GROUP 1]
// and PSN [GROUP 10], two brothers sharing a phone). The pair is remembered as
// checked and the finder stops offering it; nothing about either record changes.
export async function dismissDuplicatePair(kind, a, b) {
  const { error } = await supabase.rpc('dismiss_duplicate_pair', { p_kind: kind, p_a: a, p_b: b })
  if (error) throw error
}

export async function findDuplicateGuests(branchId) {
  const { data, error } = await supabase.rpc('find_duplicate_guests', { p_branch: branchId })
  if (error) throw error
  return data || []
}

// Counts THIS person submitted that have since been verified — the
// mirror of loadPendingVerifications, which tells verifiers what is
// waiting for them. Returns the newest verified_at so the caller can
// tell "something new" from "same as last time"; a plain count cannot,
// because verifying one count while an older one scrolls out of the
// window leaves the total unchanged.
export async function loadMyVerifiedCounts(staffId, sinceIso) {
  let q = supabase.from('stock_counts')
    .select('id, verified_at, location_id, count_date, verifier:verified_by(full_name)')
    .eq('counted_by', staffId).eq('status', 'verified')
    .order('verified_at', { ascending: false }).limit(20)
  if (sinceIso) q = q.gt('verified_at', sinceIso)
  const { data, error } = await q
  if (error) return { rows: [], newest: null }
  const rows = data || []
  return { rows, newest: rows[0]?.verified_at || null }
}

// Duplicate CREDIT CUSTOMER candidates — the per-department credit
// accounts, distinct from guests. Returns pairs with each side's
// balance and which departments it is used at, because the name alone
// is not enough to decide which record to keep.
export async function findDuplicateCustomers(branchId) {
  const { data, error } = await supabase.rpc('find_duplicate_customers', { p_branch: branchId })
  if (error) throw error
  return data || []
}

// All active credit accounts in a branch with what each owes, for the
// manual merge picker (pairs the finder cannot detect).
export async function loadCustomerAccountsForMerge(branchId) {
  const { data: custs, error } = await supabase.from('customers')
    .select('id, name').eq('branch_id', branchId).eq('is_active', true).order('name')
  if (error) throw error
  const { data: bals } = await supabase.from('v_customer_balances_by_staff')
    .select('customer_id, balance').eq('branch_id', branchId)
  const owed = new Map()
  for (const b of bals || []) owed.set(b.customer_id, (owed.get(b.customer_id) || 0) + Number(b.balance || 0))
  return (custs || []).map(c => ({ ...c, balance: owed.get(c.id) || 0 }))
}

export async function mergeCustomers(survivorId, duplicateIds) {
  // Parameter names are p_keep / p_merge — the signature that already
  // existed in the database. Kept rather than renamed so anything else
  // calling this RPC continues to work.
  const { error } = await supabase.rpc('merge_customers', {
    p_keep: survivorId, p_merge: duplicateIds,
  })
  if (error) throw error
}

// Department credit accounts not attached to any guest. These are the
// balances that go missing at checkout: the front desk settles the
// room, and money sitting on a named account at a bar or the minimart
// is never surfaced because nothing ties it to the guest.
// Marks an account as one that will never belong to a guest, or puts it
// back. Reversible on purpose: hiding a balance from the warning that
// exists to catch money walking out is not a one-way door.
export async function setCustomerNeverAGuest(customerId, value) {
  const { error } = await supabase.from('customers')
    .update({ never_a_guest: !!value }).eq('id', customerId)
  if (error) throw error
}

export async function loadCustomerNeverAGuest(customerId) {
  if (!customerId) return false
  const { data, error } = await supabase.from('customers')
    .select('never_a_guest').eq('id', customerId).maybeSingle()
  if (error) throw error
  return !!data?.never_a_guest
}

export async function loadUnlinkedCustomerBalances(branchId, locationId, staffId) {
  const { data: custs, error } = await supabase.from('customers')
    .select('id, name, phone')
    .eq('branch_id', branchId).eq('is_active', true).is('linked_guest_id', null)
    // Accounts that will never belong to a guest — staff tabs, outside
    // customers — are out (579). They cannot be linked, so they sat in
    // this warning for ever; seven of the ten on Chris's screen were
    // staff. A warning that can never be cleared stops being read, and
    // the three rows that mattered were ₦118,000 that will not appear
    // on anybody's folio at check-out.
    .eq('never_a_guest', false)
  if (error) throw error
  if (!custs?.length) return []

  // Scoped the same way the rest of the page is. The view already
  // carries staff_id on the served rule, so this needs no second
  // definition of whose credit a line is.
  let bq = supabase.from('v_customer_balances_by_staff')
    .select('customer_id, location_id, balance')
    .in('customer_id', custs.map(c => c.id))
  if (locationId) bq = bq.eq('location_id', locationId)
  if (staffId) bq = bq.eq('staff_id', staffId)
  const { data: bals } = await bq

  const byId = {}
  for (const b of (bals || [])) {
    const e = byId[b.customer_id] || (byId[b.customer_id] = { total: 0, locs: new Set() })
    e.total += Number(b.balance)
    if (Number(b.balance) > 0.009) e.locs.add(b.location_id)
  }
  // Only those actually owing — a zero account needs no attention.
  return custs
    .map(c => ({ ...c, balance: byId[c.id]?.total || 0,
                 locationIds: [...(byId[c.id]?.locs || [])] }))
    .filter(c => c.balance > 0.009)
    .sort((a, b) => b.balance - a.balance)
}


// Credit activity on ONE day — both credit taken and repayments made,
// as a single ordered list. Rows carry a `kind` ('taken' | 'repaid')
// so the UI can show repayments as negative without a second query.
//
// Only the credit PORTION of a sale counts: a split sale (part cash,
// part credit) raises only what actually went on credit, and using the
// full sale value would overstate the day.
export async function loadCreditOnDate(branchId, date, locationId, staffId) {
  let sq = supabase.from('sales')
    .select(`id, qty, location_id, description, customer_id,
             stock_items(name), customers(name), recorded_by, on_behalf_of,
             sale_payments(method, amount)`)
    .eq('branch_id', branchId).eq('business_date', date)
    .not('customer_id', 'is', null)
  if (locationId) sq = sq.eq('location_id', locationId)
  if (staffId) sq = sq.or(servedByFilter(staffId, 'on_behalf_of'))

  let rq = supabase.from('credit_repayments')
    .select(`id, amount, location_id, customer_id, method,
             customers(name), credit_staff_id, recorded_by`)
    .eq('branch_id', branchId).eq('paid_on', date)
  if (locationId) rq = rq.eq('location_id', locationId)
  if (staffId) rq = rq.or(servedByFilter(staffId, 'credit_staff_id'))

  const [{ data: sales, error: e1 }, { data: reps, error: e2 }] =
    await Promise.all([sq, rq])
  if (e1) throw e1
  if (e2) throw e2

  // This row used to be captioned "by <whoever keyed it>", while the
  // person filter selects on who it was FOR. At Awka's OpenBar the
  // store manager keys for Ikenna and Joseph — 168 sales and N495,700
  // over four months — so every one of their credit sales appeared
  // under the store manager's name, indistinguishable from each
  // other's. That is what "Ikenna's entries are mixed up with
  // Joseph's" turned out to mean (6 November 2026).
  //
  // Now the row names the person it was for, and says who keyed it
  // only when that is somebody else. Same precedence as the ledger and
  // v_customer_balances_by_staff: on_behalf_of, then recorded_by.
  //
  // Two names from one table, so a plain lookup by id rather than a
  // second embed — guessing a foreign key PostgREST could not see is
  // what broke the Recently-added feed on both branches on 24 October.
  const ids = [...new Set([
    ...(sales || []).flatMap(r => [r.on_behalf_of, r.recorded_by]),
    ...(reps || []).flatMap(r => [r.credit_staff_id, r.recorded_by]),
  ].filter(Boolean))]
  const names = {}
  if (ids.length) {
    const { data: who } = await supabase.from('staff').select('id, full_name').in('id', ids)
    for (const w of (who || [])) names[w.id] = w.full_name
  }
  // A missing name is left out, never guessed at.
  const credited = (forId, byId, lead) => {
    const forNamed = forId && names[forId]        // did the FOR id resolve?
    const forName = forNamed || (byId && names[byId]) || ''
    if (!forName) return ''
    // Only say who keyed it when the name on the left really is the
    // other person's. Without the forNamed check, an on_behalf_of id
    // with no name behind it (a retired login) fell back to the keyer
    // and then printed "by Ikenna · keyed by Ikenna".
    const byName = forNamed && byId && byId !== forId ? names[byId] : ''
    return `${lead} ${forName}` + (byName ? ` · keyed by ${byName}` : '')
  }

  // HAS THIS PARTICULAR CREDIT BEEN RECOVERED? (Chris, 17 November 2026
  // — "can it not be marked paid in a way that's not confusing to the
  // Auditor and everyone using the app".)
  //
  // The day already said "nothing owing now", but that is about the
  // CUSTOMER's whole balance, which is a different question. Chioma can
  // be square on 4 October and owing from the 11th, and the chicken on
  // the 4th still read as an open ₦6,000 in clay. The day's two halves
  // never met either: 4 October showed ₦6,000 taken by Chioma and
  // ₦4,500 repaid by Mr Prince, two unrelated people.
  //
  // credit_chain is what the statement and targeted settlement already
  // use, so the day cannot give a second opinion — same ladder, same
  // answer. It carries cleared_on and cleared_by, so a settled row says
  // when and how rather than only that it happened.
  //
  // It excludes PR, damage and staff orders by design, so those come
  // back absent. An absent sale is left saying nothing: no claim is
  // better than a guessed one on a page an auditor reads.
  // THE WHOLE HISTORY, NOT A WINDOW (corrected 17 November 2026).
  //
  // This first asked credit_chain for a window sized from the day being
  // viewed, which was wrong in a way that showed real money twice.
  //
  // An untargeted repayment pays down the OLDEST open sale first. Cut
  // the window short and the ladder cannot see the older debt, so
  // whatever sale happens to be first INSIDE the window inherits the
  // payment. Ella (staff) made one ₦400 repayment to Joseph at OpenBar
  // on 28 October. Opening 18 October showed ₦400 back against her
  // Popcorn; opening 21 October put the window past the Popcorn and
  // showed the same ₦400 back against her Gala. One payment, counted
  // twice, and the answer changed with the day you happened to pick.
  //
  // So the ladder always runs over everything. It is the same
  // allocation the statement does, and the statement does not move when
  // you look at it from a different day.
  const FULL_HISTORY = 3650
  const chainBySale = {}
  try {
    for (const c of await loadCreditChain(branchId, null, FULL_HISTORY)) {
      chainBySale[c.sale_id] = {
        stillOwed: Number(c.still_owed || 0),
        recovered: Number(c.recovered || 0),
        clearedOn: c.cleared_on || null,
        clearedBy: c.cleared_by || null,
      }
    }
  } catch { /* the day still reads without it */ }

  const taken = (sales || []).map(s => {
    const amount = (s.sale_payments || [])
      .filter(p => p.method === 'credit')
      .reduce((t, p) => t + Number(p.amount), 0)
    return {
      kind: 'taken', id: s.id, amount,
      // Carried so a day's row can open the debtor (Chris, 13 November
      // 2026). Without it the date picker is a report you cannot act on.
      customer_id: s.customer_id,
      customer: s.customers?.name || 'Unknown',
      item: s.stock_items?.name || s.description || 'Item',
      qty: Number(s.qty), location_id: s.location_id,
      who: credited(s.on_behalf_of, s.recorded_by, 'by'),
      chain: chainBySale[s.id] || null,
    }
  }).filter(r => r.amount > 0.009)

  const repaid = (reps || []).map(r => ({
    kind: 'repaid', id: r.id, amount: Number(r.amount),
    customer_id: r.customer_id,
    customer: r.customers?.name || 'Unknown',
    item: 'Repayment', qty: null, location_id: r.location_id,
    who: credited(r.credit_staff_id, r.recorded_by, 'to'),
  }))

  return {
    takenTotal: taken.reduce((t, r) => t + r.amount, 0),
    repaidTotal: repaid.reduce((t, r) => t + r.amount, 0),
    rows: [...taken, ...repaid].sort((a, b) => b.amount - a.amount),
  }
}

// PR and DAMAGE for one day, ITEMISED and valued at cost — kept apart,
// because they are different things. PR is a decision someone made;
// damage is a loss, and a large one needs checking against the broken
// bottles. A single "Damaged 6 units · ₦22,000" line says neither what
// was damaged nor why.
//
// Three paths produce both, in different tables:
//   1. writeoffs     -> stock_movements 'complimentary' / 'damage',
//                       which carry unit_cost on the row, so the cost is
//                       exact rather than looked up against a price that
//                       may have changed since
//   2. till entries  -> sales with order_type 'pr_damage'. damage_reason
//                       tells them apart: set = damage, empty = PR only
//                       (that is exactly what the till asks). Costed from
//                       the unit_cost stamped on the row when it was
//                       recorded, the same as path 1
//   3. restaurant    -> order_items with order_type 'pr_damage'. Food is
//                       not stock-tracked and the ingredients were
//                       expensed when bought, so there is NO cost for
//                       these; reported separately at menu value rather
//                       than guessed at
export async function loadWriteoffsOnDate(branchId, date, locationId) {
  const loc = locationId && locationId !== 'all' ? locationId : null

  // recorded_by is read as a plain id and the names looked up after —
  // every other stock_movements query in this file does the same. Asking
  // PostgREST to embed staff here made the whole query fail, which hid
  // the section on the dashboard with no error shown.
  let mq = supabase.from('stock_movements')
    .select(`qty, unit_cost, movement_type, damage_reason, note, from_location,
             recorded_by, stock_items(name)`)
    .eq('branch_id', branchId).eq('business_date', date)
    .in('movement_type', ['complimentary', 'damage'])
  if (loc) mq = mq.eq('from_location', loc)

  let sq = supabase.from('sales')
    .select(`qty, location_id, description, damage_reason, writeoff_note, no_stock_declared,
             unit_cost, stock_items(name, cost_price), staff:recorded_by(full_name)`)
    .eq('branch_id', branchId).eq('business_date', date)
    .eq('order_type', 'pr_damage')
  if (loc) sq = sq.eq('location_id', loc)

  const [{ data: moves }, { data: prSales }, { data: orders }] = await Promise.all([
    mq, sq,
    supabase.from('orders')
      .select(`id, order_items(description, qty, amount, order_type, pr_meal,
               damage_reason, writeoff_note, no_stock_declared)`)
      .eq('branch_id', branchId).eq('business_date', date),
  ])

  // One lookup for the handful of people involved.
  const ids = [...new Set((moves || []).map(m => m.recorded_by).filter(Boolean))]
  const names = {}
  if (ids.length) {
    const { data: ppl } = await supabase.from('staff').select('id, full_name').in('id', ids)
    for (const x of (ppl || [])) names[x.id] = x.full_name
  }

  const pr = [], damage = []
  for (const m of (moves || [])) {
    const line = {
      name: m.stock_items?.name || 'Item', qty: Number(m.qty),
      cost: Number(m.qty) * Number(m.unit_cost || 0),
      reason: m.damage_reason || null, note: m.note || null,
      who: names[m.recorded_by] || '', locationId: m.from_location,
    }
    ;(m.movement_type === 'damage' ? damage : pr).push(line)
  }
  for (const s of (prSales || [])) {
    const line = {
      name: s.stock_items?.name || s.description || 'Item', qty: Number(s.qty),
      // The cost stamped on the row when it happened. Only an older row
      // with nothing stamped falls back to today's cost price — a cost
      // price changed next month must not rewrite this month's loss.
      cost: Number(s.qty) * Number(s.unit_cost ?? s.stock_items?.cost_price ?? 0),
      reason: s.damage_reason || null, note: s.writeoff_note || null,
      who: s.staff?.full_name || '', locationId: s.location_id,
      noStock: !!s.no_stock_declared,
    }
    // The till's own question: a reason set means damage, none means PR.
    ;(s.damage_reason ? damage : pr).push(line)
  }

  // Restaurant meals: menu value only, no cost available.
  const food = []
  for (const o of (orders || [])) {
    for (const li of (o.order_items || [])) {
      if (li.order_type !== 'pr_damage') continue
      food.push({
        name: li.description || 'Meal', qty: Number(li.qty),
        value: Number(li.amount || 0), meal: li.pr_meal,
        reason: li.damage_reason || null, note: li.writeoff_note || null,
        noStock: !!li.no_stock_declared,
      })
    }
  }

  const sum = rows => rows.reduce((t, r) => t + r.cost, 0)
  const byValue = (a, b) => b.cost - a.cost
  return {
    pr: pr.sort(byValue), damage: damage.sort(byValue),
    prCost: sum(pr), damageCost: sum(damage),
    food, foodValue: food.reduce((t, r) => t + r.value, 0),
  }
}

// ---------- Guest credit at the till ----------

// A whole till basket charged to a guest's room, as ONE order with one
// line per item. chargeItemToRoom writes an order per item, which suits
// the separate room-charge sheet but would split a five-drink round into
// five orders on the folio.
//
// Stock still deducts: order_items with a stock_item_id and location_id
// fire trg_order_item_stock_movement (migration 108b). Typed lines with
// no catalogue item deduct nothing — the same rule as everywhere else.
async function _chargeBasketToRoom({ staff, stayId, lines, locationId, date, locById }) {
  const nameOf = (locId) => locById?.[locId]?.name || ''
  // Guarded before anything is written, so a bad department cannot leave
  // half a basket behind.
  for (const l of lines) assertSellingDept(nameOf(l.locationId || locationId))
  const { data: order, error: oErr } = await supabase.from('orders').insert({
    branch_id: staff.branch_id, stay_id: stayId, business_date: date,
    settlement: 'charged_to_room', served_by: staff.id, occurred_at: new Date().toISOString(),
  }).select('id').single()
  if (oErr) throw oErr

  const rows = lines.map(l => {
    const loc = l.locationId || locationId
    return {
      order_id: order.id,
      category: chargeCategoryFor(nameOf(loc)),
      stock_item_id: l.item?.id || null,
      // Typed lines carry their department too now; no stock item means
      // the stock trigger still returns early. See _chargeItemToRoom.
      location_id: loc || null,
      description: l.item ? l.item.name : (l.description || 'Item'),
      qty: l.qty, unit_price: l.unitPrice,
      order_type: l.orderType === 'staff' ? 'staff' : 'standard',
      writeoff_note: l.writeoffNote || null,
    }
  })
  // Insert with the ids back, so the stock used with a typed order can be
  // attached to its own line below.
  const { data: saved, error: iErr } = await supabase.from('order_items').insert(rows).select('id')
  if (iErr) {
    // Never leave an empty order on the folio.
    await supabase.from('orders').delete().eq('id', order.id)
    throw iErr
  }

  // Stock used with a typed restaurant order (water, extra chicken ...).
  // A basket paid at the counter has always recorded this; charged to a room
  // it was dropped silently, so the plate reached the guest's bill while the
  // ingredients stayed on Restaurant's stock. Done after the charge is safely
  // saved, and a failure here says so rather than losing the charge.
  const withStock = lines
    .map((l, i) => ({ used: l.stockUsed, id: saved?.[i]?.id }))
    .filter(x => x.used?.length && x.id)
  for (const x of withStock) {
    try { await recordOrderItemStockUsed(x.id, x.used) }
    catch (e) { throw partialStockError(e) }
  }

  // The approval trigger (249) runs after the items land, so this read
  // reflects whether the charge went straight on or is waiting.
  const { data: after } = await supabase.from('orders')
    .select('approval_status').eq('id', order.id).single()
  return { orderId: order.id, status: after?.approval_status || 'approved' }
}


// The guest's own bar tab: a customer account LINKED to them, so it
// shows on their folio at checkout while being billed separately (e.g.
// for company expenses). Reuses a tab already linked to this guest if
// there is one, so repeat visits don't create repeat accounts.
export async function getOrCreateGuestTab(branchId, guest) {
  const { data: linked } = await supabase.from('customers')
    .select('id, name, served_by')
    .eq('branch_id', branchId).eq('linked_guest_id', guest.id).eq('is_active', true)
    .limit(1).maybeSingle()
  if (linked) return linked

  const c = await createCustomer(branchId, guest.full_name)
  // createCustomer returns an EXISTING account on a name clash. Only
  // claim it if it isn't already attached to a different guest —
  // otherwise two people sharing a name would share a tab.
  const { data: row } = await supabase.from('customers')
    .select('linked_guest_id').eq('id', c.id).single()
  if (row?.linked_guest_id && row.linked_guest_id !== guest.id) {
    throw new Error(`"${guest.full_name}" already has a tab linked to another guest. Use the customer list to pick the right one.`)
  }
  if (!row?.linked_guest_id) await linkCustomerToGuest(c.id, guest.id)
  return c
}

// ---------- Room charge approvals (Phase 2) ----------

// Room charges in one approval state, with who served them and for which
// room — enough to decide without opening the folio.
export async function loadRoomChargesByStatus(branchId, status) {
  const { data, error } = await supabase.from('orders')
    .select(`id, business_date, created_at, approval_status, decision_note, served_by,
             served:served_by(full_name),
             stays(id, rooms(room_number), guests!guest_id(full_name)),
             order_items(id, description, qty, unit_price, amount, order_type, location_id)`)
    .eq('branch_id', branchId).eq('settlement', 'charged_to_room')
    .eq('approval_status', status)
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data || []).map(o => {
    const items = o.order_items || []
    return {
      id: o.id, date: o.business_date, createdAt: o.created_at, note: o.decision_note,
      servedBy: o.served?.full_name || '', servedById: o.served_by,
      room: o.stays?.rooms?.room_number, guest: o.stays?.guests?.full_name,
      items,
      // Billable only — PR/damage is never charged, so never collected.
      total: items.filter(i => i.order_type !== 'pr_damage')
                  .reduce((t, i) => t + Number(i.amount || 0), 0),
    }
  })
}

async function _approveRoomCharge(orderId, note) {
  const { error } = await supabase.rpc('approve_room_charge', { p_order: orderId, p_note: note || null })
  if (error) throw error
}

async function _rejectRoomCharge(orderId, note) {
  const { error } = await supabase.rpc('reject_room_charge', { p_order: orderId, p_note: note })
  if (error) throw error
}

// Settle a refused charge at the bar. One database transaction creates
// the sale and releases the room-charge stock, so each bottle is
// deducted exactly once. Returns the receipt id.
export async function collectRejectedRoomCharge({ orderId, payments, customerId, locationId }) {
  const { data, error } = await supabase.rpc('collect_rejected_room_charge', {
    p_order: orderId, p_payments: payments,
    p_customer: customerId || null, p_location: locationId || null,
  })
  if (error) throw error
  return data
}

// What became of specific room charges — used to tell a bartender the
// outcome once a charge he was waiting on leaves the pending list.
export async function loadOrderOutcomes(ids) {
  if (!ids?.length) return []
  const { data, error } = await supabase.from('orders')
    .select('id, approval_status, decision_note, stays(rooms(room_number))')
    .in('id', ids)
  if (error) return []
  return (data || []).map(o => ({
    id: o.id, status: o.approval_status, note: o.decision_note,
    room: o.stays?.rooms?.room_number,
  }))
}

// What each customer owed AT THE END of a given day. Mirrors
// v_customer_balances_by_staff exactly, with a date cut-off (migration
// 271), so it reconciles with the current balance instead of drifting.
//
// This is what the books NOW say about that day — not a snapshot of
// what the screen showed on the night. Backdated entries, date
// corrections and later edits all change a past day after the fact,
// which is precisely why the two figures are shown side by side.
export async function loadBalancesAsAt(branchId, asAt, locationId) {
  const { data, error } = await supabase.rpc('customer_balances_as_at', {
    p_branch: branchId, p_as_at: asAt,
    p_location: locationId && locationId !== 'all' ? locationId : null,
  })
  if (error) throw error
  return data || []
}

// Existing customers close to a name being typed — same name written
// differently, words reordered, or a letter out (migration 282).
// Checked BEFORE creating, so the person sees the record they already
// have instead of making a second one.
export async function findSimilarCustomers(branchId, name) {
  if (!name || name.trim().length < 2) return []
  const { data, error } = await supabase.rpc('find_similar_customers', {
    p_branch: branchId, p_name: name.trim(),
  })
  if (error) return []        // never block a sale on the warning failing
  return data || []
}

// ---------- Staff accounts (GM/admin) ----------

// Active staff at this branch, with their login email and when it was
// last used — enough to see whether an account is still in use before
// handing it to someone else.
// Switched-off accounts come back too (26 November 2026). They used to
// be filtered out, which hid a leaver's hand-over history at the exact
// moment somebody would want it: the record of who held the Chef login
// in November lives on the account, and switching the account off took
// the record off the screen with it.
// staff_locations comes with it (3 December 2026). The page could not
// say which departments a login covered, so the only way to find out
// was to read the table — and the GM is the one person who has to know,
// because that row is what the policies read. `departments` is the
// location ids; an EMPTY array means every department, which is the
// rule the policies apply and the one thing about this screen that can
// surprise someone.
export async function loadStaffAccounts(branchId) {
  const { data, error } = await supabase.from('staff')
    .select('id, full_name, role, is_active, note, default_location_id, staff_locations(location_id)')
    .eq('branch_id', branchId)
    .order('is_active', { ascending: false }).order('role').order('full_name')
  if (error) throw error
  return (data || []).map(({ staff_locations, ...r }) => ({
    ...r, departments: (staff_locations || []).map(l => l.location_id),
  }))
}

// Change which departments a login covers.
//
// Chris, 3 December 2026: "Reception also takes care of Minimart, so
// allow choosing both dept like Kate's account."
//
// On the server, because staff_locations is not a label — it is what
// every policy reads to decide what this login may see and record. The
// function checks the caller is an active GM or admin, refuses gm/admin
// targets, refuses a department from another branch, keeps
// default_location_id pointing at something the person still covers,
// and writes a dated line into the account's note so the change shows
// on the row afterwards like a hand-over does.
//
// Passing an empty list means EVERY department. That is the existing
// rule in the policies, not a new one, and the screen says so plainly
// before anyone saves it.
export async function setStaffDepartments(staffId, locationIds) {
  const { data, error } = await supabase.rpc('set_staff_departments', {
    p_staff: staffId, p_locations: locationIds,
  })
  if (error) throw error
  // The function returns what is actually in staff_locations after the
  // write, not what was asked for, so the toast names the real state.
  return data || []
}

// Logins that can be linked to a payroll record in this branch: this
// branch's own accounts PLUS GM/admin accounts from any branch, because the
// GM works in both and is paid separately by each.
export async function loadLoginsForPayroll(branchId) {
  const { data, error } = await supabase.from('staff')
    .select('id, full_name, role, branch_id, is_active')
    .eq('is_active', true)
    .or(`branch_id.eq.${branchId},role.in.(gm,admin)`)
    .order('role').order('full_name')
  if (error) throw error
  return data || []
}

// Hand an account to someone else: new password, and a dated note of who
// holds it now. Runs on the server (reset-staff-password), because
// changing another person's password needs a key that must never be in
// a phone app.
export async function resetStaffPassword(staffId, newPassword, newHolderName) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Not signed in')

  const res = await fetch(
    `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/reset-staff-password`,
    { method: 'POST',
      headers: { 'Content-Type': 'application/json',
                 Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ staffId, newPassword, newHolderName }) })
  const out = await res.json().catch(() => ({ ok: false, error: 'No response from the server' }))
  if (!out.ok) throw new Error(out.error || 'Could not reset the password')
  return out
}

// Create a login for a replacement. Server-side for the same reason as
// the password reset: creating a user needs the service-role key, and
// that must never reach a phone.
//
// This exists so that switching off a leaver and giving their
// replacement their own account is two taps rather than a session in
// the Supabase dashboard — because when the right thing is the harder
// thing, people rename the old account instead, and every entry it
// ever made starts naming somebody who was not there.
export async function createStaffLogin({ branchId, fullName, email, password, role, defaultLocationId }) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Not signed in')

  const res = await fetch(
    `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-staff-login`,
    { method: 'POST',
      headers: { 'Content-Type': 'application/json',
                 Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ branchId, fullName, email, password, role,
                             defaultLocationId: defaultLocationId || null }) })
  const out = await res.json().catch(() => ({ ok: false, error: 'No response from the server' }))
  if (!out.ok) throw new Error(out.error || 'Could not create the login')
  return out
}

// A leaver on a PERSONAL login is deactivated, not reset: sign-in
// requires is_active, so this locks them out immediately whatever their
// password is, and every database rule checks it too.
export async function deactivateStaff(staffId) {
  const { error } = await supabase.rpc('deactivate_staff', { p_staff: staffId })
  if (error) throw error
  // Read it back: a switch-off that quietly changed nothing used to be
  // reported as done.
  const { data } = await supabase.from('staff').select('is_active').eq('id', staffId).maybeSingle()
  if (data && data.is_active) throw new Error('The account is still active - the switch-off did not apply.')
}

// Correct the date of a room charge (migration 292). GM/admin only, and
// the database enforces that too.
//
// business_date sits on the ORDER, not the item, so if other charges
// share that order the function moves THIS item onto its own order and
// leaves the rest alone — otherwise a guest's drinks would travel with
// their meal. The guest's balance is checked before and after: only the
// day may change.
export async function moveRoomChargeDate(orderItemId, newDate) {
  const { error } = await supabase.rpc('move_room_charge_date', {
    p_item: orderItemId, p_date: newDate,
  })
  if (error) throw error
}

// A month's credit per customer: what they owed at the start, took,
// repaid, and owe at the end (migration 294). This is the monthly staff
// credit analysis that sets payroll deductions.
//
// Room charges cannot appear here — they are orders on a folio, never
// sales with a credit payment (verified in 293).
export async function loadCreditForMonth(branchId, year, month, locationId, staffId) {
  const { data, error } = await supabase.rpc('customer_credit_for_month', {
    p_branch: branchId, p_year: year, p_month: month,
    p_location: locationId && locationId !== 'all' ? locationId : null,
    // null = everyone. The function defaults it, so an app build older
    // than migration 590 still calls this successfully (590).
    p_staff: staffId || null,
  })
  if (error) throw error
  return data || []
}


// Takes back a sale just recorded (by the same person, within 10 minutes).
// One database step; the database enforces who and when.
export async function undoRecentReceipt(receiptId) {
  const { data, error } = await supabase.rpc('undo_recent_receipt', { p_receipt: receiptId })
  if (error) throw error
  if (!data) throw new Error('Nothing was undone — it may be older than 10 minutes.')
}


// Keeps the result of "Match your Total Sales" so managers can see who closes clean.
// Never blocks the person: a failure here is silent.
async function _recordTillCheck({ branchId, locationId, date, appPos, appCash, pos, cash }) {
  const { error } = await supabase.rpc('record_till_check', {
    p_branch: branchId, p_location: locationId, p_date: date,
    p_app_pos: appPos, p_app_cash: appCash, p_pos: pos, p_cash: cash })
  if (error) throw error
}

// How steadily each person is doing the Total Sales check (migration
// 470). Counts the check being DONE, never the figures agreeing — see
// MyWeek.jsx for why that distinction must not be reversed.
export async function loadMyWeek(branchId, days = 7) {
  const { data, error } = await supabase.rpc('my_week', { p_branch: branchId, p_days: days })
  if (error) throw error
  return data || { me: [], team: [] }
}

// Has this till been counted for this day? Any count by anyone at that
// department counts — the question is whether the day was reconciled,
// not who typed it. Used to unlock the POS/Cash/Credit tile, which
// stays covered until the person has committed to their own figure.
//
// Asked through a function, not by reading till_checks directly
// (migration 527). till_checks has row security on and no read policy,
// so a plain select returns nothing to everyone — including the person
// who has just counted. Counts still SAVED, because saving goes
// through record_till_check, which runs with the database's own
// rights; only reading was blocked, so the tile never uncovered for
// anybody on any day and a deliberate lock looked like a fault.
//
// Throws on failure instead of answering false. A denied read and an
// uncounted till are not the same thing, and reporting one as the
// other is exactly how this hid for as long as it did.
export async function tillCheckDone(branchId, locationId, date) {
  if (!branchId || !locationId || !date) return false
  const { data, error } = await supabase.rpc('till_check_done',
    { p_branch: branchId, p_location: locationId, p_date: date })
  if (error) throw error
  return !!data
}

export async function loadTillChecks(branchId, days = 14) {
  const { data, error } = await supabase.rpc('till_checks_report', { p_branch: branchId, p_days: days })
  if (error) throw error
  return { checks: data?.checks || [], missing: data?.missing || [] }
}


// The signed-in person's OWN finalised pay months (empty unless GM/admin has
// linked their login to a payroll employee). The database decides what is returned.
// The signed-in person's OWN staff credit — what they have taken this
// month and what is still to come off their pay (migration 477). Reads
// the same customer account payroll deducts from, so the page and the
// deduction can never disagree. Returns no pay projection on purpose:
// contributions, pot and savings are only settled at month end.
export async function loadMyCredit(branchId = null) {
  const { data, error } = await supabase.rpc('my_credit', { p_branch: branchId })
  if (error) throw error
  return data || { linked: false }
}

export async function loadMyPay() {
  const { data, error } = await supabase.rpc('my_pay')
  if (error) throw error
  return data || { linked: false, months: [] }
}


// Current employees whose name matches ANOTHER credit account that is not
// the payroll-linked one (e.g. "Auditor chioma" next to "Chioma (staff)").
// GM/admin only; any failure is treated as "none found" by the caller.
export async function loadPossibleDuplicateAccounts(branchId) {
  const { data, error } = await supabase.rpc('payroll_possible_duplicate_accounts', { p_branch: branchId })
  if (error) throw error
  return data || []
}

// ---------- Shift handover notes ----------
export async function loadHandoverNotes(branchId, locationId) {
  const { data, error } = await supabase.rpc('list_handover_notes', { p_branch: branchId, p_location: locationId })
  if (error) throw error
  return data || []
}
export async function addHandoverNote(branchId, locationId, body) {
  const { error } = await supabase.rpc('add_handover_note', { p_branch: branchId, p_location: locationId, p_body: body })
  if (error) throw error
}
export async function ackHandoverNote(id) {
  const { error } = await supabase.rpc('ack_handover_note', { p_note: id })
  if (error) throw error
}


// Saves that are logged to the GM's Staff activity screen (see lib/activity.js).
export const saveBasket = tracked('Recorded a sale', _saveBasket)
export const saveWriteoff = tracked('Recorded a write-off / PR / staff item', _saveWriteoff)
export const saveRestaurantWriteoff = tracked('Recorded a restaurant write-off', _saveRestaurantWriteoff)
export const saveRepayment = tracked('Recorded a credit repayment', _saveRepayment)
export const saveRepaymentByCredit = tracked('Recorded a credit repayment', _saveRepaymentByCredit)
export const submitCount = tracked('Submitted a stock count', _submitCount)
export const verifyCount = tracked('Verified a stock count', _verifyCount)
export const saveMovements = tracked('Recorded a stock movement', _saveMovements)
export const chargeItemToRoom = tracked('Charged an item to a room', _chargeItemToRoom)
export const chargeBasketToRoom = tracked('Charged items to a room', _chargeBasketToRoom)
export const chargeWriteoffToRoom = tracked('Charged a PR/staff order to a room', _chargeWriteoffToRoom)
export const recordStayPayment = tracked('Recorded a room payment', _recordStayPayment)
export const recordDepartmentReceipt = tracked('Recorded money received from the front desk', _recordDepartmentReceipt)
// Moving a guest to another room, mid-stay (576).
//
// The money is worked out in the database, not here: the screen shows
// what it will be, and move_stay_room computes it again from the rooms'
// own rates before writing. A figure posted from a phone is never what
// lands on a bill.
async function _moveStayRoom({ stayId, toRoomId, movedOn, kind, reason, adjustOverride, outOfService }) {
  const { data, error } = await supabase.rpc('move_stay_room', {
    p_stay: stayId, p_to_room: toRoomId, p_on: movedOn, p_kind: kind,
    p_reason: reason || null,
    p_adjust_override: (adjustOverride === '' || adjustOverride == null) ? null : Number(adjustOverride),
    p_out_of_service: !!outOfService,
  })
  if (error) throw error
  return data
}
export const moveStayRoom = tracked('Moved a guest to another room', _moveStayRoom)

// Taking the last room change back (577).
//
// One correction rather than four editable fields: the wrong room, the
// wrong day, the wrong reason and the wrong amount all have the same
// remedy — undo it and do it again. Fewer ways to get the correction
// itself wrong.
async function _undoLastRoomMove(stayId, reason) {
  const { data, error } = await supabase.rpc('undo_last_room_move', {
    p_stay: stayId, p_reason: reason || null,
  })
  if (error) throw error
  return data
}
export const undoLastRoomMove = tracked('Took back a room change', _undoLastRoomMove)

// What a stay's bill is carrying from room moves, for the folio and the
// statement. Read as rows rather than a total so each one can be
// explained on the guest's bill.
export async function loadStayMoves(stayId) {
  if (!stayId) return []
  const { data, error } = await supabase.from('stay_room_moves')
    // rooms!from_room, spelled out. stay_room_moves has TWO foreign keys
    // into rooms, and an embed that does not say which one is ambiguous —
    // the same shape of mistake that took the Recently-added feed down on
    // both branches on 24 October. "from" and "to" are also poor aliases
    // to hand a query parser.
    .select(`id, moved_on, kind, reason, nights_affected, rate_difference, adjustment,
             from_r:rooms!from_room(room_number), to_r:rooms!to_room(room_number),
             staff:recorded_by(full_name), undone_at, undo_reason,
             undoer:undone_by(full_name)`)
    .eq('stay_id', stayId).order('moved_on')
  if (error) throw error
  return data || []
}

export const checkOutStay = tracked('Checked a guest out', _checkOutStay)
export const recordTillCheck = tracked('Entered Total Sales at close', _recordTillCheck)
export const approveRoomCharge = tracked('Approved a room charge', _approveRoomCharge)
export const rejectRoomCharge = tracked('Refused a room charge', _rejectRoomCharge)
export const deleteEntry = tracked('Deleted an entry', _deleteEntry)
export const deleteStay = tracked('Deleted a stay', _deleteStay)
export const deleteRoomPayment = tracked('Deleted a room payment', _deleteRoomPayment)
export const updateRoomPayment = tracked('Corrected a room payment', _updateRoomPayment)

// One payment that was really two (Chris, 25 October 2026).
//
// A guest pays part on the card and part in cash and it gets keyed as a
// single line. Correcting the method does not help: whichever one you
// pick, one till is over and the other is short by the same amount.
//
// So the original row keeps the POS part and a second row carries the
// cash. The guest's total is unchanged — that is checked here, not
// trusted — and each part lands on the till that actually has it.
//
// Both rows carry a remark naming the other. The audit trail logs the
// UPDATE to the original but not the INSERT of the new row
// (log_room_payment_change is AFTER DELETE OR UPDATE), so without the
// remark the cash row would read as money that appeared from nowhere.
//
// Any amount or day the user also changed is applied in the SAME update,
// not a second one, so a half-finished correction cannot be left behind.
async function _splitRoomPayment(row, { pos, cash, total, businessDate }) {
  const p = Number(pos) || 0
  const c = Number(cash) || 0
  const t = Number(total)
  if (!(t > 0)) throw new Error('Enter what the guest paid altogether.')
  if (p < 0 || c < 0) throw new Error('An amount cannot be negative.')
  if (Math.abs((p + c) - t) > 0.009) {
    throw new Error('The card part and the cash part must add up to what the guest paid.')
  }
  const date = businessDate || row.business_date

  // Only one part after all: there is nothing to split, so just correct
  // the one row rather than leaving a zero-naira payment on the books.
  if (p <= 0.009) { await _updateRoomPayment(row.id, { amount: c, method: 'cash', businessDate: date }); return }
  if (c <= 0.009) { await _updateRoomPayment(row.id, { amount: p, method: 'pos', businessDate: date }); return }

  const note = (txt) => [row.remark, txt].filter(Boolean).join(' · ')
  const { error: e1 } = await supabase.from('payments')
    .update({ method: 'pos', amount: p, business_date: date,
              remark: note('split: cash part recorded separately') })
    .eq('id', row.id)
  if (e1) throw e1

  const { error: e2 } = await supabase.from('payments').insert({
    stay_id: row.stay_id, branch_id: row.branch_id, business_date: date,
    method: 'cash', amount: c, received_by: row.received_by || null,
    is_overstay: row.is_overstay ?? false,
    remark: note('split: cash part of one payment'),
  })
  // The first half already went through. Say exactly where it stopped —
  // "it failed" would send someone looking for an unchanged row.
  if (e2) {
    throw new Error(`The card part was saved as ${p}, but the cash part of ${c} could not be added: ${e2.message}`)
  }
}
export const splitRoomPayment = tracked('Split a room payment', _splitRoomPayment)
export const deleteOrderItem = tracked('Deleted a room-charge item', _deleteOrderItem)
export const deleteCount = tracked('Deleted a stock count', _deleteCount)
export const deleteRepayment = tracked('Deleted a repayment', _deleteRepayment)

// GM / admin only (the database refuses anyone else).
export async function loadStaffActivity(branchId, days = 30) {
  const { data, error } = await supabase.rpc('staff_activity_report', { p_branch: branchId, p_days: days })
  if (error) throw error
  return data || []
}

// ---------- Attendance by location (migration 346), GM / admin only ----------
export async function loadAttendance(branchId, days = 14) {
  const { data, error } = await supabase.rpc('attendance_report', { p_branch: branchId, p_days: days })
  if (error) throw error
  return data || { geofence: { set: false }, people: [] }
}
export async function setBranchGeofence(branchId, lat, lng, radius = 150) {
  const { error } = await supabase.rpc('set_branch_geofence', { p_branch: branchId, p_lat: lat, p_lng: lng, p_radius: radius })
  if (error) throw error
}

// ---------- supplies used (salt, detergent, Knorr ...) — migration 382 ----------
// Takes the quantity off the department's stock and records who, when and
// WHY (the note is required, so the auditor always has something to ask about).
export async function recordSuppliesUse(locationId, lines, note, usedBy = null) {
  const { error } = await supabase.rpc('record_supplies_use', {
    p_location: locationId,
    p_lines: lines.map(l => ({ item: l.item.id, qty: Number(l.qty) })),
    p_note: note,
    p_used_by: usedBy,
  })
  if (error) throw error
}

// Supplies feed: what the Store handed to a department, what the department
// used, and what was undone. kind = 'received' | 'used' | 'undo'.
export async function loadSuppliesUse(branchId, days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const { data, error } = await supabase.from('stock_movements')
    .select(`id, movement_type, business_date, qty, note, received_by, created_at, recorded_by,
             from_location, to_location, stock_item_id, reverses_id,
             stock_items!inner(name, is_consumable), staff:recorded_by(full_name),
             from_loc:from_location(name, is_store), to_loc:to_location(name, is_store)`)
    .eq('branch_id', branchId)
    .in('movement_type', ['used', 'transfer', 'issue', 'adjustment'])
    .eq('stock_items.is_consumable', true).gte('business_date', since)
    .order('created_at', { ascending: false }).limit(2000)
  if (error) throw error
  const undone = new Set(data.filter(r => r.reverses_id).map(r => r.reverses_id))
  const rows = []
  for (const r of data) {
    if (r.movement_type === 'used') {
      rows.push({ ...r, kind: 'used', dept_id: r.from_location, dept_name: r.from_loc?.name, undone: undone.has(r.id) })
    } else if (r.movement_type === 'adjustment' && r.reverses_id) {
      rows.push({ ...r, kind: 'undo', dept_id: r.to_location, dept_name: r.to_loc?.name })
    } else if (['transfer', 'issue'].includes(r.movement_type) && r.from_loc?.is_store && r.to_loc && !r.to_loc.is_store) {
      rows.push({ ...r, kind: 'received', dept_id: r.to_location, dept_name: r.to_loc?.name })
    }
  }
  return rows
}

export async function voidSuppliesUse(movementId, reason) {
  const { error } = await supabase.rpc('void_supplies_use', { p_movement: movementId, p_reason: reason })
  if (error) throw error
}

// What the Store gave each department, what they recorded using, and
// what came back - all time, per department and item, with the date of
// the last recorded use.
//
// All time deliberately. The Entries feed is windowed to 7, 30 or 90
// days; showing those flows beside an all-time balance meant the three
// numbers on a line did not reconcile and could not be made to, which
// is what made the page hard to read. These do: gave - used - sent back
// is the balance, and the page derives anything left over from the
// balance itself rather than computing it twice.
//
// The view carries security_invoker, so it shows exactly the movements
// the person could already read.
export async function loadSupplyFlow(branchId) {
  const { data, error } = await supabase.from('v_supply_department_flow')
    .select('location_id, stock_item_id, received, used, returned, last_used')
    .eq('branch_id', branchId)
  if (error) throw error
  const map = {}
  for (const r of data) map[`${r.stock_item_id}:${r.location_id}`] = {
    received: Number(r.received || 0),
    used: Number(r.used || 0),
    returned: Number(r.returned || 0),
    lastUsed: r.last_used,
  }
  return map
}

// Which supplies each department may hold and use: { locationId: Set(itemId) }.
// A department with no entries is unrestricted.
export async function loadDepartmentSupplies(branchId) {
  const { data, error } = await supabase.from('supply_department_items')
    .select('location_id, stock_item_id, stock_locations!inner(branch_id)')
    .eq('stock_locations.branch_id', branchId)
  if (error) throw error
  const map = {}
  for (const r of data) (map[r.location_id] ||= new Set()).add(r.stock_item_id)
  return map
}

export async function setDepartmentSupply(locationId, itemId, on) {
  const { error } = await supabase.rpc('set_department_supply',
    { p_location: locationId, p_item: itemId, p_on: on })
  if (error) throw error
}

export async function returnSuppliesToStore(locationId, itemId, qty, reason) {
  const { error } = await supabase.rpc('return_supplies_to_store',
    { p_location: locationId, p_item: itemId, p_qty: qty, p_reason: reason })
  if (error) throw error
}

// ---- organisation accounts (UNIZIK at Awka, 25 November 2026) ----
//
// An organisation that pays for other people's stays. The balance is
// one subtraction and there is no table of charges: money IN is
// sponsor_payments, money OUT is an ordinary folio payment of method
// 'sponsor' on a stay billed to that organisation. So the folio stays
// the single place a stay's cost is worked out, and the account can
// never disagree with the bill the guest signed.
//
// A 'sponsor' payment is deliberately NOT one of the methods the till
// check counts — that code filters IN 'pos' and 'cash' — which is the
// whole reason for a method of its own. Keyed as POS, N660,000 of
// university money sat on Reception's terminal figure for a week.

// Every organisation account at a branch. The account is its own row
// now rather than something inferred from its payments: an agreement
// signed before any money moves is still an account, and the per-night
// fee owed on its stays has to be written down somewhere.
export async function loadSponsors(branchId) {
  const { data, error } = await supabase.from('sponsor_accounts')
    .select('id, guest_id, rebate_per_night, rebate_payee, note, created_at, guests!guest_id(full_name)')
    .eq('branch_id', branchId).eq('is_active', true)
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data || []).map(r => ({
    accountId: r.id,
    id: r.guest_id,
    name: r.guests?.full_name || 'Account',
    rebatePerNight: Number(r.rebate_per_night || 0),
    rebatePayee: r.rebate_payee || null,
    note: r.note || null,
  }))
}

// Set up a new organisation account — a company, school or institution
// that pays for its people's stays (Chris, 29 November 2026: "Can I add
// or set up a sponsor in case we get another company, school, or
// organisation?"). Until now this was a session in the SQL editor,
// which is how UNIZIK was created.
//
// An organisation is a GUEST, because stays.bill_to_guest_id already
// means "this stay is billed to that party". So two rows are written:
// the guest, and the account that carries the terms.
//
// THE SHORT NAME IS NOT DECORATION. It is stored in brackets after the
// name, and the bracketed part is exactly what the payment sheet
// matches a guest's name against before warning that a stay is not
// billed to the account. An organisation set up without one gets no
// warning, which is how N135,000 of UNIZIK rooms reached Reception's
// till on 27 November.
export async function createSponsor({ branchId, name, shortName,
                                      rebatePerNight, rebatePayee, note }) {
  const plain = tidyName(String(name || '').replace(/\s*\([^)]*\)\s*$/, ''))
  const short = String(shortName || '').trim().toUpperCase()
  if (!plain) throw new Error('Enter the name of the organisation.')
  if (!short) throw new Error('Enter the short name staff will type in a guest\u2019s name.')
  const fullName = `${plain} (${short})`

  // Reuse a guest record that already carries this name rather than
  // colliding with guests_branch_name_key_uniq. The organisation may
  // well have been typed in as a guest already.
  const key = normalizeCustomerName(fullName)
  const { data: found, error: fErr } = await supabase.from('guests')
    .select('id, full_name').eq('branch_id', branchId).eq('name_key', key).limit(1)
  if (fErr) throw fErr
  let guestId = found?.[0]?.id || null
  if (!guestId) {
    const { data: made, error: gErr } = await supabase.from('guests')
      .insert({ branch_id: branchId, full_name: fullName }).select('id').single()
    if (gErr) throw gErr
    guestId = made.id
  }

  const { data: already, error: aErr } = await supabase.from('sponsor_accounts')
    .select('id').eq('branch_id', branchId).eq('guest_id', guestId).limit(1)
  if (aErr) throw aErr
  if (already?.length) throw new Error(`${fullName} already has an account at this branch.`)

  const { data, error } = await supabase.from('sponsor_accounts').insert({
    branch_id: branchId,
    guest_id: guestId,
    rebate_per_night: Number(rebatePerNight) || 0,
    rebate_payee: rebatePayee?.trim() || null,
    note: note?.trim() || null,
    is_active: true,
  }).select('id').single()
  if (error) throw error
  return { accountId: data.id, guestId, fullName }
}

// Which guests are organisation accounts. Ids only, from a view that
// carries no balance and no terms, so the front desk can be offered
// the account as a way to settle a bill without being able to read
// what is on it. Returns a Set; an empty one simply means no chip.
export async function loadSponsorGuestIds(branchId) {
  const { data, error } = await supabase.from('v_sponsor_guests')
    .select('guest_id').eq('branch_id', branchId)
  if (error) throw error
  return new Set((data || []).map(r => r.guest_id))
}

// The same guests, with their names and markers, for the one question
// the desk needs answered at the moment money is taken: does this
// guest's bill belong to an organisation?
//
// Two queries rather than an embed. v_sponsor_guests is a VIEW, and
// PostgREST cannot resolve an embed from a view back to its source
// table -- the same thing that left loadCheckoutsStillOwing empty with
// nothing to say why.
export async function loadSponsorParties(branchId) {
  const { data, error } = await supabase.from('v_sponsor_guests')
    .select('guest_id').eq('branch_id', branchId)
  if (error) throw error
  const ids = (data || []).map(r => r.guest_id)
  if (!ids.length) return []
  const { data: parties, error: e2 } = await supabase.from('guests')
    .select('id, full_name').in('id', ids)
  if (e2) throw e2
  return (parties || []).map(g => ({
    id: g.id, name: g.full_name, marker: sponsorMarker(g.full_name),
  }))
}

// Which CREDIT ACCOUNTS belong to a sponsored guest.
//
// Chris, 6 December 2026: "I still can't bill to Unizik account at the
// restaurant."
//
// He could not, and there was no way to. The Account method existed
// only on the room folio. At Awka the kitchen opens a tab per guest
// rather than charging the room, so a sponsored guest's meal lands on
// the Credit page — where the only chips were POS and Cash. Settling
// one there meant telling the Restaurant's till to expect money that
// never crossed a counter, which is the N660,000 Reception fault of
// November in a new place. So the fourteen November tabs, and Mrs
// Dipeolu's two in December, were all cleared by hand in SQL.
//
// Ids only, built on loadSponsorGuestIds, which reads a view carrying
// no balance and no terms. The counter can be offered the account
// without being able to read what is on it.
// The chain is THREE links, and the first version of this got it wrong
// (6 December 2026). v_sponsor_guests holds the ORGANISATION's own
// guest record -- that is how Folio uses it, as stay.bill_to_guest_id.
// A guest's meal tab is linked to the guest's OWN record, and it is
// their STAY that is billed to the account. Matching customers whose
// linked guest IS the organisation therefore matched nobody, and the
// chip never appeared for anyone.
//
// Same chain as loadSponsorMeals, which is the authority on what the
// account is actually charged for:
//   the account -> stays billed to it -> those stays' guests ->
//   customers linked to those guests.
export async function loadSponsoredCustomerIds(branchId) {
  const partyIds = await loadSponsorGuestIds(branchId)
  if (!partyIds.size) return new Set()

  const { data: stays, error: e1 } = await supabase.from('stays')
    .select('guest_id').eq('branch_id', branchId)
    .in('bill_to_guest_id', [...partyIds])
  if (e1) throw e1
  const guestIds = [...new Set((stays || []).map(s => s.guest_id).filter(Boolean))]
  if (!guestIds.length) return new Set()

  const { data, error } = await supabase.from('customers')
    .select('id').eq('branch_id', branchId).in('linked_guest_id', guestIds)
  if (error) throw error
  return new Set((data || []).map(r => r.id))
}

// One account in full: what was paid in, and every stay drawn against
// it with the figures the statement prints.
//
// The draw is the PAYMENT, not the folio total: a stay part-covered by
// the account and part-paid by the guest draws only its own share, and
// a stay still open draws nothing until it is settled.
export async function loadSponsorAccount(branchId, sponsorGuestId, accountId) {
  const [paidRes, stayRes, rebateRes] = await Promise.all([
    supabase.from('sponsor_payments')
      .select('id, paid_on, amount, method, note, created_at')
      .eq('branch_id', branchId).eq('sponsor_guest_id', sponsorGuestId)
      .order('paid_on', { ascending: true }),
    supabase.from('stays')
      .select('id, check_in_date, actual_out, scheduled_out, status, guest_id, guests!guest_id(full_name), rooms(room_number)')
      .eq('branch_id', branchId).eq('bill_to_guest_id', sponsorGuestId),
    accountId
      ? supabase.from('sponsor_rebate_payouts')
          .select('id, paid_on, amount, method, note, created_at')
          .eq('branch_id', branchId).eq('sponsor_account_id', accountId)
          .order('paid_on', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
  ])
  if (paidRes.error) throw paidRes.error
  if (stayRes.error) throw stayRes.error
  if (rebateRes.error) throw rebateRes.error

  const stays = stayRes.data || []
  const stayIds = stays.map(s => s.id)
  const paidIn = (paidRes.data || []).map(r => ({ ...r, amount: Number(r.amount || 0) }))
  const payouts = (rebateRes.data || []).map(r => ({ ...r, amount: Number(r.amount || 0) }))
  if (!stayIds.length) return { paidIn, payouts, draws: [], stays: [] }

  const [payRes, folioRes] = await Promise.all([
    supabase.from('payments')
      .select('id, stay_id, business_date, amount, method, remark, created_at')
      .in('stay_id', stayIds).eq('method', 'sponsor')
      .order('business_date', { ascending: true }),
    supabase.from('v_stay_folio')
      .select('stay_id, nights, daily_rate, room_charge, room_change_charge, overstay_charge, orders_charge, total_due, total_paid, outstanding')
      .in('stay_id', stayIds),
  ])
  if (payRes.error) throw payRes.error
  if (folioRes.error) throw folioRes.error

  const stayById = new Map(stays.map(s => [s.id, s]))
  const folioById = new Map((folioRes.data || []).map(f => [f.stay_id, f]))
  const roomDraws = (payRes.data || []).map(p => {
    const st = stayById.get(p.stay_id) || {}
    const fo = folioById.get(p.stay_id) || {}
    return {
      kind: 'room',
      id: p.id, stay_id: p.stay_id, business_date: p.business_date,
      amount: Number(p.amount || 0), remark: p.remark,
      guest_name: st.guests?.full_name || 'A guest',
      room_number: st.rooms?.room_number || null,
      check_in_date: st.check_in_date || null,
      actual_out: st.actual_out || st.scheduled_out || null,
      // The line above falls back to the SCHEDULED date so a card can
      // always show something. The statement may not guess: it says
      // "staying" until the guest has really gone, so the real fact is
      // carried separately rather than read back out of that fallback.
      checked_out: !!st.actual_out,
      nights: Number(fo.nights || 0),
      room_charge: Number(fo.room_charge || 0) + Number(fo.room_change_charge || 0),
      overstay_charge: Number(fo.overstay_charge || 0),
      orders_charge: Number(fo.orders_charge || 0),
      outstanding: Number(fo.outstanding || 0),
    }
  })

  const meals = await loadSponsorMeals(branchId, stays)
  // Meal rows carry no stay_id on purpose. The per-night fee counts
  // nights once per stay, and a meal sharing its stay's id would claim
  // that stay first and hide the night count behind a zero.
  return { paidIn, payouts, draws: [...roomDraws, ...meals], stays }
}

// What the organisation's guests ate, sold at the Restaurant on credit
// to their own customer accounts rather than charged to the room.
//
// This is how it has actually happened at Awka: the kitchen opens a tab
// per guest and the organisation settles it, so the meals never reach
// the folio and the room payment does not cover them. They are still
// the organisation's to pay under the agreement, so they are draws.
//
// Tied to the stay by the LINK between a customer and a guest, and by
// the meal falling inside that guest's own dates. Only the Restaurant
// counts: a bar tab is the guest's own, and food charged to the room is
// already inside the folio total the room payment settled, so counting
// it here would charge the organisation twice.
async function loadSponsorMeals(branchId, stays) {
  const guestIds = [...new Set(stays.map(s => s.guest_id).filter(Boolean))]
  if (!guestIds.length) return []

  const [custRes, locRes] = await Promise.all([
    supabase.from('customers').select('id, name, linked_guest_id')
      .eq('branch_id', branchId).in('linked_guest_id', guestIds),
    supabase.from('stock_locations').select('id, name').eq('branch_id', branchId),
  ])
  if (custRes.error) throw custRes.error
  if (locRes.error) throw locRes.error

  const custs = custRes.data || []
  if (!custs.length) return []
  const mealLocs = (locRes.data || []).filter(l => /restaurant/i.test(l.name || ''))
  if (!mealLocs.length) return []

  const { data, error } = await supabase.from('sales')
    .select('id, business_date, description, amount, customer_id, sale_payments!inner(method, amount)')
    .eq('branch_id', branchId)
    .in('customer_id', custs.map(c => c.id))
    .in('location_id', mealLocs.map(l => l.id))
    .eq('sale_payments.method', 'credit')
    .order('business_date', { ascending: true })
  if (error) throw error

  const guestOf = new Map(custs.map(c => [c.id, c.linked_guest_id]))
  const nameOf = new Map(custs.map(c => [c.id, c.name]))
  const out = []
  for (const r of data || []) {
    const guestId = guestOf.get(r.customer_id)
    const stay = stays.find(s => s.guest_id === guestId
      && String(r.business_date) >= String(s.check_in_date)
      && String(r.business_date) <= String(s.actual_out || s.scheduled_out || '9999-12-31'))
    if (!stay) continue      // ate outside their own stay: not this account's
    const onCredit = (r.sale_payments || [])
      .filter(p => p.method === 'credit')
      .reduce((t, p) => t + Number(p.amount || 0), 0)
    if (!(onCredit > 0.009)) continue
    out.push({
      kind: 'meal',
      id: r.id, stay_id: null, business_date: r.business_date,
      // stay_id stays null for the rebate's sake (see above). The
      // statement still has to gather this meal under the guest who ate
      // it, so the stay travels under its own name, which nothing else
      // reads.
      group_stay_id: stay.id,
      check_in_date: stay.check_in_date || null,
      actual_out: stay.actual_out || null,
      checked_out: !!stay.actual_out,
      amount: onCredit,
      guest_name: nameOf.get(r.customer_id) || 'A guest',
      description: r.description || 'Meal',
      room_number: stay.rooms?.room_number || null,
    })
  }
  return out
}

// A payment made to the person the per-night fee is owed to. Its own
// table, never mixed with money from the organisation: one is income
// against the account and the other is a cost of having it.
export async function saveRebatePayout({ staff, accountId, paidOn, amount, method, note, ref }) {
  const value = Number(amount)
  if (!(value > 0)) throw new Error('Enter how much was paid.')
  if (!accountId) throw new Error('This payment has no account to go on.')
  const { data, error } = await supabase.from('sponsor_rebate_payouts').insert({
    branch_id: staff.branch_id, sponsor_account_id: accountId,
    paid_on: paidOn, amount: value, method: method || 'cash',
    note: note || null, recorded_by: staff.id, client_ref: ref || null,
  }).select('id').single()
  if (error) throw error
  return data
}

// Money received from an organisation. GM/admin only, enforced by the
// row policies whatever the screen allows.
export async function saveSponsorPayment({ staff, sponsorGuestId, paidOn, amount, method, note, ref }) {
  const value = Number(amount)
  if (!(value > 0)) throw new Error('Enter how much they paid.')
  if (!sponsorGuestId) throw new Error('This payment has no account to go on.')
  const { data, error } = await supabase.from('sponsor_payments').insert({
    branch_id: staff.branch_id, sponsor_guest_id: sponsorGuestId,
    paid_on: paidOn, amount: value, method: method || 'pos',
    note: note || null, recorded_by: staff.id, client_ref: ref || null,
  }).select('id').single()
  if (error) throw error
  return data
}
