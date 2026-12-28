import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@tnajem/shared/auth-core";

/* A CSV file from the API, passed through (pending-list · 4). The same pattern as
   app/api/admin/bookings-export-csv: NO access decision here — the session cookie and the
   named query values go to apps/api, and its answer comes back as is, 403 included. */

const API_URL = process.env.API_URL ?? "http://127.0.0.1:4000";
const PASSTHROUGH = ["content-type", "content-disposition", "cache-control", "x-content-type-options", "x-request-id"];
const PRIVATE = { "cache-control": "private, no-store, max-age=0", "x-content-type-options": "nosniff" };

export async function csvFromApi(request: Request, path: string, params: readonly string[]): Promise<Response> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const incoming = new URL(request.url).searchParams;
  const q = new URLSearchParams();
  for (const k of params) { const v = incoming.get(k); if (v) q.set(k, v.slice(0, 200)); }
  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}${path}?${q}`, {
      headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return Response.json({ ok: false, error: "upstream-unavailable" }, { status: 502, headers: PRIVATE });
  }
  const headers = new Headers(PRIVATE);
  for (const h of PASSTHROUGH) { const v = upstream.headers.get(h); if (v) headers.set(h, v); }
  return new Response(upstream.body, { status: upstream.status, headers });
}
