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
import { CARD_PAYMENT_PATHS, type PlanPeriod, type ProductKind, type ProductQuote } from "@tnajem/shared/card-payment";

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
      /** pending-list · 6: the caller is the student's linked parent. */
      asParent?: boolean;
      /** pending-list · 1: not a seat — what it was, and where « Réessayer » goes. */
      product?: { kind: string; title: string; retry: string };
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

/* ── pending-list · 1: a fiche, a monthly offer, a tutor's plan ─────────────── */

export type ProductAsk = { kind: ProductKind; id: string; period?: PlanPeriod; promo?: string | null };
export type ProductQuoteResult = { ok: true; quote: ProductQuote } | { ok: false; error: string; until?: string };

const orNotAvailable = (e: unknown): { ok: false; error: string } => {
  if ((e as { status?: number }).status === 404) return { ok: false, error: "not-available" };
  throw e;
};

/** What the order page shows: the API's title, price and dates. */
export async function getProductQuote(ask: ProductAsk): Promise<ProductQuoteResult> {
  if (demoFallback) return { ok: false, error: "not-available" };
  const q = new URLSearchParams({ kind: ask.kind, id: ask.id });
  if (ask.period) q.set("period", ask.period);
  if (ask.promo) q.set("promo", ask.promo);
  return call<ProductQuoteResult>(`${CARD_PAYMENT_PATHS.product}?${q}`, undefined, "GET").catch(orNotAvailable);
}

export async function startProductPayment(ask: ProductAsk & { locale: "fr" | "ar" }): Promise<StartCardPaymentResult & { until?: string }> {
  if (demoFallback) return { ok: false, error: "not-available" };
  const mobile = isMobile((await headers()).get("user-agent"));
  return call<StartCardPaymentResult>(CARD_PAYMENT_PATHS.product, { ...ask, mobile }).catch(orNotAvailable);
}

/** What this visitor already paid on one tutor's page. ok:false = no card payment (the switch is off): show no button. */
export async function getMyOrders(slug: string): Promise<{ ok: boolean; packs?: string[]; sellable?: string[]; payableSubscriptionId?: string | null }> {
  if (demoFallback) return { ok: false };
  return call<{ ok: boolean; packs?: string[]; sellable?: string[]; payableSubscriptionId?: string | null }>(`${CARD_PAYMENT_PATHS.mine}?slug=${encodeURIComponent(slug)}`, undefined, "GET").catch(() => ({ ok: false }));
}
