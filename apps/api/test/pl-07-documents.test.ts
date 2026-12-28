import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, stopApp, seedProfile, seedTutor, seedClass, seedBooking, login, call, grantAdmin, objectSeed, sql, type App } from "./support/pl-docs";

/* pending-list · task 7 — who opens which document, for every kind of account. The FILE
   endpoint is asked each time (what counts), and the tutor's page list must agree. */

let app: App;
const VIS = ["public", "students", "paying", "private"] as const;
before(async () => { app = await startApp(); });
after(() => stopApp(app));

describe("documents: every account type against every audience", () => {
  test("the matrix", async () => {
    const t = await seedTutor(), other = await seedTutor();
    const c = await seedClass({ tutorId: t.id }), c2 = await seedClass({ tutorId: t.id });
    const doc: Record<string, string> = {}, onClass: Record<string, string> = {};
    for (const v of VIS) { doc[v] = await objectSeed(t.id, v, null); onClass[v] = await objectSeed(t.id, v, c.id); }

    const seat = async (o: { classId?: string; isFree?: boolean; status?: "reserved" | "paid" | "attended" | "cancelled"; set?: "held" | "sub" | "zero" }) => {
      const p = await seedProfile(); const b = await seedBooking({ classId: o.classId ?? c.id, studentId: p.id, isFree: o.isFree, status: o.status });
      if (o.set === "held") await sql`update bookings set payment_due_at = now() + interval '10 minutes' where id = ${b.id}`;
      if (o.set === "zero") await sql`update bookings set price_tnd = 0 where id = ${b.id}`;
      if (o.set === "sub") {
        const [off] = await sql`insert into tutor_offers (tutor_id, title, sessions_per_month, price_tnd_per_month) values (${t.id}, '4 séances', 4, '80') returning id`;
        const [s] = await sql`insert into student_subscriptions (offer_id, tutor_id, student_profile_id, status, sessions_per_month, price_tnd) values (${off.id}, ${t.id}, ${p.id}, 'active', 4, '80') returning id`;
        await sql`update bookings set subscription_id = ${s.id}, price_tnd = 0 where id = ${b.id}`;
      }
      return p.id;
    };
    const admin = await seedProfile(); await grantAdmin(admin.id);
    const O = "public", E = "public students", P = "public students paying", ALL = "public students paying private";
    // [who, may open (whole library), may open (attached to class c)]
    const rows: [string, string | null, string, string][] = [
      ["signed out", null, O, O],
      ["a student with no seat", (await seedProfile()).id, O, O],
      ["a student with a free seat", await seat({ isFree: true }), E, E],
      ["a student whose seat cost nothing", await seat({ set: "zero" }), E, E],
      ["a student with a priced seat", await seat({}), P, P],
      ["a student who paid by card", await seat({ status: "paid" }), P, P],
      ["a subscriber's covered seat", await seat({ set: "sub" }), P, P],
      ["a seat still waiting for its payment", await seat({ set: "held" }), O, O],
      ["a cancelled seat", await seat({ status: "cancelled" }), O, O],
      ["a priced seat in ANOTHER class of the tutor", await seat({ classId: c2.id }), P, O],
      ["the tutor", t.profileId, ALL, ALL],
      ["another tutor", other.profileId, O, O],
      ["a parent account", (await seedProfile({ role: "guardian" })).id, O, O],
      ["an admin (no special access)", admin.id, O, O],
    ];
    for (const [who, id, lib, cls] of rows) {
      const cookie = id ? await login(id) : null;
      const list = ((await call(app, "GET", `/tutors/${t.slug}/materials`, cookie)).body as { id: string }[]).map((m) => m.id);
      for (const [set, may, label] of [[doc, lib, "library"], [onClass, cls, "class"]] as const) {
        for (const v of VIS) {
          const yes = may.split(" ").includes(v);
          const r = await app.inject({ method: "GET", url: `/materials/${set[v]}/file`, headers: cookie ? { cookie } : {} });
          assert.equal(r.statusCode === 200, yes, `${who} · ${label} · ${v}: ${r.statusCode}`);
          if (!yes) assert.ok([401, 403, 404].includes(r.statusCode), `${who} · ${label} · ${v}: ${r.statusCode}`);
          assert.equal(list.includes(set[v]), yes, `${who} · ${label} · ${v}: the page's list`);
        }
      }
    }
  });
  test("a tutor sets it on a document, and a wrong value is refused", async () => {
    const t = await seedTutor(); const id = await objectSeed(t.id, "students", null); const cookie = await login(t.profileId);
    const save = (visibility: string) => call(app, "POST", `/materials/${id}/update`, cookie, { title: "Corrigé", visibility });
    assert.equal((await save("paying")).body.ok, true);
    assert.equal((await sql`select visibility from materials where id = ${id}`)[0].visibility, "paying");
    assert.notEqual((await save("everyone")).body.ok, true);
  });
});
