import { csvFromApi } from "@/lib/csv-proxy";

/* pending-list · 4 — GET /admin/counters.csv, passed through. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = (request: Request) => csvFromApi(request, "/admin/counters.csv", ["month", "q"]);
