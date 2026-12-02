import { useCallback, useEffect, useState } from 'react'
import { SUPERVISOR, is } from '../lib/roles'
import { loadStaffAccounts, resetStaffPassword, deactivateStaff, createStaffLogin, setStaffDepartments } from '../lib/data'
import { heldBy, holderOn, otherLines } from '../lib/holders'
import { lagosToday } from '../lib/format'
import { useToast } from '../components/Toast'
import Notice from '../components/Notice'

// Staff logins, for the GM.
//
// Two different situations, which need opposite actions:
//
//   A PERSONAL login (chidera.mainbar@, kate.frontdesk@) belongs to one
//   person. When they leave, DEACTIVATE it — sign-in requires is_active,
//   so that locks them out immediately whatever their password is, and
//   every database rule checks it too. Changing the password would be
//   weaker: a password can be changed back.
//
//   A ROLE login (chef.awka@, nnewi.auditor@, awka.store@) belongs to
//   the job. The chef leaves, a new chef takes over the SAME account —
//   so it must NOT be deactivated. Change the password and record who
//   holds it now.
//
// The GM's own account is never listed: changing it here could lock the
// only administrator out. The server refuses it too, so the rule does
// not depend on this screen.
export default function StaffAccounts({ boot }) {
  const { staff, locations } = boot
  const toast = useToast()
  const [rows, setRows] = useState(null)
  // Setting rows to empty on failure made the page say "No staff
  // accounts at this branch", which is a statement about the business
  // rather than about a request that failed (20 October 2026).
  const [loadErr, setLoadErr] = useState(null)
  const [handover, setHandover] = useState(null)
  const [confirmOff, setConfirmOff] = useState(null)
  const [busy, setBusy] = useState(false)
  // Empty until somebody asks. A date prefilled with today would
  // answer a question nobody put.
  const [asOf, setAsOf] = useState('')
  const [adding, setAdding] = useState(null)
  const [depts, setDepts] = useState(null)

  const refresh = useCallback(() => {
    loadStaffAccounts(staff.branch_id)
      .then(r => { setRows(r); setLoadErr(null) })
      .catch(e => setLoadErr(e.message || 'could not load'))
  }, [staff.branch_id, toast])
  useEffect(refresh, [refresh])

  if (!is(staff.role, SUPERVISOR)) {
    return <p className="px-5 py-8 text-dim">Staff accounts are for the GM and admin only.</p>
  }

  async function doHandover() {
    if ((handover.password || '').length < 8) {
      toast('Use at least 8 characters', 'error'); return
    }
    setBusy(true)
    try {
      await resetStaffPassword(handover.row.id, handover.password, handover.holder)
      toast(`Password changed for ${handover.row.full_name}`, 'success')
      setHandover(null); refresh()
    } catch (e) { toast(e.message, 'error') }
    setBusy(false)
  }

  async function doDeactivate() {
    setBusy(true)
    try {
      await deactivateStaff(confirmOff.id)
      toast(`${confirmOff.full_name} can no longer sign in`, 'success')
      setConfirmOff(null); refresh()
    } catch (e) { toast(e.message, 'error') }
    setBusy(false)
  }

  const dShort = (d) => (d ? new Date(d + 'T12:00:00')
    .toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '')

  // Roles that record money or stock against a department. For these,
  // "every department" is not a sensible answer, so at least one must
  // be ticked — the same rule the add form has always had.
  const NEEDS_DEPT = ['bar', 'front_desk', 'storekeeper']
  const deptName = (id) => (locations || []).find(l => l.id === id)?.name || 'a department'
  // The sentence the whole screen turns on: no rows means every
  // department. Said in words on the row, so nobody has to know the
  // table to read the screen.
  const coversText = (ids) => (!ids || !ids.length)
    ? 'every department'
    : [...ids].map(deptName).sort((a, b) => a.localeCompare(b)).join(', ')

  // One account. Drawn the same whether it is on or off, because the
  // history is the point and a switched-off account still has one.
  const accountRow = (r) => {
    const held = heldBy(r.note)
    const remarks = otherLines(r.note)
    const then = asOf ? holderOn(r.note, asOf) : null
    return (
      <div key={r.id} className="py-3 border-b border-line/60">
        <div className="flex items-baseline justify-between gap-3">
          <span className={`font-semibold truncate ${r.is_active ? '' : 'text-dim'}`}>
            {r.full_name}
          </span>
          <span className="text-dim text-sm shrink-0 capitalize">
            {r.role.replace('_', ' ')}
          </span>
        </div>

        {/* What this login may actually see and record. It was not on
            the screen at all until 3 December 2026, so the only way to
            know was to read the table. Amber when it covers everything
            and the role is one that records money or stock, because
            that is almost always an account made without a department
            rather than a decision anybody took. */}
        <p className={`text-sm mt-0.5 ${!r.departments?.length && NEEDS_DEPT.includes(r.role)
                        ? 'text-amber' : 'text-dim'}`}>
          Covers {coversText(r.departments)}
        </p>

        {asOf && (
          <p className={`text-sm mt-1 ${then ? 'text-leaf' : 'text-dim'}`}>
            {then
              ? `On ${dShort(asOf)} this login was held by ${then.name}, since ${dShort(then.since)}.`
              : `No record of who held this on ${dShort(asOf)} — it had not been handed over by then.`}
          </p>
        )}

        {!!held.length && (
          <ul className="mt-1">
            {held.map(h => (
              <li key={h.from} className="text-dim text-xs">
                {h.until
                  ? `${dShort(h.from)} to ${dShort(h.until)} — ${h.name}`
                  : r.is_active
                    ? `${dShort(h.from)} to now — ${h.name}`
                    : `${dShort(h.from)} until it was switched off — ${h.name}`}
                {h.by ? ` · handed over by ${h.by}` : ''}
              </li>
            ))}
          </ul>
        )}

        {!!remarks.length && (
          <div className="text-dim text-xs mt-1 whitespace-pre-line">{remarks.join('\n')}</div>
        )}

        {r.is_active ? (
          /* min-h, not h: at phone width "Hand over / change password"
             wraps to two lines, and a fixed height let the second line
             hang outside the border. */
          <div className="flex flex-wrap gap-2 mt-2">
            <button onClick={() => setHandover({ row: r, password: '', holder: '' })}
              className="min-h-9 px-3 py-1.5 rounded-lg border border-amber text-amber
                         text-sm font-semibold leading-tight">
              Hand over / change password
            </button>
            <button onClick={() => setDepts({ row: r, picked: [...(r.departments || [])] })}
              className="min-h-9 px-3 py-1.5 rounded-lg border border-line text-ink
                         text-sm font-semibold leading-tight">
              Change departments
            </button>
            <button onClick={() => setConfirmOff(r)}
              className="min-h-9 px-3 py-1.5 rounded-lg border border-clay text-clay
                         text-sm font-semibold leading-tight">
              Switch off
            </button>
          </div>
        ) : (
          <p className="text-dim text-xs mt-2">Cannot sign in.</p>
        )}
      </div>
    )
  }

  // Suggested from the name and the department, in the shape the
  // existing logins use: justin.mainbar@havilah.local. Editable,
  // because the GM owns the convention and I do not.
  const suggestEmail = (name, locId) => {
    const first = String(name || '').trim().split(/\s+/)[0] || ''
    const dept = (locations || []).find(l => l.id === locId)?.name || ''
    const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '')
    if (!first) return ''
    return `${slug(first)}${dept ? '.' + slug(dept) : ''}@havilah.local`
  }

  async function doAdd() {
    const d = adding
    if (!d) return
    const picked = d.locationIds || []
    setBusy(true)
    try {
      // The login is created with the FIRST department, then the rest
      // are added. Two calls on purpose: create-staff-login takes one
      // department and unwinds the whole account if it cannot be set,
      // and that guarantee is worth more than saving a round trip. The
      // failure direction is the safe one — if the second call fails
      // the account exists covering ONE department, never all of them,
      // and the message below says exactly that instead of leaving the
      // GM to guess what got made.
      const out = await createStaffLogin({
        branchId: staff.branch_id, fullName: d.fullName.trim(), email: d.email.trim(),
        password: d.password, role: d.role, defaultLocationId: picked[0] || null,
      })
      if (picked.length > 1) {
        try {
          await setStaffDepartments(out.staff.id, picked)
        } catch (e) {
          toast(`${out.staff.full_name} was created but covers only ${deptName(picked[0])}`
                + ` — add the rest with "Change departments" (${e.message})`, 'error')
          setAdding(null); refresh(); setBusy(false); return
        }
      }
      toast(`${out.staff.full_name} can now sign in as ${out.email}`, 'success')
      setAdding(null); refresh()
    } catch (e) { toast(e.message, 'error') }
    setBusy(false)
  }

  async function doSaveDepts() {
    const d = depts
    if (!d) return
    setBusy(true)
    try {
      const now = await setStaffDepartments(d.row.id, d.picked)
      toast(`${d.row.full_name} now covers ${coversText(now)}`, 'success')
      setDepts(null); refresh()
    } catch (e) { toast(e.message, 'error') }
    setBusy(false)
  }

  // gm/admin accounts are not listed — see the note above.
  const all = (rows || []).filter(r => !['gm', 'admin'].includes(r.role))
  const list = all.filter(r => r.is_active)
  const off = all.filter(r => !r.is_active)

  return (
    <div className="px-5 pb-8">
      {/* No heading here: the Shell draws the page title and the staff
          name above every page. */}
      <p className="text-dim text-sm py-2 mb-1">
        When someone leaves: if the login is theirs alone, switch it off. If it
        belongs to the job and someone else is taking over, change the password.
        Never rename an account — every entry it ever made would start naming
        the new person.
      </p>

      {/* An entry names the ACCOUNT. Put the entry's date in here and
          each login below says who was holding it that day. One control
          for the whole page, because the question is always asked while
          looking at something else (26 November 2026). */}
      <div className="rounded-2xl border border-line bg-surface p-4 mb-3">
        <label className="block text-dim text-sm">Reading an old entry? Put its date here</label>
        <input type="date" value={asOf} max={lagosToday()}
          onChange={e => setAsOf(e.target.value)}
          className="mt-1 h-12 w-full px-3 rounded-xl bg-raise border border-line" />
        <p className="text-dim text-xs mt-1">
          Entries name the login, not the person. This says who was holding each
          one on that day.
        </p>
      </div>

      <button
        onClick={() => setAdding({ fullName: '', email: '', password: '', role: 'bar',
                                   locationIds: [], touchedEmail: false })}
        className="w-full h-12 rounded-xl border border-leaf text-leaf font-semibold mb-3">
        Add a login
      </button>

      {loadErr && (
        <Notice tone="problem" title="Staff accounts could not be loaded" className="mb-3">
          <p>This does not mean there are none. Tell your developer.</p>
          <p className="text-xs mt-2 break-words">{loadErr}</p>
        </Notice>
      )}

      {!loadErr && !!list.length && (
        <section className="rounded-2xl border border-line bg-surface p-4 mb-3">
          <div className="text-dim text-sm">Logins at this branch</div>
          <div className="tnum text-2xl font-bold">{list.length}</div>
          <div className="text-dim text-sm mt-1">
            Each one can sell, record or approve under the name it carries.
          </div>
        </section>
      )}

      {rows === null && !loadErr && <p className="text-dim py-8 text-center">Loading…</p>}

      {list.map(r => accountRow(r))}

      {/* Switched-off accounts stay on the page. Their history is the
          whole reason to keep them visible. */}
      {!!off.length && (
        <section className="mt-6">
          <h2 className="text-dim text-[0.65rem] uppercase tracking-[0.18em] font-semibold">
            Switched off
          </h2>
          <p className="text-dim text-xs mt-1 mb-1">
            These cannot sign in. They are here because the entries they made are
            still in the books.
          </p>
          {off.map(r => accountRow(r))}
        </section>
      )}

      {!!rows && !loadErr && !list.length && (
        <p className="text-dim py-8 text-center">No staff accounts at this branch.</p>
      )}

      {/* The policies read staff_locations as "no rows means every
          department", so a seller created without one can record for
          Reception, the Restaurant and the Minimart as well. Justin got
          all five that way on 26 November. Oversight roles are
          branch-wide by design and are left alone. */}
      {adding && (() => { const needsDept =
          ['bar', 'front_desk', 'storekeeper'].includes(adding.role); return (
        <div className="fixed inset-0 z-50 bg-bg overflow-y-auto">
          <div className="px-5 py-6">
            <button onClick={() => setAdding(null)} className="text-dim">Back</button>
            <h2 className="mt-3 text-2xl font-bold">Add a login</h2>
            <p className="text-dim text-sm mt-1">
              For somebody new, or for a replacement once the person who left has
              been switched off. Their own name goes on their own entries.
            </p>

            <label className="block text-dim text-sm mt-5">Their name</label>
            <input value={adding.fullName} autoComplete="off"
              onChange={e => setAdding(a => ({
                ...a, fullName: e.target.value,
                email: a.touchedEmail ? a.email : suggestEmail(e.target.value, (a.locationIds || [])[0]) }))}
              className="mt-1 h-12 w-full px-3 rounded-xl bg-surface border border-line" />
            <p className="text-dim text-xs mt-1">
              This is the name every entry they make will carry.
            </p>

            <label className="block text-dim text-sm mt-4">What they do</label>
            <select value={adding.role}
              onChange={e => setAdding(a => ({ ...a, role: e.target.value }))}
              className="mt-1 h-12 w-full px-3 rounded-xl bg-surface border border-line">
              <option value="bar">Bar</option>
              <option value="front_desk">Front desk</option>
              <option value="storekeeper">Store manager</option>
              <option value="manager">Manager</option>
              <option value="auditor">Auditor</option>
              <option value="housekeeper">Housekeeper</option>
            </select>
            <p className="text-dim text-xs mt-1">
              GM and admin logins are made in the Supabase dashboard, not here.
            </p>

            {!!(locations || []).length && (
              <>
                <label className="block text-dim text-sm mt-4">
                  Which departments?{' '}
                  {needsDept && <span className="text-amber">At least one</span>}
                </label>
                {/* Ticks, not a picker. Reception also takes care of the
                    Minimart (Chris, 3 December 2026), and one person
                    covering two departments is ordinary here. */}
                <div className="mt-1 rounded-xl bg-surface border border-line divide-y divide-line">
                  {(locations || []).map(l => {
                    const on = (adding.locationIds || []).includes(l.id)
                    return (
                      <label key={l.id} className="flex items-center gap-3 px-3 h-12 cursor-pointer">
                        <input type="checkbox" checked={on}
                          onChange={() => setAdding(a => {
                            const next = on
                              ? (a.locationIds || []).filter(x => x !== l.id)
                              : [...(a.locationIds || []), l.id]
                            return { ...a, locationIds: next,
                              email: a.touchedEmail ? a.email : suggestEmail(a.fullName, next[0]) }
                          })}
                          className="w-5 h-5 accent-amber shrink-0" />
                        <span>{l.name}</span>
                      </label>
                    )
                  })}
                </div>
                <p className="text-dim text-xs mt-1">
                  {(adding.locationIds || []).length
                    ? `Covers ${coversText(adding.locationIds)}.`
                    : needsDept
                      ? 'Pick the ones this person records for.'
                      : 'Nothing ticked means every department — right for a manager or an auditor.'}
                </p>
              </>
            )}

            <label className="block text-dim text-sm mt-4">Sign-in address</label>
            <input value={adding.email} autoComplete="off" inputMode="email"
              onChange={e => setAdding(a => ({ ...a, email: e.target.value, touchedEmail: true }))}
              className="mt-1 h-12 w-full px-3 rounded-xl bg-surface border border-line" />
            <p className="text-dim text-xs mt-1">
              Suggested from the name and department. Change it if your convention differs.
            </p>

            <label className="block text-dim text-sm mt-4">Password</label>
            <input type="text" value={adding.password} autoComplete="off"
              onChange={e => setAdding(a => ({ ...a, password: e.target.value }))}
              className="mt-1 h-12 w-full px-3 rounded-xl bg-surface border border-line" />
            <p className="text-dim text-xs mt-1">
              At least 8 characters. Shown as you type so you can pass it on
              correctly — write it down before saving.
            </p>

            <button onClick={doAdd}
              disabled={busy || !adding.fullName.trim() || !adding.email.trim()
                        || adding.password.length < 8
                        || (needsDept && !(adding.locationIds || []).length)}
              className="mt-6 w-full h-14 rounded-2xl bg-leaf text-bg text-lg font-bold disabled:opacity-40">
              {busy ? 'Creating…' : 'Create the login'}
            </button>
          </div>
        </div>
      ) })()}

      {depts && (() => {
        const needsDept = NEEDS_DEPT.includes(depts.row.role)
        const none = !depts.picked.length
        const before = coversText(depts.row.departments)
        const after = coversText(depts.picked)
        return (
        <div className="fixed inset-0 z-50 bg-bg overflow-y-auto">
          <div className="px-5 py-6">
            <button onClick={() => setDepts(null)} className="text-dim">Back</button>
            <h2 className="mt-3 text-2xl font-bold">{depts.row.full_name}</h2>
            <p className="text-dim text-sm mt-1">
              Which departments this login may see and record for. One person can
              cover more than one — Reception also takes care of the Minimart.
            </p>

            <div className="mt-4 rounded-xl bg-surface border border-line divide-y divide-line">
              {(locations || []).map(l => {
                const on = depts.picked.includes(l.id)
                return (
                  <label key={l.id} className="flex items-center gap-3 px-3 h-12 cursor-pointer">
                    <input type="checkbox" checked={on}
                      onChange={() => setDepts(d => ({ ...d,
                        picked: on ? d.picked.filter(x => x !== l.id) : [...d.picked, l.id] }))}
                      className="w-5 h-5 accent-amber shrink-0" />
                    <span>{l.name}</span>
                  </label>
                )
              })}
            </div>

            {/* The one thing on this screen that can catch somebody out.
                Unticking everything does not take access away, it gives
                all of it — that is what the policies do with no rows,
                and it is the opposite of what unticking looks like. So
                it is said here, before saving, and in clay when the role
                is one that records money or stock. */}
            {none && (
              <Notice tone={needsDept ? 'problem' : 'warn'} className="mt-3">
                Nothing ticked means <strong>every department</strong>. That is how the
                rules read an account with no department — it is not the same as
                taking access away.
                {needsDept && ' For somebody who records money or stock, tick the ones they work in.'}
              </Notice>
            )}

            {before !== after && !none && (
              <p className="text-dim text-sm mt-3">
                Covers {before} now. Saving makes it {after}.
              </p>
            )}

            <button onClick={doSaveDepts}
              disabled={busy || (needsDept && none) || before === after}
              className="mt-6 w-full h-14 rounded-2xl bg-leaf text-bg text-lg font-bold disabled:opacity-40">
              {busy ? 'Saving…' : before === after ? 'Nothing changed' : 'Save the departments'}
            </button>
            <p className="text-dim text-xs mt-2">
              The change is dated and recorded on this account, the same way a
              hand-over is.
            </p>
          </div>
        </div>
      ) })()}

      {handover && (
        <div className="fixed inset-0 z-50 bg-bg overflow-y-auto">
          <div className="px-5 py-6">
            <button onClick={() => setHandover(null)} className="text-dim">Back</button>
            <h2 className="mt-3 text-2xl font-bold">{handover.row.full_name}</h2>
            <p className="text-dim text-sm mt-1">
              The account stays as it is; only the password changes. Use this when
              someone new is taking over the job.
            </p>

            <label className="block text-dim text-sm mt-5">New password</label>
            <input type="text" value={handover.password} autoComplete="off"
              onChange={e => setHandover(h => ({ ...h, password: e.target.value }))}
              className="mt-1 h-12 w-full px-3 rounded-xl bg-surface border border-line" />
            <p className="text-dim text-xs mt-1">
              At least 8 characters. Shown as you type so you can pass it on
              correctly — write it down before saving.
            </p>

            <label className="block text-dim text-sm mt-4">Who is taking it over?</label>
            <input value={handover.holder} placeholder="e.g. Grace Nwosu"
              onChange={e => setHandover(h => ({ ...h, holder: e.target.value }))}
              className="mt-1 h-12 w-full px-3 rounded-xl bg-surface border border-line" />
            <p className="text-dim text-xs mt-1">
              Recorded with today's date. Entries in History name the ACCOUNT, not
              the person, so this is what lets an old entry be read back to whoever
              actually made it.
            </p>

            <button onClick={doHandover} disabled={busy}
              className="mt-6 w-full h-14 rounded-2xl bg-amber text-bg text-lg font-bold disabled:opacity-40">
              {busy ? 'Changing…' : 'Change the password'}
            </button>
            <button onClick={() => setHandover(null)}
              className="mt-2 w-full h-12 text-dim">Cancel</button>
          </div>
        </div>
      )}

      {confirmOff && (
        <div className="fixed inset-0 z-50 bg-bg overflow-y-auto">
          <div className="px-5 py-6">
            <button onClick={() => setConfirmOff(null)} className="text-dim">Back</button>
            <h2 className="mt-3 text-2xl font-bold">Switch off {confirmOff.full_name}?</h2>
            <p className="text-dim mt-3">
              They will not be able to sign in from that moment, whatever their
              password is. Everything they have recorded stays exactly as it is.
            </p>
            <p className="text-amber text-sm mt-3">
              If this login belongs to the JOB rather than the person — a chef or
              store account someone else will take over — change the password
              instead, or the next person cannot get in.
            </p>
            <button onClick={doDeactivate} disabled={busy}
              className="mt-6 w-full h-14 rounded-2xl bg-clay text-bg text-lg font-bold disabled:opacity-40">
              {busy ? 'Switching off…' : 'Switch off this account'}
            </button>
            <button onClick={() => setConfirmOff(null)}
              className="mt-2 w-full h-12 text-dim">Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}
