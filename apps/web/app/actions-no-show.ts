"use server";
import { call } from "@/lib/api";
import { demoFallback } from "@/lib/backend";

/* /admin/absences — pending-list · 2: the tutors reported absent, and the admin's answer.
   Who may see or decide is the API's answer (requireAdmin). */

export type AdminAbsence = {
  classId: string; classTitle: string; classAt: string; tutorName: string | null;
  reports: number; firstAt: string; seats: number;
  tutorJoinedAt: string | null; studentsJoined: number;
};

export async function listAbsences(): Promise<{ ok: boolean; error?: string; absences?: AdminAbsence[] }> {
  if (demoFallback) return { ok: false, error: "forbidden" };
  return call("/admin/no-shows", undefined, "GET");
}

export async function decideAbsence(classId: string, decision: "confirm" | "reject"): Promise<{ ok: boolean; error?: string; cancelled?: number }> {
  if (demoFallback) return { ok: false, error: "forbidden" };
  return call("/admin/no-shows/decide", { classId: String(classId), decision });
}
