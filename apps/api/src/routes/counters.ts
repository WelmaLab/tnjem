import type { FastifyInstance, FastifyReply } from "fastify";
import { asc, eq, ilike, or, tutors } from "@tnajem/db";
import { db } from "../db";
import { requireAdmin } from "../lib/admin";
import { auditAdminStrict } from "../lib/audit";
import { tutorCounters, tutorDetail, type CounterRow, type DetailRow, type Range } from "../lib/counters";
import { csvFile } from "../lib/csv";
import { getSession } from "../lib/session";
import { tunisDayStart, tunisStamp } from "./bookings-export";

/* THE COUNTERS — pending-list · 4 (definitions: @tnajem/shared/counters).

   GET /tutor/counters[.csv]   the signed-in tutor's own numbers; the file has one line per
                               class taught and per other sale. No student is named.
   GET /admin/counters[.csv]   admin: one line per tutor (?q= name or slug).
   ?month=YYYY-MM, a month in Tunis; nothing = since the start. */

const ADMIN_LIMIT = 100;
const getTutorByProfile = async (id: string) => (await db.select({ id: tutors.id }).from(tutors).where(eq(tutors.profileId, id)).limit(1))[0] ?? null;

export function parseMonth(q: unknown): { ok: true; range: Range; label: string } | { ok: false } {
  const m = (q as Record<string, unknown> | undefined)?.month;
  if (m === undefined || m === "") return { ok: true, range: null, label: "tout" };
  if (typeof m !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(m)) return { ok: false };
  const [y, mo] = m.split("-").map(Number);
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  return { ok: true, range: { start: tunisDayStart(`${m}-01`)!, end: tunisDayStart(`${next}-01`)! }, label: m };
}

const money = (n: number) => n.toFixed(2).replace(".", ",");
export const TUTOR_COLUMNS: readonly (readonly [string, (r: DetailRow) => unknown])[] = [
  ["type", (r) => r.type],
  ["date", (r) => tunisStamp(r.at)],
  ["titre", (r) => r.title],
  ["payante", (r) => (r.paid ? "oui" : "non")],
  ["eleves_inscrits", (r) => r.booked],
  ["eleves_presents", (r) => r.present],
  ["eleves_payants", (r) => r.paying],
  ["encaisse_tnd", (r) => money(r.collectedTnd)],
  ["commission_tnd", (r) => money(r.commissionTnd)],
  ["part_prof_tnd", (r) => money(r.collectedTnd - r.commissionTnd)],
];
export const ADMIN_COLUMNS: readonly (readonly [string, (r: CounterRow) => unknown])[] = [
  ["prof", (r) => r.name],
  ["page", (r) => r.slug],
  ["compte_test", (r) => (r.isTest ? "oui" : "non")],
  ["seances_payantes", (r) => r.sessionsPaid],
  ["seances_gratuites", (r) => r.sessionsFree],
  ["eleves_inscrits", (r) => r.booked],
  ["eleves_presents", (r) => r.present],
  ["eleves_payants", (r) => r.paying],
  ["mois_utilises", (r) => r.monthsUsed],
  ["mois_restants", (r) => r.monthsLeft ?? "sans fin"],
  ["encaisse_tnd", (r) => money(r.collectedTnd)],
  ["commission_tnd", (r) => money(r.commissionTnd)],
  ["part_prof_tnd", (r) => money(r.shareTnd)],
  ["deja_verse_tnd", (r) => money(r.paidOutTnd)],
  ["a_verser_depuis_le_debut_tnd", (r) => money(r.owedTnd)],
];

const noStore = (reply: FastifyReply) => reply.header("cache-control", "private, no-store, max-age=0").header("x-content-type-options", "nosniff");
const sendCsv = (reply: FastifyReply, name: string, body: string) =>
  reply.type("text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}.csv"`).send(body);
const refuse = (reply: FastifyReply, code: number, error: string) => reply.code(code).type("application/json; charset=utf-8").send({ ok: false, error });

async function adminTutorIds(q: unknown, limit?: number): Promise<string[]> {
  const term = typeof q === "string" ? q.trim().slice(0, 80).replace(/[%_\\]/g, "") : "";
  const base = db.select({ id: tutors.id }).from(tutors)
    .where(term ? or(ilike(tutors.fullName, `%${term}%`), ilike(tutors.slug, `%${term}%`)) : undefined)
    .orderBy(asc(tutors.fullName), asc(tutors.id));
  return (limit === undefined ? await base : await base.limit(limit)).map((r) => r.id);
}

export async function countersRoutes(app: FastifyInstance) {
  app.get("/tutor/counters", async (req, reply) => {
    noStore(reply);
    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const t = await getTutorByProfile(session.profile.id);
    if (!t) return { ok: false, error: "not-a-tutor" };
    const p = parseMonth(req.query);
    if (!p.ok) return { ok: false, error: "invalid-month" };
    const [r] = await tutorCounters([t.id], p.range);
    const { tutorId: _i, slug: _s, name: _n, isTest: _t, ...counters } = r;
    return { ok: true, counters };
  });

  app.get("/tutor/counters.csv", async (req, reply) => {
    noStore(reply);
    const session = await getSession(req);
    const t = session ? await getTutorByProfile(session.profile.id) : null;
    if (!t) return refuse(reply, 403, "forbidden");
    const p = parseMonth(req.query);
    if (!p.ok) return refuse(reply, 400, "invalid-month");
    return sendCsv(reply, `tnajem-mes-chiffres-${p.label}`, csvFile(TUTOR_COLUMNS, await tutorDetail(t.id, p.range)));
  });

  app.get("/admin/counters", async (req, reply) => {
    noStore(reply);
    const session = await requireAdmin(req);
    if (!session) return { ok: false, error: "forbidden" };
    const p = parseMonth(req.query);
    if (!p.ok) return { ok: false, error: "invalid-month" };
    await auditAdminStrict(session.profile.id, "counters.read", { kind: "counters", id: "list" }, `request ${req.id} · ${p.label}`);
    const ids = await adminTutorIds((req.query as { q?: unknown }).q, ADMIN_LIMIT + 1);
    return { ok: true, tutors: await tutorCounters(ids.slice(0, ADMIN_LIMIT), p.range), capped: ids.length > ADMIN_LIMIT, limit: ADMIN_LIMIT };
  });

  app.get("/admin/counters.csv", async (req, reply) => {
    noStore(reply);
    const session = await requireAdmin(req);
    if (!session) return refuse(reply, 403, "forbidden");
    const p = parseMonth(req.query);
    if (!p.ok) return refuse(reply, 400, "invalid-month");
    await auditAdminStrict(session.profile.id, "counters.csv", { kind: "counters", id: "csv" }, `request ${req.id} · ${p.label}`);
    const ids = await adminTutorIds((req.query as { q?: unknown }).q);
    const rows: CounterRow[] = [];
    for (let i = 0; i < ids.length; i += 200) rows.push(...(await tutorCounters(ids.slice(i, i + 200), p.range)));
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return sendCsv(reply, `tnajem-compteurs-${p.label}`, csvFile(ADMIN_COLUMNS, rows));
  });
}
