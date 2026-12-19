import { and, eq, isNotNull, sql as raw, bookings, classes, notify, payments, profiles } from "@tnajem/db";
import { logEvent } from "@tnajem/shared/observability";
import { db } from "../db";

/* A PAID BOOKING WAS CANCELLED: THE MONEY IS OWED BACK, BY HAND (brief 4.6).

   The Basic API has no refund call, so nothing here talks to the bank. In the
   SAME transaction as the cancellation's ledger row, the booking's paid order is
   flagged refund_needed with what the cancellation rule releases — the full amount
   when the student did not choose it (tutor, platform, expiry), `releasedTnd` when
   they did. A booking with no paid order (free, covered, unpaid, payments off)
   matches nothing: a no-op.

   Review 18 Dec · H4: the flag alone reached nobody. The caller now hands what was
   flagged to tellAdminsRefundOwed AFTER its transaction commits: every admin gets a
   notification, the order shows on /admin/refunds until an admin marks it
   « remboursé » (routes/admin-refunds.ts, refund_done_at / refund_done_by). */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type RefundOwed = { paymentId: string; bookingId: string; orderNumber: string | null; refundDueTnd: string | null };

/** `refundTnd` null = the whole amount paid. Never more than what was paid. Returns the orders flagged. */
export async function flagRefundForCancelledBooking(tx: Tx, bookingId: string, refundTnd: number | null): Promise<RefundOwed[]> {
  if (refundTnd !== null && !(refundTnd > 0)) return [];
  const due = refundTnd === null ? raw`${payments.amountTnd}` : raw`least(${payments.amountTnd}, ${refundTnd.toFixed(2)}::numeric)`;
  const rows = await tx
    .update(payments)
    .set({ refundNeeded: true, refundDueTnd: due, refundReason: "cancelled", updatedAt: raw`now()` })
    .where(and(eq(payments.bookingId, bookingId), eq(payments.status, "paid"), eq(payments.refundNeeded, false)))
    .returning({ paymentId: payments.id, orderNumber: payments.orderNumber, refundDueTnd: payments.refundDueTnd });
  for (const r of rows) logEvent("warn", "card_payment_refund_needed", { orderNumber: r.orderNumber, refundDueTnd: r.refundDueTnd });
  return rows.map((r) => ({ ...r, bookingId }));
}

/** After the cancellation committed: every admin is told what to refund. Never throws. */
export async function tellAdminsRefundOwed(owed: RefundOwed[]): Promise<void> {
  if (owed.length === 0) return;
  try {
    const admins = await db.select({ id: profiles.id }).from(profiles).where(isNotNull(profiles.adminGrantedAt));
    for (const o of owed) {
      const [cls] = await db
        .select({ title: classes.title })
        .from(bookings)
        .innerJoin(classes, eq(classes.id, bookings.classId))
        .where(eq(bookings.id, o.bookingId));
      for (const a of admins) {
        await notify(db, a.id, {
          key: "paymentRefundOwed",
          params: { classTitle: cls?.title ?? "—", amountTnd: o.refundDueTnd ?? "", orderNumber: o.orderNumber ?? "" },
          href: "/admin/refunds",
        });
      }
    }
  } catch (err) {
    // The flag is committed and the admin list shows it: a failed notification loses nothing.
    logEvent("error", "card_payment_refund_notify_failed", { count: owed.length, error: String(err) });
  }
}
