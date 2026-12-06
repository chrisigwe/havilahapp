// Supabase Edge Function: notify-review
//
// Tells the GM when something on "Needs a look" wants an answer, so the
// page does not have to be opened on the chance that it does.
//
// Chris, 30 November 2026: "can I be alerted when guests are checked
// out on the wrong dates?" — after two of them sat on the page for over
// a week under the heading "Paid more than the bill", which reads as a
// guest's mistake rather than a date keyed a day out. The flag now says
// what it means; this carries it to a phone.
//
// GM AND ADMIN ONLY, asked of the staff row rather than assumed from
// the subscription. A departure date is not a front-desk matter and a
// notification sent to people who cannot act on it is how notifications
// get turned off.
//
// Separate from notify-pending on purpose. That one works and reaches
// every device at a branch every few minutes; this one reaches three
// people occasionally. Sharing a function would have put a working
// alert at risk for a once-a-week one.
//
// Deploy (dashboard → Edge Functions → Deploy a new function, named
// exactly `notify-review`; CHECK THE URL COLUMN afterwards, because the
// display name and the slug are not the same thing and a mismatch
// serves "Failed to fetch" from a URL nobody typed).
// The VAPID secrets are already set for notify-pending and are shared.
//
// Then schedule it, once a day rather than every five minutes — a wrong
// departure date is not an emergency and an alert that can fire at
// 3am is one people silence:
//   select cron.schedule('notify-review','0 8 * * *', $$
//     select net.http_post(
//       url := '<PROJECT_URL>/functions/v1/notify-review',
//       headers := '{"Authorization":"Bearer <SERVICE_ROLE_KEY>"}'::jsonb
//     ) $$);

import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,   // bypasses RLS by design
)

// Not at module scope: a throw up there kills the worker before any
// request is handled and the caller only ever sees WORKER_ERROR with no
// reason. Same reasoning as notify-pending, learned the same way.
function initVapid() {
  const subject = Deno.env.get('VAPID_SUBJECT')
  const pub = Deno.env.get('VAPID_PUBLIC_KEY')
  const priv = Deno.env.get('VAPID_PRIVATE_KEY')
  const missing = [
    !subject && 'VAPID_SUBJECT',
    !pub && 'VAPID_PUBLIC_KEY',
    !priv && 'VAPID_PRIVATE_KEY',
  ].filter(Boolean)
  if (missing.length) throw new Error('Missing secrets: ' + missing.join(', '))
  webpush.setVapidDetails(subject!, pub!, priv!)
}

type Flag = {
  summary?: string
  who?: string
  where?: string | null
  handled?: boolean
}

Deno.serve(async () => {
 try {
  initVapid()

  const { data: subs } = await supabase
    .from('push_subscriptions')
    .select('endpoint, p256dh, auth, branch_id, staff_id, last_review_count')
    .is('failed_at', null)
  if (!subs?.length) {
    return new Response(JSON.stringify({ ok: true, sent: 0, reason: 'no devices' }),
      { headers: { 'Content-Type': 'application/json' } })
  }

  // Who may be told. Looked up rather than inferred: a subscription
  // carries a branch, not a role, and the role is the whole point here.
  const staffIds = [...new Set(subs.map(s => s.staff_id).filter(Boolean))]
  const role: Record<string, string> = {}
  if (staffIds.length) {
    const { data } = await supabase.from('staff')
      .select('id, role, is_active').in('id', staffIds)
    for (const w of data ?? []) if (w.is_active) role[w.id] = w.role
  }
  const maySee = (id: string | null) =>
    !!id && (role[id] === 'gm' || role[id] === 'admin')

  const targets = subs.filter(s => maySee(s.staff_id))
  if (!targets.length) {
    return new Response(JSON.stringify({ ok: true, sent: 0, reason: 'nobody to tell' }),
      { headers: { 'Content-Type': 'application/json' } })
  }

  // EVERY branch, not the one the device happens to be registered to.
  // A push_subscription carries a single branch_id -- wherever the
  // phone was when notifications were switched on -- and the only
  // people who receive this see both branches anyway. Scoped to the
  // subscription it would have reported Awka and stayed silent about
  // Nnewi for ever, which is the kind of gap nobody notices because
  // nothing arrives (Chris, 30 November 2026, on the first test
  // returning branches: 1).
  //
  // review_wrong_checkout_rows is the detector WITHOUT the GM/admin
  // guard, which exists because that guard reads auth.uid() and there
  // is no signed-in user here. It is granted to service_role alone, and
  // the role check above is what stands in its place. The guarded
  // review_wrong_checkout is what the app calls.
  //
  // One call per branch, not per device: three phones ask the same
  // question and the answer is the same.
  const { data: branchRows } = await supabase.from('branches').select('id, name')
  const branches = (branchRows ?? []).map(b => b.id)
  const branchName: Record<string, string> = {}
  for (const b of branchRows ?? []) branchName[b.id] = b.name
  const all: Flag[] = []
  for (const b of branches) {
    const { data, error } = await supabase.rpc('review_wrong_checkout_rows',
      { p_branch: b, p_days: 30 })
    if (error) throw new Error(`review_wrong_checkout_rows: ${error.message}`)
    for (const f of ((data ?? []) as Flag[]).filter(x => !x.handled)) {
      // The branch goes on the line. With both branches in one
      // notification, "Room 208" on its own names two different rooms.
      all.push({ ...f, where: [branchName[b], f.where].filter(Boolean).join(' · ') })
    }
  }

  let sent = 0
  for (const s of targets) {
    const flags = all
    const count = flags.length
    const seen = Number(s.last_review_count ?? 0)

    // Only when the number GREW. Unchanged means they already know;
    // falling means somebody is clearing them. The row is still
    // updated, so a later rise is measured from the true value and a
    // cleared list does not re-announce itself tomorrow.
    if (count <= seen) {
      if (count !== seen) {
        await supabase.from('push_subscriptions')
          .update({ last_review_count: count }).eq('endpoint', s.endpoint)
      }
      continue
    }

    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({
          count,
          // The phone prints "Havilah App" above every notification, so
          // the title says the thing instead of the app's name.
          title: count === 1 ? 'A departure date looks wrong'
                             : `${count} departure dates look wrong`,
          // Two at most. A notification listing five stays is one
          // nobody finishes reading, and the page has all of them.
          body: flags.slice(0, 2)
            .map(f => [f.who, f.where, f.summary].filter(Boolean).join(' · '))
            .join('\n') + (count > 2 ? `\n+ ${count - 2} more` : ''),
          tag: 'havilah-review',
          url: '/?tab=review',
          action: 'Open Needs a look',
        }),
      )
      sent++
      await supabase.from('push_subscriptions')
        .update({ last_sent_at: new Date().toISOString(), last_review_count: count })
        .eq('endpoint', s.endpoint)
    } catch (err) {
      // 404/410: the browser is gone for good. Stop pushing to a dead
      // endpoint rather than failing at it every morning.
      const code = (err as { statusCode?: number }).statusCode
      if (code === 404 || code === 410) {
        await supabase.from('push_subscriptions')
          .update({ failed_at: new Date().toISOString() }).eq('endpoint', s.endpoint)
      }
    }
  }

  return new Response(JSON.stringify({ ok: true, sent, branches: branches.length, open: all.length }),
    { headers: { 'Content-Type': 'application/json' } })
 } catch (err) {
  // 200 with ok:false ON PURPOSE: a 500 body is replaced by the
  // platform's generic WORKER_ERROR, which is what hid the last one.
  return new Response(JSON.stringify({
    ok: false,
    error: (err as Error)?.message ?? String(err),
    stack: (err as Error)?.stack?.split('\n').slice(0, 3).join(' | '),
  }), { headers: { 'Content-Type': 'application/json' } })
 }
})
