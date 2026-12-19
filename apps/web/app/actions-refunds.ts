"use server";
import { call } from "@/lib/api";
import { demoFallback } from "@/lib/backend";

/* /admin/refunds (review 18 Dec · H4): the refunds still owed after a paid seat was
   cancelled, and « remboursé ». Who may see or change them is the API's answer
   (requireAdmin): this file only forwards the session. */

export type AdminRefund = {
  paymentId: string;
  orderNumber: string | null;
  providerRef: string | null;
  amountTnd: string;
  refundDueTnd: string | null;
  /** review 18 Dec · H3: cancelled | paid-no-seat | amount-mismatch (null on rows flagged before 0051). */
  refundReason: string | null;
  paidAt: string | null;
  flaggedAt: string;
  classTitle: string | null;
  classAt: string | null;
  studentName: string | null;
};

export async function listRefundsOwed(): Promise<{ ok: boolean; error?: string; refunds?: AdminRefund[]; capped?: boolean; limit?: number }> {
  if (demoFallback) return { ok: false, error: "forbidden" };
  return call("/admin/payments/refunds", undefined, "GET");
}

export async function markRefundDone(paymentId: string): Promise<{ ok: boolean; error?: string }> {
  if (demoFallback) return { ok: false, error: "forbidden" };
  return call("/admin/payments/refunds/done", { paymentId: String(paymentId) }, "POST");
}
