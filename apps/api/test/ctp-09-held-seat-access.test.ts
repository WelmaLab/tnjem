import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { materialAccessContext } from "../src/lib/material-access";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, type App } from "./support/fx";

/* A seat held for a card payment and not paid yet gives nothing of the class
   (review 18 Dec): no room link (join gate, class page, dashboard), no replay, no
   whiteboard or quiz, no class materials. Paid, it gives all of it. With payments
   off nothing changes: a reserved seat is the class, as before. */

let app: App;
const env = { ...process.env };
before(async () => {
  app = await startApp();
});
after(async () => {
  Object.assign(process.env, env);
  await stopApp(app);
});
beforeEach(() => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
});

async function heldSeat() {
  const s = await seedProfile();
  const cookie = await login(s.id);
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id });
  await sql`update classes set replay_url = 'https://example.invalid/replay', whiteboard_url = 'https://example.invalid/board' where id = ${cls.id}`;
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  // The response names the booking only when it is held for payment; the row always does.
  const [b] = await sql<{ id: string }[]>`select id from bookings where class_id = ${cls.id} and student_id = ${s.id}`;
  return { student: s, cookie, tutor, cls, bookingId: b.id, paymentDue: Boolean(r.body.paymentDue) };
}

const join = (cookie: string, classId: string) => call(app, "GET", `/classes/${classId}/join`, cookie);
const detail = (cookie: string, classId: string) => call(app, "GET", `/classes/${classId}`, cookie);
const dashboardItem = async (cookie: string, bookingId: string) => {
  const r = await call(app, "GET", "/student/dashboard", cookie);
  const all = [...(r.body?.upcoming ?? []), ...(r.body?.past ?? []), ...(r.body?.items ?? [])];
  return all.find((i: { bookingId: string }) => i.bookingId === bookingId);
};
const materialsOpen = async (studentId: string, tutorId: string, classId: string) =>
  (await materialAccessContext(studentId, [tutorId])).liveClassKeys.has(`${tutorId}:${classId}`);

describe("review 18 Dec · a seat held for payment gives nothing of the class", () => {
  test("unpaid: no room link, no replay, no board, no materials — but the seat still shows", async () => {
    const h = await heldSeat();
    assert.equal(h.paymentDue, true);

    const j = await join(h.cookie, h.cls.id);
    assert.equal(j.body.canJoin, false, "the room link went to a seat nobody paid for");
    assert.equal(j.body.meetUrl, undefined);

    const d = await detail(h.cookie, h.cls.id);
    assert.equal(d.body.meet_url, undefined);
    assert.equal(d.body.replay_url, undefined);
    assert.equal(d.body.whiteboard_url, undefined);

    const item = await dashboardItem(h.cookie, h.bookingId);
    assert.ok(item, "the held seat is still listed (the student can pay or cancel it)");
    assert.equal(item.meetUrl, undefined);
    assert.equal(item.replayUrl, undefined);

    assert.equal(await materialsOpen(h.student.id, h.tutor.id, h.cls.id), false);
  });

  test("paid: everything opens", async () => {
    const h = await heldSeat();
    await sql`update bookings set status = 'paid', payment_due_at = null where id = ${h.bookingId}`;

    const j = await join(h.cookie, h.cls.id);
    assert.equal(j.body.canJoin, true);
    assert.ok(j.body.meetUrl);
    const d = await detail(h.cookie, h.cls.id);
    assert.ok(d.body.meet_url);
    assert.equal(d.body.replay_url, "https://example.invalid/replay");
    const item = await dashboardItem(h.cookie, h.bookingId);
    assert.ok(item.meetUrl);
    assert.equal(await materialsOpen(h.student.id, h.tutor.id, h.cls.id), true);
  });

  test("payments off: a reserved seat opens the class, as before", async () => {
    process.env.PAYMENTS_ENABLED = "";
    const h = await heldSeat();
    assert.ok(!h.paymentDue);
    const j = await join(h.cookie, h.cls.id);
    assert.equal(j.body.canJoin, true);
    const d = await detail(h.cookie, h.cls.id);
    assert.ok(d.body.meet_url);
    const item = await dashboardItem(h.cookie, h.bookingId);
    assert.ok(item.meetUrl);
    assert.equal(await materialsOpen(h.student.id, h.tutor.id, h.cls.id), true);
  });
});
