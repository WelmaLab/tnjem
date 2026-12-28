import { csvFromApi } from "@/lib/csv-proxy";

/* pending-list · 9 — GET /centre/:id/attendance.csv, passed through. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("centre") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ ok: false, error: "not-found" }, { status: 404 });
  return csvFromApi(request, `/centre/${id}/attendance.csv`, []);
}
