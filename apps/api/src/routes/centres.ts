import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { and, asc, desc, eq, gt, inArray, isNull, sql as raw, centreClasses, centreMaterials, centreMembers, centres, classes, materials, notify, profiles, tutors } from "@tnajem/db";
import {
  attendanceOf, CENTRE_INVITE_DAYS, CENTRE_LIMITS, CENTRE_PACKS, centrePackActive, centreSpaceEnabled, isAdult, isUuid, publicDisplayName, splitEmails,
  type AdminCentre, type CentreAttendance, type CentreClass, type CentreDoc, type CentreInvite, type CentreMemberStatus, type CentreRole, type CentreSpaceRef, type CentreView,
} from "@tnajem/shared";
import { db } from "../db";
import { requireAdmin } from "../lib/admin";
import { auditAdmin, auditAdminStrict } from "../lib/audit";
import { TEACHES } from "../lib/centre-access";
import { sendCentreInvites } from "../lib/centre-invite-mail";
import { csvFile } from "../lib/csv";
import { parseBody } from "../lib/parse-body";
import { checkRateLimit } from "../lib/rate-limit";
import { getSession, type Session } from "../lib/session";

/* THE CENTRE SPACE — pending-list · 9 (@tnajem/shared/centre-space says what it is).

   Every route answers 404 while CENTRE_SPACE_ENABLED is off. Every read and write starts
   from an ACTIVE membership of THAT centre, in the role the route needs; anything else is
   « not-found », so an id tells nothing. While the pack does not run a manager still reads
   their numbers, and nothing else moves.

   Nobody is ever put in a centre: a manager invites an ADDRESS, and only the account that
   signs in with it can accept. The answer to an invitation is the same whether or not the
   address has an account. */

const NOT_FOUND = { ok: false as const, error: "not-found" };
const NO_SESSION = { ok: false as const, error: "not-authenticated" };
type Q = Pick<typeof db, "insert" | "select" | "update" | "delete" | "execute">;
type Centre = typeof centres.$inferSelect;
type R = Record<string, unknown>;

const inviteBody = z.object({ role: z.enum(["teacher", "student"]), emails: z.array(z.string().max(254)).min(1).max(CENTRE_LIMITS.invitesPerCall) });
const onBody = z.object({ on: z.boolean() });
const createBody = z.object({
  name: z.string().trim().min(2).max(CENTRE_LIMITS.name), city: z.string().trim().min(2).max(CENTRE_LIMITS.city),
  managerEmail: z.string().max(254),
});
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const packBody = z.object({ code: z.enum(CENTRE_PACKS.map((p) => p.code) as [string, ...string[]]).nullable(), until: day.nullable() });

const iso = (d: Date | string) => new Date(d).toISOString();
const packState = (c: Pick<Centre, "packCode" | "packUntil">) => ({ code: c.packCode, until: c.packUntil ? iso(c.packUntil) : null, active: centrePackActive(c) });
const emailOf = (s: Session) => s.profile.email?.toLowerCase() ?? null;

async function memberOf(req: FastifyRequest, centreId: string): Promise<{ session: Session; centre: Centre; roles: CentreRole[]; active: boolean } | null> {
  const session = await getSession(req);
  if (!session || !isUuid(centreId)) return null;
  const rows = await db.select({ c: centres, role: centreMembers.role }).from(centreMembers).innerJoin(centres, eq(centres.id, centreMembers.centreId))
    .where(and(eq(centreMembers.centreId, centreId), eq(centreMembers.profileId, session.profile.id), eq(centreMembers.status, "active")));
  if (!rows.length) return null;
  return { session, centre: rows[0].c, roles: rows.map((r) => r.role as CentreRole), active: centrePackActive(rows[0].c) };
}

/** A teacher who leaves takes their documents and coming classes with them; what was
    already taught stays in the centre's record. */
async function detachTeacher(q: Q, centreId: string, profileId: string): Promise<void> {
  const own = raw`(select t.id from tutors t where t.profile_id = ${profileId})`;
  await q.delete(centreMaterials).where(and(eq(centreMaterials.centreId, centreId), raw`${centreMaterials.materialId} in (select m.id from materials m where m.tutor_id in ${own})`));
  await q.delete(centreClasses).where(and(eq(centreClasses.centreId, centreId), raw`${centreClasses.classId} in (select c.id from classes c where c.scheduled_at > now() and c.tutor_id in ${own})`));
}

/** Writes the invitations; returns the addresses to e-mail (new, or not e-mailed for a day). */
async function invite(q: Q, centreId: string, role: CentreRole, emails: string[]): Promise<string[]> {
  const rows = await q.insert(centreMembers).values(emails.map((email) => ({ centreId, role, email })))
    .onConflictDoUpdate({
      target: [centreMembers.centreId, centreMembers.email, centreMembers.role],
      set: { status: "invited", profileId: null, answeredAt: null, invitedAt: raw`now()` },
      // Not over an active member, not over a refusal, and not twice in a day.
      setWhere: raw`${centreMembers.status} in ('invited','removed') and ${centreMembers.invitedAt} < now() - interval '1 day'`,
    })
    .returning({ email: centreMembers.email });
  return rows.map((r) => r.email);
}

/** The e-mail, and the bell of whoever already has an account. */
async function announce(centre: { id: string; name: string }, role: CentreRole, emails: string[]): Promise<void> {
  if (!emails.length) return;
  sendCentreInvites(centre.id, centre.name, role, emails);
  const known = await db.select({ id: profiles.id }).from(profiles).where(inArray(raw`lower(${profiles.email})`, emails));
  for (const p of known) await notify(db, p.id, { key: "centreInvite", params: { centreName: centre.name, role }, href: "/espace-centre" });
}

const SEAT = raw`coalesce(b.status, 'reserved') <> 'cancelled' and not (b.status = 'reserved' and b.payment_due_at is not null)`;
const PRESENT = raw`coalesce(a.tutor_status = 'present', a.joined_at is not null, false)`;
const OURS = raw`exists (select 1 from centre_members sm where sm.centre_id = cc.centre_id and sm.role = 'student' and sm.status = 'active' and sm.profile_id = b.student_id)`;

async function centreClassRows(centreId: string): Promise<CentreClass[]> {
  const rows = await db.execute(raw`select c.id, c.title, c.scheduled_at, coalesce(nullif(c.duration_min, 0), 90) as duration_min, t.full_name,
      count(b.id)::int as booked, count(b.id) filter (where ${OURS})::int as ours, count(b.id) filter (where ${OURS} and ${PRESENT})::int as present
    from centre_classes cc join classes c on c.id = cc.class_id join tutors t on t.id = c.tutor_id
    left join bookings b on b.class_id = c.id and ${SEAT}
    left join class_attendance a on a.class_id = c.id and a.profile_id = b.student_id
    where cc.centre_id = ${centreId}::uuid and coalesce(c.status, 'scheduled') <> 'cancelled'
    group by c.id, t.full_name order by c.scheduled_at desc limit 500`);
  return (rows as unknown as R[]).map((r) => {
    const start = new Date(r.scheduled_at as string).getTime(), durationMin = Number(r.duration_min);
    return {
      id: r.id as string, title: r.title as string, startsAt: iso(r.scheduled_at as string), durationMin, teacher: publicDisplayName(r.full_name as string) ?? "—",
      ended: start + durationMin * 60_000 <= Date.now(), booked: Number(r.booked), ours: Number(r.ours), present: Number(r.present),
    };
  });
}

async function centreDocs(centreId: string): Promise<CentreDoc[]> {
  const rows = await db.select({ id: materials.id, title: materials.title, kind: materials.kind, youtubeId: materials.youtubeId, teacher: tutors.fullName })
    .from(centreMaterials).innerJoin(centres, eq(centres.id, centreMaterials.centreId))
    .innerJoin(materials, eq(materials.id, centreMaterials.materialId)).innerJoin(tutors, eq(tutors.id, materials.tutorId))
    .where(and(eq(centreMaterials.centreId, centreId), isNull(materials.removedAt), TEACHES(raw`${materials.tutorId}`)))
    .orderBy(desc(centreMaterials.createdAt)).limit(500);
  return rows.map((r) => ({ ...r, teacher: publicDisplayName(r.teacher) ?? "—" }));
}

type AttRow = { classId: string; title: string; at: string; ours: boolean; name: string | null; email: string; present: boolean; minutes: number | null; corrected: boolean };
async function attendanceRows(centreId: string, classId: string | null): Promise<AttRow[]> {
  const rows = await db.execute(raw`select c.id, c.title, c.scheduled_at, ${OURS} as ours, p.full_name, p.email, a.joined_at, a.seconds, a.tutor_status, a.tutor_minutes
    from centre_classes cc join classes c on c.id = cc.class_id join bookings b on b.class_id = c.id and ${SEAT} join profiles p on p.id = b.student_id
    left join class_attendance a on a.class_id = c.id and a.profile_id = b.student_id
    where cc.centre_id = ${centreId}::uuid and coalesce(c.status, 'scheduled') <> 'cancelled' ${classId ? raw`and c.id = ${classId}::uuid` : raw``}
    order by c.scheduled_at, b.created_at limit 20000`);
  return (rows as unknown as R[]).map((r) => {
    const a = attendanceOf({ joinedAt: r.joined_at ? iso(r.joined_at as string) : null, seconds: Number(r.seconds ?? 0), tutorStatus: (r.tutor_status ?? null) as "present" | "absent" | null, tutorMinutes: r.tutor_minutes == null ? null : Number(r.tutor_minutes) });
    return { classId: r.id as string, title: r.title as string, at: iso(r.scheduled_at as string), ours: Boolean(r.ours), name: publicDisplayName(r.full_name as string | null) ?? null, email: (r.email as string) ?? "", ...a };
  });
}

export async function centreRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", async (_req, reply) => {
    if (!centreSpaceEnabled()) return reply.code(404).send(NOT_FOUND);
  });

  /* ── mine: invitations waiting, and the centres I am in ───────────────────── */
  app.get("/centre/me", async (req) => {
    const session = await getSession(req);
    if (!session) return NO_SESSION;
    const email = emailOf(session);
    const [inv, mine] = await Promise.all([
      email ? db.select({ id: centreMembers.id, role: centreMembers.role, centreName: centres.name, city: centres.city })
        .from(centreMembers).innerJoin(centres, eq(centres.id, centreMembers.centreId))
        .where(and(eq(centreMembers.email, email), eq(centreMembers.status, "invited"), gt(centreMembers.invitedAt, raw`now() - ${CENTRE_INVITE_DAYS} * interval '1 day'`)))
        .orderBy(asc(centreMembers.invitedAt)).limit(50) : [],
      db.select({ c: centres, role: centreMembers.role }).from(centreMembers).innerJoin(centres, eq(centres.id, centreMembers.centreId))
        .where(and(eq(centreMembers.profileId, session.profile.id), eq(centreMembers.status, "active"))).orderBy(asc(centres.name)).limit(50),
    ]);
    return {
      ok: true, isTutor: session.profile.role === "tutor",
      invites: inv as CentreInvite[],
      spaces: mine.map(({ c, role }): CentreSpaceRef => ({ id: c.id, name: c.name, city: c.city, role: role as CentreRole, pack: packState(c) })),
    };
  });

  app.post<{ Params: { id: string } }>("/centre/invites/:id", async (req) => {
    const session = await getSession(req);
    if (!session) return NO_SESSION;
    const body = z.object({ accept: z.boolean() }).safeParse(req.body ?? {});
    const email = emailOf(session);
    if (!body.success || !isUuid(req.params.id) || !email) return NOT_FOUND;
    const mine = and(eq(centreMembers.id, req.params.id), eq(centreMembers.email, email), eq(centreMembers.status, "invited"), gt(centreMembers.invitedAt, raw`now() - ${CENTRE_INVITE_DAYS} * interval '1 day'`));
    const [row] = await db.select().from(centreMembers).where(mine).limit(1);
    if (!row) return NOT_FOUND;
    if (body.data.accept && row.role === "teacher") {
      const [t] = await db.select({ id: tutors.id }).from(tutors).where(eq(tutors.profileId, session.profile.id)).limit(1);
      if (!t) return { ok: false, error: "not-a-tutor" };
    }
    /* A centre shows a manager a student's first name, address and attendance. No parent has
       agreed to that for a minor (the consent text does not say it), so: adults only. */
    if (body.data.accept && row.role === "student" && !isAdult(session.profile.birthYear, session.profile.birthMonth)) return { ok: false, error: "adults-only" };
    const done = await db.update(centreMembers)
      .set({ status: body.data.accept ? "active" : "declined", profileId: body.data.accept ? session.profile.id : null, answeredAt: new Date() })
      .where(mine).returning({ id: centreMembers.id });
    return done.length ? { ok: true } : NOT_FOUND;
  });

  /* ── one centre, as each role sees it ─────────────────────────────────────── */
  app.get<{ Params: { id: string }; Querystring: { as?: string } }>("/centre/:id", async (req) => {
    const m = await memberOf(req, req.params.id);
    if (!m) return NOT_FOUND;
    const role = m.roles.find((r) => r === req.query.as) ?? m.roles[0];
    const centre: CentreSpaceRef = { id: m.centre.id, name: m.centre.name, city: m.centre.city, role, pack: packState(m.centre) };
    if (role === "manager") {
      const [people, cls, documents] = await Promise.all([
        db.select({ m: centreMembers, name: profiles.fullName }).from(centreMembers).leftJoin(profiles, eq(profiles.id, centreMembers.profileId))
          .where(and(eq(centreMembers.centreId, m.centre.id), raw`${centreMembers.status} <> 'removed'`)).orderBy(asc(centreMembers.invitedAt)).limit(5000),
        centreClassRows(m.centre.id), centreDocs(m.centre.id),
      ]);
      const active = (r: CentreRole) => people.filter((p) => p.m.role === r && p.m.status === "active").length;
      const past = cls.filter((c) => c.ended);
      const view: CentreView = {
        role, classes: cls, documents,
        members: people.map((p) => ({ id: p.m.id, role: p.m.role as CentreRole, status: p.m.status as CentreMemberStatus, email: p.m.email, name: publicDisplayName(p.name) ?? null, at: iso(p.m.answeredAt ?? p.m.invitedAt) })),
        stats: {
          teachers: active("teacher"), students: active("student"), upcoming: cls.length - past.length, taught: past.filter((c) => c.booked > 0).length,
          booked: past.reduce((n, c) => n + c.ours, 0), present: past.reduce((n, c) => n + c.present, 0),
        },
      };
      return { ok: true, centre, view };
    }
    if (!m.active) return { ok: true, centre, view: null };
    if (role === "teacher") {
      const own = eq(tutors.profileId, m.session.profile.id);
      const [cls, docs] = await Promise.all([
        db.select({ id: classes.id, title: classes.title, at: classes.scheduledAt, centreId: centreClasses.centreId }).from(classes)
          .innerJoin(tutors, eq(tutors.id, classes.tutorId)).leftJoin(centreClasses, eq(centreClasses.classId, classes.id))
          .where(and(own, gt(classes.scheduledAt, raw`now()`), raw`coalesce(${classes.status}, 'scheduled') <> 'cancelled'`)).orderBy(asc(classes.scheduledAt)).limit(200),
        db.select({ id: materials.id, title: materials.title, kind: materials.kind, on: centreMaterials.centreId }).from(materials)
          .innerJoin(tutors, eq(tutors.id, materials.tutorId)).leftJoin(centreMaterials, and(eq(centreMaterials.materialId, materials.id), eq(centreMaterials.centreId, m.centre.id)))
          .where(and(own, isNull(materials.removedAt))).orderBy(desc(materials.createdAt)).limit(200),
      ]);
      const view: CentreView = {
        role,
        classes: cls.map((c) => ({ id: c.id, title: c.title, startsAt: iso(c.at), on: c.centreId === m.centre.id, elsewhere: c.centreId !== null && c.centreId !== m.centre.id })),
        documents: docs.map((d) => ({ id: d.id, title: d.title, kind: d.kind, on: d.on !== null })),
      };
      return { ok: true, centre, view };
    }
    const [cls, documents] = await Promise.all([centreClassRows(m.centre.id), centreDocs(m.centre.id)]);
    const view: CentreView = { role, documents, classes: cls.filter((c) => !c.ended).reverse().map((c) => ({ id: c.id, title: c.title, startsAt: c.startsAt, teacher: c.teacher })) };
    return { ok: true, centre, view };
  });

  app.post<{ Params: { id: string } }>("/centre/:id/leave", async (req) => {
    const m = await memberOf(req, req.params.id);
    const role = (req.body as { role?: unknown } | null)?.role;
    if (!m || !m.roles.some((r) => r === role)) return NOT_FOUND;
    return db.transaction(async (tx) => {
      if (role === "manager") {
        await tx.select({ id: centres.id }).from(centres).where(eq(centres.id, m.centre.id)).for("update"); // two managers leaving at once
        const [{ n }] = await tx.select({ n: raw<number>`count(*)::int` }).from(centreMembers)
          .where(and(eq(centreMembers.centreId, m.centre.id), eq(centreMembers.role, "manager"), eq(centreMembers.status, "active")));
        if (n < 2) return { ok: false, error: "last-manager" };
      }
      if (role === "teacher") await detachTeacher(tx, m.centre.id, m.session.profile.id);
      await tx.update(centreMembers).set({ status: "removed", profileId: null, answeredAt: new Date() })
        .where(and(eq(centreMembers.centreId, m.centre.id), eq(centreMembers.profileId, m.session.profile.id), eq(centreMembers.role, role as string)));
      return { ok: true };
    });
  });

  /* ── the manager ──────────────────────────────────────────────────────────── */
  app.post<{ Params: { id: string } }>("/centre/:id/invite", async (req, reply) => {
    const parsed = parseBody(inviteBody, req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ ok: false, error: "bad-request" });
    const m = await memberOf(req, req.params.id);
    if (!m?.roles.includes("manager")) return NOT_FOUND;
    if (!m.active) return { ok: false, error: "no-pack" };
    const { emails, bad } = splitEmails(parsed.data.emails.join(" "));
    if (bad.length || !emails.length) return { ok: false, error: "invalid-email", bad: bad.slice(0, 5) };
    for (let i = 0; i < emails.length; i++) {
      const rl = await checkRateLimit(`centre-invite:${m.centre.id}`, CENTRE_LIMITS.invitesPerDay, 86_400_000);
      if (!rl.ok) return { ok: false, error: "rate-limited" };
    }
    const sent = await invite(db, m.centre.id, parsed.data.role, emails);
    await announce(m.centre, parsed.data.role, sent);
    // `skipped`: already a member, refused, or invited less than a day ago. Never « has an account ».
    return { ok: true, sent: sent.length, skipped: emails.length - sent.length };
  });

  app.post<{ Params: { id: string; memberId: string } }>("/centre/:id/members/:memberId/remove", async (req) => {
    const m = await memberOf(req, req.params.id);
    if (!m?.roles.includes("manager") || !isUuid(req.params.memberId)) return NOT_FOUND;
    return db.transaction(async (tx) => {
      const [row] = await tx.select().from(centreMembers).where(and(eq(centreMembers.id, req.params.memberId), eq(centreMembers.centreId, m.centre.id))).for("update");
      if (!row || row.role === "manager" || row.status === "removed") return NOT_FOUND;
      if (row.role === "teacher" && row.profileId) await detachTeacher(tx, m.centre.id, row.profileId);
      await tx.update(centreMembers).set({ status: "removed", profileId: null, answeredAt: new Date() }).where(eq(centreMembers.id, row.id));
      return { ok: true };
    });
  });

  app.get<{ Params: { id: string; classId: string } }>("/centre/:id/classes/:classId/attendance", async (req) => {
    const m = await memberOf(req, req.params.id);
    if (!m?.roles.includes("manager") || !isUuid(req.params.classId)) return NOT_FOUND;
    const [c] = await db.select({ id: classes.id, title: classes.title, at: classes.scheduledAt }).from(centreClasses).innerJoin(classes, eq(classes.id, centreClasses.classId))
      .where(and(eq(centreClasses.centreId, m.centre.id), eq(classes.id, req.params.classId))).limit(1);
    if (!c) return NOT_FOUND;
    const rows = await attendanceRows(m.centre.id, c.id);
    const attendance: CentreAttendance = {
      classId: c.id, title: c.title, startsAt: iso(c.at), others: rows.filter((r) => !r.ours).length,
      students: rows.filter((r) => r.ours).map((r) => ({ name: r.name ?? "—", email: r.email, present: r.present, minutes: r.minutes, corrected: r.corrected })),
    };
    return { ok: true, attendance };
  });

  app.get<{ Params: { id: string } }>("/centre/:id/attendance.csv", async (req, reply) => {
    const m = await memberOf(req, req.params.id);
    if (!m?.roles.includes("manager")) return reply.code(403).send({ ok: false, error: "forbidden" });
    const rows = (await attendanceRows(m.centre.id, null)).filter((r) => r.ours && new Date(r.at).getTime() <= Date.now());
    return reply.header("content-type", "text/csv; charset=utf-8").header("cache-control", "private, no-store")
      .header("content-disposition", `attachment; filename="tnajem-centre-presence-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send(csvFile<AttRow>([["séance", (r) => r.title], ["date", (r) => r.at], ["élève", (r) => r.name], ["email", (r) => r.email], ["présent", (r) => (r.present ? "oui" : "non")], ["minutes", (r) => r.minutes], ["corrigé_par_le_prof", (r) => (r.corrected ? "oui" : "non")]], rows));
  });

  /* ── the teacher: what is given to the centre ─────────────────────────────── */
  app.post<{ Params: { id: string; classId: string } }>("/centre/:id/classes/:classId", async (req) => {
    const m = await memberOf(req, req.params.id);
    const body = onBody.safeParse(req.body ?? {});
    if (!m?.roles.includes("teacher") || !body.success || !isUuid(req.params.classId)) return NOT_FOUND;
    if (!m.active) return { ok: false, error: "no-pack" };
    const [c] = await db.select({ id: classes.id, at: classes.scheduledAt }).from(classes).innerJoin(tutors, eq(tutors.id, classes.tutorId))
      .where(and(eq(classes.id, req.params.classId), eq(tutors.profileId, m.session.profile.id))).limit(1);
    if (!c) return NOT_FOUND;
    if (new Date(c.at).getTime() <= Date.now()) return { ok: false, error: "not-now" };
    if (!body.data.on) {
      await db.delete(centreClasses).where(and(eq(centreClasses.classId, c.id), eq(centreClasses.centreId, m.centre.id)));
      return { ok: true };
    }
    await db.insert(centreClasses).values({ classId: c.id, centreId: m.centre.id }).onConflictDoNothing();
    const [now] = await db.select({ id: centreClasses.centreId }).from(centreClasses).where(eq(centreClasses.classId, c.id));
    return now?.id === m.centre.id ? { ok: true } : { ok: false, error: "other-centre" };
  });

  app.post<{ Params: { id: string; materialId: string } }>("/centre/:id/materials/:materialId", async (req) => {
    const m = await memberOf(req, req.params.id);
    const body = onBody.safeParse(req.body ?? {});
    if (!m?.roles.includes("teacher") || !body.success || !isUuid(req.params.materialId)) return NOT_FOUND;
    if (!m.active) return { ok: false, error: "no-pack" };
    const [d] = await db.select({ id: materials.id }).from(materials).innerJoin(tutors, eq(tutors.id, materials.tutorId))
      .where(and(eq(materials.id, req.params.materialId), eq(tutors.profileId, m.session.profile.id), isNull(materials.removedAt))).limit(1);
    if (!d) return NOT_FOUND;
    if (body.data.on) await db.insert(centreMaterials).values({ centreId: m.centre.id, materialId: d.id }).onConflictDoNothing();
    else await db.delete(centreMaterials).where(and(eq(centreMaterials.centreId, m.centre.id), eq(centreMaterials.materialId, d.id)));
    return { ok: true };
  });

  /* ── the admin: create a centre, switch its pack on and off ───────────────── */
  app.get("/admin/centres", async (req) => {
    const admin = await requireAdmin(req);
    if (!admin) return { ok: false, error: "forbidden" };
    await auditAdminStrict(admin.profile.id, "centres.view", { kind: "centre", id: "all" });
    const [rows, people, cls] = await Promise.all([
      db.select().from(centres).orderBy(desc(centres.createdAt)).limit(500),
      db.select({ centreId: centreMembers.centreId, role: centreMembers.role, status: centreMembers.status, email: centreMembers.email }).from(centreMembers).where(raw`${centreMembers.status} <> 'removed'`),
      db.select({ centreId: centreClasses.centreId, n: raw<number>`count(*)::int` }).from(centreClasses).groupBy(centreClasses.centreId),
    ]);
    const list: AdminCentre[] = rows.map((c) => {
      const mine = people.filter((p) => p.centreId === c.id);
      const n = (r: CentreRole) => mine.filter((p) => p.role === r && p.status === "active").length;
      return {
        id: c.id, name: c.name, city: c.city, createdAt: iso(c.createdAt), pack: packState(c), teachers: n("teacher"), students: n("student"), classes: cls.find((x) => x.centreId === c.id)?.n ?? 0,
        managers: mine.filter((p) => p.role === "manager").map((p) => ({ email: p.email, status: p.status as CentreMemberStatus })),
      };
    });
    return { ok: true, centres: list };
  });

  app.post("/admin/centres", async (req) => {
    const admin = await requireAdmin(req);
    if (!admin) return { ok: false, error: "forbidden" };
    const body = createBody.safeParse(req.body ?? {});
    if (!body.success) return { ok: false, error: "bad-request" };
    const { emails, bad } = splitEmails(body.data.managerEmail);
    if (bad.length || emails.length !== 1) return { ok: false, error: "invalid-email" };
    const c = await db.transaction(async (tx) => {
      const [row] = await tx.insert(centres).values({ name: body.data.name, city: body.data.city }).returning();
      await invite(tx, row.id, "manager", emails);
      await auditAdmin(admin.profile.id, "centre.create", { kind: "centre", id: row.id }, null, tx);
      return row;
    });
    await announce(c, "manager", emails);
    return { ok: true, id: c.id };
  });

  app.post<{ Params: { id: string } }>("/admin/centres/:id/manager", async (req) => {
    const admin = await requireAdmin(req);
    if (!admin) return { ok: false, error: "forbidden" };
    const { emails, bad } = splitEmails(String((req.body as { email?: unknown } | null)?.email ?? "").slice(0, 254));
    if (bad.length || emails.length !== 1) return { ok: false, error: "invalid-email" };
    const [c] = isUuid(req.params.id) ? await db.select().from(centres).where(eq(centres.id, req.params.id)).limit(1) : [];
    if (!c) return NOT_FOUND;
    const send = await db.transaction(async (tx) => {
      const out = await invite(tx, c.id, "manager", emails);
      await auditAdmin(admin.profile.id, "centre.manager-invite", { kind: "centre", id: c.id }, null, tx);
      return out;
    });
    await announce(c, "manager", send);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/admin/centres/:id/pack", async (req) => {
    const admin = await requireAdmin(req);
    if (!admin) return { ok: false, error: "forbidden" };
    const body = packBody.safeParse(req.body ?? {});
    if (!body.success || !isUuid(req.params.id)) return { ok: false, error: "bad-request" };
    const { code, until } = body.data;
    const end = until ? new Date(`${until}T23:59:59+01:00`) : null; // the last day counts, Tunis time
    if (code && (!end || Number.isNaN(end.getTime()) || end.getTime() <= Date.now())) return { ok: false, error: "bad-date" };
    return db.transaction(async (tx) => {
      await tx.execute(raw`select pg_advisory_xact_lock(hashtext('centre-pack'))`); // « 10 centres seulement » holds under two admins
      const [c] = await tx.select().from(centres).where(eq(centres.id, req.params.id)).limit(1);
      if (!c) return NOT_FOUND;
      if (!code) {
        await tx.update(centres).set({ packUntil: c.packCode ? new Date() : null }).where(eq(centres.id, c.id));
      } else {
        const cap = CENTRE_PACKS.find((p) => p.code === code)?.maxCentres;
        if (cap && c.packCode !== code) {
          const [{ n }] = await tx.select({ n: raw<number>`count(*)::int` }).from(centres).where(eq(centres.packCode, code));
          if (n >= cap) return { ok: false, error: "pack-full" };
        }
        await tx.update(centres).set({ packCode: code, packUntil: end, packFrom: centrePackActive(c) && c.packCode === code ? c.packFrom : new Date() }).where(eq(centres.id, c.id));
      }
      await auditAdmin(admin.profile.id, code ? "centre.pack-on" : "centre.pack-off", { kind: "centre", id: c.id }, code ? `${code} → ${until}` : null, tx);
      return { ok: true };
    });
  });
}
