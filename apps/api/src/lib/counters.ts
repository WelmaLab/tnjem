import { sql as raw } from "@tnajem/db";
import { COMMISSION_PCT, offerMonths, type TutorCounters } from "@tnajem/shared";
import { db } from "../db";

/* The numbers of @tnajem/shared/counters, read from the rows. One query per question and
   one definition of each, for the tutor's page, the admin table and both CSV files. */

export type Range = { start: Date; end: Date } | null;
export type CounterRow = TutorCounters & { tutorId: string; slug: string; name: string; isTest: boolean };
const FREE_MONTHS = 3; // tutors.free_until (0052)

const list = (ids: string[]) => raw`(${raw.join(ids.map((id) => raw`${id}::uuid`), raw`, `)})`;
const within = (col: ReturnType<typeof raw>, r: Range) => (r ? raw`and ${col} >= ${r.start.toISOString()}::timestamptz and ${col} < ${r.end.toISOString()}::timestamptz` : raw``);

/** A seat that counts: not cancelled, not merely held for a payment. */
const LIVE = raw`coalesce(b.status, 'reserved') <> 'cancelled' and not (b.status = 'reserved' and b.payment_due_at is not null)`;
const PRESENT = raw`coalesce(a.tutor_status = 'present', a.joined_at is not null, false)`;
const ENDED = raw`c.scheduled_at + (case when c.duration_min > 0 then c.duration_min else 90 end) * interval '1 minute' <= now()`;
/** Paid orders for a tutor's own sales, with what is kept of each once refunds are taken off. */
const KEPT = raw`(select p.id, p.paid_at, p.kind, p.item_title, p.booking_id, coalesce(p.beneficiary_id, p.payer_id) as student_id,
    coalesce(p.tutor_id, (select c2.tutor_id from bookings b2 join classes c2 on c2.id = b2.class_id where b2.id = p.booking_id)) as tutor_id,
    greatest(p.amount_tnd - case when p.refund_needed then coalesce(p.refund_due_tnd, p.amount_tnd) else 0 end, 0) as kept
  from payments p where p.status = 'paid' and p.kind <> 'plan')`;

const num = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const commission = (kept: number) => Math.round(kept * COMMISSION_PCT) / 100;

export async function tutorCounters(tutorIds: string[], range: Range): Promise<CounterRow[]> {
  if (tutorIds.length === 0) return [];
  const ids = list(tutorIds);
  const [base, sessions, people, money, allTime, planMonths] = await Promise.all([
    db.execute(raw`select t.id, t.slug, t.full_name, t.is_test, t.free_until, g.plan_code, g.expires_at,
        coalesce((select sum(po.amount_tnd) from payouts po where po.tutor_id = t.id and po.status = 'paid'), 0) as paid_out
      from tutors t
      left join lateral (select x.plan_code, x.expires_at from subscriptions x
        where x.tutor_id = t.id and x.status = 'active' and (x.expires_at is null or x.expires_at > now()) limit 1) g on true
      where t.id in ${ids}`),
    db.execute(raw`select tutor_id, count(*) filter (where paid)::int as paid, count(*) filter (where not paid)::int as free from (
        select c.id, c.tutor_id, bool_or(not b.is_free and (b.subscription_id is not null or coalesce(b.price_tnd, c.price_tnd, 0) > 0)) as paid
        from classes c join bookings b on b.class_id = c.id
        where c.tutor_id in ${ids} and coalesce(c.status, 'scheduled') <> 'cancelled' and ${ENDED} and ${LIVE} ${within(raw`c.scheduled_at`, range)}
        group by c.id) x group by tutor_id`),
    db.execute(raw`select c.tutor_id, count(distinct b.student_id)::int as booked, count(distinct b.student_id) filter (where ${PRESENT})::int as present
      from classes c join bookings b on b.class_id = c.id
      left join class_attendance a on a.class_id = c.id and a.profile_id = b.student_id
      where c.tutor_id in ${ids} and coalesce(c.status, 'scheduled') <> 'cancelled' and ${LIVE} ${within(raw`c.scheduled_at`, range)}
      group by c.tutor_id`),
    db.execute(raw`select k.tutor_id, sum(k.kept) as kept, count(distinct k.student_id) filter (where k.kept > 0)::int as paying
      from ${KEPT} k where k.tutor_id in ${ids} ${within(raw`k.paid_at`, range)} group by k.tutor_id`),
    db.execute(raw`select k.tutor_id, sum(k.kept) as kept from ${KEPT} k where k.tutor_id in ${ids} group by k.tutor_id`),
    db.execute(raw`select p.tutor_id, sum(case when p.plan_period = 'year' then 12 else 1 end)::int as n
      from payments p where p.kind = 'plan' and p.status = 'paid' and not p.refund_needed and p.tutor_id in ${ids} group by p.tutor_id`),
  ]);
  type R = Record<string, unknown>;
  const by = (rows: unknown) => new Map((rows as R[]).map((r) => [r.tutor_id as string, r]));
  const [s, p, m, all, pm] = [sessions, people, money, allTime, planMonths].map(by);
  return (base as unknown as R[]).map((t) => {
    const id = t.id as string;
    const months = offerMonths({
      freeUntil: new Date(t.free_until as string), freeMonths: FREE_MONTHS, paidMonths: Number(pm.get(id)?.n ?? 0),
      planGranted: t.plan_code != null, planEndsAt: t.expires_at ? new Date(t.expires_at as string) : null,
    });
    const collectedTnd = num(m.get(id)?.kept);
    const commissionTnd = commission(collectedTnd);
    const total = num(all.get(id)?.kept);
    const paidOutTnd = num(t.paid_out);
    return {
      tutorId: id, slug: t.slug as string, name: t.full_name as string, isTest: Boolean(t.is_test),
      sessionsPaid: Number(s.get(id)?.paid ?? 0), sessionsFree: Number(s.get(id)?.free ?? 0),
      booked: Number(p.get(id)?.booked ?? 0), present: Number(p.get(id)?.present ?? 0), paying: Number(m.get(id)?.paying ?? 0),
      collectedTnd, commissionTnd, shareTnd: num(collectedTnd - commissionTnd),
      paidOutTnd, owedTnd: num(total - commission(total) - paidOutTnd),
      monthsUsed: months.used, monthsLeft: months.left,
    };
  });
}

/** One line per class taught and per other sale, for the tutor's own file. */
export type DetailRow = { type: "seance" | "fiche" | "abonnement"; at: Date; title: string; paid: boolean; booked: number | null; present: number | null; paying: number; collectedTnd: number; commissionTnd: number };

export async function tutorDetail(tutorId: string, range: Range): Promise<DetailRow[]> {
  const [cls, sales] = await Promise.all([
    db.execute(raw`select c.title, c.scheduled_at as at,
        count(b.id)::int as booked, count(b.id) filter (where ${PRESENT})::int as present,
        coalesce(bool_or(not b.is_free and (b.subscription_id is not null or coalesce(b.price_tnd, c.price_tnd, 0) > 0)), false) as paid,
        (select coalesce(sum(k.kept), 0) from ${KEPT} k join bookings b3 on b3.id = k.booking_id where b3.class_id = c.id) as kept,
        (select count(distinct k.student_id) from ${KEPT} k join bookings b3 on b3.id = k.booking_id where b3.class_id = c.id and k.kept > 0)::int as paying
      from classes c left join bookings b on b.class_id = c.id and ${LIVE}
      left join class_attendance a on a.class_id = c.id and a.profile_id = b.student_id
      where c.tutor_id = ${tutorId}::uuid and coalesce(c.status, 'scheduled') <> 'cancelled' and ${ENDED} ${within(raw`c.scheduled_at`, range)}
      group by c.id having count(b.id) > 0 order by c.scheduled_at`),
    db.execute(raw`select k.kind, k.item_title as title, k.paid_at as at, k.kept from ${KEPT} k
      where k.tutor_id = ${tutorId}::uuid and k.kind <> 'booking' ${within(raw`k.paid_at`, range)} order by k.paid_at`),
  ]);
  type R = Record<string, unknown>;
  return [
    ...(cls as unknown as R[]).map((r): DetailRow => ({
      type: "seance", at: new Date(r.at as string), title: r.title as string, paid: Boolean(r.paid), booked: Number(r.booked), present: Number(r.present),
      paying: Number(r.paying), collectedTnd: num(r.kept), commissionTnd: commission(num(r.kept)),
    })),
    ...(sales as unknown as R[]).map((r): DetailRow => ({
      type: r.kind === "pack" ? "fiche" : "abonnement", at: new Date(r.at as string), title: (r.title as string) ?? "", paid: true, booked: null, present: null,
      paying: num(r.kept) > 0 ? 1 : 0, collectedTnd: num(r.kept), commissionTnd: commission(num(r.kept)),
    })),
  ];
}
