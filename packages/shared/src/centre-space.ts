/* THE CENTRE SPACE — pending-list · 9. Behind CENTRE_SPACE_ENABLED, off.

   A centre is a name, a pack an admin switched on until a date, and people who ACCEPTED an
   invitation: managers, teachers, students. What a manager sees is only what was given to
   the centre: the classes and documents their teachers chose to link, and the attendance of
   the centre's own students in those classes. A teacher's other classes stay theirs. */
import { CENTRE_PACKS, type CentrePackCode } from "./centres";

/** Only "1" opens it. Read on every call, like minorsAllowed(). */
export function centreSpaceEnabled(): boolean {
  return typeof process !== "undefined" && process.env?.CENTRE_SPACE_ENABLED === "1";
}

export const CENTRE_ROLES = ["manager", "teacher", "student"] as const;
export type CentreRole = (typeof CENTRE_ROLES)[number];
export type CentreMemberStatus = "invited" | "active" | "declined" | "removed";

export const CENTRE_LIMITS = { name: 120, city: 60, invitesPerCall: 50, invitesPerDay: 200 } as const;
/** An invitation nobody answered stops working, and its address is deleted, after this. */
export const CENTRE_INVITE_DAYS = 30;

export const isCentrePackCode = (v: unknown): v is CentrePackCode => CENTRE_PACKS.some((p) => p.code === v);

export function centrePackActive(c: { packCode: string | null; packUntil: Date | string | null }, now = Date.now()): boolean {
  return c.packCode !== null && c.packUntil !== null && new Date(c.packUntil).getTime() > now;
}

/** "a@b.tn, c@d.tn\n…" → the distinct addresses, lower case, and what is not one. */
export function splitEmails(raw: string): { emails: string[]; bad: string[] } {
  const parts = [...new Set(raw.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
  const ok = (s: string) => s.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(s);
  return { emails: parts.filter(ok), bad: parts.filter((s) => !ok(s)) };
}

export type CentreInvite = { id: string; centreName: string; city: string; role: CentreRole };
export type CentrePackState = { code: string | null; until: string | null; active: boolean };
export type CentreSpaceRef = { id: string; name: string; city: string; role: CentreRole; pack: CentrePackState };

export type CentreMember = { id: string; role: CentreRole; status: CentreMemberStatus; email: string; name: string | null; at: string };
export type CentreClass = {
  id: string; title: string; startsAt: string; durationMin: number; teacher: string; ended: boolean;
  /** Seats booked, by everyone. */
  booked: number;
  /** Of the centre's own students: booked, and present. */
  ours: number; present: number;
};
export type CentreDoc = { id: string; title: string; kind: string; teacher: string; youtubeId: string | null };
export type CentreAttendance = { classId: string; title: string; startsAt: string; others: number; students: { name: string; email: string; present: boolean; minutes: number | null; corrected: boolean }[] };

export type CentreManagerView = {
  role: "manager"; members: CentreMember[]; classes: CentreClass[]; documents: CentreDoc[];
  stats: { teachers: number; students: number; upcoming: number; taught: number; booked: number; present: number };
};
export type CentreTeacherView = {
  role: "teacher";
  classes: { id: string; title: string; startsAt: string; on: boolean; elsewhere: boolean }[];
  documents: { id: string; title: string; kind: string; on: boolean }[];
};
export type CentreStudentView = { role: "student"; classes: { id: string; title: string; startsAt: string; teacher: string }[]; documents: CentreDoc[] };
export type CentreView = CentreManagerView | CentreTeacherView | CentreStudentView;

export type AdminCentre = { id: string; name: string; city: string; createdAt: string; pack: CentrePackState; managers: { email: string; status: CentreMemberStatus }[]; teachers: number; students: number; classes: number };
