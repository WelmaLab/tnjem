/* SERVER-ONLY. Reached via the "@tnajem/shared/payments" SUBPATH, never the
   barrel — the barrel is imported by client components. No `import
   "server-only"` for the same reason as @tnajem/db: Fastify and tsx both load
   this and server-only throws under tsx.

   PAYMENTS ARE OFF. paymentsEnabled() is true only when PAYMENTS_ENABLED=1,
   every adapter throws while it is off, and tutorBalanceTnd returns a real 0.
   Nothing here fabricates earnings. Do not flip it until counsel signs off AND
   the provider contract and webhook signature verification exist. */

/* ============================ PAYMENTS — HARD-DISABLED ============================

   NOTHING IN THIS APP MOVES MONEY. This file is scaffolding only.

   Before a single millime can be charged or paid out, Tnajem needs:
     1. Legal/company sign-off (registered entity, CGV/CGU, refund policy).
     2. INPDP posture reviewed for payment data (we store NO card data — the
        provider hosts the payment page; we only keep an opaque provider ref).
     3. Real provider credentials + a merchant contract (Konnect / Flouci).
     4. A webhook endpoint with signature verification (does not exist yet).

   Until then `paymentsEnabled()` is false, every adapter method throws, and the
   dashboard reports a real balance of 0 — we never fabricate earnings.

   To enable later: set PAYMENTS_ENABLED=1 plus the provider env vars, implement
   the adapter bodies, and add the webhook route. The rest of the app talks only
   to the PaymentProvider interface, so swapping rails is a one-line change.
   ================================================================================= */

/* phase-a lane L3 (A22) — THE PAYMENT STORY (decision D4): "Tu paies en ligne, via
   Tnajem, avant la séance." Defined in ./payment-story.ts (client-safe: this file
   must never reach a browser bundle) and re-exported here, so the one sentence and
   the switch that gates it are read from the same module on the server. While
   paymentsEnabled() is false it is only ever shown beside a "Bientôt" label. */
export { PAYMENT_STORY, paymentStoryText, type PaymentAudience } from "./payment-story";
/* ClicToPay: the first real rail (TEST sandbox only; payments stay OFF in
   production). Used by paymentProvider() at call time only, so the import cycle
   with ./clictopay.ts is harmless. */
import { clicToPayFromEnv } from "./clictopay";

export type Millimes = number; // integer minor units (1 TND = 1000 millimes)

export type ChargeInput = {
  amountTnd: number;
  description: string;
  payerPhone?: string;
  bookingId?: string;
  packId?: string;
  returnUrl?: string;
  /* ClicToPay (rail-specific, optional for the other rails): our order reference,
     the exact amount in millimes, the refused-payment URL and the page options. */
  orderNumber?: string;
  amountMillimes?: Millimes;
  failUrl?: string;
  language?: "fr" | "ar" | "en";
  pageView?: "DESKTOP" | "MOBILE";
};
export type Charge = { id: string; providerRef: string; payUrl: string; status: ChargeStatus };

/** What a rail says about one charge, in full: what the paid rule needs (P2), the
    rail's own status AND its amount, currency and order reference, so the caller
    compares them to its own row. `status` is "pending" whenever the rail gave no
    clean answer: an error or a timeout is never "paid". */
export type ChargeDetails = {
  outcome: "ok" | "provider-error" | "unreachable";
  status: ChargeStatus;
  orderStatus: number | null;
  actionCode: number | null;
  amountMillimes: Millimes | null;
  currency: number | null;
  orderNumber: string | null;
  errorCode: number | null;
  errorMessage: string | null;
  approvalCode: string | null;
  /** Masked by the provider. Never a full card number. */
  maskedPan: string | null;
  raw: unknown;
};
export type ChargeStatus = "pending" | "paid" | "failed" | "refunded";

export type PayoutInput = {
  tutorId: string;
  amountTnd: number;
  method: "flouci_wallet" | "bank_rib";
  destination: string; // wallet number or RIB — never logged
};
export type Payout = { id: string; providerRef: string; status: ChargeStatus };

/** Provider-agnostic rail. Adapters below implement it; the app never imports an adapter directly. */
export interface PaymentProvider {
  readonly name: "konnect" | "flouci" | "clictopay";
  createCharge(input: ChargeInput): Promise<Charge>;
  getChargeStatus(providerRef: string): Promise<ChargeStatus>;
  /** Optional: the full answer. ClicToPay implements it; the Konnect/Flouci stubs do not. */
  getChargeDetails?(providerRef: string): Promise<ChargeDetails>;
  createPayout(input: PayoutInput): Promise<Payout>;
}

/** Master switch. Default OFF — an unset env var must never enable money movement. */
export function paymentsEnabled(): boolean {
  return process.env.PAYMENTS_ENABLED === "1";
}

export class PaymentsDisabledError extends Error {
  constructor(op: string) {
    super(
      `[Tnajem] payments are disabled — refusing to ${op}. ` +
        "Money movement requires legal/INPDP sign-off and provider credentials.",
    );
    this.name = "PaymentsDisabledError";
  }
}

/** Every adapter method calls this first. Throws while disabled — by design. */
function assertEnabled(op: string): void {
  if (!paymentsEnabled()) throw new PaymentsDisabledError(op);
}

/* ---------- Konnect adapter (stub) ---------- */
class KonnectProvider implements PaymentProvider {
  readonly name = "konnect" as const;

  async createCharge(_input: ChargeInput): Promise<Charge> {
    assertEnabled("create a Konnect charge");
    // TODO: POST https://api.konnect.network/api/v2/payments/init-payment
    //       (x-api-key: KONNECT_API_KEY, receiverWalletId: KONNECT_WALLET_ID)
    throw new Error("konnect:createCharge not implemented");
  }
  async getChargeStatus(_providerRef: string): Promise<ChargeStatus> {
    assertEnabled("read a Konnect charge");
    throw new Error("konnect:getChargeStatus not implemented");
  }
  async createPayout(_input: PayoutInput): Promise<Payout> {
    assertEnabled("create a Konnect payout");
    throw new Error("konnect:createPayout not implemented");
  }
}

/* ---------- Flouci adapter (stub) ---------- */
class FlouciProvider implements PaymentProvider {
  readonly name = "flouci" as const;

  async createCharge(_input: ChargeInput): Promise<Charge> {
    assertEnabled("create a Flouci charge");
    // TODO: POST https://developers.flouci.com/api/generate_payment
    //       (app_token: FLOUCI_APP_TOKEN, app_secret: FLOUCI_APP_SECRET)
    throw new Error("flouci:createCharge not implemented");
  }
  async getChargeStatus(_providerRef: string): Promise<ChargeStatus> {
    assertEnabled("read a Flouci charge");
    throw new Error("flouci:getChargeStatus not implemented");
  }
  async createPayout(_input: PayoutInput): Promise<Payout> {
    assertEnabled("create a Flouci payout");
    throw new Error("flouci:createPayout not implemented");
  }
}

/** Selected rail (PAYMENTS_PROVIDER=konnect|flouci|clictopay). Returns an adapter whose every
    method throws while payments are off — so a stray call fails loudly, not silently.
    ClicToPay (./clictopay.ts) is the one real adapter. It reads CLICTOPAY_* and throws
    on a missing or unknown setting, naming the variable, never its value. */
export function paymentProvider(): PaymentProvider {
  const rail = process.env.PAYMENTS_PROVIDER;
  if (rail === "clictopay") return clicToPayFromEnv();
  return rail === "flouci" ? new FlouciProvider() : new KonnectProvider();
}

/** Tutor's withdrawable balance. Payments are off → there is nothing to withdraw.
    Returns a REAL 0, not a placeholder: no charge has ever been captured. */
export async function tutorBalanceTnd(_tutorId: string): Promise<number> {
  if (!paymentsEnabled()) return 0;
  // TODO (post sign-off): sum captured payments for this tutor's classes/packs,
  // minus the platform fee, minus payouts already sent.
  return 0;
}
