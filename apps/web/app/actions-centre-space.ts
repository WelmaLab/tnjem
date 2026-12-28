"use server";
import { centreSpaceEnabled, type AdminCentre, type CentreAttendance, type CentreInvite, type CentreSpaceRef, type CentreView } from "@tnajem/shared";
import { call } from "@/lib/api";
import { demoFallback } from "@/lib/backend";

/* The centre space — pending-list · 9. Who may read or change what is the API's answer. */

type Res<T = object> = { ok: boolean; error?: string } & Partial<T>;
const OFF = { ok: false, error: "not-found" };
const off = () => demoFallback || !centreSpaceEnabled();
const id = (s: string) => encodeURIComponent(String(s));

export async function centreSpaceOn(): Promise<boolean> { return !off(); }

export async function getMyCentres(): Promise<Res<{ isTutor: boolean; invites: CentreInvite[]; spaces: CentreSpaceRef[] }>> {
  return off() ? OFF : call("/centre/me", undefined, "GET");
}
export async function answerCentreInvite(inviteId: string, accept: boolean): Promise<Res> {
  return off() ? OFF : call(`/centre/invites/${id(inviteId)}`, { accept });
}
export async function getCentre(centreId: string, as: string): Promise<Res<{ centre: CentreSpaceRef; view: CentreView | null }>> {
  return off() ? OFF : call(`/centre/${id(centreId)}?as=${id(as)}`, undefined, "GET");
}
export async function leaveCentre(centreId: string, role: string): Promise<Res> {
  return off() ? OFF : call(`/centre/${id(centreId)}/leave`, { role });
}
export async function inviteToCentre(centreId: string, role: "teacher" | "student", emails: string[]): Promise<Res<{ sent: number; skipped: number; bad: string[] }>> {
  return off() ? OFF : call(`/centre/${id(centreId)}/invite`, { role, emails });
}
export async function removeCentreMember(centreId: string, memberId: string): Promise<Res> {
  return off() ? OFF : call(`/centre/${id(centreId)}/members/${id(memberId)}/remove`, {});
}
export async function getCentreAttendance(centreId: string, classId: string): Promise<Res<{ attendance: CentreAttendance }>> {
  return off() ? OFF : call(`/centre/${id(centreId)}/classes/${id(classId)}/attendance`, undefined, "GET");
}
export async function shareWithCentre(centreId: string, what: "classes" | "materials", itemId: string, on: boolean): Promise<Res> {
  return off() || (what !== "classes" && what !== "materials") ? OFF : call(`/centre/${id(centreId)}/${what}/${id(itemId)}`, { on });
}

export async function listAdminCentres(): Promise<Res<{ centres: AdminCentre[] }>> {
  return off() ? OFF : call("/admin/centres", undefined, "GET");
}
export async function createCentre(input: { name: string; city: string; managerEmail: string }): Promise<Res<{ id: string }>> {
  return off() ? OFF : call("/admin/centres", input);
}
export async function addCentreManager(centreId: string, email: string): Promise<Res> {
  return off() ? OFF : call(`/admin/centres/${id(centreId)}/manager`, { email });
}
export async function setCentrePack(centreId: string, code: string | null, until: string | null): Promise<Res> {
  return off() ? OFF : call(`/admin/centres/${id(centreId)}/pack`, { code, until });
}
