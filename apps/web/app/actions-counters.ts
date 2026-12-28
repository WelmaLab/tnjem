"use server";
import type { TutorCounters } from "@tnajem/shared";
import { call } from "@/lib/api";
import { demoFallback } from "@/lib/backend";

/* The counters — pending-list · 4. Read-only; who may read what is the API's answer. */

export type AdminCounterRow = TutorCounters & { tutorId: string; slug: string; name: string; isTest: boolean };
const query = (o: Record<string, string>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();

export async function getMyCounters(month: string): Promise<{ ok: boolean; error?: string; counters?: TutorCounters }> {
  if (demoFallback) return { ok: false, error: "not-a-tutor" };
  return call(`/tutor/counters?${query({ month })}`, undefined, "GET");
}

export async function getAdminCounters(month: string, q: string): Promise<{ ok: boolean; error?: string; tutors?: AdminCounterRow[]; capped?: boolean; limit?: number }> {
  if (demoFallback) return { ok: false, error: "forbidden" };
  return call(`/admin/counters?${query({ month, q })}`, undefined, "GET");
}
