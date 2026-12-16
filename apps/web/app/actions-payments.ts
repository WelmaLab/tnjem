"use server";
/* Server actions — card payment of a booking.

   Thin proxies to apps/api through lib/api.ts, like every other action: the API
   decides everything (whose booking, how much, paid or not), this file decides
   nothing, and nothing here is retried (a retried « start » could open a second
   order). No credential, no bank address and no provider name lives on this side:
   the API paths come from @tnajem/shared/card-payment.

   Off unless payments are on: the API answers 404 then, which lib/api.ts throws as
   a transport error — the callers below turn that into a plain « not available ». */
import { headers } from "next/headers";
import { call } from "@/lib/api";
import { demoFallback } from "@/lib/backend";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";

export type StartCardPaymentResult =
  | { ok: true; formUrl: string }
  | { ok: false; error: string; message?: string; retryAfter?: number };

export type CardPaymentStatus = "paid" | "pending" | "failed" | "expired" | "unknown";
export type CheckCardPaymentResult =
  | {
      ok: true;
      status: CardPaymentStatus;
      /** The class of the caller's own order: « Réessayer » goes back to its checkout. */
      classId?: string;
      refundNeeded?: boolean;
      booking?: { classId: string; title: string; at: string; tutorName: string | null };
    }
  | { ok: false; error: string; retryAfter?: number };

const isMobile = (ua: string | null) => /Mobi|Android|iPhone|iPad|iPod/i.test(ua ?? "");

/** « Payer par carte »: the bank's page for this held seat, or why not. */
export async function startCardPayment(input: { bookingId: string; locale: "fr" | "ar" }): Promise<StartCardPaymentResult> {
  if (demoFallback) return { ok: false, error: "not-available" };
  let mobile = false;
  try {
    mobile = isMobile((await headers()).get("user-agent"));
  } catch {
    /* outside a request scope: the API judges by its own caller */
  }
  try {
    return await call<StartCardPaymentResult>(CARD_PAYMENT_PATHS.start, { bookingId: input.bookingId, locale: input.locale, mobile });
  } catch (e) {
    if ((e as { status?: number }).status === 404) return { ok: false, error: "not-available" };
    throw e;
  }
}

/** The return page's question: is this order (ours, by our reference) paid? */
export async function checkCardPayment(input: { ref: string; issue?: boolean }): Promise<CheckCardPaymentResult> {
  if (demoFallback) return { ok: true, status: "unknown" };
  try {
    return await call<CheckCardPaymentResult>(CARD_PAYMENT_PATHS.check, { ref: input.ref, issue: Boolean(input.issue) });
  } catch (e) {
    if ((e as { status?: number }).status === 404) return { ok: true, status: "unknown" };
    throw e;
  }
}
