import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { attendanceOf, secondsInClass } from "@tnajem/shared";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, seedBooking, login, call as fxCall, type App } from "./support/fx";

/* pending-list · task 3 — who joined, when, for how long, and the tutor's correction. */

const call = async (a: App, m: "GET" | "POST", p: string, c: string | null, b?: unknown): Promise<any> => (await fxCall(a, m, p, c, b)).body;
let app: App;
before(async () => { app = await startApp(); });
after(() => stopApp(app));

async function setup(hoursFromNow: number) {
  const t = await seedTutor(); const c = await seedClass({ tutorId: t.id, hoursFromNow, durationMin: 60 });
  const s = await seedProfile({ fullName: "Rania Trabelsi" }); await seedBooking({ classId: c.id, studentId: s.id });
  return { t, c, s, st: await login(s.id), tu: await login(t.profileId), beat: `/classes/${c.id}/attendance`, sheet: `/tutor/classes/${c.id}/attendance` };
}

describe("attendance", () => {
  test("an entry is recorded once, with the time spent inside the class only", async () => {
    const x = await setup(-0.5);
    assert.equal((await call(app, "POST", x.beat, x.st, { event: "seen" })).recorded, false, "no entry yet");
    assert.equal((await call(app, "POST", x.beat, x.st, { event: "join" })).recorded, true);
    await sql`update class_attendance set joined_at = now() - interval '50 minutes', last_seen_at = now() - interval '50 minutes' where class_id = ${x.c.id}`;
    await call(app, "POST", x.beat, x.st, { event: "seen" });
    await call(app, "POST", x.beat, x.st, { event: "join" });
    const a = (await call(app, "GET", x.sheet, x.tu)).attendance;
    assert.equal(a.students.length, 1);
    assert.equal(a.students[0].name, "Rania", "first name only");
    assert.deepEqual([a.students[0].present, a.students[0].minutes], [true, 30], "20 min of waiting are not class time");
    assert.ok(Date.now() - Date.parse(a.students[0].joinedAt) > 49 * 60_000, "the first entry is kept");
    assert.equal(a.tutorJoinedAt, null);
    await call(app, "POST", x.beat, x.tu, { event: "join" });
    assert.ok((await call(app, "GET", x.sheet, x.tu)).attendance.tutorJoinedAt);
  });
  test("nothing outside the class's hours; nobody without the seat", async () => {
    const early = await setup(5);
    assert.deepEqual(await call(app, "POST", early.beat, early.st, { event: "join" }), { ok: true, recorded: false });
    const x = await setup(-0.2); const other = await login((await seedProfile()).id);
    assert.equal((await call(app, "POST", x.beat, other, { event: "join" })).error, "not-booked");
    assert.equal((await call(app, "POST", x.beat, null, { event: "join" })).error, "not-authenticated");
    await sql`update bookings set payment_due_at = now() + interval '5 minutes' where class_id = ${x.c.id}`;
    assert.equal((await call(app, "POST", x.beat, x.st, { event: "join" })).error, "not-booked", "a seat held for payment is not in the class");
  });
  test("the tutor corrects both ways, and can go back", async () => {
    const x = await setup(-3); const mark = (b: object) => call(app, "POST", x.sheet, x.tu, { studentId: x.s.id, ...b });
    const row = async () => (await call(app, "GET", x.sheet, x.tu)).attendance.students[0];
    assert.equal((await row()).present, false);
    assert.equal((await mark({ status: "present", minutes: 55 })).ok, true);
    assert.deepEqual([(await row()).present, (await row()).minutes, (await row()).corrected], [true, 55, true]);
    const [b] = await sql<any[]>`select id from bookings where class_id = ${x.c.id}`;
    assert.deepEqual((await call(app, "GET", `/student/classes/${b.id}`, x.st)).attendance, { present: true, minutes: 55 });
    await mark({ status: "absent" }); assert.equal((await row()).present, false);
    await mark({ status: null }); assert.deepEqual([(await row()).present, (await row()).corrected], [false, false]);
    assert.equal((await mark({ status: "present", minutes: -1 })).error, "bad-request");
  });
  test("only the class's own tutor, only from the start, only a booked student", async () => {
    const x = await setup(-3), y = await setup(4);
    assert.equal((await call(app, "GET", x.sheet, y.tu)).error, "not-found");
    assert.equal((await call(app, "GET", x.sheet, x.st)).error, "not-found");
    assert.equal((await call(app, "POST", x.sheet, x.tu, { studentId: y.s.id, status: "present" })).error, "not-booked");
    assert.equal((await call(app, "POST", y.sheet, y.tu, { studentId: y.s.id, status: "present" })).error, "not-now");
  });
});

test("the rules, pure", () => {
  const cls = { scheduledAt: 0, durationMin: 60 };
  assert.equal(secondsInClass(cls, -600_000, 600_000), 600);
  assert.equal(secondsInClass(cls, 3_000_000, 9_000_000), 600);
  assert.equal(secondsInClass(cls, 9_000_000, 9_100_000), 0);
  assert.deepEqual(attendanceOf(null), { present: false, minutes: null, corrected: false });
  assert.equal(attendanceOf({ joinedAt: "x", seconds: 600, tutorStatus: "absent", tutorMinutes: null }).minutes, null);
});
