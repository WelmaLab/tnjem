import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS, newOrderNumber } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, grantAdmin, type App } from "./support/fx";

/* ClicToPay step 4 — POST /payments/clictopay/check and the settlement.

   P2: paid ONLY when getOrderStatusExtended.do says errorCode 0 (or absent),
       orderStatus 2, and amount, currency and orderNumber equal OUR row.
   P3: the pending → paid transition is a conditional update; the confirmation is
       sent by the one writer that made it, once.
   CTP-05: a return URL with no payment, someone else's ref, or an unpaid ref
       confirms nothing.
   The bank is a FAKE (injected fetch): no network. */

type Sent = { endpoint: string; params: Record<string, string> };
let sent: Sent[] = [];
let status: (params: Record<string, string>) => unknown = () => ({});
let fetchFails = false;
let delayMs = 0;

const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  if (fetchFails) throw new TypeError("fetch failed");
  const body = endpoint === "register.do"
    ? { orderId: `0f0f0f0f-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`, formUrl: "https://test.clictopay.com/payment/merchants/x/payment_fr.html" }
    : status(params);
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

/** What ClicToPay answers for a paid order — strings where the manual shows strings. */
const paidAnswer = (orderNumber: string, over: Record<string, unknown> = {}) => ({
  errorCode: "0", errorMessage: "Success", orderNumber, orderStatus: 2, actionCode: 0,
  actionCodeDescription: "", amount: 40000, currency: "788",
  cardAuthInfo: { pan: "411111**1111", approvalCode: "123456", cardholderName: "SHOULD NOT BE KEPT" },
  ...over,
});

let app: App;
const refs: string[] = [];
const env = { ...process.env };
before(async () => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
  process.env.CLICTOPAY_RETURN_BASE_URL = "http://localhost:3000";
  setCardProviderForTests(
    new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: fakeFetch, recetteLogPath: null, log: () => {} }),
  );
  app = await startApp();
});
after(async () => {
  setCardProviderForTests(null);
  Object.assign(process.env, env);
  // Admins outside this file's fixtures may have been told about OUR orders: take those rows back.
  if (refs.length) await sql`delete from notifications where msg_key = 'paymentRefundNeeded' and msg_params->>'orderNumber' in ${sql(refs)}`;
  await stopApp(app);
});
beforeEach(() => {
  sent = [];
  fetchFails = false;
  delayMs = 0;
  status = () => ({ errorCode: "0", orderStatus: 0, amount: 40000, currency: "788" });
  process.env.PAYMENTS_ENABLED = "1";
});

const check = (cookie: string | null, body: unknown) =>
  app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.check, payload: body as object, headers: cookie ? { cookie } : {} })
    .then((r) => ({ status: r.statusCode, body: r.json() as any }));
const start = (cookie: string, bookingId: string) =>
  app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId, locale: "fr" }, headers: { cookie } })
    .then((r) => r.json() as any);

const notes = async (profileId: string, key?: string) =>
  (await sql<{ n: number }[]>`select count(*)::int n from notifications where profile_id = ${profileId} and (${key ?? null}::text is null or msg_key = ${key ?? null})`)[0].n;
const payment = async (orderNumber: string) =>
  (await sql<{
    status: string; paid_at: string | null; order_status: number | null; action_code: number | null; approval_code: string | null;
    masked_pan: string | null; refund_needed: boolean; refund_due_tnd: string | null; last_checked_at: string | null; provider_error_code: string | null;
  }[]>`select * from payments where order_number = ${orderNumber}`)[0];
const booking = async (id: string) =>
  (await sql<{ status: string; payment_due_at: string | null }[]>`select status, payment_due_at from bookings where id = ${id}`)[0];

/** A student holding a priced seat, with an order started: the state the return page meets. */
async function startedOrder(o: { seats?: number } = {}) {
  const p = await seedProfile();
  const cookie = await login(p.id);
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id, seats: o.seats });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true);
  const s = await start(cookie, r.body.bookingId);
  assert.equal(s.ok, true);
  const [row] = await sql<{ order_number: string; provider_ref: string }[]>`
    select order_number, provider_ref from payments where booking_id = ${r.body.bookingId} and status = 'pending'`;
  sent = [];
  refs.push(row.order_number);
  return { student: p, cookie, tutor, cls, bookingId: r.body.bookingId as string, ref: row.order_number, orderId: row.provider_ref };
}

describe("CTP-05 — the return URL alone confirms nothing", () => {
  test("no such order: unknown, the bank is not asked", async () => {
    const p = await seedProfile();
    const r = await check(await login(p.id), { ref: newOrderNumber() });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.status, "unknown");
    assert.equal(sent.length, 0);
  });

  test("someone else's order: unknown, nothing read, nothing changed", async () => {
    const o = await startedOrder();
    status = (p) => paidAnswer(o.ref); // even if it IS paid
    const stranger = await seedProfile();
    const r = await check(await login(stranger.id), { ref: o.ref });
    assert.equal(r.body.status, "unknown");
    assert.equal(sent.length, 0);
    assert.equal((await payment(o.ref)).status, "pending");
    assert.equal((await booking(o.bookingId)).status, "reserved");
  });

  test("not signed in: unknown", async () => {
    const o = await startedOrder();
    const r = await check(null, { ref: o.ref });
    assert.equal(r.body.status, "unknown");
    assert.equal(sent.length, 0);
  });

  test("an order not paid yet (orderStatus 0): pending, nothing confirmed", async () => {
    const o = await startedOrder();
    status = () => ({ errorCode: "0", orderNumber: o.ref, orderStatus: 0, amount: 40000, currency: "788" });
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.body.status, "pending");
    assert.equal(sent[0].endpoint, "getOrderStatusExtended.do");
    assert.equal(sent[0].params.orderId, o.orderId);
    assert.equal((await payment(o.ref)).status, "pending");
    assert.ok((await payment(o.ref)).last_checked_at);
    assert.equal((await booking(o.bookingId)).status, "reserved");
    assert.equal(await notes(o.student.id), 0);
  });

  test("issue=1 changes nothing about the result", async () => {
    const o = await startedOrder();
    const r = await check(o.cookie, { ref: o.ref, issue: true });
    assert.equal(r.body.status, "pending");
  });
});

describe("P2 — paid only on the bank's word AND our numbers", () => {
  test("the clean answer: paid, booking paid, confirmation sent, the hold cleared", async () => {
    const o = await startedOrder();
    status = () => paidAnswer(o.ref);
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.body.status, "paid");
    assert.equal(r.body.booking.classId, o.cls.id);
    assert.equal(r.body.booking.title, o.cls.title);
    const p = await payment(o.ref);
    assert.equal(p.status, "paid");
    assert.ok(p.paid_at);
    assert.equal(p.order_status, 2);
    assert.equal(p.action_code, 0);
    assert.equal(p.approval_code, "123456");
    assert.equal(p.masked_pan, "411111**1111");
    const b = await booking(o.bookingId);
    assert.equal(b.status, "paid");
    assert.equal(b.payment_due_at, null);
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
    assert.equal(await notes(o.tutor.profileId, "bookingNew"), 1);
    // P4: no cardholder name anywhere in the row.
    const [whole] = await sql`select row_to_json(p)::text t from payments p where order_number = ${o.ref}`;
    assert.doesNotMatch(String(whole.t), /SHOULD NOT BE KEPT/);
  });

  const mismatches: [string, (ref: string) => Record<string, unknown>][] = [
    ["amount", (ref) => paidAnswer(ref, { amount: 39999 })],
    ["amount as a float-looking string", (ref) => paidAnswer(ref, { amount: "40000.5" })],
    ["currency", (ref) => paidAnswer(ref, { currency: "978" })],
    ["orderNumber", (ref) => paidAnswer(ref, { orderNumber: `${ref}X` })],
    ["orderNumber absent", (ref) => paidAnswer(ref, { orderNumber: undefined })],
    ["errorCode ≠ 0 with orderStatus 2", (ref) => paidAnswer(ref, { errorCode: "2", errorMessage: "Order is declined" })],
  ];
  for (const [what, answer] of mismatches) {
    test(`orderStatus 2 but ${what}: NOT paid`, async () => {
      const o = await startedOrder();
      status = () => answer(o.ref);
      const r = await check(o.cookie, { ref: o.ref });
      assert.equal(r.body.status, "pending");
      assert.equal((await payment(o.ref)).status, "pending");
      assert.equal((await booking(o.bookingId)).status, "reserved");
      assert.equal(await notes(o.student.id), 0);
    });
  }

  test("refused (orderStatus 6): failed; the seat stays held and a new « Payer » opens a NEW order", async () => {
    const o = await startedOrder();
    status = () => ({ errorCode: "0", orderNumber: o.ref, orderStatus: 6, actionCode: 116, amount: 40000, currency: "788" });
    const r = await check(o.cookie, { ref: o.ref, issue: true });
    assert.equal(r.body.status, "failed");
    const p = await payment(o.ref);
    assert.equal(p.status, "failed");
    assert.equal(p.action_code, 116);
    assert.equal((await booking(o.bookingId)).status, "reserved");
    const again = await start(o.cookie, o.bookingId);
    assert.equal(again.ok, true);
    assert.equal(sent.filter((s) => s.endpoint === "register.do").length, 1);
  });

  test("3DS in progress (orderStatus 5): pending", async () => {
    const o = await startedOrder();
    status = () => ({ errorCode: "0", orderNumber: o.ref, orderStatus: 5, amount: 40000, currency: "788" });
    assert.equal((await check(o.cookie, { ref: o.ref })).body.status, "pending");
  });

  test("the bank is unreachable: pending, no crash", async () => {
    const o = await startedOrder();
    fetchFails = true;
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "pending");
    assert.equal((await payment(o.ref)).status, "pending");
  });

  test("the bank answers an error (6, unknown order): pending, the code recorded", async () => {
    const o = await startedOrder();
    status = () => ({ errorCode: "6", errorMessage: "Order not found" });
    assert.equal((await check(o.cookie, { ref: o.ref })).body.status, "pending");
    assert.equal((await payment(o.ref)).provider_error_code, "6");
  });

  test("a paid order is not asked again", async () => {
    const o = await startedOrder();
    status = () => paidAnswer(o.ref);
    await check(o.cookie, { ref: o.ref });
    sent = [];
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.body.status, "paid");
    assert.equal(sent.length, 0);
  });
});

describe("P3 — idempotent", () => {
  test("two checks at once: paid once, ONE confirmation", async () => {
    const o = await startedOrder();
    status = () => paidAnswer(o.ref);
    delayMs = 50;
    const rs = await Promise.all([check(o.cookie, { ref: o.ref }), check(o.cookie, { ref: o.ref }), check(o.cookie, { ref: o.ref })]);
    for (const r of rs) assert.equal(r.body.status, "paid");
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
    assert.equal(await notes(o.tutor.profileId, "bookingNew"), 1);
    assert.equal((await booking(o.bookingId)).status, "paid");
  });
});

describe("Q3 — a payment that arrives after the hold ended", () => {
  /** The state the reconciliation job leaves: payment expired, seat released (system, payment-expired). */
  async function expire(o: Awaited<ReturnType<typeof startedOrder>>) {
    await sql`update payments set status = 'expired' where order_number = ${o.ref}`;
    await sql`update bookings set status = 'cancelled', payment_due_at = null where id = ${o.bookingId}`;
    await sql`update classes set seats_taken = greatest(seats_taken - 1, 0) where id = ${o.cls.id}`;
    await sql`insert into cancellations (booking_id, class_id, actor, hours_before_start, late, amount_tnd, retained_tnd, released_tnd, retained_pct, payments_enabled, reason)
              values (${o.bookingId}, ${o.cls.id}, 'system', 72, false, 40, 0, 40, 0, true, 'payment-expired')`;
  }

  test("the seat is still free: re-claimed, paid, confirmed", async () => {
    const o = await startedOrder();
    await expire(o);
    status = () => paidAnswer(o.ref);
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.body.status, "paid");
    assert.equal(r.body.refundNeeded, undefined);
    assert.equal((await booking(o.bookingId)).status, "paid");
    const [c] = await sql<{ seats_taken: number }[]>`select seats_taken from classes where id = ${o.cls.id}`;
    assert.equal(c.seats_taken, 1);
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
    assert.equal((await payment(o.ref)).refund_needed, false);
  });

  test("the seat went to someone else: paid, refund_needed, student and admin told", async () => {
    const o = await startedOrder({ seats: 1 });
    await expire(o);
    await sql`update classes set seats_taken = seats where id = ${o.cls.id}`; // sold to someone else meanwhile
    const admin = await seedProfile();
    await grantAdmin(admin.id);
    status = () => paidAnswer(o.ref);
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.body.status, "paid");
    assert.equal(r.body.refundNeeded, true);
    const p = await payment(o.ref);
    assert.equal(p.status, "paid");
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_due_tnd, "40.00");
    assert.equal((await booking(o.bookingId)).status, "cancelled");
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 0);
    assert.equal(await notes(o.student.id, "paymentLateRefund"), 1);
    assert.equal(await notes(admin.id, "paymentRefundNeeded"), 1);
  });

  test("the student cancelled it themselves: not re-claimed, refund_needed", async () => {
    const o = await startedOrder();
    await sql`update payments set status = 'expired' where order_number = ${o.ref}`;
    await sql`update bookings set status = 'cancelled' where id = ${o.bookingId}`;
    await sql`insert into cancellations (booking_id, class_id, actor, hours_before_start, late, amount_tnd, retained_tnd, released_tnd, retained_pct, payments_enabled, reason)
              values (${o.bookingId}, ${o.cls.id}, 'student', 72, false, 0, 0, 0, 0, true, null)`;
    status = () => paidAnswer(o.ref);
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.body.refundNeeded, true);
    assert.equal((await booking(o.bookingId)).status, "cancelled");
  });

  test("the booking was already paid by another order: this one is flagged for refund", async () => {
    const o = await startedOrder();
    await sql`update bookings set status = 'paid' where id = ${o.bookingId}`;
    status = () => paidAnswer(o.ref);
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.body.refundNeeded, true);
    assert.equal((await payment(o.ref)).refund_needed, true);
  });
});

describe("payments OFF", () => {
  test("the check route does not exist", async () => {
    const o = await startedOrder();
    process.env.PAYMENTS_ENABLED = "";
    const r = await check(o.cookie, { ref: o.ref });
    assert.equal(r.status, 404);
  });
});
