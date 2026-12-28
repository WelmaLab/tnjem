import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, asc, eq, isNotNull, sql as raw, bookings, classes, noShowReports, notify, profiles, tutors } from "@tnajem/db";
import { isUuid, noShowReportable } from "@tnajem/shared";
import { classEndMs } from "@tnajem/shared/live";
import { db } from "../db";
import { requireAdmin } from "../lib/admin";
import { auditAdmin, auditAdminStrict } from "../lib/audit";
import { cancelClassForEveryone } from "../lib/class-cancel";
import { seatOpensClass } from "../lib/seat-access";
import { getSession } from "../lib/session";

/* « LE PROF N'EST PAS VENU » — pending-list · 2.

   POST /student/no-show        { bookingId }: a student who held the seat, from 15 min after
                                the start until 7 days after the end (cancellation.ts). One
                                report per student and class; sending it again changes nothing.
   GET  /admin/no-shows         admin: the classes with an open report, oldest first.
   POST /admin/no-shows/decide  admin: { classId, decision: "confirm" | "reject" }.

   A report decides nothing by itself. Confirmed, the class is cancelled for everyone by
   the one implementation (lib/class-cancel.ts): nobody owes anything, every paid seat is
   flagged for a full refund, a free first session is given back. */

const reportBody = z.object({ bookingId: z.string() });
const decideBody = z.object({ classId: z.string(), decision: z.enum(["confirm", "reject"]) });
const LIST_LIMIT = 200;

type Status = "open" | "confirmed" | "rejected";
export async function noShowOf(
  uid: string,
  c: { classId: string; startsAt: string; endsAt: string; held: boolean },
): Promise<{ canReport: boolean; status: Status | null }> {
  const [r] = await db.select({ status: noShowReports.status }).from(noShowReports)
    .where(and(eq(noShowReports.classId, c.classId), eq(noShowReports.studentId, uid))).limit(1);
  const status = (r?.status as Status | undefined) ?? null;
  return { status, canReport: status === null && c.held && noShowReportable({ startMs: Date.parse(c.startsAt), endMs: Date.parse(c.endsAt) }) };
}

export async function noShowRoutes(app: FastifyInstance) {
  app.post("/student/no-show", async (req) => {
    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const uid = session.profile.id;
    const parsed = reportBody.safeParse(req.body ?? {});
    if (!parsed.success || !isUuid(parsed.data.bookingId)) return { ok: false, error: "not-found" };
    const [row] = await db
      .select({
        studentId: bookings.studentId, status: bookings.status, paymentDueAt: bookings.paymentDueAt,
        classId: classes.id, title: classes.title, scheduledAt: classes.scheduledAt, durationMin: classes.durationMin,
        classStatus: classes.status, tutorProfileId: tutors.profileId,
      })
      .from(bookings)
      .innerJoin(classes, eq(classes.id, bookings.classId))
      .innerJoin(tutors, eq(tutors.id, classes.tutorId))
      .where(eq(bookings.id, parsed.data.bookingId))
      .limit(1);
    // Someone else's booking answers exactly like an unknown one.
    if (!row || row.studentId !== uid) return { ok: false, error: "not-found" };
    if (row.classStatus === "cancelled" || !seatOpensClass(row)) return { ok: false, error: "not-booked" };
    if (!noShowReportable({ startMs: new Date(row.scheduledAt).getTime(), endMs: classEndMs(row) })) return { ok: false, error: "not-now" };

    const made = await db.insert(noShowReports).values({ classId: row.classId, studentId: uid }).onConflictDoNothing().returning({ id: noShowReports.id });
    if (made.length === 0) return { ok: true, already: true };

    // The tutor hears once per class, the admins once per class to look at — not once per student.
    const [n] = await db.select({ all: raw<number>`count(*)::int`, open: raw<number>`count(*) filter (where ${noShowReports.status} = 'open')::int` }).from(noShowReports).where(eq(noShowReports.classId, row.classId));
    if (n.open === 1) {
      const params = { classTitle: row.title, at: new Date(row.scheduledAt).toISOString() };
      if (n.all === 1 && row.tutorProfileId) await notify(db, row.tutorProfileId, { key: "noShowReportedTutor", params, href: "/dashboard/classes" });
      const admins = await db.select({ id: profiles.id }).from(profiles).where(isNotNull(profiles.adminGrantedAt));
      for (const a of admins) await notify(db, a.id, { key: "noShowReportedAdmin", params, href: "/admin/absences" });
    }
    return { ok: true };
  });

  app.get("/admin/no-shows", async (req) => {
    const session = await requireAdmin(req);
    if (!session) return { ok: false, error: "forbidden" };
    await auditAdminStrict(session.profile.id, "no_shows.read", { kind: "no_shows", id: "list" }, `request ${req.id}`);
    const rows = await db
      .select({
        classId: classes.id,
        classTitle: classes.title,
        classAt: classes.scheduledAt,
        tutorName: tutors.fullName,
        reports: raw<number>`count(*)::int`,
        firstAt: raw<string>`min(${noShowReports.createdAt})`,
        // pending-list · 3: did the tutor enter the room? null = not through Tnajem.
        tutorJoinedAt: raw<string | null>`(select a.joined_at from class_attendance a where a.class_id = ${classes.id} and a.role = 'tutor')`,
        studentsJoined: raw<number>`(select count(*)::int from class_attendance a where a.class_id = ${classes.id} and a.role = 'student' and a.joined_at is not null)`,
        seats: raw<number>`(select count(*)::int from bookings b where b.class_id = ${classes.id} and coalesce(b.status, 'reserved') <> 'cancelled')`,
      })
      .from(noShowReports)
      .innerJoin(classes, eq(classes.id, noShowReports.classId))
      .innerJoin(tutors, eq(tutors.id, classes.tutorId))
      .where(eq(noShowReports.status, "open"))
      .groupBy(classes.id, tutors.id)
      .orderBy(asc(raw`min(${noShowReports.createdAt})`))
      .limit(LIST_LIMIT);
    return { ok: true, absences: rows.map((r) => ({ ...r, firstAt: new Date(r.firstAt).toISOString(), tutorJoinedAt: r.tutorJoinedAt ? new Date(r.tutorJoinedAt).toISOString() : null })) };
  });

  app.post("/admin/no-shows/decide", async (req) => {
    const session = await requireAdmin(req);
    if (!session) return { ok: false, error: "forbidden" };
    const parsed = decideBody.safeParse(req.body ?? {});
    if (!parsed.success || !isUuid(parsed.data.classId)) return { ok: false, error: "not-found" };
    const { classId, decision } = parsed.data;
    const [c] = await db.select({ id: classes.id, title: classes.title, scheduledAt: classes.scheduledAt, priceTnd: classes.priceTnd, tutorId: classes.tutorId })
      .from(classes).where(eq(classes.id, classId)).limit(1);
    if (!c) return { ok: false, error: "not-found" };

    // The first admin to decide takes the open reports; a second one finds none.
    const taken = await db.transaction(async (tx) => {
      const rows = await tx.update(noShowReports)
        .set({ status: decision === "confirm" ? "confirmed" : "rejected", decidedAt: raw`now()`, decidedBy: session.profile.id })
        .where(and(eq(noShowReports.classId, classId), eq(noShowReports.status, "open")))
        .returning({ studentId: noShowReports.studentId });
      if (rows.length) await auditAdmin(session.profile.id, `no_show.${decision}`, { kind: "class", id: classId }, `${rows.length} report(s)`, tx);
      return rows;
    });
    if (taken.length === 0) return { ok: false, error: "already-done" };

    if (decision === "reject") {
      for (const r of taken) await notify(db, r.studentId, { key: "noShowRejected", params: { classTitle: c.title, at: new Date(c.scheduledAt).toISOString() }, href: "/student/cours" });
      return { ok: true };
    }
    try {
      const cancelled = await cancelClassForEveryone(c, { actor: "system", actorProfileId: session.profile.id, reason: "tutor-no-show", notifyKey: "classTutorNoShow", mail: false });
      return { ok: true, cancelled };
    } catch (err) {
      // Nothing was cancelled: put the reports back so the admin can try again.
      await db.update(noShowReports).set({ status: "open", decidedAt: null, decidedBy: null }).where(and(eq(noShowReports.classId, classId), eq(noShowReports.status, "confirmed")));
      throw err;
    }
  });
}
