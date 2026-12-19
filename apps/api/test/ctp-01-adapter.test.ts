import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClicToPayProvider,
  clicToPayConfigFromEnv,
  chargeStatusForOrderStatus,
  CLICTOPAY_BASE_URLS,
  type ClicToPayConfig,
} from "@tnajem/shared/clictopay";
import { registerRaw } from "@tnajem/shared/clictopay-recette";
import { paymentProvider, PaymentsDisabledError } from "@tnajem/shared/payments";
import { bootSecretProblems } from "../src/env";
import { WEB_ENV_KEYS } from "../../web/scripts/web-env.mjs";

/* ClicToPay step 1 — the adapter, its config and its logs, against a FAKE
   ClicToPay (an injected fetch). No network. Every response shape below is the
   manual's (Manuel d'intégration v1.0 §4–§6): errorCode arrives as a STRING ("0")
   or not at all, currency as a string ("788"), amount and orderStatus as numbers. */

const USER = "fake-merchant";
const PASS = "Pw-must-never-leak-91";
const HOLDER = "Mr Holder Should-Not-Log";

type Call = { url: string; body: URLSearchParams; method: string; contentType: string | null };

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: String(input),
      body: new URLSearchParams(String(init?.body ?? "")),
      method: init?.method ?? "GET",
      contentType: headers.get("content-type"),
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let dir: string;
let logLines: string[];
function provider(over: Partial<ClicToPayConfig> = {}): ClicToPayProvider {
  return new ClicToPayProvider({
    env: "test",
    userName: USER,
    password: PASS,
    recetteLogPath: join(dir, "recette.log"),
    log: (level, event, fields) => logLines.push(JSON.stringify({ level, event, ...fields })),
    ...over,
  });
}
const recetteLines = () =>
  existsSync(join(dir, "recette.log")) ? readFileSync(join(dir, "recette.log"), "utf8").trim().split("\n") : [];

const REGISTER = {
  orderNumber: "TNJ-TEST-0001",
  amountMillimes: 10000,
  returnUrl: "http://localhost:3000/fr/paiement/retour?ref=TNJ-TEST-0001",
  failUrl: "http://localhost:3000/fr/paiement/retour?ref=TNJ-TEST-0001&issue=1",
  description: "Maths · 20/12 18:00",
  language: "fr" as const,
  pageView: "DESKTOP" as const,
};

/** The manual's "paiement accepté" response (§5), trimmed to what matters. */
const PAID = {
  errorCode: "0",
  errorMessage: "Success",
  orderNumber: "TNJ-TEST-0001",
  orderStatus: 2,
  actionCode: 0,
  actionCodeDescription: "Request processed successfully",
  amount: 10000,
  currency: "788",
  date: 1776945611925,
  ip: "102.157.68.107",
  cardAuthInfo: { expiration: "202904", cardholderName: HOLDER, paymentSystem: "VISA", approvalCode: "365067", pan: "410000**9143" },
  paymentAmountInfo: { paymentState: "DEPOSITED", approvedAmount: 10000, depositedAmount: 10000, refundedAmount: 0 },
};

const saved: Record<string, string | undefined> = {};
const KEYS = ["PAYMENTS_ENABLED", "PAYMENTS_PROVIDER", "CLICTOPAY_ENV", "CLICTOPAY_USERNAME", "CLICTOPAY_PASSWORD"];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ctp-"));
  logLines = [];
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.PAYMENTS_ENABLED = "1";
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("ClicToPay · config", () => {
  test("base URLs are the manual's, picked by CLICTOPAY_ENV (default test)", () => {
    assert.equal(CLICTOPAY_BASE_URLS.test, "https://test.clictopay.com/payment/rest/");
    assert.equal(CLICTOPAY_BASE_URLS.production, "https://ipay.clictopay.com/payment/rest/");
    const env = { CLICTOPAY_USERNAME: USER, CLICTOPAY_PASSWORD: PASS };
    assert.equal(clicToPayConfigFromEnv(env).env, "test");
    assert.equal(clicToPayConfigFromEnv({ ...env, CLICTOPAY_ENV: "production" }).env, "production");
  });

  test("an unknown CLICTOPAY_ENV refuses to build the adapter", () => {
    assert.throws(() => clicToPayConfigFromEnv({ CLICTOPAY_ENV: "prod", CLICTOPAY_USERNAME: USER, CLICTOPAY_PASSWORD: PASS }), /CLICTOPAY_ENV/);
  });

  test("missing credentials refuse, and the message never carries a value", () => {
    assert.throws(() => clicToPayConfigFromEnv({ CLICTOPAY_USERNAME: USER }), (e: Error) => /CLICTOPAY_PASSWORD/.test(e.message) && !e.message.includes(USER));
    assert.throws(() => clicToPayConfigFromEnv({ CLICTOPAY_PASSWORD: PASS }), (e: Error) => /CLICTOPAY_USERNAME/.test(e.message) && !e.message.includes(PASS));
  });

  test("PAYMENTS_PROVIDER=clictopay selects the adapter through the PaymentProvider seam", () => {
    process.env.PAYMENTS_PROVIDER = "clictopay";
    process.env.CLICTOPAY_USERNAME = USER;
    process.env.CLICTOPAY_PASSWORD = PASS;
    assert.equal(paymentProvider().name, "clictopay");
    delete process.env.PAYMENTS_PROVIDER;
    assert.equal(paymentProvider().name, "konnect", "the default rail is unchanged");
  });
});

describe("ClicToPay · payments OFF refuses every call", () => {
  for (const env of ["test", "production"] as const) {
    test(`${env}: no PAYMENTS_ENABLED=1 → PaymentsDisabledError, nothing sent`, async () => {
      delete process.env.PAYMENTS_ENABLED;
      const f = fakeFetch(() => json({}));
      const p = provider({ env, fetchImpl: f.impl });
      await assert.rejects(p.register(REGISTER), PaymentsDisabledError);
      await assert.rejects(p.orderStatus("70906e55-7114-41d6-8332-4609dc6590f4"), PaymentsDisabledError);
      await assert.rejects(p.createCharge({ amountTnd: 10, description: "x" }), PaymentsDisabledError);
      assert.equal(f.calls.length, 0);
    });
  }
});

describe("ClicToPay · register.do", () => {
  test("success: POST, form-urlencoded, integer millimes, currency 788, every parameter", async () => {
    const f = fakeFetch(() => json({ orderId: "70906e55-7114-41d6-8332-4609dc6590f4", formUrl: "https://test.clictopay.com/merchants/test/payment_fr.html?mdOrder=70906e55" }));
    const r = await provider({ fetchImpl: f.impl }).register(REGISTER);
    assert.equal(r.kind, "ok");
    assert.equal(r.kind === "ok" && r.data.orderId, "70906e55-7114-41d6-8332-4609dc6590f4");
    assert.match(r.kind === "ok" ? r.data.formUrl : "", /^https:\/\/test\.clictopay\.com\//);
    const c = f.calls[0];
    assert.equal(c.url, "https://test.clictopay.com/payment/rest/register.do");
    assert.equal(c.method, "POST");
    assert.match(c.contentType ?? "", /application\/x-www-form-urlencoded/);
    assert.equal(c.body.get("userName"), USER);
    assert.equal(c.body.get("password"), PASS);
    assert.equal(c.body.get("orderNumber"), "TNJ-TEST-0001");
    assert.equal(c.body.get("amount"), "10000");
    assert.equal(c.body.get("currency"), "788");
    assert.equal(c.body.get("returnUrl"), REGISTER.returnUrl);
    assert.equal(c.body.get("failUrl"), REGISTER.failUrl);
    assert.equal(c.body.get("language"), "fr");
    assert.equal(c.body.get("pageView"), "DESKTOP");
    assert.equal(c.body.get("description"), REGISTER.description);
  });

  test('errorCode "0" is success too', async () => {
    const f = fakeFetch(() => json({ errorCode: "0", orderId: "id-1", formUrl: "https://test.clictopay.com/x" }));
    assert.equal((await provider({ fetchImpl: f.impl }).register(REGISTER)).kind, "ok");
  });

  test("a non-integer or negative amount never leaves the process", async () => {
    const f = fakeFetch(() => json({}));
    const p = provider({ fetchImpl: f.impl });
    await assert.rejects(p.register({ ...REGISTER, amountMillimes: 10.5 }), /amount/);
    await assert.rejects(p.register({ ...REGISTER, amountMillimes: 0 }), /amount/);
    assert.equal(f.calls.length, 0);
  });

  for (const code of [1, 3, 4, 5, 7]) {
    test(`errorCode ${code} → provider-error ${code}, no orderId`, async () => {
      const f = fakeFetch(() => json({ errorCode: String(code), errorMessage: `msg ${code}` }));
      const r = await provider({ fetchImpl: f.impl }).register(REGISTER);
      assert.equal(r.kind, "provider-error");
      assert.equal(r.kind === "provider-error" && r.errorCode, code);
      assert.equal(r.kind === "provider-error" && r.errorMessage, `msg ${code}`);
    });
  }

  test("success without an orderId or formUrl is not success", async () => {
    const f = fakeFetch(() => json({ errorCode: "0" }));
    assert.equal((await provider({ fetchImpl: f.impl }).register(REGISTER)).kind, "invalid-response");
  });
});

describe("ClicToPay · getOrderStatusExtended.do", () => {
  test("the manual's paid response, normalised (string errorCode and currency)", async () => {
    const f = fakeFetch(() => json(PAID));
    const r = await provider({ fetchImpl: f.impl }).orderStatus("70906e55-7114-41d6-8332-4609dc6590f4");
    assert.equal(r.kind, "ok");
    if (r.kind !== "ok") return;
    assert.deepEqual(
      { ...r.data, raw: undefined },
      {
        errorCode: 0,
        errorMessage: "Success",
        orderNumber: "TNJ-TEST-0001",
        orderStatus: 2,
        actionCode: 0,
        actionCodeDescription: "Request processed successfully",
        amountMillimes: 10000,
        currency: 788,
        approvalCode: "365067",
        maskedPan: "410000**9143",
        raw: undefined,
      },
    );
    assert.equal(f.calls[0].url, "https://test.clictopay.com/payment/rest/getOrderStatusExtended.do");
    assert.equal(f.calls[0].body.get("orderId"), "70906e55-7114-41d6-8332-4609dc6590f4");
    assert.equal(f.calls[0].body.get("password"), PASS);
  });

  test("language: ar is not accepted by this call (fr|en only), so it is sent as fr", async () => {
    const f = fakeFetch(() => json(PAID));
    await provider({ fetchImpl: f.impl }).orderStatus("id", { language: "ar" });
    assert.equal(f.calls[0].body.get("language"), "fr");
  });

  const MAP: [number, string][] = [[0, "pending"], [1, "pending"], [2, "paid"], [3, "failed"], [4, "refunded"], [5, "pending"], [6, "failed"]];
  for (const [status, expected] of MAP) {
    test(`orderStatus ${status} → ${expected}`, async () => {
      assert.equal(chargeStatusForOrderStatus(status), expected);
      const f = fakeFetch(() => json({ ...PAID, orderStatus: status }));
      const r = await provider({ fetchImpl: f.impl }).orderStatus("id");
      assert.equal(r.kind === "ok" && r.data.orderStatus, status);
    });
  }
  test("an absent or unknown orderStatus is pending, never paid", () => {
    assert.equal(chargeStatusForOrderStatus(null), "pending");
    assert.equal(chargeStatusForOrderStatus(9), "pending");
  });

  for (const code of [2, 5, 6, 7]) {
    test(`errorCode ${code} → provider-error, even with orderStatus 2 in the body`, async () => {
      const f = fakeFetch(() => json({ ...PAID, errorCode: String(code), errorMessage: `e${code}` }));
      const r = await provider({ fetchImpl: f.impl }).orderStatus("00000000-0000-0000-0000-000000000000");
      assert.equal(r.kind, "provider-error");
      assert.equal(r.kind === "provider-error" && r.errorCode, code);
    });
  }

  test("getChargeDetails (the seam) never reports paid on a provider error", async () => {
    const f = fakeFetch(() => json({ ...PAID, errorCode: "6" }));
    const d = await provider({ fetchImpl: f.impl }).getChargeDetails("id");
    assert.equal(d.outcome, "provider-error");
    assert.equal(d.status, "pending");
  });
});

describe("ClicToPay · timeouts and network errors", () => {
  test("a timeout is `unreachable`, not a crash", async () => {
    const hang = ((_u: string, init?: RequestInit) =>
      new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as typeof fetch;
    const r = await provider({ fetchImpl: hang, timeoutMs: 30 }).orderStatus("id");
    assert.deepEqual({ kind: r.kind, reason: r.kind === "unreachable" ? r.reason : null }, { kind: "unreachable", reason: "timeout" });
  });

  test("a network error is `unreachable`", async () => {
    const boom = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const r = await provider({ fetchImpl: boom }).register(REGISTER);
    assert.equal(r.kind === "unreachable" && r.reason, "network");
  });

  test("a non-JSON body or an HTTP error is `unreachable`", async () => {
    const html = fakeFetch(() => new Response("<html>maintenance</html>", { status: 200 }));
    const r1 = await provider({ fetchImpl: html.impl }).orderStatus("id");
    assert.equal(r1.kind === "unreachable" && r1.reason, "bad-json");
    const e502 = fakeFetch(() => new Response("bad gateway", { status: 502 }));
    const r2 = await provider({ fetchImpl: e502.impl }).orderStatus("id");
    assert.equal(r2.kind === "unreachable" && r2.reason, "http");
  });

  test("createCharge throws a typed error on a provider error (the seam)", async () => {
    const f = fakeFetch(() => json({ errorCode: "1", errorMessage: "dup" }));
    await assert.rejects(provider({ fetchImpl: f.impl }).createCharge({ amountTnd: 10, description: "x", orderNumber: "A", returnUrl: "http://x" }), (e: Error & { errorCode?: number }) => e.errorCode === 1);
  });
});

describe("ClicToPay · logs", () => {
  test("the API log has the fields the brief lists, never the password nor the cardholder", async () => {
    const f = fakeFetch((c) => (c.url.endsWith("register.do") ? json({ orderId: "oid-1", formUrl: "https://test.clictopay.com/f" }) : json(PAID)));
    const p = provider({ fetchImpl: f.impl });
    await p.register(REGISTER);
    await p.orderStatus("oid-1");
    assert.equal(logLines.length, 2);
    const status = JSON.parse(logLines[1]);
    for (const k of ["endpoint", "orderNumber", "orderId", "durationMs", "errorCode", "orderStatus", "actionCode"]) assert.ok(k in status, `log has ${k}`);
    const all = logLines.join("\n");
    assert.ok(!all.includes(PASS), "no password in the log");
    assert.ok(!all.includes(HOLDER), "no cardholder name in the log");
  });

  test("TEST: one recette line per call, params without the password, the full raw response", async () => {
    const f = fakeFetch(() => json(PAID));
    await provider({ fetchImpl: f.impl }).orderStatus("oid-1", { ctpCase: "CTP-03" });
    const lines = recetteLines();
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.case, "CTP-03");
    assert.equal(entry.endpoint, "getOrderStatusExtended.do");
    assert.equal(entry.params.password, undefined);
    assert.equal(entry.params.orderId, "oid-1");
    assert.deepEqual(entry.response, PAID);
    assert.ok(typeof entry.ts === "string");
    assert.ok(!lines[0].includes(PASS));
  });

  test("a provider refusal is logged as one, in both logs (not as the transport's « ok »)", async () => {
    const f = fakeFetch(() => json({ errorCode: 5, errorMessage: "Access denied" }));
    await provider({ fetchImpl: f.impl }).register(REGISTER, { ctpCase: "probe" });
    const api = JSON.parse(logLines[0]);
    assert.equal(api.outcome, "provider-error");
    assert.equal(api.level, "warn");
    assert.equal(api.errorCode, 5);
    assert.equal(JSON.parse(recetteLines()[0]).outcome, "provider-error");

    logLines = [];
    const g = fakeFetch(() => json({ ...PAID, errorCode: "6" }));
    await provider({ fetchImpl: g.impl }).orderStatus("x");
    assert.equal(JSON.parse(logLines[0]).outcome, "provider-error");

    logLines = [];
    const h = fakeFetch(() => json({ errorCode: "0" }));
    await provider({ fetchImpl: h.impl }).register(REGISTER);
    assert.equal(JSON.parse(logLines[0]).outcome, "invalid-response");
  });

  test("PRODUCTION never writes the recette log", async () => {
    const f = fakeFetch(() => json(PAID));
    await provider({ env: "production", fetchImpl: f.impl }).orderStatus("oid-1");
    assert.deepEqual(recetteLines(), []);
  });
});

describe("ClicToPay · the recette-only raw call (CTP-06)", () => {
  test("refuses unless CLICTOPAY_ENV=test", async () => {
    process.env.CLICTOPAY_ENV = "production";
    process.env.CLICTOPAY_USERNAME = USER;
    process.env.CLICTOPAY_PASSWORD = PASS;
    await assert.rejects(registerRaw({ orderNumber: "X" }), /CLICTOPAY_ENV=test/);
  });

  test("sends exactly the params given (no amount), with the credentials added", async () => {
    const f = fakeFetch(() => json({ errorCode: "4", errorMessage: "Montant vide" }));
    const r = await registerRaw({ orderNumber: "TNJ-CTP06", currency: "788", returnUrl: "http://x" }, { provider: provider({ fetchImpl: f.impl }), ctpCase: "CTP-06" });
    assert.equal(f.calls[0].body.has("amount"), false);
    assert.equal(f.calls[0].body.get("userName"), USER);
    assert.equal(r.kind === "provider-error" && r.errorCode, 4);
    assert.equal(JSON.parse(recetteLines()[0]).case, "CTP-06");
  });
});

describe("ClicToPay · boot check and the web allow-list (P5)", () => {
  const prod = (over: Record<string, string>) => ({
    NODE_ENV: "production",
    AUTH_SECRET: "k".repeat(40),
    CRON_SECRET: "c".repeat(32),
    DOC_ENCRYPTION_KEY: "ab".repeat(32),
    ...over,
  });
  const names = (env: NodeJS.ProcessEnv) => bootSecretProblems(env).map((p) => p.name);

  test("production as it is today (payments off, no ClicToPay variables) boots", () => {
    assert.deepEqual(names(prod({})), []);
  });
  test("payments on with ClicToPay selected: both credentials required, no length rule", () => {
    assert.deepEqual(names(prod({ PAYMENTS_ENABLED: "1", PAYMENTS_PROVIDER: "clictopay" })).sort(), ["CLICTOPAY_ENV", "CLICTOPAY_PASSWORD", "CLICTOPAY_USERNAME"]);
    // Review 18 Dec · M3: …and CLICTOPAY_ENV=production, said explicitly (ctp-16).
    assert.deepEqual(names(prod({ PAYMENTS_ENABLED: "1", PAYMENTS_PROVIDER: "clictopay", CLICTOPAY_USERNAME: "u", CLICTOPAY_PASSWORD: "p", CLICTOPAY_ENV: "production" })), []);
  });
  test("one credential without the other is refused, by name, without its value", () => {
    const found = bootSecretProblems(prod({ CLICTOPAY_USERNAME: "only-user-value" }));
    assert.deepEqual(found.map((p) => p.name), ["CLICTOPAY_PASSWORD"]);
    assert.ok(!found[0].message.includes("only-user-value"));
  });
  test("the web process never receives a ClicToPay variable", () => {
    assert.deepEqual((WEB_ENV_KEYS as string[]).filter((k) => k.startsWith("CLICTOPAY")), []);
  });
});
