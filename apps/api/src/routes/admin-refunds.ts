import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, asc, eq, isNull, sql as raw, bookings, classes, payments, profiles } from "@tnajem/db";
import { isUuid } from "@tnajem/shared";
import { db } from "../db";
import { requireAdmin } from "../lib/admin";
import { auditAdmin, auditAdminStrict } from "../lib/audit";

/* Review 18 Dec · H4 (go-live blocker) — THE REFUNDS STILL OWED.

   GET  /admin/payments/refunds        admin: paid orders flagged refund_needed and not yet
                                       marked done, oldest first, with what the admin needs to
                                       find the order in the payment portal (our ref, the bank's
                                       orderId) and how much to give back.
   POST /admin/payments/refunds/done   admin: { paymentId } — « remboursé »: who and when.

   The refund itself is done by hand in the portal (the Basic API has no refund call):
   nothing here talks to the bank. refund_needed stays true once done — it records that
   a refund was owed; refund_done_at says it was given. Every read and change is in the
   admin audit log. No card data is listed (the masked PAN is not needed to refund). */

const LIST_LIMIT = 200;
const doneBody = z.object({ paymentId: z.string() });

export async function adminRefundRoutes(app: FastifyInstance) {
  app.get("/admin/payments/refunds", async (req) => {
    const session = await requireAdmin(req);
    if (!session) return { ok: false, error: "forbidden" };
    await auditAdminStrict(session.profile.id, "payment_refunds.read", { kind: "payment_refunds", id: "list" }, `request ${req.id}`);
    const rows = await db
      .select({
        paymentId: payments.id,
        orderNumber: payments.orderNumber,
        providerRef: payments.providerRef,
        amountTnd: payments.amountTnd,
        refundDueTnd: payments.refundDueTnd,
        refundReason: payments.refundReason, // review 18 Dec · H3
        paidAt: payments.paidAt,
        flaggedAt: payments.updatedAt,
        doneAt: payments.refundDoneAt,
        kind: payments.kind, // pending-list · 1
        classTitle: raw<string | null>`coalesce(${classes.title}, ${payments.itemTitle})`,
        classAt: classes.scheduledAt,
        studentName: profiles.fullName,
      })
      .from(payments)
      .leftJoin(bookings, eq(bookings.id, payments.bookingId))
      .leftJoin(classes, eq(classes.id, bookings.classId))
      .leftJoin(profiles, eq(profiles.id, payments.payerId))
      .where(and(eq(payments.refundNeeded, true), isNull(payments.refundDoneAt)))
      .orderBy(asc(payments.updatedAt))
      .limit(LIST_LIMIT + 1);
    return { ok: true, refunds: rows.slice(0, LIST_LIMIT), capped: rows.length > LIST_LIMIT, limit: LIST_LIMIT };
  });

  app.post("/admin/payments/refunds/done", async (req) => {
    const session = await requireAdmin(req);
    if (!session) return { ok: false, error: "forbidden" };
    const parsed = doneBody.safeParse(req.body ?? {}); // no array field
    if (!parsed.success || !isUuid(parsed.data.paymentId)) return { ok: false, error: "not-found" };
    const { paymentId } = parsed.data;

    const outcome = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(payments)
        .set({ refundDoneAt: raw`now()`, refundDoneBy: session.profile.id, updatedAt: raw`now()` })
        .where(and(eq(payments.id, paymentId), eq(payments.refundNeeded, true), isNull(payments.refundDoneAt)))
        .returning({ orderNumber: payments.orderNumber, refundDueTnd: payments.refundDueTnd });
      if (!row) {
        const [p] = await tx.select({ doneAt: payments.refundDoneAt }).from(payments).where(eq(payments.id, paymentId));
        return p?.doneAt ? ("already-done" as const) : ("not-found" as const);
      }
      // No audit row, no change (lib/audit.ts).
      await auditAdmin(session.profile.id, "payment.refund_done", { kind: "payment", id: paymentId }, `${row.orderNumber ?? "?"} · ${row.refundDueTnd ?? "?"} TND`, tx);
      return "done" as const;
    });
    if (outcome !== "done") return { ok: false, error: outcome };
    return { ok: true };
  });
}
