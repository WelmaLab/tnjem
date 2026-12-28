import { classEndMs } from "./live";

/* ATTENDANCE — pending-list · 3. What Tnajem can honestly know.

   The room is an outside link, so Tnajem sees one thing: « Entrer dans la classe » was
   pressed on /live/<id>, and that page is still open. From it: when the person entered,
   and an ESTIMATE of how long they stayed. The tutor, who sees the room, can correct
   both; their answer wins. */

/** From this long before the start until this long after the end, an entry is recorded. */
export const ATTENDANCE_MARGIN_MIN = 30;
/** The lobby says « still here » this often. */
export const ATTENDANCE_BEAT_MS = 60_000;
/** The tutor may correct from the start until this many days after the end. */
export const ATTENDANCE_EDIT_DAYS = 30;

type Cls = { scheduledAt: Date | string | number; durationMin?: number | null };

export function attendanceOpen(cls: Cls, now = Date.now()): boolean {
  const m = ATTENDANCE_MARGIN_MIN * 60_000;
  return now >= new Date(cls.scheduledAt).getTime() - m && now <= classEndMs(cls) + m;
}

export function attendanceEditable(cls: Cls, now = Date.now()): boolean {
  return now >= new Date(cls.scheduledAt).getTime() && now <= classEndMs(cls) + ATTENDANCE_EDIT_DAYS * 86_400_000;
}

/** Seconds of [from, to] that fall inside the class itself — waiting before the start does not count. */
export function secondsInClass(cls: Cls, from: number, to: number): number {
  const s = Math.max(from, new Date(cls.scheduledAt).getTime());
  const e = Math.min(to, classEndMs(cls));
  return e > s ? Math.round((e - s) / 1000) : 0;
}

export type AttendanceMark = { joinedAt: string | null; seconds: number; tutorStatus: "present" | "absent" | null; tutorMinutes: number | null };

/** What is shown: the tutor's correction when there is one, else what was recorded. */
export function attendanceOf(a: AttendanceMark | null | undefined): { present: boolean; minutes: number | null; corrected: boolean } {
  if (!a) return { present: false, minutes: null, corrected: false };
  const present = a.tutorStatus ? a.tutorStatus === "present" : a.joinedAt !== null;
  const minutes = !present ? null : a.tutorMinutes ?? (a.joinedAt ? Math.round(a.seconds / 60) : null);
  return { present, minutes, corrected: a.tutorStatus !== null || a.tutorMinutes !== null };
}

export type AttendanceRow = { studentId: string; name: string; joinedAt: string | null; present: boolean; minutes: number | null; corrected: boolean };
export type ClassAttendance = {
  classId: string; title: string; startsAt: string; durationMin: number;
  /** When the tutor entered, or null. */
  tutorJoinedAt: string | null;
  editable: boolean; started: boolean;
  students: AttendanceRow[];
};
