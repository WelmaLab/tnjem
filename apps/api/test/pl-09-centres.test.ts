import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { eraseAccount, purgeExpiredAuthRows } from "@tnajem/db";
import { db } from "../src/db";
import { setCentreInviteMailForTests, settleCentreInvites } from "../src/lib/centre-invite-mail";
import { startApp, stopApp, seedProfile, seedTutor, seedClass, seedBooking, login, call as fxCall, grantAdmin, objectSeed, sql, type App } from "./support/pl-docs";

/* pending-list · task 9 — the centre space: nobody is put in a centre, a manager sees only
   what was given to the centre, and all of it is shut while the switch is off. */

let app: App;
const outbox: { to: string; subject: string; text: string }[] = [];
const made: string[] = [];
type Res = { ok: boolean; error?: string; [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

before(async () => {
  process.env.CENTRE_SPACE_ENABLED = "1";
  app = await startApp();
  setCentreInviteMailForTests(async (to, subject, text) => { outbox.push({ to, subject, text }); return true; });
});
beforeEach(() => { process.env.CENTRE_SPACE_ENABLED = "1"; });
after(async () => {
  await settleCentreInvites();
  setCentreInviteMailForTests(null);
  if (made.length) await sql`delete from centres where id in ${sql(made)}`;
  delete process.env.CENTRE_SPACE_ENABLED;
  await stopApp(app);
});

const as = async (id: string | null) => {
  const cookie = id ? await login(id) : null;
  return async (method: "GET" | "POST", url: string, body?: unknown): Promise<Res> => (await fxCall(app, method, url, cookie, body)).body as Res;
};
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** A centre with its pack running, a manager, a teacher and a student, all by invitation. */
async function centre(opts: { pack?: boolean } = {}) {
  const admin = await seedProfile(); await grantAdmin(admin.id); const A = await as(admin.id);
  const boss = await seedProfile(), t = await seedTutor(), s = await seedProfile({ fullName: "Amine Trabelsi" });
  const [tp] = await sql`select email from profiles where id = ${t.profileId}`;
  const c = await A("POST", "/admin/centres", { name: "Centre El Amal", city: "Sfax", managerEmail: boss.email.toUpperCase() });
  assert.ok(c.ok, c.error); made.push(c.id);
  if (opts.pack !== false) assert.deepEqual(await A("POST", `/admin/centres/${c.id}/pack`, { code: "stage", until: inDays(30) }), { ok: true });
  const M = await as(boss.id), T = await as(t.profileId), S = await as(s.id);
  const accept = async (who: typeof M) => { const me = await who("GET", "/centre/me"); return who("POST", `/centre/invites/${me.invites[0].id}`, { accept: true }); };
  assert.deepEqual(await accept(M), { ok: true });
  if (opts.pack !== false) {
    assert.equal((await M("POST", `/centre/${c.id}/invite`, { role: "teacher", emails: [tp.email] })).sent, 1);
    assert.equal((await M("POST", `/centre/${c.id}/invite`, { role: "student", emails: [s.email] })).sent, 1);
    assert.deepEqual(await accept(T), { ok: true }); assert.deepEqual(await accept(S), { ok: true });
  }
  return { id: c.id as string, admin, A, boss, M, t, T, s, S, base: `/centre/${c.id}` };
}

describe("the centre space", () => {
  test("switch off: every route is a 404, for an admin and a member too", async () => {
    const x = await centre(); delete process.env.CENTRE_SPACE_ENABLED;
    for (const [who, m, url] of [["A", "GET", "/admin/centres"], ["A", "POST", "/admin/centres"], ["M", "GET", "/centre/me"], ["M", "GET", x.base], ["M", "GET", `${x.base}/attendance.csv`], ["M", "POST", `${x.base}/invite`]] as const) {
      const id = who === "A" ? x.admin.id : x.boss.id;
      const r = await fxCall(app, m, url, await login(id), m === "POST" ? {} : undefined);
      assert.equal(r.status, 404, url);
    }
  });

  test("an invitation: one e-mail in both languages, a bell, and only that address can accept", async () => {
    const x = await centre(); const guest = await seedProfile(), thief = await seedProfile(); outbox.length = 0;
    assert.deepEqual(await x.M("POST", `${x.base}/invite`, { role: "student", emails: [guest.email, `nobody-${Date.now()}@tnajem.invalid`] }), { ok: true, sent: 2, skipped: 0 });
    await settleCentreInvites();
    assert.equal(outbox.length, 2); // the same answer and the same mail with or without an account
    assert.match(outbox[0].text, /Centre El Amal[\s\S]*\/fr\/espace-centre[\s\S]*\/ar\/espace-centre/);
    assert.deepEqual(await x.M("POST", `${x.base}/invite`, { role: "student", emails: [guest.email] }), { ok: true, sent: 0, skipped: 1 }); // not twice a day
    const [bell] = await sql`select msg_key, href from notifications where profile_id = ${guest.id}`;
    assert.deepEqual({ ...bell }, { msg_key: "centreInvite", href: "/espace-centre" });
    const G = await as(guest.id), H = await as(thief.id); const { invites } = await G("GET", "/centre/me");
    assert.equal((await H("POST", `/centre/invites/${invites[0].id}`, { accept: true })).error, "not-found");
    assert.equal((await G("GET", x.base)).error, "not-found"); // invited is not a member
    assert.deepEqual(await G("POST", `/centre/invites/${invites[0].id}`, { accept: false }), { ok: true });
    assert.equal((await G("POST", `/centre/invites/${invites[0].id}`, { accept: true })).error, "not-found");
    await sql`update centre_members set invited_at = now() - interval '2 days' where id = ${invites[0].id}`;
    assert.equal((await x.M("POST", `${x.base}/invite`, { role: "student", emails: [guest.email] })).skipped, 1); // a refusal is respected
  });

  test("who cannot accept: a student as a teacher, a minor as a student, and an old invitation", async () => {
    const x = await centre(); const p = await seedProfile(), kid = await seedProfile({ birthYear: new Date().getFullYear() - 15 }), late = await seedProfile();
    await x.M("POST", `${x.base}/invite`, { role: "teacher", emails: [p.email] }); await x.M("POST", `${x.base}/invite`, { role: "student", emails: [kid.email, late.email] });
    const go = async (id: string) => { const W = await as(id); const me = await W("GET", "/centre/me"); return W("POST", `/centre/invites/${me.invites[0].id}`, { accept: true }); };
    assert.equal((await go(p.id)).error, "not-a-tutor"); assert.equal((await go(kid.id)).error, "adults-only");
    await sql`update centre_members set invited_at = now() - interval '31 days' where email = ${late.email}`;
    assert.deepEqual((await (await as(late.id))("GET", "/centre/me")).invites, []);
    await purgeExpiredAuthRows(db as never);
    assert.equal((await sql`select 1 from centre_members where email = ${late.email}`).length, 0);
  });

  test("classes and attendance: the manager sees what was given, with the centre's own students by name", async () => {
    const x = await centre(); const outsider = await seedProfile({ fullName: "Outsider Person" });
    const mine = await seedClass({ tutorId: x.t.id }), hidden = await seedClass({ tutorId: x.t.id }), foreign = await seedClass({ tutorId: (await seedTutor()).id });
    await seedBooking({ classId: mine.id, studentId: x.s.id }); await seedBooking({ classId: mine.id, studentId: outsider.id });
    assert.deepEqual(await x.T("POST", `${x.base}/classes/${mine.id}`, { on: true }), { ok: true });
    assert.equal((await x.T("POST", `${x.base}/classes/${foreign.id}`, { on: true })).error, "not-found");
    assert.equal((await x.M("POST", `${x.base}/classes/${hidden.id}`, { on: true })).error, "not-found"); // the teacher's choice, not the manager's
    await sql`update classes set scheduled_at = now() - interval '3 hours' where id = ${mine.id}`;
    await sql`insert into class_attendance (class_id, profile_id, role, joined_at, seconds) values (${mine.id}, ${x.s.id}, 'student', now() - interval '3 hours', 3600)`;
    const v = (await x.M("GET", x.base)).view;
    assert.deepEqual(v.classes.map((c: Res) => [c.id, c.booked, c.ours, c.present]), [[mine.id, 2, 1, 1]]);
    assert.deepEqual(v.stats, { teachers: 1, students: 1, upcoming: 0, taught: 1, booked: 1, present: 1 });
    const { attendance } = await x.M("GET", `${x.base}/classes/${mine.id}/attendance`);
    assert.equal(attendance.others, 1); assert.deepEqual(attendance.students, [{ name: "Amine", email: x.s.email, present: true, minutes: 60, corrected: false }]);
    assert.doesNotMatch(JSON.stringify([v, attendance]), /Outsider|Trabelsi/);
    assert.equal((await x.M("GET", `${x.base}/classes/${hidden.id}/attendance`)).error, "not-found");
    const csv = await app.inject({ method: "GET", url: `${x.base}/attendance.csv`, headers: { cookie: await login(x.boss.id) } });
    assert.match(csv.body, /"Amine";"[^"]+";"oui";"60";"non"/); assert.doesNotMatch(csv.body, /Outsider/);
  });

  test("one centre per class", async () => {
    const x = await centre(), y = await centre(); const [tp] = await sql`select email from profiles where id = ${x.t.profileId}`;
    await y.M("POST", `${y.base}/invite`, { role: "teacher", emails: [tp.email] });
    await x.T("POST", `/centre/invites/${(await x.T("GET", "/centre/me")).invites[0].id}`, { accept: true });
    const c = await seedClass({ tutorId: x.t.id });
    assert.deepEqual(await x.T("POST", `${x.base}/classes/${c.id}`, { on: true }), { ok: true });
    assert.equal((await x.T("POST", `${y.base}/classes/${c.id}`, { on: true })).error, "other-centre");
  });

  test("documents: opened by the centre's members, and by nobody else; closed with the pack, the switch, the teacher", async () => {
    const x = await centre(); const out = await seedProfile(), doc = await objectSeed(x.t.id, "private", null), other = await objectSeed(x.t.id, "private", null);
    const open = async (id: string, d = doc) => (await app.inject({ method: "GET", url: `/materials/${d}/file`, headers: { cookie: await login(id) } })).statusCode === 200;
    assert.equal(await open(x.s.id), false);
    assert.deepEqual(await x.T("POST", `${x.base}/materials/${doc}`, { on: true }), { ok: true });
    assert.equal((await x.S("POST", `${x.base}/materials/${other}`, { on: true })).error, "not-found");
    assert.deepEqual([await open(x.s.id), await open(x.boss.id), await open(out.id), await open(x.s.id, other)], [true, true, false, false]);
    assert.deepEqual((await x.S("GET", x.base)).view.documents.map((d: Res) => d.id), [doc]);
    delete process.env.CENTRE_SPACE_ENABLED; assert.equal(await open(x.s.id), false); process.env.CENTRE_SPACE_ENABLED = "1";
    await x.A("POST", `/admin/centres/${x.id}/pack`, { code: null, until: null });
    assert.equal(await open(x.s.id), false); assert.equal((await x.S("GET", x.base)).view, null); assert.equal((await x.T("GET", x.base)).view, null);
    assert.equal((await x.M("GET", x.base)).view.role, "manager"); assert.equal((await x.M("POST", `${x.base}/invite`, { role: "student", emails: [out.email] })).error, "no-pack");
    await x.A("POST", `/admin/centres/${x.id}/pack`, { code: "stage", until: inDays(5) }); assert.equal(await open(x.s.id), true);
    await sql`update materials set removed_at = now() where id = ${doc}`; assert.equal(await open(x.s.id), false);
    await sql`update materials set removed_at = null where id = ${doc}`;
    const teacher = (await x.M("GET", x.base)).view.members.find((m: Res) => m.role === "teacher");
    const next = await seedClass({ tutorId: x.t.id }), past = await seedClass({ tutorId: x.t.id });
    for (const c of [next, past]) await x.T("POST", `${x.base}/classes/${c.id}`, { on: true });
    await sql`update classes set scheduled_at = now() - interval '1 day' where id = ${past.id}`;
    assert.deepEqual(await x.M("POST", `${x.base}/members/${teacher.id}/remove`), { ok: true });
    assert.equal(await open(x.s.id), false); assert.equal((await x.T("GET", x.base)).error, "not-found");
    assert.deepEqual((await x.M("GET", x.base)).view.classes.map((c: Res) => c.id), [past.id]); // what was taught stays
  });

  test("every other account, at every door", async () => {
    const x = await centre(), y = await centre(); const c = await seedClass({ tutorId: x.t.id }); await x.T("POST", `${x.base}/classes/${c.id}`, { on: true });
    const member = (await x.M("GET", x.base)).view.members.find((m: Res) => m.role === "student").id;
    const manager: [("GET" | "POST"), string, unknown?][] = [["POST", "/invite", { role: "student", emails: ["a@b.tn"] }], ["POST", `/members/${member}/remove`, {}], ["GET", `/classes/${c.id}/attendance`]];
    for (const [name, W] of [["nobody", await as(null)], ["a stranger", await as((await seedProfile()).id)], ["another centre's manager", y.M], ["an admin", x.A], ["the student", x.S], ["the teacher", x.T]] as const) {
      for (const [m, u, b] of manager) assert.equal((await W(m, x.base + u, b)).error, "not-found", `${name} ${u}`);
      if (!["the student", "the teacher"].includes(name)) assert.equal((await W("GET", x.base)).error, "not-found", name);
    }
    for (const id of [x.s.id, x.t.profileId, y.boss.id]) assert.equal((await app.inject({ method: "GET", url: `${x.base}/attendance.csv`, headers: { cookie: await login(id) } })).statusCode, 403);
    assert.equal((await y.M("POST", `${y.base}/members/${member}/remove`)).error, "not-found"); // a member of ANOTHER centre
    for (const W of [x.M, x.S, await as(null)]) {
      assert.equal((await W("GET", "/admin/centres")).error, "forbidden"); assert.equal((await W("POST", "/admin/centres", { name: "Xx", city: "Yy", managerEmail: "a@b.tn" })).error, "forbidden");
      assert.equal((await W("POST", `/admin/centres/${x.id}/pack`, { code: "stage", until: inDays(9) })).error, "forbidden"); assert.equal((await W("POST", `/admin/centres/${x.id}/manager`, { email: "a@b.tn" })).error, "forbidden");
    }
    assert.equal((await x.M("POST", `${x.base}/leave`, { role: "manager" })).error, "last-manager"); assert.deepEqual(await x.S("POST", `${x.base}/leave`, { role: "student" }), { ok: true });
    assert.equal((await x.S("GET", x.base)).error, "not-found");
  });

  test("the pack: ten « fondateur » centres at most, an end date to come, every action in the log", async () => {
    const x = await centre({ pack: false }); const one = (until: string) => x.A("POST", `/admin/centres/${x.id}/pack`, { code: "fondateur", until });
    assert.equal((await one("2020-01-01")).error, "bad-date");
    const [{ n }] = await sql`select count(*)::int as n from centres where pack_code = 'fondateur'`;
    for (let i = n; i < 10; i++) { const [r] = await sql`insert into centres (name, city, pack_code, pack_until) values ('Plein', 'Tunis', 'fondateur', now()) returning id`; made.push(r.id); }
    assert.equal((await one(inDays(10))).error, "pack-full");
    await sql`delete from centres where name = 'Plein' and id = ${made[made.length - 1]}`;
    assert.deepEqual(await one(inDays(10)), { ok: true }); assert.deepEqual(await one(inDays(20)), { ok: true }); // its own place counts once
    const log = await sql`select action from admin_actions where subject_id = ${x.id} order by created_at`;
    assert.deepEqual(log.map((r) => r.action), ["centre.create", "centre.pack-on", "centre.pack-on"]);
  });

  test("an erased account leaves no address behind in a centre", async () => {
    const x = await centre(); await x.M("POST", `${x.base}/invite`, { role: "teacher", emails: [x.s.email] });
    assert.equal((await eraseAccount(db as never, x.s.id, { reason: "requested" })).outcome, "erased");
    assert.equal((await sql`select 1 from centre_members where email = ${x.s.email} or profile_id = ${x.s.id}`).length, 0);
  });
});
