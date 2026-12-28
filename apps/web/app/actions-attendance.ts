"use server";
import type { ClassAttendance } from "@tnajem/shared";
import { call } from "@/lib/api";
import { demoFallback } from "@/lib/backend";

/* Attendance — pending-list · 3. The lobby says « entered » and « still here »; the tutor
   reads and corrects. Every rule is the API's (routes/attendance.ts). */

export async function recordAttendance(classId: string, event: "join" | "seen"): Promise<{ ok: boolean }> {
  if (demoFallback) return { ok: false };
  return call(`/classes/${encodeURIComponent(classId)}/attendance`, { event });
}

export async function getClassAttendance(classId: string): Promise<{ ok: boolean; error?: string; attendance?: ClassAttendance }> {
  if (demoFallback) return { ok: false, error: "not-found" };
  return call(`/tutor/classes/${encodeURIComponent(classId)}/attendance`, undefined, "GET");
}

export async function markAttendance(classId: string, input: { studentId: string; status: "present" | "absent" | null; minutes?: number | null }): Promise<{ ok: boolean; error?: string }> {
  if (demoFallback) return { ok: false, error: "not-found" };
  return call(`/tutor/classes/${encodeURIComponent(classId)}/attendance`, input);
}
