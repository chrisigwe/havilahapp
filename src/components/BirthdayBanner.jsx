import { useEffect, useState } from 'react'
import { loadBirthdaysToday } from '../lib/data'
import { birthdayLine } from '../lib/birthday'
import { tracked } from '../lib/loadfail'

// Per branch, like Staff of the Month beside it, and names only —
// Chris, 15 December 2026: "We don't have to upload their photos,
// just names". So there is no image here at all, and none of the
// long-press guarding StaffOfMonthBanner needs.
//
// The day and month live on payroll_employee and the year does not
// exist anywhere, so nobody's age can be read off this or out of the
// database behind it.
export default function BirthdayBanner({ branchId }) {
  const [names, setNames] = useState([])
  useEffect(() => {
    if (!branchId) { setNames([]); return }
    tracked('Birthdays today', loadBirthdaysToday(branchId))
      .then(setNames).catch(() => setNames([]))
  }, [branchId])

  const line = birthdayLine(names)
  if (!line) return null

  return (
    // Same height and the same pinned slot as Staff of the Month, so
    // a day carrying both does not push the page down twice as far as
    // anyone expects. Amber, not red: red means money owed.
    <div className="px-5 py-2 bg-amber/15 border-b border-amber flex items-center gap-2">
      <span aria-hidden="true">🎉</span>
      <p className="font-semibold text-sm">{line}</p>
    </div>
  )
}
