import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { offerMonths } from "@tnajem/shared";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, seedBooking, login, call as fxCall, grantAdmin, type App } from "./support/fx";

/* pending-list · task 4 — the counters: each number against rows made by hand. */

const get = async (p: string, c: string | null): Promise<any> => (await fxCall(app, "GET", p, c)).body;
let app: App, admin: string;
before(async () => { app = await startApp(); const a = await seedProfile(); await grantAdmin(a.id); admin = await login(a.id); });
after(() => stopApp(app));

const pay = (o: { booking?: string; payer: string; tutor?: string; amount: number; kind?: string; refund?: number; at?: string; period?: string }) =>
  sql`insert into payments (booking_id, payer_id, beneficiary_id, tutor_id, amount_tnd, amount_millimes, status, paid_at, kind, plan_period, plan_code, refund_needed, refund_due_tnd, item_title)
    values (${o.booking ?? null}, ${o.payer}, ${o.kind ? o.payer : null}, ${o.tutor ?? null}, ${String(o.amount)}, ${o.amount * 1000}, 'paid', ${o.at ?? new Date().toISOString()}, ${o.kind ?? "booking"}, ${o.period ?? null}, ${o.kind === "plan" ? "pro" : null}, ${o.refund !== undefined}, ${o.refund ?? null}, '=1+1')`;

describe("the counters", () => {
  test("sessions, students, money and what is owed", async () => {
    const t = await seedTutor({ fullName: "Compteur Prof" });
    const [a, b, c] = [await seedProfile(), await seedProfile(), await seedProfile()];
    const done1 = await seedClass({ tutorId: t.id, hoursFromNow: -30 }), done2 = await seedClass({ tutorId: t.id, hoursFromNow: -20 });
    const empty = await seedClass({ tutorId: t.id, hoursFromNow: -10 }), off = await seedClass({ tutorId: t.id, hoursFromNow: -5, status: "cancelled" }), next = await seedClass({ tutorId: t.id, hoursFromNow: 50 });
    void empty;
    const ba = await seedBooking({ classId: done1.id, studentId: a.id, status: "paid" });
    const bb = await seedBooking({ classId: done1.id, studentId: b.id, status: "paid" });
    await seedBooking({ classId: done2.id, studentId: a.id, isFree: true });
    await seedBooking({ classId: off.id, studentId: c.id });
    await seedBooking({ classId: next.id, studentId: c.id });
    await seedBooking({ classId: next.id, studentId: b.id, status: "cancelled" });
    await sql`insert into class_attendance (class_id, profile_id, role, joined_at, tutor_status) values (${done1.id}, ${a.id}, 'student', now(), null), (${done1.id}, ${b.id}, 'student', now(), 'absent')`;
    await pay({ booking: ba.id, payer: a.id, amount: 40 });                       // kept 40
    await pay({ booking: bb.id, payer: b.id, amount: 40, refund: 24 });           // kept 16 (40 %)
    await pay({ payer: c.id, tutor: t.id, amount: 10, kind: "pack", refund: 10 }); // kept 0
    await pay({ payer: a.id, tutor: t.id, amount: 80, kind: "monthly", at: "2026-01-15T10:00:00Z" });
    await pay({ payer: t.profileId, tutor: t.id, amount: 59, kind: "plan", period: "month" }); // Tnajem's own sale
    await sql`insert into payouts (tutor_id, amount_tnd, method, status) values (${t.id}, '22.40', (enum_range(null::payout_method))[1], 'paid')`;
    const { counters: n } = await get("/tutor/counters", await login(t.profileId));
    assert.deepEqual([n.sessionsPaid, n.sessionsFree], [1, 1]);
    assert.deepEqual([n.booked, n.present, n.paying], [3, 1, 2]);
    assert.deepEqual([n.collectedTnd, n.commissionTnd, n.shareTnd, n.paidOutTnd, n.owedTnd], [136, 13.6, 122.4, 22.4, 100]);
    const jan = (await get("/tutor/counters?month=2026-01", await login(t.profileId))).counters;
    assert.deepEqual([jan.collectedTnd, jan.sessionsPaid, jan.owedTnd], [80, 0, 100], "a month changes the period, never what is owed");
    const row = (await get("/admin/counters?q=compteur", admin)).tutors.find((x: any) => x.slug === t.slug);
    assert.equal(row.owedTnd, 100);

    const csv = String(await get("/tutor/counters.csv", await login(t.profileId)));
    assert.match(csv, /^﻿?"type";"date"/);
    assert.equal(csv.trim().split("\r\n").length, 1 + 2 + 2, "2 classes taught, 2 other sales, no plan");
    assert.match(csv, /"'=1\+1"/, "a title is never a formula");
    assert.match(String(await get("/admin/counters.csv?q=compteur", admin)), /"136,00";"13,60";"122,40";"22,40";"100,00"/);
  });
  test("each to their own", async () => {
    const s = await login((await seedProfile()).id);
    assert.equal((await get("/tutor/counters", s)).error, "not-a-tutor");
    assert.equal((await get("/tutor/counters", null)).error, "not-authenticated");
    assert.equal((await get("/admin/counters", s)).error, "forbidden");
    assert.equal((await fxCall(app, "GET", "/admin/counters.csv", s)).status, 403);
    assert.equal((await fxCall(app, "GET", "/tutor/counters.csv", s)).status, 403);
    const t = await seedTutor();
    assert.equal((await get("/tutor/counters?month=2026-13", await login(t.profileId))).error, "invalid-month");
    assert.deepEqual([(await get("/tutor/counters", await login(t.profileId))).counters.monthsUsed, (await get("/tutor/counters", await login(t.profileId))).counters.monthsLeft], [0, 3]);
  });
});

test("months of offer used and left", () => {
  const D = 86_400_000, now = Date.parse("2026-12-28T12:00:00Z"), at = (d: number) => new Date(now + d * D);
  const m = (o: Partial<Parameters<typeof offerMonths>[0]>) => offerMonths({ freeUntil: at(45), planEndsAt: null, planGranted: false, paidMonths: 0, freeMonths: 3, now, ...o });
  assert.deepEqual(m({}), { used: 1, left: 2 });
  assert.deepEqual(m({ freeUntil: at(-5) }), { used: 3, left: 0 });
  assert.deepEqual(m({ freeUntil: at(-5), planGranted: true, planEndsAt: at(25), paidMonths: 1 }), { used: 3, left: 1 });
  assert.equal(m({ planGranted: true, planEndsAt: null }).left, null);
});
