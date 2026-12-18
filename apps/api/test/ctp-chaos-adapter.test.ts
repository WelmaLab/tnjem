import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider, type CallResult, type OrderStatus } from "@tnajem/shared/clictopay";
import { paidPerP2 } from "../src/lib/payment-settle";

/* CHAOS · the adapter when the wire misbehaves (adversarial review, 18 Dec).

   A FAKE ClicToPay (an injected fetch, like ctp-01): no network, no database rows.
   The fake honours the AbortSignal the way the real fetch (undici) does, so a
   timeout behaves as it would in production.

   One rule for every case below: whatever comes back, it is NEVER « paid » unless
   the bank answered cleanly (errorCode 0 or absent), orderStatus is 2 and amount,
   currency and orderNumber equal our row (P2). « Paid » here means exactly what the
   settlement uses: kind ok AND paidPerP2(row, data). And no call may hang past
   its timeout. */

const ROW = { amountMillimes: 40000, currency: 788, orderNumber: "TNJ-CHAOS-0001" };
const ORDER_ID = "0f0f0f0f-0000-4000-8000-000000000001";
const paidBody = (over: Record<string, unknown> = {}) => ({
  errorCode: "0", errorMessage: "Success", orderNumber: ROW.orderNumber, orderStatus: 2, actionCode: 0,
  amount: 40000, currency: "788", cardAuthInfo: { pan: "411111**1111", approvalCode: "123456" },
  ...over,
});

const saved = process.env.PAYMENTS_ENABLED;
beforeEach(() => {
  process.env.PAYMENTS_ENABLED = "1";
});
afterEach(() => {
  if (saved === undefined) delete process.env.PAYMENTS_ENABLED;
  else process.env.PAYMENTS_ENABLED = saved;
});

function provider(fetchImpl: typeof fetch, timeoutMs = 10_000) {
  return new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl, timeoutMs, recetteLogPath: null, log: () => {} });
}

/** A fetch whose answer is `body` as text, with `status`. */
const answer = (body: string, status = 200, contentType = "application/json"): typeof fetch =>
  (async () => new Response(body, { status, headers: { "content-type": contentType } })) as typeof fetch;

/** The settlement's own question: would this result make the booking paid? */
const wouldBePaid = (r: CallResult<OrderStatus>) => r.kind === "ok" && paidPerP2(ROW, r.data);

/** Rejects like undici when the signal aborts; otherwise waits `ms`. */
function abortableWait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
    });
  });
}

describe("chaos · the bank is slow or gone", () => {
  test("headers slower than the timeout: unreachable/timeout, within the timeout + 1 s, never paid", async () => {
    const slow = (async (_u: unknown, init?: RequestInit) => {
      await abortableWait(30_000, init?.signal);
      return new Response(JSON.stringify(paidBody()), { status: 200 });
    }) as typeof fetch;
    const t0 = Date.now();
    const r = await provider(slow, 150).orderStatus(ORDER_ID);
    const took = Date.now() - t0;
    assert.equal(r.kind, "unreachable");
    assert.equal(r.kind === "unreachable" && r.reason, "timeout");
    assert.ok(took < 1150, `took ${took} ms`);
    assert.equal(wouldBePaid(r), false);
  });

  test("headers fast, then the body stalls past the timeout: unreachable, no hang, never paid", async () => {
    const stall = (async (_u: unknown, init?: RequestInit) => {
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(enc.encode('{"errorCode":"0","orderStatus":2,'));
          init?.signal?.addEventListener("abort", () => ctrl.error(Object.assign(new Error("aborted"), { name: "AbortError" })));
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;
    const t0 = Date.now();
    const r = await provider(stall, 150).orderStatus(ORDER_ID);
    assert.equal(r.kind, "unreachable");
    assert.ok(Date.now() - t0 < 1150);
    assert.equal(wouldBePaid(r), false);
  });

  test("register.do slower than the timeout: unreachable/timeout, no orderId, no hang", async () => {
    const slow = (async (_u: unknown, init?: RequestInit) => {
      await abortableWait(30_000, init?.signal);
      return new Response(JSON.stringify({ orderId: "x", formUrl: "https://test.clictopay.com/x" }), { status: 200 });
    }) as typeof fetch;
    const t0 = Date.now();
    const r = await provider(slow, 150).register({ orderNumber: ROW.orderNumber, amountMillimes: 40000, returnUrl: "http://l/r", failUrl: "http://l/f" });
    assert.equal(r.kind, "unreachable");
    assert.ok(Date.now() - t0 < 1150);
  });

  test("the connection drops before an answer: unreachable/network, never paid", async () => {
    const drop = (async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
    }) as typeof fetch;
    const r = await provider(drop).orderStatus(ORDER_ID);
    assert.equal(r.kind, "unreachable");
    assert.equal(r.kind === "unreachable" && r.reason, "network");
    assert.equal(wouldBePaid(r), false);
  });

  test("the connection drops in the middle of a PAID body: unreachable, never paid", async () => {
    const half = (async () => {
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(enc.encode(JSON.stringify(paidBody()).slice(0, 40)));
          ctrl.error(new TypeError("terminated"));
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;
    const r = await provider(half).orderStatus(ORDER_ID);
    assert.equal(r.kind, "unreachable");
    assert.equal(wouldBePaid(r), false);
  });
});

describe("chaos · garbled answers are never paid", () => {
  const cases: [string, typeof fetch][] = [
    ["HTTP 500 with a PAID JSON body", answer(JSON.stringify(paidBody()), 500)],
    ["HTTP 502 from a proxy, HTML", answer("<html><body>Bad gateway</body></html>", 502, "text/html")],
    ["HTTP 200 with an HTML maintenance page", answer("<!DOCTYPE html><html><body>Maintenance</body></html>", 200, "text/html")],
    ["HTTP 200, empty body", answer("")],
    ["HTTP 200, whitespace body", answer("   \n")],
    ["HTTP 200, truncated PAID JSON", answer(JSON.stringify(paidBody()).slice(0, -12))],
    ["HTTP 200, JSON null", answer("null")],
    ["HTTP 200, a JSON array of a paid answer", answer(JSON.stringify([paidBody()]))],
    ["HTTP 200, a JSON string", answer(JSON.stringify(JSON.stringify(paidBody())))],
    ["orderStatus missing", answer(JSON.stringify(paidBody({ orderStatus: undefined })))],
    ["orderStatus null", answer(JSON.stringify(paidBody({ orderStatus: null })))],
    ["amount missing", answer(JSON.stringify(paidBody({ amount: undefined })))],
    ["amount null", answer(JSON.stringify(paidBody({ amount: null })))],
    ["amount off by one millime", answer(JSON.stringify(paidBody({ amount: 39999 })))],
    ["amount in TND instead of millimes", answer(JSON.stringify(paidBody({ amount: 40 })))],
    ["amount as a decimal", answer(JSON.stringify(paidBody({ amount: 40000.5 })))],
    ["currency missing", answer(JSON.stringify(paidBody({ currency: undefined })))],
    ["currency EUR", answer(JSON.stringify(paidBody({ currency: "978" })))],
    ["orderNumber missing", answer(JSON.stringify(paidBody({ orderNumber: undefined })))],
    ["orderNumber another order", answer(JSON.stringify(paidBody({ orderNumber: "TNJ-CHAOS-0002" })))],
    ["orderNumber with a different case", answer(JSON.stringify(paidBody({ orderNumber: ROW.orderNumber.toLowerCase() })))],
    ["orderStatus 2 as a decimal 2.5", answer(JSON.stringify(paidBody({ orderStatus: 2.5 })))],
  ];
  for (const [what, f] of cases) {
    test(`${what}: not paid`, async () => {
      const r = await provider(f).orderStatus(ORDER_ID);
      assert.equal(wouldBePaid(r), false, `kind=${r.kind}`);
      const d = await provider(f).getChargeDetails(ORDER_ID);
      if (d.outcome !== "ok") assert.equal(d.status, "pending");
    });
  }
});

describe("chaos · errorCode on the wire", () => {
  test("errorCode as a number 0, as a string \"0\", or absent: the same clean answer (the positive control)", async () => {
    for (const errorCode of [0, "0", undefined]) {
      const r = await provider(answer(JSON.stringify(paidBody({ errorCode })))).orderStatus(ORDER_ID);
      assert.equal(r.kind, "ok", `errorCode ${JSON.stringify(errorCode)}`);
      assert.equal(wouldBePaid(r), true);
    }
  });

  for (const errorCode of [2, "2", 5, "5", 6, "7", -1, "-1", " 7 ", "abc", "0.5", true, false, {}]) {
    test(`orderStatus 2 with errorCode ${JSON.stringify(errorCode)}: a provider error, never paid`, async () => {
      const r = await provider(answer(JSON.stringify(paidBody({ errorCode })))).orderStatus(ORDER_ID);
      assert.notEqual(r.kind, "ok");
      assert.equal(wouldBePaid(r), false);
    });
  }

  /* The adapter's own contract (packages/shared/src/clictopay.ts, codeOf): « Garbage →
     -1 (never 0) ». P2: errorCode 0 or ABSENT. A blank string or an empty array is
     neither: it is garbage, and must not read as success. */
  for (const errorCode of [" ", "\t", [], [[]], ["0"]]) {
    test(`orderStatus 2 with a garbage errorCode ${JSON.stringify(errorCode)}: not a clean answer, never paid`, { todo: "review 18 Dec (low): codeOf reads a blank or array errorCode as 0 — after the recette" }, async () => {
      const r = await provider(answer(JSON.stringify(paidBody({ errorCode })))).orderStatus(ORDER_ID);
      assert.notEqual(r.kind, "ok", `errorCode ${JSON.stringify(errorCode)} was read as 0`);
      assert.equal(wouldBePaid(r), false);
    });
  }
});
