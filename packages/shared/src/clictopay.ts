/* SERVER-ONLY. The ClicToPay adapter (Société Monétique Tunisie). Reached via the
   "@tnajem/shared/clictopay" SUBPATH, never the barrel, for the same reason as
   ./payments.ts: the barrel is imported by client components. Only apps/api calls
   it (P5): the web process never holds the credentials (apps/web/scripts/web-env.mjs).

   Source of truth: « Manuel d'intégration ClicToPay API, Version Basic 1.0 » (§4
   register.do, §5 getOrderStatusExtended.do, §6 codes). Two calls, both
   POST application/x-www-form-urlencoded, JSON back.

   WHAT THIS FILE NEVER DOES
     - It never decides that a booking is paid. It reports what ClicToPay said;
       apps/api/src/lib/payment-settle.ts applies the rule (orderStatus 2 AND our
       amount, currency and orderNumber), and only after the browser came back.
     - It never throws on a provider answer. A refusal, a timeout or a garbled body
       comes back as a value the caller must look at. It throws only on misuse:
       payments off (PaymentsDisabledError), a bad amount, a bad config.
     - It never logs the password or the cardholder's name. The API log gets the
       fields below; the raw responses go ONLY to the TEST recette log.

   THE TYPES ARE LOOSE ON THE WIRE. The manual's own example answers
   `"errorCode": "0"` (a string) and `"currency": "788"` (a string) beside
   `"amount": 618000` (a number); errorCode is absent when it is 0, and orderStatus
   is absent when no order was found. Everything is normalised here, once. */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { paymentsEnabled, PaymentsDisabledError } from "./payments";
import type { Charge, ChargeDetails, ChargeInput, ChargeStatus, PaymentProvider, Payout, PayoutInput } from "./payments";

export const CLICTOPAY_BASE_URLS = {
  test: "https://test.clictopay.com/payment/rest/",
  production: "https://ipay.clictopay.com/payment/rest/",
} as const;
export type ClicToPayEnv = keyof typeof CLICTOPAY_BASE_URLS;

/** ISO 4217 for the Tunisian dinar. 1 TND = 1000 millimes. */
export const TND_CURRENCY = 788;

const DEFAULT_TIMEOUT_MS = 10_000;

/* Repo root, from this file's own location (packages/shared/src → ../../..). Not
   cwd: cwd is whichever workspace started the process. */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** brief §5: the « logs of our site » ClicToPay asks for. Git-ignored. TEST only. */
export const DEFAULT_RECETTE_LOG = join(REPO_ROOT, ".clictopay-recette", "recette.log");

export type ClicToPayLogger = (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;

export type ClicToPayConfig = {
  env: ClicToPayEnv;
  userName: string;
  password: string;
  /** Tests inject a fake ClicToPay here. Default: the global fetch. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** TEST only. null turns it off. Default: <repo>/.clictopay-recette/recette.log. */
  recetteLogPath?: string | null;
  log?: ClicToPayLogger;
};

export class ClicToPayConfigError extends Error {
  constructor(message: string) {
    super(`[Tnajem] ClicToPay: ${message}`);
    this.name = "ClicToPayConfigError";
  }
}

/** Reads CLICTOPAY_* (API process only). Messages name variables, never values. */
export function clicToPayConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ClicToPayConfig {
  /* Review 18 Dec · M3: blank means the sandbox only off production. In production it
     must be said explicitly (the API's boot check also wants « production » there). */
  if (!env.CLICTOPAY_ENV?.trim() && env.NODE_ENV === "production") {
    throw new ClicToPayConfigError("CLICTOPAY_ENV must be set explicitly in production");
  }
  const rawEnv = env.CLICTOPAY_ENV?.trim() || "test";
  if (rawEnv !== "test" && rawEnv !== "production") {
    throw new ClicToPayConfigError("CLICTOPAY_ENV must be « test » or « production »");
  }
  const userName = env.CLICTOPAY_USERNAME?.trim() ?? "";
  const password = env.CLICTOPAY_PASSWORD ?? "";
  const missing = [!userName && "CLICTOPAY_USERNAME", !password && "CLICTOPAY_PASSWORD"].filter(Boolean);
  if (missing.length) throw new ClicToPayConfigError(`missing ${missing.join(", ")}`);
  return { env: rawEnv, userName, password };
}

/* ── What comes back ─────────────────────────────────────────────────────────── */

export type Unreachable = { kind: "unreachable"; reason: "timeout" | "network" | "http" | "bad-json"; httpStatus?: number; durationMs: number };
export type ProviderError = { kind: "provider-error"; errorCode: number; errorMessage: string | null; raw: unknown; durationMs: number };
export type InvalidResponse = { kind: "invalid-response"; raw: unknown; durationMs: number };
export type Ok<T> = { kind: "ok"; data: T; raw: unknown; durationMs: number };
export type CallResult<T> = Ok<T> | ProviderError | InvalidResponse | Unreachable;

export type RegisterInput = {
  orderNumber: string;
  amountMillimes: number;
  returnUrl: string;
  failUrl: string;
  description?: string;
  language?: "fr" | "ar" | "en";
  pageView?: "DESKTOP" | "MOBILE";
};
export type Registered = { orderId: string; formUrl: string };

export type OrderStatus = {
  errorCode: number;
  errorMessage: string | null;
  orderNumber: string | null;
  /** 0 registered · 1 pre-authorised · 2 PAID · 3 cancelled · 4 refunded · 5 3DS · 6 refused. null = absent. */
  orderStatus: number | null;
  actionCode: number | null;
  actionCodeDescription: string | null;
  amountMillimes: number | null;
  currency: number | null;
  approvalCode: string | null;
  /** Already masked by ClicToPay (« 410000**9143 »). Never the full number. */
  maskedPan: string | null;
  raw: unknown;
};

export type CallMeta = { ctpCase?: string };

/** The manual's table (§6.1) onto our statuses. ONLY 2 is paid. */
export function chargeStatusForOrderStatus(orderStatus: number | null | undefined): ChargeStatus {
  switch (orderStatus) {
    case 2:
      return "paid";
    case 3:
    case 6:
      return "failed";
    case 4:
      return "refunded";
    default:
      return "pending"; // 0, 1 (two-phase, unused), 5 (3DS in progress), absent, unknown
  }
}

/* ── Normalisers ─────────────────────────────────────────────────────────────── */

/** "0" | 0 | absent → 0. Anything else numeric → that number. Garbage → -1 (never 0). */
function isBankPage(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "clictopay.com" || u.hostname.endsWith(".clictopay.com"));
  } catch {
    return false;
  }
}
function codeOf(v: unknown): number {
  if (v === undefined || v === null || v === "") return 0;
  // Review 18 Dec · L1: only a number or a plain numeric string is a code (« " " » and « [] » read as 0 before).
  if (typeof v !== "number" && (typeof v !== "string" || v.trim() === "")) return -1;
  const n = typeof v === "number" ? v : Number(v.trim());
  return Number.isInteger(n) ? n : -1;
}
function intOrNull(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isInteger(n) ? n : null;
}
function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : typeof v === "number" ? String(v) : null;
}
function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function normaliseStatus(raw: unknown): OrderStatus {
  const r = obj(raw);
  const card = obj(r.cardAuthInfo);
  return {
    errorCode: codeOf(r.errorCode),
    errorMessage: strOrNull(r.errorMessage),
    orderNumber: strOrNull(r.orderNumber),
    orderStatus: intOrNull(r.orderStatus),
    actionCode: intOrNull(r.actionCode),
    actionCodeDescription: strOrNull(r.actionCodeDescription),
    amountMillimes: intOrNull(r.amount),
    currency: intOrNull(r.currency),
    approvalCode: strOrNull(card.approvalCode),
    maskedPan: strOrNull(card.pan),
    raw,
  };
}

/* ── The adapter ─────────────────────────────────────────────────────────────── */

type Endpoint = "register.do" | "getOrderStatusExtended.do";

export class ClicToPayProvider implements PaymentProvider {
  readonly name = "clictopay" as const;
  readonly env: ClicToPayEnv;
  private readonly cfg: ClicToPayConfig;

  constructor(cfg: ClicToPayConfig) {
    if (cfg.env !== "test" && cfg.env !== "production") throw new ClicToPayConfigError("CLICTOPAY_ENV must be « test » or « production »");
    this.cfg = cfg;
    this.env = cfg.env;
  }

  /** brief §3: production needs PAYMENTS_ENABLED=1; so does test (set in the local .env only). */
  private assertEnabled(op: string): void {
    if (!paymentsEnabled()) throw new PaymentsDisabledError(op);
  }

  /** register.do — create the order. The amount is OUR integer millimes, from our DB. */
  async register(input: RegisterInput, meta: CallMeta = {}): Promise<CallResult<Registered>> {
    this.assertEnabled("register a ClicToPay order");
    if (!Number.isInteger(input.amountMillimes) || input.amountMillimes <= 0) {
      throw new RangeError("ClicToPay: amount must be a positive integer number of millimes");
    }
    const params: Record<string, string> = {
      orderNumber: input.orderNumber,
      amount: String(input.amountMillimes),
      currency: String(TND_CURRENCY),
      returnUrl: input.returnUrl,
      // Always sent: absent, ClicToPay sends a refused payment to returnUrl (§4).
      failUrl: input.failUrl,
    };
    if (input.description) params.description = input.description.slice(0, 512);
    if (input.language) params.language = input.language;
    if (input.pageView) params.pageView = input.pageView;
    return this.call("register.do", params, meta, { orderNumber: input.orderNumber }, (r) => this.toRegistered(r));
  }

  /** CTP-06 only (./clictopay-recette.ts): the params exactly as given, no checks. */
  async registerUnchecked(params: Record<string, string>, meta: CallMeta = {}): Promise<CallResult<Registered>> {
    this.assertEnabled("register a ClicToPay order");
    return this.call("register.do", params, meta, { orderNumber: params.orderNumber ?? null }, (r) => this.toRegistered(r));
  }

  /** getOrderStatusExtended.do — call it only AFTER the browser came back, never right after register.do. */
  async orderStatus(orderId: string, opts: CallMeta & { language?: "fr" | "ar" | "en" } = {}): Promise<CallResult<OrderStatus>> {
    this.assertEnabled("read a ClicToPay order");
    // §5: this call takes fr | en only.
    const params: Record<string, string> = { orderId, language: opts.language === "en" ? "en" : "fr" };
    return this.call("getOrderStatusExtended.do", params, opts, { orderId }, (res): CallResult<OrderStatus> => {
      if (res.kind !== "ok") return res;
      const data = normaliseStatus(res.raw);
      if (data.errorCode !== 0) {
        return { kind: "provider-error", errorCode: data.errorCode, errorMessage: data.errorMessage, raw: res.raw, durationMs: res.durationMs };
      }
      return { kind: "ok", data, raw: res.raw, durationMs: res.durationMs };
    });
  }

  /* ── The PaymentProvider seam ── */

  async createCharge(input: ChargeInput): Promise<Charge> {
    this.assertEnabled("create a ClicToPay charge");
    const amountMillimes = input.amountMillimes ?? Math.round(input.amountTnd * 1000);
    if (!input.orderNumber || !input.returnUrl) throw new ClicToPayConfigError("createCharge needs orderNumber and returnUrl");
    const r = await this.register({
      orderNumber: input.orderNumber,
      amountMillimes,
      returnUrl: input.returnUrl,
      failUrl: input.failUrl ?? input.returnUrl,
      description: input.description,
      language: input.language,
      pageView: input.pageView,
    });
    if (r.kind !== "ok") throw new ChargeFailedError(r);
    return { id: input.orderNumber, providerRef: r.data.orderId, payUrl: r.data.formUrl, status: "pending" };
  }

  async getChargeStatus(providerRef: string): Promise<ChargeStatus> {
    return (await this.getChargeDetails(providerRef)).status;
  }

  async getChargeDetails(providerRef: string, opts: CallMeta = {}): Promise<ChargeDetails> {
    const r = await this.orderStatus(providerRef, opts);
    if (r.kind === "ok") {
      const d = r.data;
      return {
        outcome: "ok",
        status: chargeStatusForOrderStatus(d.orderStatus),
        orderStatus: d.orderStatus,
        actionCode: d.actionCode,
        amountMillimes: d.amountMillimes,
        currency: d.currency,
        orderNumber: d.orderNumber,
        errorCode: 0,
        errorMessage: d.errorMessage,
        approvalCode: d.approvalCode,
        maskedPan: d.maskedPan,
        raw: r.raw,
      };
    }
    // Anything but a clean answer is « we don't know yet »: pending, never paid.
    return {
      outcome: r.kind === "provider-error" ? "provider-error" : "unreachable",
      status: "pending",
      orderStatus: null,
      actionCode: null,
      amountMillimes: null,
      currency: null,
      orderNumber: null,
      errorCode: r.kind === "provider-error" ? r.errorCode : null,
      errorMessage: r.kind === "provider-error" ? r.errorMessage : null,
      approvalCode: null,
      maskedPan: null,
      raw: "raw" in r ? r.raw : null,
    };
  }

  async createPayout(_input: PayoutInput): Promise<Payout> {
    this.assertEnabled("create a ClicToPay payout");
    throw new Error("clictopay:createPayout is not part of the Basic API — payouts are out of scope");
  }

  /* ── Transport ── */

  private toRegistered(res: CallResult<unknown>): CallResult<Registered> {
    if (res.kind !== "ok") return res;
    const r = obj(res.raw);
    const errorCode = codeOf(r.errorCode);
    if (errorCode !== 0) return { kind: "provider-error", errorCode, errorMessage: strOrNull(r.errorMessage), raw: res.raw, durationMs: res.durationMs };
    const orderId = strOrNull(r.orderId);
    const formUrl = strOrNull(r.formUrl);
    // Review 18 Dec · M4: the student's browser is only ever sent to ClicToPay, over https.
    if (!orderId || !formUrl || !isBankPage(formUrl)) return { kind: "invalid-response", raw: res.raw, durationMs: res.durationMs };
    return { kind: "ok", data: { orderId, formUrl }, raw: res.raw, durationMs: res.durationMs };
  }

  /** One HTTP call. `interpret` turns the transport result into the call's own
      answer BEFORE anything is logged, so both logs say what the call meant (a
      refusal is a provider-error, not the transport's « ok »). */
  private async call<T>(
    endpoint: Endpoint,
    params: Record<string, string>,
    meta: CallMeta,
    ids: { orderNumber?: string | null; orderId?: string | null },
    interpret: (r: CallResult<unknown>) => CallResult<T>,
  ): Promise<CallResult<T>> {
    const url = CLICTOPAY_BASE_URLS[this.env] + endpoint;
    const body = new URLSearchParams({ userName: this.cfg.userName, password: this.cfg.password, ...params });
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let result: CallResult<unknown>;
    try {
      const res = await (this.cfg.fetchImpl ?? fetch)(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: body.toString(),
        signal: ctrl.signal,
      });
      const text = await res.text();
      const durationMs = Date.now() - started;
      if (!res.ok) result = { kind: "unreachable", reason: "http", httpStatus: res.status, durationMs };
      else {
        try {
          const raw: unknown = JSON.parse(text);
          result = { kind: "ok", data: raw, raw, durationMs };
        } catch {
          result = { kind: "unreachable", reason: "bad-json", httpStatus: res.status, durationMs };
        }
      }
    } catch (e) {
      const aborted = ctrl.signal.aborted || (e as Error)?.name === "AbortError";
      result = { kind: "unreachable", reason: aborted ? "timeout" : "network", durationMs: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
    const answer = interpret(result);
    this.record(endpoint, params, meta, ids, answer);
    return answer;
  }

  /** The API log line (no password, no cardholder) and, in TEST, the recette line. */
  private record(
    endpoint: Endpoint,
    params: Record<string, string>,
    meta: CallMeta,
    ids: { orderNumber?: string | null; orderId?: string | null },
    result: CallResult<unknown>,
  ): void {
    const raw = obj("raw" in result ? result.raw : null);
    const fields = {
      provider: "clictopay",
      env: this.env,
      endpoint,
      orderNumber: ids.orderNumber ?? strOrNull(raw.orderNumber),
      orderId: ids.orderId ?? strOrNull(raw.orderId),
      durationMs: result.durationMs,
      outcome: result.kind,
      ...(result.kind === "unreachable" ? { reason: result.reason, httpStatus: result.httpStatus ?? null } : {}),
      errorCode: "raw" in result ? codeOf(raw.errorCode) : null,
      orderStatus: intOrNull(raw.orderStatus),
      actionCode: intOrNull(raw.actionCode),
    };
    const level = result.kind === "ok" ? "info" : result.kind === "unreachable" ? "error" : "warn";
    (this.cfg.log ?? defaultLog)(level, "clictopay_call", fields);

    const path = this.cfg.recetteLogPath === undefined ? DEFAULT_RECETTE_LOG : this.cfg.recetteLogPath;
    // Review 18 Dec · M3: never on a production box, whatever CLICTOPAY_ENV says (raw answers, holder names).
    if (this.env !== "test" || !path || process.env.NODE_ENV === "production") return;
    const { password: _pw, ...safeParams } = { ...params, userName: this.cfg.userName } as Record<string, string>;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      case: meta.ctpCase ?? null,
      endpoint,
      params: safeParams,
      outcome: result.kind,
      ...(result.kind === "unreachable" ? { reason: result.reason } : {}),
      response: "raw" in result ? result.raw : null,
    });
    try {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, line + "\n", "utf8");
    } catch (e) {
      defaultLog("warn", "clictopay_recette_log_failed", { detail: (e as Error).name });
    }
  }
}

/** createCharge's failure, typed, for callers that go through the seam. */
export class ChargeFailedError extends Error {
  readonly kind: string;
  readonly errorCode: number | null;
  readonly raw: unknown;
  constructor(r: ProviderError | InvalidResponse | Unreachable) {
    super(`[Tnajem] ClicToPay register.do: ${r.kind}${r.kind === "provider-error" ? ` ${r.errorCode}` : ""}`);
    this.name = "ChargeFailedError";
    this.kind = r.kind;
    this.errorCode = r.kind === "provider-error" ? r.errorCode : null;
    this.raw = "raw" in r ? r.raw : null;
  }
}

/** One JSON line per call on stdout/stderr, like observability.ts::logEvent. */
const defaultLog: ClicToPayLogger = (level, event, fields) => {
  const line = JSON.stringify({ level, event, ...fields, at: new Date().toISOString() });
  // eslint-disable-next-line no-console
  if (level === "error") console.error(line);
  // eslint-disable-next-line no-console
  else if (level === "warn") console.warn(line);
  // eslint-disable-next-line no-console
  else console.log(line);
};

/** The adapter configured from CLICTOPAY_* (throws on a bad config — by name, never by value). */
export function clicToPayFromEnv(env: NodeJS.ProcessEnv = process.env): ClicToPayProvider {
  return new ClicToPayProvider(clicToPayConfigFromEnv(env));
}
