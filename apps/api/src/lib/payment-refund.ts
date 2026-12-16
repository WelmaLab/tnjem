import { and, eq, sql as raw, payments } from "@tnajem/db";
import { logEvent } from "@tnajem/shared/observability";
import type { db } from "../db";

/* A PAID BOOKING WAS CANCELLED: THE MONEY IS OWED BACK, BY HAND (brief 4.6).

   The Basic API has no refund call, so nothing here talks to the bank. In the
   SAME transaction as the cancellation's ledger row, the booking's paid order is
   flagged refund_needed with what the cancellation rule releases — the full amount
   when the student did not choose it (tutor, platform, expiry), `releasedTnd` when
   they did. An admin refunds it from the payment portal. A booking with no paid
   order (free, covered, unpaid, payments off) matches nothing: a no-op. */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** `refundTnd` null = the whole amount paid. Never more than what was paid. Returns how many orders were flagged. */
export async function flagRefundForCancelledBooking(tx: Tx, bookingId: string, refundTnd: number | null): Promise<number> {
  if (refundTnd !== null && !(refundTnd > 0)) return 0;
  const due = refundTnd === null ? raw`${payments.amountTnd}` : raw`least(${payments.amountTnd}, ${refundTnd.toFixed(2)}::numeric)`;
  const rows = await tx
    .update(payments)
    .set({ refundNeeded: true, refundDueTnd: due, updatedAt: raw`now()` })
    .where(and(eq(payments.bookingId, bookingId), eq(payments.status, "paid"), eq(payments.refundNeeded, false)))
    .returning({ orderNumber: payments.orderNumber, refundDueTnd: payments.refundDueTnd });
  for (const r of rows) logEvent("warn", "card_payment_refund_needed", { orderNumber: r.orderNumber, refundDueTnd: r.refundDueTnd });
  return rows.length;
}
