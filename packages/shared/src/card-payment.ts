/* CARD PAYMENT — the product rules that are not secrets (client-safe: no env, no
   node: imports). The adapter itself is server-only (./clictopay.ts).

   No provider is named in any string a page renders. The web reaches the API
   through CARD_PAYMENT_PATHS (decision 15 Dec, Q4): the routes keep their
   rail-specific names, the web copy never shows them. */

/** How long an unpaid PRICED seat stays held (decision 15 Dec: 15 minutes). From the
    reservation, and again from each « Payer par carte »; then the seat goes back. */
export const PAYMENT_HOLD_MINUTES = 15;
export const PAYMENT_HOLD_MS = PAYMENT_HOLD_MINUTES * 60_000;
/** Review 18 Dec · H5: however many « Payer » after refused cards, a seat's payment
    deadline never goes past this long after it was reserved (two full holds). */
export const PAYMENT_HOLD_MAX_MINUTES = 30;
export const PAYMENT_HOLD_MAX_MS = PAYMENT_HOLD_MAX_MINUTES * 60_000;
/** …and « Payer » is refused once the class starts within this. */
export const PAYMENT_START_CUTOFF_MINUTES = 15;
export const PAYMENT_START_CUTOFF_MS = PAYMENT_START_CUTOFF_MINUTES * 60_000;

/** ClicToPay's orderNumber is AN..32 (Manuel v1.0 §4). */
export const MAX_ORDER_NUMBER_LENGTH = 32;

/** The API routes the web calls (server actions only; never fetched from a browser). */
export const CARD_PAYMENT_PATHS = {
  start: "/payments/clictopay/start",
  check: "/payments/clictopay/check",
  // pending-list · 1: a fiche, a monthly offer or a tutor's plan (GET = the price, POST = pay).
  product: "/payments/clictopay/product",
  // pending-list · 1: what this student already bought from one tutor (404 while payments are off).
  mine: "/payments/clictopay/mine",
} as const;

/** The web page the bank sends the browser back to: /<locale>/paiement/retour?ref=… */
export const PAYMENT_RETURN_PATH = "/paiement/retour";

/** pending-list · 1: the order page for anything that is not a seat. */
export const PAYMENT_ORDER_PATH = "/paiement/commande";
export const PRODUCT_KINDS = ["pack", "monthly", "plan"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];
export type PlanPeriod = "month" | "year";

/** The order page's URL (locale-bare). `id`: the fiche, the student's subscription, or the plan code. */
export function orderPath(kind: ProductKind, id: string, extra: { period?: PlanPeriod; promo?: string | null; student?: string | null } = {}): string {
  const q = new URLSearchParams({ type: kind, id });
  if (extra.period) q.set("periode", extra.period === "year" ? "an" : "mois");
  if (extra.promo) q.set("promo", extra.promo);
  if (extra.student) q.set("eleve", extra.student);
  return `${PAYMENT_ORDER_PATH}?${q.toString()}`;
}

/** What the order page shows before « Payer par carte ». The API decides all of it. */
export type ProductQuote = {
  kind: ProductKind;
  title: string;
  /** Who it is from: the tutor's public name; null for a plan. */
  tutorName: string | null;
  tutorSlug: string | null;
  amountTnd: number;
  period: PlanPeriod | null;
  /** When what is paid starts and ends (ISO), for a month or a year. */
  startsAt: string | null;
  endsAt: string | null;
};

const B36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** TNJ-<base36 ms>-<6 random base36>: 20 characters today, sortable by time, unique
    per merchant (the unique index in 0049 refuses a repeat anyway). */
export function newOrderNumber(now: number = Date.now()): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  let rand = "";
  for (const b of bytes) rand += B36[b % 36];
  return `TNJ-${now.toString(36).toUpperCase()}-${rand}`;
}

/** TND (numeric(7,2) from Postgres, or a number) → integer millimes, EXACTLY.
    Parsed as a decimal string: `0.29 * 1000` is 289.99999999999994 in floats, and a
    one-millime difference fails the paid rule's amount comparison. At most 3
    decimals (a millime is the smallest unit). */
export function tndToMillimes(tnd: string | number): number {
  const s = typeof tnd === "number" ? (Number.isFinite(tnd) ? tnd.toFixed(3) : "") : tnd.trim();
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(s);
  if (!m) throw new RangeError("not a non-negative TND amount with at most 3 decimals");
  const millimes = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  if (!Number.isSafeInteger(millimes)) throw new RangeError("TND amount out of range");
  return millimes;
}
