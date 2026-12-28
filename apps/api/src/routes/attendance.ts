import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, asc, eq, sql as raw, bookings, classAttendance, classes, profiles, tutors } from "@tnajem/db";
import { attendanceEditable, attendanceOf, attendanceOpen, isUuid, publicDisplayName, secondsInClass, type ClassAttendance } from "@tnajem/shared";
import { db } from "../db";
import { SEAT_OPENS_CLASS, seatOpensClass } from "../lib/seat-access";
import { getSession } from "../lib/session";

/* ATTENDANCE — pending-list · 3 (@tnajem/shared/attendance for what it can and cannot know).

   POST /classes/:id/attendance        { event: "join" | "seen" }: sent by the lobby. Behind the
                                       SAME gate as the room (the class's tutor, or a seat that
                                       opens it); outside the class's hours it records nothing.
   GET  /tutor/classes/:id/attendance  the tutor's own class: every booked student.
   POST /tutor/classes/:id/attendance  { studentId, status, minutes? }: the tutor's correction;
                                       status null goes back to what was recorded.

   Times are the server's. A student is shown to their tutor by first name, as everywhere. */

const eventBody = z.object({ event: z.enum(["join", "seen"]) });
const markBody = z.object({
  studentId: z.string(),
  status: z.enum(["present", "absent"]).nullable(),
  minutes: z.number().int().min(0).max(1440).nullable().optional(),
});

async function ownClass(classId: string, uid: string) {
  if (!isUuid(classId)) return null;
  const [c] = await db.select({ c: classes }).from(classes).innerJoin(tutors, eq(tutors.id, classes.tutorId))
    .where(and(eq(classes.id, classId), eq(tutors.profileId, uid))).limit(1);
  return c?.c ?? null;
}

/** One student's attendance of one class, as shown to them; null when nothing was recorded. */
export async function myAttendance(uid: string, classId: string): Promise<{ present: boolean; minutes: number | null } | null> {
  const [a] = await db.select().from(classAttendance).where(and(eq(classAttendance.classId, classId), eq(classAttendance.profileId, uid))).limit(1);
  if (!a || (!a.joinedAt && !a.tutorStatus)) return null;
  const { present, minutes } = attendanceOf({ joinedAt: a.joinedAt?.toISOString() ?? null, seconds: a.seconds, tutorStatus: a.tutorStatus as "present" | "absent" | null, tutorMinutes: a.tutorMinutes });
  return { present, minutes };
}

export async function attendanceRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string } }>("/classes/:id/attendance", async (req) => {
    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const uid = session.profile.id;
    const parsed = eventBody.safeParse(req.body ?? {});
    if (!parsed.success || !isUuid(req.params.id)) return { ok: false, error: "not-found" };
    const [cls] = await db.select({ id: classes.id, status: classes.status, scheduledAt: classes.scheduledAt, durationMin: classes.durationMin, tutorProfileId: tutors.profileId })
      .from(classes).innerJoin(tutors, eq(tutors.id, classes.tutorId)).where(eq(classes.id, req.params.id)).limit(1);
    if (!cls || cls.status === "cancelled") return { ok: false, error: "not-found" };
    const isTutor = cls.tutorProfileId === uid;
    if (!isTutor) {
      const [bk] = await db.select().from(bookings).where(and(eq(bookings.classId, cls.id), eq(bookings.studentId, uid))).limit(1);
      if (!seatOpensClass(bk)) return { ok: false, error: "not-booked" };
    }
    const now = new Date();
    if (!attendanceOpen(cls, now.getTime())) return { ok: true, recorded: false };

    if (parsed.data.event === "join") {
      // First entry kept; entering again only restarts the clock.
      await db.insert(classAttendance)
        .values({ classId: cls.id, profileId: uid, role: isTutor ? "tutor" : "student", joinedAt: now, lastSeenAt: now })
        .onConflictDoUpdate({
          target: [classAttendance.classId, classAttendance.profileId],
          set: { joinedAt: raw`coalesce(${classAttendance.joinedAt}, excluded.joined_at)`, lastSeenAt: now },
        });
      return { ok: true, recorded: true };
    }
    /* « Still here »: the page stayed open since it was last heard. A phone puts it to sleep
       while the room is in front, so a long gap counts too — clipped to the class's hours.
       The row is locked: two tabs never count the same minute twice. */
    const recorded = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(classAttendance)
        .where(and(eq(classAttendance.classId, cls.id), eq(classAttendance.profileId, uid))).for("update");
      if (!a?.joinedAt || !a.lastSeenAt) return false;
      await tx.update(classAttendance)
        .set({ lastSeenAt: now, seconds: a.seconds + secondsInClass(cls, a.lastSeenAt.getTime(), now.getTime()) })
        .where(eq(classAttendance.id, a.id));
      return true;
    });
    return { ok: true, recorded };
  });

  app.get<{ Params: { id: string } }>("/tutor/classes/:id/attendance", async (req) => {
    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const c = await ownClass(req.params.id, session.profile.id);
    if (!c) return { ok: false, error: "not-found" };
    const [rows, [mine]] = await Promise.all([
      db.select({ studentId: bookings.studentId, name: profiles.fullName, joinedAt: classAttendance.joinedAt, seconds: classAttendance.seconds, tutorStatus: classAttendance.tutorStatus, tutorMinutes: classAttendance.tutorMinutes })
        .from(bookings)
        .innerJoin(profiles, eq(profiles.id, bookings.studentId))
        .leftJoin(classAttendance, and(eq(classAttendance.classId, bookings.classId), eq(classAttendance.profileId, bookings.studentId)))
        .where(and(eq(bookings.classId, c.id), SEAT_OPENS_CLASS))
        .orderBy(asc(bookings.createdAt)),
      db.select({ joinedAt: classAttendance.joinedAt }).from(classAttendance)
        .where(and(eq(classAttendance.classId, c.id), eq(classAttendance.profileId, session.profile.id))),
    ]);
    const now = Date.now();
    const attendance: ClassAttendance = {
      classId: c.id, title: c.title, startsAt: new Date(c.scheduledAt).toISOString(), durationMin: c.durationMin ?? 90,
      tutorJoinedAt: mine?.joinedAt?.toISOString() ?? null,
      started: now >= new Date(c.scheduledAt).getTime(),
      editable: c.status !== "cancelled" && attendanceEditable(c, now),
      students: rows.map((r) => {
        const joinedAt = r.joinedAt?.toISOString() ?? null;
        return {
          studentId: r.studentId, name: publicDisplayName(r.name) ?? "—", joinedAt,
          ...attendanceOf({ joinedAt, seconds: r.seconds ?? 0, tutorStatus: r.tutorStatus as "present" | "absent" | null, tutorMinutes: r.tutorMinutes }),
        };
      }),
    };
    return { ok: true, attendance };
  });

  app.post<{ Params: { id: string } }>("/tutor/classes/:id/attendance", async (req) => {
    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const parsed = markBody.safeParse(req.body ?? {});
    if (!parsed.success || !isUuid(parsed.data.studentId)) return { ok: false, error: "bad-request" };
    const c = await ownClass(req.params.id, session.profile.id);
    if (!c) return { ok: false, error: "not-found" };
    if (c.status === "cancelled" || !attendanceEditable(c)) return { ok: false, error: "not-now" };
    const { studentId, status, minutes } = parsed.data;
    const [bk] = await db.select().from(bookings).where(and(eq(bookings.classId, c.id), eq(bookings.studentId, studentId))).limit(1);
    if (!seatOpensClass(bk)) return { ok: false, error: "not-booked" };
    const mark = { tutorStatus: status, tutorMinutes: status === "present" ? minutes ?? null : null, correctedAt: status ? new Date() : null };
    await db.insert(classAttendance).values({ classId: c.id, profileId: studentId, role: "student", ...mark })
      .onConflictDoUpdate({ target: [classAttendance.classId, classAttendance.profileId], set: mark });
    return { ok: true };
  });
}
