import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider, type RegisterInput, type CallMeta } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS, tndToMillimes } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { cancelClassForEveryone } from "../src/lib/class-cancel";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, endRebookCooldown, type App } from "./support/fx";

/* CHAOS · POST /payments/clictopay/start when register.do misbehaves, when clicks
   race, and when the seat changes under the order (adversarial review, 18 Dec).

   The bank is a FAKE (an injected fetch, as in ctp-03): no network. register.do can
   be made to hang behind a gate the test opens, to time out (the fake honours the
   AbortSignal like the real fetch), to drop, or to answer garbage.

   What is correct: a failed register leaves the row `failed` and a retry opens a
   NEW order; at most ONE pending order per booking whatever the clicks; never a
   payment page for a seat that is not held any more; and the order the student is
   sent to always charges the booking's own price. */

type Sent = { endpoint: string; params: Record<string, string> };
let sent: Sent[] = [];
type RegisterBehaviour = (params: Record<string, string>, signal: AbortSignal | null | undefined) => Promise<Response>;
const okRegister: RegisterBehaviour = async () =>
  json({ orderId: crypto.randomUUID(), formUrl: `https://test.clictopay.com/payment/merchants/x/payment_fr.html?mdOrder=${crypto.randomUUID()}` });
let register: RegisterBehaviour = okRegister;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const abortable = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    });
  });
/** A gate the test opens: register.do waits behind it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  if (endpoint === "register.do") return register(params, init?.signal);
  return json({ errorCode: "0", orderNumber: params.orderId, orderStatus: 0, amount: 40000, currency: "788" });
};
const fakeProvider = () =>
  new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: fakeFetch, timeoutMs: 300, recetteLogPath: null, log: () => {} });

/** The adapter itself throwing on register (a bad config, payments switched off mid-flight). */
class ThrowingProvider extends ClicToPayProvider {
  override async register(_i: RegisterInput, _m?: CallMeta): Promise<never> {
    throw new Error("boom: the adapter refused");
  }
}

let app: App;
const env = { ...process.env };
before(async () => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
  process.env.CLICTOPAY_RETURN_BASE_URL = "http://localhost:3000";
  setCardProviderForTests(fakeProvider());
  app = await startApp();
});
after(async () => {
  setCardProviderForTests(null);
  Object.assign(process.env, env);
  await stopApp(app);
});
beforeEach(() => {
  sent = [];
  register = okRegister;
  setCardProviderForTests(fakeProvider());
  process.env.PAYMENTS_ENABLED = "1";
});

const start = (cookie: string, bookingId: string) =>
  app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId, locale: "fr" }, headers: { cookie } })
    .then((r) => ({ status: r.statusCode, body: r.json() as any }));
const paymentsOf = (bookingId: string) =>
  sql<{ status: string; order_number: string; provider_ref: string | null; form_url: string | null; amount_millimes: number; provider_error_code: string | null }[]>`
    select status, order_number, provider_ref, form_url, amount_millimes, provider_error_code from payments where booking_id = ${bookingId} order by created_at`;
const bookingOf = async (id: string) =>
  (await sql<{ status: string; payment_due_at: string | null; price_tnd: string | null }[]>`select status, payment_due_at, price_tnd from bookings where id = ${id}`)[0];
const registers = () => sent.filter((s) => s.endpoint === "register.do");

async function held(o: { seats?: number } = {}) {
  const student = await seedProfile();
  const cookie = await login(student.id);
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id, seats: o.seats });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true);
  sent = [];
  return { student, cookie, tutor, cls, bookingId: r.body.bookingId as string };
}

async function waitFor(cond: () => boolean, what: string, ms = 5_000) {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("chaos · register.do fails after our row was written", () => {
  const failures: [string, RegisterBehaviour, RegExp][] = [
    ["times out (the bank may have created the order; we have no orderId)", (_p, s) => abortable(30_000, s).then(() => json({})), /^unreachable:timeout$/],
    ["the connection drops", async () => { throw new TypeError("fetch failed"); }, /^unreachable:network$/],
    ["answers HTTP 500", async () => json({ errorCode: "7", errorMessage: "System error" }, 500), /^unreachable:http$/],
    ["answers an HTML page", async () => new Response("<html>oops</html>", { status: 200 }), /^unreachable:bad-json$/],
    ["answers errorCode 1 (order number already used)", async () => json({ errorCode: "1", errorMessage: "Order number is duplicated" }), /^1$/],
    ["answers OK without a formUrl", async () => json({ orderId: crypto.randomUUID() }), /^invalid-response$/],
  ];
  for (const [what, behaviour, code] of failures) {
    test(`register.do ${what}: the row ends failed, no hang, and a retry opens a NEW order`, async () => {
      const h = await held();
      register = behaviour;
      const t0 = Date.now();
      const r = await start(h.cookie, h.bookingId);
      assert.ok(Date.now() - t0 < 3_000, "no hanging request");
      assert.equal(r.body.ok, false);
      assert.ok(r.body.message, "a clean message for the student");
      const [first] = await paymentsOf(h.bookingId);
      assert.equal(first.status, "failed");
      assert.match(String(first.provider_error_code), code);
      assert.equal((await bookingOf(h.bookingId)).status, "reserved", "the seat stays held");

      register = okRegister;
      const again = await start(h.cookie, h.bookingId);
      assert.equal(again.body.ok, true);
      const rows = await paymentsOf(h.bookingId);
      assert.equal(rows.length, 2);
      assert.equal(rows.filter((p) => p.status === "pending").length, 1);
      assert.notEqual(rows[1].order_number, rows[0].order_number, "a NEW orderNumber, never the failed one");
      assert.equal(rows[1].form_url, again.body.formUrl);
    });
  }

  test("the adapter itself throws: failed, a clean message, and a retry works", async () => {
    const h = await held();
    setCardProviderForTests(new ThrowingProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: fakeFetch, recetteLogPath: null, log: () => {} }));
    const r = await start(h.cookie, h.bookingId);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, false);
    assert.equal((await paymentsOf(h.bookingId))[0].status, "failed");
    setCardProviderForTests(fakeProvider());
    const again = await start(h.cookie, h.bookingId);
    assert.equal(again.body.ok, true);
    assert.equal((await paymentsOf(h.bookingId)).filter((p) => p.status === "pending").length, 1);
  });
});

describe("chaos · « Payer » clicked three times at once", () => {
  test("register.do held open: ONE order at the bank, one pending row, every page the same, the rest « busy »", async () => {
    const h = await held();
    const g = gate();
    register = async (p, s) => {
      await g.opened;
      return okRegister(p, s);
    };
    const all = Promise.all([start(h.cookie, h.bookingId), start(h.cookie, h.bookingId), start(h.cookie, h.bookingId)]);
    await waitFor(() => registers().length >= 1, "the first register.do");
    g.open();
    const rs = await all;
    assert.equal(registers().length, 1, "register.do called once");
    const rows = await paymentsOf(h.bookingId);
    assert.equal(rows.filter((p) => p.status === "pending").length, 1);
    assert.equal(rows.length, 1, "no second row, not even a failed one");
    const pages = new Set(rs.filter((r) => r.body.ok).map((r) => r.body.formUrl));
    assert.equal(pages.size, 1, "the responses agree on one payment page");
    assert.equal([...pages][0], rows[0].form_url);
    for (const r of rs) if (!r.body.ok) assert.equal(r.body.error, "busy");
    // And once it is open, a fourth click gets that same page.
    const fourth = await start(h.cookie, h.bookingId);
    assert.equal(fourth.body.formUrl, rows[0].form_url);
    assert.equal(registers().length, 1);
  });
});

describe("chaos · the seat changes under the order", () => {
  test("a hold that has run out: « expired », the bank is not asked", async () => {
    const h = await held();
    await sql`update bookings set payment_due_at = now() - interval '1 second' where id = ${h.bookingId}`;
    const r = await start(h.cookie, h.bookingId);
    assert.deepEqual([r.body.ok, r.body.error], [false, "expired"]);
    assert.equal(registers().length, 0);
  });

  test("the hold ran out and the job gave the seat back: not payable, the bank is not asked", async () => {
    const h = await held();
    await sql`update bookings set payment_due_at = now() - interval '1 minute' where id = ${h.bookingId}`;
    await runPaymentReconciliation({ onlyStudents: [h.student.id] });
    assert.equal((await bookingOf(h.bookingId)).status, "cancelled");
    const r = await start(h.cookie, h.bookingId);
    assert.equal(r.body.ok, false);
    assert.equal(registers().length, 0);
  });

  test("the tutor cancelled the class: not payable, the bank is not asked", async () => {
    const h = await held();
    await cancelClassForEveryone({ ...h.cls, scheduledAt: new Date(Date.now() + 72 * 3600_000), priceTnd: "40", tutorId: h.tutor.id },
      { actor: "tutor", actorProfileId: h.tutor.profileId, reason: "chaos", notifyKey: "classCancelledByTutor" });
    const r = await start(h.cookie, h.bookingId);
    assert.deepEqual([r.body.ok, r.body.error], [false, "not-payable"]);
    assert.equal(registers().length, 0);
  });

  test("the tutor cancelled the class while an order was open: a second « Payer » does NOT hand back the old page", async () => {
    const h = await held();
    const first = await start(h.cookie, h.bookingId);
    assert.equal(first.body.ok, true);
    await cancelClassForEveryone({ ...h.cls, scheduledAt: new Date(Date.now() + 72 * 3600_000), priceTnd: "40", tutorId: h.tutor.id },
      { actor: "tutor", actorProfileId: h.tutor.profileId, reason: "chaos", notifyKey: "classCancelledByTutor" });
    const r = await start(h.cookie, h.bookingId);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.formUrl, undefined);
  });

  test("register.do stalls past the job's 2 minutes, the job closes the order (no-order), then the bank answers: no page is handed out", async () => {
    const h = await held();
    const g = gate();
    register = async (p, s) => {
      await g.opened;
      return okRegister(p, s);
    };
    const pending = start(h.cookie, h.bookingId);
    await waitFor(() => registers().length >= 1, "register.do");
    await sql`update payments set created_at = now() - interval '3 minutes' where booking_id = ${h.bookingId}`;
    await runPaymentReconciliation({ onlyStudents: [h.student.id] });
    assert.equal((await paymentsOf(h.bookingId))[0].status, "failed");
    g.open();
    const r = await pending;
    assert.equal(r.body.ok, false, "a page was handed out for an order we already closed — paid there, failed here for good");
    assert.equal(r.body.formUrl, undefined);
  });

  test("the hold ends while register.do is still out, and the job gives the seat back: the student is NOT sent to pay for it", async () => {
    const h = await held();
    const g = gate();
    register = async (p, s) => {
      await g.opened;
      return okRegister(p, s);
    };
    const pending = start(h.cookie, h.bookingId);
    await waitFor(() => registers().length >= 1, "register.do");
    // The clock reaches the seat's deadline while the bank is still answering; the job runs.
    await sql`update bookings set payment_due_at = now() - interval '1 second' where id = ${h.bookingId}`;
    await runPaymentReconciliation({ onlyStudents: [h.student.id] });
    const seatAfterJob = (await bookingOf(h.bookingId)).status;
    g.open();
    const r = await pending;
    if (r.body.ok) {
      assert.equal(seatAfterJob, "reserved",
        `start answered a payment page, but the seat had been given back (booking ${seatAfterJob}, order ${(await paymentsOf(h.bookingId))[0].status})`);
    }
  });

  test("the student cancels with an order open, the price changes, they re-book: the page they get charges the NEW price", { todo: "review 18 Dec (medium): a pending order is reused whatever the current price — after the recette" }, async () => {
    const h = await held();
    const first = await start(h.cookie, h.bookingId);
    assert.equal(first.body.ok, true);
    const c = await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });
    assert.equal(c.body.ok, true);
    await endRebookCooldown(h.bookingId);
    // The tutor lowers the price (or a promotion now applies): the booking's own price is what is owed.
    await sql`update classes set price_tnd = '30' where id = ${h.cls.id}`;
    const again = await call(app, "POST", "/bookings", h.cookie, { classId: h.cls.id });
    assert.equal(again.body.paymentDue, true);
    assert.equal(again.body.bookingId, h.bookingId, "the same booking row, re-reserved");
    const owed = tndToMillimes((await bookingOf(h.bookingId)).price_tnd ?? "0");
    assert.equal(owed, 30000);

    const r = await start(h.cookie, h.bookingId);
    assert.equal(r.body.ok, true);
    const [order] = await sql<{ amount_millimes: number; order_number: string }[]>`
      select amount_millimes, order_number from payments where form_url = ${r.body.formUrl}`;
    assert.equal(order.amount_millimes, owed, `the page charges ${order.amount_millimes} millimes for a seat that now costs ${owed}`);
  });
});
