import { paymentsEnabled } from "@tnajem/shared/payments";
import { clicToPayFromEnv, type ClicToPayProvider } from "@tnajem/shared/clictopay";
import { PAYMENT_RETURN_PATH } from "@tnajem/shared/card-payment";

/* CARD PAYMENTS IN THE API — the switch, the adapter, the URLs the bank sends back.

   ON only when PAYMENTS_ENABLED=1 AND PAYMENTS_PROVIDER=clictopay: every seat hold,
   route and job of the card flow asks cardPaymentsOn() first. With it off, booking
   behaves exactly as before (P10). The credentials are read here, in the API
   process, and nowhere else (P5). */

export function cardPaymentsOn(): boolean {
  return paymentsEnabled() && process.env.PAYMENTS_PROVIDER?.trim() === "clictopay";
}

let override: ClicToPayProvider | null = null;

/** Tests only: a provider with an injected fetch (no network). null restores the real one. */
export function setCardProviderForTests(p: ClicToPayProvider | null): void {
  override = p;
}

/** The adapter, configured from CLICTOPAY_* at call time. Throws on a bad config (by name, never by value). */
export function cardProvider(): ClicToPayProvider {
  return override ?? clicToPayFromEnv();
}

export type PayLocale = "fr" | "ar";
export const payLocale = (v: unknown): PayLocale => (v === "ar" ? "ar" : "fr");

/** CLICTOPAY_RETURN_BASE_URL, checked: an http(s) origin with no path, or null. */
export function returnBaseUrl(): string | null {
  const raw = process.env.CLICTOPAY_RETURN_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Decision 15 Dec, Q1: <base>/<fr|ar>/paiement/retour?ref=<orderNumber>, failUrl + &issue=1. */
export function returnUrls(base: string, locale: PayLocale, orderNumber: string): { returnUrl: string; failUrl: string } {
  const returnUrl = `${base}/${locale}${PAYMENT_RETURN_PATH}?ref=${encodeURIComponent(orderNumber)}`;
  return { returnUrl, failUrl: `${returnUrl}&issue=1` };
}

const TUNIS_WHEN = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Africa/Tunis",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** « <title ≤ 40> · dd/mm HH:mm » in Tunis time — what the bank's page shows. */
export function orderDescription(title: string, scheduledAt: Date | string): string {
  const parts = Object.fromEntries(TUNIS_WHEN.formatToParts(new Date(scheduledAt)).map((p) => [p.type, p.value]));
  const t = title.replace(/\s+/g, " ").trim().slice(0, 40).trim();
  return `${t} · ${parts.day}/${parts.month} ${parts.hour}:${parts.minute}`;
}

/** MOBILE when the browser says it is a phone or tablet (register.do pageView). */
export function pageViewFor(userAgent: string | undefined): "MOBILE" | "DESKTOP" {
  return /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent ?? "") ? "MOBILE" : "DESKTOP";
}

/** The clean French sentence the student sees when the bank could not open the payment. */
export const START_FAILED_MESSAGE = "Le paiement n'a pas pu démarrer. Ta place reste réservée quelques minutes : réessaie dans un instant.";
