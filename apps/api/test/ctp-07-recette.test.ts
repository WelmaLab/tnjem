import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { assertRecetteEnv, ctp06, ctp07, ctp08, extract, DUP_ORDER_NUMBER, ZERO_ORDER_ID } from "../../../tools/clictopay-recette/recette";

/* ClicToPay step 7 — the dev-only recette script (tools/clictopay-recette).

   CTP-06, 07 and 08 cannot come from the student UI, so a script makes them
   THROUGH OUR ADAPTER (never raw HTTP: ClicToPay rejects Postman-style results),
   each tagged with its case in the recette log, and refuses to run anywhere but the
   TEST sandbox. `extract` prints the raw response for column G of the Cahier.
   The bank here is a FAKE (no network); the log is a temp file. */

const dir = mkdtempSync(join(tmpdir(), "ctp-recette-"));
const LOG = join(dir, "recette.log");
const PASSWORD = "fake-password-do-not-log";
const registered = new Map<string, string>();
let sent: { endpoint: string; params: Record<string, string> }[] = [];

const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  let body: unknown;
  if (endpoint === "register.do") {
    if (!params.amount) body = { errorCode: "4", errorMessage: "Amount is empty" };
    else if (registered.has(params.orderNumber)) body = { errorCode: "1", errorMessage: "Order number is duplicated, order with given order number is processed already" };
    else {
      const orderId = crypto.randomUUID();
      registered.set(params.orderNumber, orderId);
      body = { orderId, formUrl: `https://test.clictopay.com/payment/merchants/x/payment_fr.html?mdOrder=${orderId}` };
    }
  } else body = { errorCode: "6", errorMessage: "Order not found" };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
const provider = new ClicToPayProvider({ env: "test", userName: "fake-user", password: PASSWORD, fetchImpl: fakeFetch, recetteLogPath: LOG, log: () => {} });

const env = { ...process.env };
before(() => {
  process.env.PAYMENTS_ENABLED = "1";
});
after(() => {
  Object.assign(process.env, env);
  rmSync(dir, { recursive: true, force: true });
});

describe("the guard", () => {
  test("runs only with CLICTOPAY_ENV=test, said explicitly", () => {
    assert.throws(() => assertRecetteEnv({}), /CLICTOPAY_ENV=test/);
    assert.throws(() => assertRecetteEnv({ CLICTOPAY_ENV: "production" }), /CLICTOPAY_ENV=test/);
    assert.throws(() => assertRecetteEnv({ CLICTOPAY_ENV: "test", PAYMENTS_ENABLED: "" }), /PAYMENTS_ENABLED=1/);
    assert.doesNotThrow(() => assertRecetteEnv({ CLICTOPAY_ENV: "test", PAYMENTS_ENABLED: "1" }));
  });

  test("a production adapter is refused before any call", async () => {
    const prod = new ClicToPayProvider({ env: "production", userName: "u", password: "p", fetchImpl: fakeFetch, recetteLogPath: null, log: () => {} });
    sent = [];
    await assert.rejects(ctp06(prod, "http://localhost:3000"), /TEST/);
    await assert.rejects(ctp07(prod, "http://localhost:3000"), /TEST/);
    await assert.rejects(ctp08(prod), /TEST/);
    assert.equal(sent.length, 0);
  });
});

describe("the three cases", () => {
  test("CTP-06: register.do WITHOUT amount → an error, no order id", async () => {
    sent = [];
    const r = await ctp06(provider, "http://localhost:3000");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].endpoint, "register.do");
    assert.equal(sent[0].params.amount, undefined);
    assert.equal(r.outcome, "provider-error");
    assert.notEqual(r.errorCode, 0);
    assert.equal(r.orderId, null);
    assert.equal(r.passed, true);
  });

  test("CTP-07: ORDER-DUP-TEST twice → the second is refused (or the same order), handled", async () => {
    sent = [];
    const r = await ctp07(provider, "http://localhost:3000");
    assert.equal(sent.length, 2);
    assert.ok(sent.every((s) => s.params.orderNumber === DUP_ORDER_NUMBER));
    assert.equal(r.first.outcome, "ok");
    assert.equal(r.second.outcome, "provider-error");
    assert.equal(r.second.errorCode, 1);
    assert.equal(r.passed, true);
    // Run again (the sandbox remembers the order): both are refused, still handled.
    const again = await ctp07(provider, "http://localhost:3000");
    assert.equal(again.first.errorCode, 1);
    assert.equal(again.passed, true);
  });

  test("CTP-08: the zero order id → an error, no crash", async () => {
    sent = [];
    const r = await ctp08(provider);
    assert.equal(sent[0].endpoint, "getOrderStatusExtended.do");
    assert.equal(sent[0].params.orderId, ZERO_ORDER_ID);
    assert.equal(ZERO_ORDER_ID, "00000000-0000-0000-0000-000000000000");
    assert.equal(r.outcome, "provider-error");
    assert.notEqual(r.errorCode, 0);
    assert.equal(r.passed, true);
  });
});

describe("the recette log", () => {
  test("every call is a line, tagged with its case, never with the password", () => {
    const lines = readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const cases = lines.map((l) => l.case);
    assert.ok(cases.includes("CTP-06") && cases.includes("CTP-07") && cases.includes("CTP-08"));
    assert.doesNotMatch(readFileSync(LOG, "utf8"), new RegExp(PASSWORD));
  });

  test("extract: the raw response JSON for one case (column G), the last call by default", () => {
    const g = extract(LOG, { ctpCase: "CTP-08" });
    assert.equal(g.length, 1);
    assert.deepEqual(JSON.parse(g[0].response), { errorCode: "6", errorMessage: "Order not found" });
    const dup = extract(LOG, { ctpCase: "CTP-07", all: true });
    assert.equal(dup.length, 4);
  });

  test("extract by our order reference (the cases run through the app: CTP-01…05)", () => {
    const [first] = extract(LOG, { ctpCase: "CTP-07", all: true });
    const byRef = extract(LOG, { orderNumber: DUP_ORDER_NUMBER, all: true });
    assert.equal(byRef.length, 4);
    assert.equal(byRef[0].ts, first.ts);
  });
});
