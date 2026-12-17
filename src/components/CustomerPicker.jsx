import { useEffect, useMemo, useRef, useState } from 'react'
import { naira } from '../lib/format'

import { normalizeCustomerName as nameKey } from '../lib/customerName'
import { nameScore, probablySame } from '../lib/namematch'
import { findSimilarCustomers, loadPickerSuggestions } from '../lib/data'
import { tracked } from '../lib/loadfail'

// "GM" and "General manager" are the same person, but no spelling test
// can see that. Compare the initials of a multi-word name with a short
// name (and the reverse): "general manager" -> "gm".
function initials(key) {
  const w = key.split(' ').filter(Boolean)
  return w.length > 1 ? w.map(x => x[0]).join('') : ''
}
function sameByInitials(a, b) {
  if (!a || !b || a === b) return false
  const ia = initials(a), ib = initials(b)
  return (!!ia && ia === b.replace(/ /g, '')) || (!!ib && ib === a.replace(/ /g, ''))
}

// One name in the list. Shared by the typed results and the suggestions
// offered before typing, so the balance and the cut-off warning say the
// same thing in both -- those are decision points, not decoration, and
// the suggestion list is the one most people will now be looking at.
function CustomerRow({ c, onPick }) {
  return (
    <li>
      <button onClick={() => onPick(c.id)} className="w-full text-left px-4 py-3">
        <span className="font-semibold">{c.name}</span>
        {c.balance > 0 && (
          <span className="text-clay text-sm tnum ml-2">owes {naira(c.balance)}</span>
        )}
        {/* Cut off by the GM. Said here as well as in the briefing,
            because this is the list somebody is actually looking at
            while they key — and it does NOT stop the pick. The drink
            was poured last night; a locked button would only push them
            to record it as cash nobody took. */}
        {c.no_more_credit && (
          <span className="block text-clay text-sm font-semibold mt-0.5">
            No credit — cash or POS only
          </span>
        )}
      </button>
    </li>
  )
}

// guests / onPickGuest: the people checked in right now. Optional --
// the refused-charges screen passes neither and behaves as before.
//
// They are offered INSIDE this search, not only in the list above it
// (Chris, 24 November 2026: "encourage the restaurant staff to choose
// from in-house guests rather than turning a guest into a customer").
// The in-house list sits above the box, and the moment somebody starts
// typing a name they have left it behind -- what they are looking at
// is a list of customer accounts, so that is what they pick or create.
// The guest now arrives where their eyes already are.
export default function CustomerPicker({ customers, value, onPick, onCreate, branchId,
                                         locationId, canOverride = false,
                                         guests = [], onPickGuest }) {
  const [q, setQ] = useState('')
  const [servedBy, setServedBy] = useState('')

  // The list above is filtered by "contains", which cannot catch a
  // misspelling: typing "Celeb" shows nothing even though "Caleb
  // (staff)" exists, and a second record gets made. This asks the
  // database for close names (migration 282) — reordered words, a
  // letter out, or written differently — and puts them in front of the
  // person BEFORE they create anything.
  const [similar, setSimilar] = useState([])
  const timer = useRef(null)

  // Who to offer before a single letter is typed. null while it is
  // loading, or where the database has not got the function yet, and
  // the old alphabetical eight stand in -- never an empty panel.
  const [suggest, setSuggest] = useState(null)
  useEffect(() => {
    if (!branchId) { setSuggest(null); return }
    let live = true
    tracked('Recent customers for the picker',
            loadPickerSuggestions(branchId, locationId))
      .then(r => { if (live) setSuggest(r) })
      .catch(() => { if (live) setSuggest(null) })
    return () => { live = false }
  }, [branchId, locationId])
  useEffect(() => {
    if (!branchId || q.trim().length < 2) { setSimilar([]); return }
    clearTimeout(timer.current)
    // Waits for a pause in typing: one lookup, not one per keystroke.
    timer.current = setTimeout(() => {
      tracked('Customers with a similar name', findSimilarCustomers(branchId, q)).then(setSimilar).catch(() => setSimilar([]))
    }, 350)
    return () => clearTimeout(timer.current)
  }, [q, branchId])

  // Room-numbered accounts ("Room 207 Mr Obitex", "rm 207 Obitex") split a
  // guest's debt from their folio. The database now refuses them; this
  // explains why before anyone gets that far, and looks the guest up by
  // the name left once the room is taken out.
  const ROOM_RE = /\b(room|rm)\.?\s*\d+/ig
  const outside = q.replace(/\(.*?\)/g, ' ')
  const roomName = /\b(room|rm)\.?\s*\d+/i.test(outside) || /^\s*\d{3}\s*$/.test(q)
  const key = nameKey(roomName ? outside.replace(ROOM_RE, ' ') : q)
  // Ranked, not just filtered (24 November 2026). Substring matching
  // alone could not find "101 Professor Casmin" from "Casmir": the room
  // number is in the stored name and the spelling is a letter out.
  // nameScore keeps every substring hit it used to return -- a room
  // number typed on its own still finds the room-named account -- and
  // adds the ones a letter away, best first.
  // Checked-in guests the typed name reaches, by name or by room.
  const guestHits = useMemo(() => {
    const typed = (q || '').trim()
    if (!onPickGuest || !guests.length || typed.length < 2) return []
    const room = typed.replace(/\b(room|rm)\.?\s*/ig, '').trim()
    return guests.filter(st => {
      const full = st.guests?.full_name || ''
      const no = String(st.rooms?.room_number || '')
      return (no && no === room) || nameScore(typed, full) >= 40
    }).slice(0, 3)
  }, [guests, q, onPickGuest])

  const matches = useMemo(() => {
    if (!key) return customers.slice(0, 8)
    return customers
      .map(c => ({ c, score: nameScore(q, c.name) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name))
      .slice(0, 8).map(x => x.c)
  }, [customers, q, key])

  // Before anybody types: this counter's recent credit customers, then
  // staff. The function returns ids; the rows come from the customers
  // already loaded here, so each one keeps its balance and its cut-off
  // warning. An id with no customer behind it is dropped rather than
  // drawn as a bare name.
  const groups = useMemo(() => {
    if (key || !suggest) return null
    const pick = ids => (ids || [])
      .map(r => customers.find(c => c.id === r.id))
      .filter(Boolean)
    const out = []
    const recent = pick(suggest.recent)
    const staff = pick(suggest.staff)
    // "Recent", not "Recent here": when a counter is quiet the function
    // fills the four from the rest of the branch, so "here" would be
    // untrue for some of the names in the very list it labels.
    if (recent.length) out.push({ label: 'Recent', rows: recent })
    if (staff.length) out.push({ label: 'Staff', rows: staff })
    return out.length ? out : null
  }, [key, suggest, customers])

  const exact = customers.find(c => nameKey(c.name) === key)
  // Names that are probably the SAME person: initials match, or the
  // database found a close spelling. Staff cannot add a new record
  // while one of these exists; the GM/admin can, after confirming.
  const strong = useMemo(() => {
    if (!key) return []
    const byInit = customers.filter(c => sameByInitials(nameKey(c.name), key))
    const ids = new Set(byInit.map(c => c.id))
    // Names that are the same once the room number and a letter's
    // spelling are set aside. This is what was missing: the database's
    // similarity search never saw "101 Professor Casmin" as a candidate
    // for "Casmir Unizik", so nothing stood between a barman and a
    // second record for the same man.
    const bySpelling = customers.filter(c =>
      !ids.has(c.id) && probablySame(q, c.name))
    for (const c of bySpelling) ids.add(c.id)
    const bySim = similar.filter(x => !ids.has(x.id))
    return [
      ...byInit.map(c => ({ ...c, reason: 'same initials' })),
      ...bySpelling.map(c => ({ ...c, reason: 'almost the same spelling' })),
      ...bySim,
    ]
  }, [customers, similar, key, q])
  const chosen = customers.find(c => c.id === value)

  if (chosen) {
    return (
      <div className="mt-2 flex items-center gap-3 rounded-xl border border-amber bg-surface px-4 h-14">
        <span className="flex-1 font-semibold truncate">{chosen.name}</span>
        <button onClick={() => onPick(null)} className="text-dim">Change</button>
      </div>
    )
  }

  return (
    <div className="mt-2">
      <input value={q} onChange={e => setQ(e.target.value)}
        placeholder="Type the customer's name"
        className="h-14 w-full px-4 rounded-xl bg-surface border border-line placeholder:text-dim" />

      {!!guestHits.length && (
        <ul className="mt-2 rounded-xl border border-amber bg-surface divide-y divide-line/60 overflow-hidden">
          {guestHits.map(st => (
            <li key={st.id} className="bg-amber/10">
              <button onClick={() => onPickGuest(st)}
                className="w-full text-left px-4 py-3 flex items-baseline gap-3">
                <span className="font-bold tnum shrink-0">Rm {st.rooms?.room_number}</span>
                <span className="flex-1 min-w-0">
                  <span className="font-semibold block truncate">{st.guests?.full_name}</span>
                  <span className="block text-amber text-xs font-semibold mt-0.5">
                    Checked in &middot; put it on the guest, not a new account
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Before a letter is typed: this counter's recent credit
          customers and the staff accounts, four each. What stood here
          was customers.slice(0, 8) -- the branch's first eight names
          alphabetically, which is not a suggestion, it is an accident
          of sorting (Chris, 17 December 2026: "suggest 4 recent
          customers and 4 staff").

          Same panel and the same max-h-56 as the typed list and the
          in-house guest list above it, so nothing on the screen moves
          and Save sale stays where the thumb expects it. */}
      {!!groups && (
        <div className="mt-2 rounded-xl border border-line bg-surface
                        max-h-56 overflow-y-auto">
          {groups.map(g => (
            <div key={g.label}>
              {/* Sticky, and counted. Eight rows cannot fit a phone
                  above the Save button, so Staff starts below the fold
                  -- and a group nobody can see is a group nobody uses.
                  The heading stays on screen as the list moves, so it
                  always says which four are being looked at, and the
                  count says there are more down there. */}
              <p className="sticky top-0 z-10 bg-surface px-4 pt-2.5 pb-1
                            text-dim text-xs font-semibold uppercase tracking-wide">
                {g.label} <span className="text-dim/70">({g.rows.length})</span>
              </p>
              <ul className="divide-y divide-line/60 border-t border-line/60">
                {g.rows.map(c => <CustomerRow key={c.id} c={c} onPick={onPick} />)}
              </ul>
            </div>
          ))}
        </div>
      )}

      {!groups && !!matches.length && (
        // Four, then scroll — the same max-h-56 the in-house guest list
        // above it uses, so the two panels are the same height (Chris,
        // 24 November 2026). Eight matches used to render in full and
        // push Save sale off the bottom of the screen, which is the one
        // button somebody is reaching for at this point.
        <ul className="mt-2 rounded-xl border border-line bg-surface divide-y divide-line/60
                       max-h-56 overflow-y-auto">
          {matches.map(c => <CustomerRow key={c.id} c={c} onPick={onPick} />)}
        </ul>
      )}

      {key && exact && (
        <p className="mt-2 text-leaf text-sm">
          {exact.name} is already on file — tap it above rather than adding a second record.
        </p>
      )}

      {roomName && (
        <p className="mt-3 rounded-xl border border-clay p-3 text-clay text-sm">
          Do not put the room number in the name. Type the guest's own name and pick
          the account above. To bill a room guest, choose "Room guest?" and charge their room.
        </p>
      )}

      {key && !exact && !roomName && (
        <div className="mt-3">
          {/* Close names the list above would not have shown. */}
          {!!strong.length && (
            <div className="mb-3 rounded-xl border border-clay bg-surface p-3">
              <p className="text-clay text-sm font-semibold">Did you mean one of these?</p>
              <p className="text-dim text-xs mb-2">
                A second record would split this person's debt in two.
              </p>
              {strong.map(x => (
                <button key={x.id} onClick={() => onPick(x.id)}
                  className="w-full flex items-center justify-between gap-2 h-11 px-3 mt-1
                             rounded-lg border border-amber text-left">
                  <span className="truncate">
                    <span className="text-amber font-semibold">{x.name}</span>
                    <span className="text-dim text-xs"> · {x.reason}</span>
                  </span>
                  <span className="tnum text-dim text-sm shrink-0">{x.balance != null ? naira(x.balance) : ''}</span>
                </button>
              ))}
            </div>
          )}

          {!!matches.length && (
            <p className="text-amber text-sm mb-2">
              Check the list first — if this is the same person, tap their name.
              A second record would split their debt in two.
            </p>
          )}
          <input value={servedBy} onChange={e => setServedBy(e.target.value)}
            placeholder="Served by (optional) — do not put this in the name"
            className="h-12 w-full px-3 rounded-xl bg-surface border border-line placeholder:text-dim" />
          {strong.length > 0 && !canOverride ? (
            <p className="mt-2 rounded-xl border border-clay p-3 text-clay text-sm">
              This looks like someone already on file. Tap their name above.
              If it really is a different person, ask the GM or admin to add them.
            </p>
          ) : (
            <button onClick={() => onCreate(q.trim(), servedBy.trim())}
              className="mt-2 w-full h-12 rounded-xl border border-amber text-amber font-semibold">
              {strong.length > 0 ? `Different person — add "${q.trim()}" anyway` : `Add "${q.trim()}" as a new customer`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
