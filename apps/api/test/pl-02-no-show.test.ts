import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { cancellationRules } from "@tnajem/shared";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, seedBooking, login, call as fxCall, grantAdmin, type App } from "./support/fx";

/* pending-list · task 2 — who did not come. The student who does not come keeps nothing
   back (no cancel after the start); the tutor who does not come owes everyone. */

const call = async (a: App, m: "GET" | "POST", p: string, c: string | null, b?: unknown): Promise<any> => (await fxCall(a, m, p, c, b)).body;
let app: App, admin: string;
const notes = async (who: string, key: string) => (await sql`select 1 from notifications where profile_id = ${who} and msg_key = ${key}`).length;
before(async () => { app = await startApp(); const a = await seedProfile(); await grantAdmin(a.id); admin = a.id; });
after(() => stopApp(app));

async function setup(hoursFromNow: number, paid = false) {
  const t = await seedTutor(); const c = await seedClass({ tutorId: t.id, hoursFromNow, durationMin: 60, seatsTaken: 1 });
  const s = await seedProfile(); const b = await seedBooking({ classId: c.id, studentId: s.id, status: paid ? "paid" : "reserved" });
  if (paid) await sql`insert into payments (booking_id, payer_id, amount_tnd, amount_millimes, status, paid_at) values (${b.id}, ${s.id}, '40', 40000, 'paid', now())`;
  return { t, c, s, b, cookie: await login(s.id) };
}
const report = (cookie: string, bookingId: string) => call(app, "POST", "/student/no-show", cookie, { bookingId });
const decide = async (classId: string, decision: string, as = admin) => call(app, "POST", "/admin/no-shows/decide", await login(as), { classId, decision });

describe("a tutor who did not come", () => {
  test("too early and too late are refused; once the class ran 15 min it is taken, once", async () => {
    for (const h of [1, -0.1, -24 * 9]) { const x = await setup(h); assert.equal((await report(x.cookie, x.b.id)).error, "not-now", String(h)); }
    const x = await setup(-3);
    const before = await call(app, "GET", `/student/classes/${x.b.id}`, x.cookie);
    assert.deepEqual(before.noShow, { status: null, canReport: true });
    assert.equal((await report(x.cookie, x.b.id)).ok, true);
    assert.equal((await report(x.cookie, x.b.id)).already, true);
    assert.deepEqual((await call(app, "GET", `/student/classes/${x.b.id}`, x.cookie)).noShow, { status: "open", canReport: false });
    assert.equal(await notes(x.t.profileId, "noShowReportedTutor"), 1);
    assert.equal(await notes(admin, "noShowReportedAdmin"), 1);
  });
  test("only the student who holds the seat", async () => {
    const x = await setup(-3); const other = await seedProfile();
    assert.equal((await report(await login(other.id), x.b.id)).error, "not-found");
    await sql`update bookings set status = 'cancelled' where id = ${x.b.id}`;
    assert.equal((await report(x.cookie, x.b.id)).error, "not-booked");
    assert.equal((await call(app, "POST", "/student/no-show", null, { bookingId: x.b.id })).error, "not-authenticated");
  });
  test("confirmed: the class is cancelled for all, a paid seat is owed back in full, once", async () => {
    const x = await setup(-3, true); await report(x.cookie, x.b.id);
    assert.equal((await decide(x.c.id, "confirm", x.s.id)).error, "forbidden");
    const list = await call(app, "GET", "/admin/no-shows", await login(admin));
    assert.equal(list.absences.find((a: any) => a.classId === x.c.id).reports, 1);
    assert.equal((await decide(x.c.id, "confirm")).cancelled, 1);
    assert.equal((await decide(x.c.id, "confirm")).error, "already-done");
    const [p] = await sql<any[]>`select refund_needed, refund_due_tnd from payments where booking_id = ${x.b.id}`;
    assert.deepEqual([p.refund_needed, Number(p.refund_due_tnd)], [true, 40]);
    const led = await sql<any[]>`select retained_tnd, reason, actor from cancellations where booking_id = ${x.b.id}`;
    assert.equal(led.length, 1); assert.deepEqual([Number(led[0].retained_tnd), led[0].reason, led[0].actor], [0, "tutor-no-show", "system"]);
    assert.equal(await notes(x.s.id, "classTutorNoShow"), 1);
    assert.equal((await call(app, "GET", `/student/classes/${x.b.id}`, x.cookie)).noShow.status, "confirmed");
  });
  test("refused: nothing moves, the student is told", async () => {
    const x = await setup(-3, true); await report(x.cookie, x.b.id);
    assert.equal((await decide(x.c.id, "reject")).ok, true);
    const [p] = await sql<any[]>`select refund_needed from payments where booking_id = ${x.b.id}`;
    assert.equal(p.refund_needed, false);
    assert.equal(await notes(x.s.id, "noShowRejected"), 1);
    assert.equal((await report(x.cookie, x.b.id)).already, true);
  });
});

test("a student who did not come: no cancel after the start, so nothing is given back", async () => {
  const x = await setup(-1, true);
  assert.equal((await call(app, "POST", "/bookings/cancel", x.cookie, { bookingId: x.b.id })).error, "already-started");
  const [p] = await sql<any[]>`select refund_needed from payments where booking_id = ${x.b.id}`;
  assert.equal(p.refund_needed, false);
});

test("the rule in words: the numbers of the rule, and no money said to move while payments are off", () => {
  for (const l of ["fr", "ar"] as const) {
    const off = Object.values(cancellationRules(l, false)).join(" "), on = Object.values(cancellationRules(l, true)).join(" ");
    for (const s of [off, on]) { assert.match(s, /48/); assert.match(s, /15/); assert.match(s, /40/); }
    assert.doesNotMatch(off, /rembours|يترجع/);
    assert.match(on, /rembours|يترجع/);
  }
});
