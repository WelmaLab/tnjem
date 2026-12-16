import { readFileSync, existsSync } from "node:fs";
import { ClicToPayProvider, type CallResult } from "@tnajem/shared/clictopay";
import { registerRaw } from "@tnajem/shared/clictopay-recette";
import { newOrderNumber, tndToMillimes } from "@tnajem/shared/card-payment";

/* DEV-ONLY: the three ClicToPay recette cases the student UI cannot make
   (« Cahier des recettes », sheet « Cas de Test »). TEST SANDBOX ONLY.

   Every call goes THROUGH OUR ADAPTER, never raw HTTP: ClicToPay refuses results
   made with Postman or similar, and the adapter is what writes the recette log
   (.clictopay-recette/recette.log, one JSON line per call, tagged with the case).
   `extract` reads that log back for column G.

   Never prints a credential: summaries carry the outcome, the codes and the order
   id only. Driven by ./run.ts. */

export const DUP_ORDER_NUMBER = "ORDER-DUP-TEST";
export const ZERO_ORDER_ID = "00000000-0000-0000-0000-000000000000";
/** CTP-01's amount (10.000 TND); CTP-07 registers the same. */
export const RECETTE_AMOUNT_MILLIMES = tndToMillimes("10.000");

export type Summary = {
  outcome: CallResult<unknown>["kind"];
  errorCode: number | null;
  errorMessage: string | null;
  orderId: string | null;
  orderStatus?: number | null;
};

/** The script's own guard (the adapter adds PAYMENTS_ENABLED and the TEST-only log). */
export function assertRecetteEnv(env: NodeJS.ProcessEnv): void {
  if (env.CLICTOPAY_ENV?.trim() !== "test") {
    throw new Error("Refusing: the recette script runs only with CLICTOPAY_ENV=test (the TEST sandbox), set explicitly.");
  }
  if (env.PAYMENTS_ENABLED?.trim() !== "1") {
    throw new Error("Refusing: the adapter needs PAYMENTS_ENABLED=1 (in the local .env only).");
  }
}

function onlyTest(p: ClicToPayProvider): void {
  if (p.env !== "test") throw new Error("Refusing: this adapter is not the TEST sandbox.");
}

function summarise(r: CallResult<{ orderId?: string; orderStatus?: number | null }>): Summary {
  return {
    outcome: r.kind,
    errorCode: r.kind === "provider-error" ? r.errorCode : r.kind === "ok" ? 0 : null,
    errorMessage: r.kind === "provider-error" ? r.errorMessage : null,
    orderId: r.kind === "ok" && typeof r.data.orderId === "string" ? r.data.orderId : null,
    ...(r.kind === "ok" && "orderStatus" in r.data ? { orderStatus: r.data.orderStatus ?? null } : {}),
  };
}

const urls = (base: string, ref: string) => {
  const returnUrl = `${base.replace(/\/+$/, "")}/fr/paiement/retour?ref=${encodeURIComponent(ref)}`;
  return { returnUrl, failUrl: `${returnUrl}&issue=1` };
};

/** CTP-06 — register.do WITHOUT `amount`. Passed: an error code, no order id. */
export async function ctp06(p: ClicToPayProvider, returnBase: string): Promise<Summary & { orderNumber: string; passed: boolean }> {
  onlyTest(p);
  const orderNumber = newOrderNumber();
  const { returnUrl, failUrl } = urls(returnBase, orderNumber);
  const r = summarise(await registerRaw({ orderNumber, currency: "788", returnUrl, failUrl, language: "fr" }, { provider: p, ctpCase: "CTP-06" }));
  return { ...r, orderNumber, passed: r.outcome !== "unreachable" && r.errorCode !== 0 && r.orderId === null };
}

/** CTP-07 — the same orderNumber twice. Passed: the second is refused, or answers the first's order id; nothing crashes. */
export async function ctp07(p: ClicToPayProvider, returnBase: string): Promise<{ first: Summary; second: Summary; passed: boolean }> {
  onlyTest(p);
  const { returnUrl, failUrl } = urls(returnBase, DUP_ORDER_NUMBER);
  const once = () =>
    p.register(
      { orderNumber: DUP_ORDER_NUMBER, amountMillimes: RECETTE_AMOUNT_MILLIMES, returnUrl, failUrl, description: "Recette CTP-07", language: "fr" },
      { ctpCase: "CTP-07" },
    );
  const first = summarise(await once());
  const second = summarise(await once());
  const refused = second.outcome === "provider-error" && second.errorCode !== 0;
  const same = second.outcome === "ok" && second.orderId !== null && second.orderId === first.orderId;
  return { first, second, passed: first.outcome !== "unreachable" && (refused || same) };
}

/** CTP-08 — getOrderStatusExtended.do on the zero order id. Passed: an error code, no crash. */
export async function ctp08(p: ClicToPayProvider): Promise<Summary & { passed: boolean }> {
  onlyTest(p);
  const r = summarise(await p.orderStatus(ZERO_ORDER_ID, { ctpCase: "CTP-08" }));
  return { ...r, passed: r.outcome === "provider-error" && r.errorCode !== 0 };
}

export type RecetteLine = { ts: string; case: string | null; endpoint: string; orderNumber: string | null; outcome: string; response: string };

/** The log's lines for a case or one of our order references; the LAST one unless `all`. */
export function extract(logPath: string, q: { ctpCase?: string; orderNumber?: string; all?: boolean }): RecetteLine[] {
  if (!existsSync(logPath)) return [];
  const out: RecetteLine[] = [];
  for (const line of readFileSync(logPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let l: { ts?: string; case?: string | null; endpoint?: string; params?: Record<string, string>; outcome?: string; response?: unknown };
    try {
      l = JSON.parse(line);
    } catch {
      continue;
    }
    const resp = l.response && typeof l.response === "object" ? (l.response as Record<string, unknown>) : {};
    const orderNumber = l.params?.orderNumber ?? (typeof resp.orderNumber === "string" ? resp.orderNumber : null);
    if (q.ctpCase && l.case !== q.ctpCase) continue;
    if (q.orderNumber && orderNumber !== q.orderNumber) continue;
    out.push({
      ts: l.ts ?? "",
      case: l.case ?? null,
      endpoint: l.endpoint ?? "",
      orderNumber,
      outcome: l.outcome ?? "",
      response: JSON.stringify(l.response ?? null),
    });
  }
  return q.all ? out : out.slice(-1);
}
