import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, grantAdmin, type App } from "./support/fx";

/* Review 18 Dec · H3 (go-live blocker): the bank says PAID, but its amount, currency
   or order number is not ours. P2 stands — the seat is never confirmed on such an
   answer — but the money may have been taken, so it must not end as one log line:
   the order is flagged refund_needed (reason amount-mismatch, due = what the bank
   says it took, when that is in TND), every admin is told ONCE, and it shows on the
   admin refunds list, even after the hold has run out and the seat went back. */

let answer: (ref: string) => unknown = () => ({});
const fakeFetch: typeof fetch = async (url) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const body = endpoint === "register.do"
    ? { orderId: crypto.randomUUID(), formUrl: "https://test.clictopay.com/payment/merchants/x/payment_fr.html" }
    : answer(currentRef);
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
let currentRef = "";
const paid = (over: Record<string, unknown> = {}) => (ref: string) => ({
  errorCode: "0", orderNumber: ref, orderStatus: 2, actionCode: 0, amount: 40000, currency: "788",
  cardAuthInfo: { pan: "411111**1111", approvalCode: "123456" }, ...over,
});

let app: App;
let admin: { id: string };
let adminCookie: string;
const env = { ...process.env };
before(async () => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
  process.env.CLICTOPAY_RETURN_BASE_URL = "http://localhost:3000";
  setCardProviderForTests(
    new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: fakeFetch, recetteLogPath: null, log: () => {} }),
  );
  app = await startApp();
  admin = await seedProfile();
  await grantAdmin(admin.id);
  adminCookie = await login(admin.id);
});
after(async () => {
  setCardProviderForTests(null);
  Object.assign(process.env, env);
  await stopApp(app);
});
beforeEach(() => { process.env.PAYMENTS_ENABLED = "1"; });

async function started() {
  const student = await seedProfile();
  const cookie = await login(student.id);
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  const bookingId = r.body.bookingId as string;
  const s = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId, locale: "fr" }, headers: { cookie } });
  assert.equal(s.json().ok, true);
  const [{ order_number: ref, id: paymentId }] = await sql<{ order_number: string; id: string }[]>`
    select order_number, id from payments where booking_id = ${bookingId}`;
  currentRef = ref;
  return { student, cookie, bookingId, ref, paymentId };
}
const check = (h: { ref: string; cookie: string }) =>
  app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.check, payload: { ref: h.ref }, headers: { cookie: h.cookie } }).then((r) => r.json() as any);
const paymentOf = async (id: string) =>
  (await sql<{ status: string; refund_needed: boolean; refund_due_tnd: string | null; refund_reason: string | null }[]>`
    select status, refund_needed, refund_due_tnd, refund_reason from payments where id = ${id}`)[0];
const bookingStatus = async (id: string) => (await sql<{ status: string }[]>`select status from bookings where id = ${id}`)[0].status;
const adminNotes = async (ref: string) =>
  (await sql<{ n: number }[]>`select count(*)::int n from notifications
    where profile_id = ${admin.id} and msg_key = 'paymentMismatch' and msg_params->>'orderNumber' = ${ref}`)[0].n;
const listed = async (ref: string) => {
  const r = (await app.inject({ method: "GET", url: "/admin/payments/refunds", headers: { cookie: adminCookie } })).json() as any;
  return r.refunds.find((x: any) => x.orderNumber === ref);
};

describe("review 18 Dec · H3 · « paid » with numbers that are not ours", () => {
  test("the bank took a different amount: not confirmed, flagged with what it took, admins told once", async () => {
    const h = await started();
    answer = paid({ amount: 39000 });
    const r = await check(h);
    assert.notEqual(r.status, "paid", "P2: never confirmed");
    assert.equal(await bookingStatus(h.bookingId), "reserved");
    const p = await paymentOf(h.paymentId);
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_reason, "amount-mismatch");
    assert.equal(p.refund_due_tnd, "39.00", "what the bank says it took");
    assert.equal(await adminNotes(h.ref), 1);

    await check(h); // asked again: no second alarm
    assert.equal(await adminNotes(h.ref), 1);
    const row = await listed(h.ref);
    assert.ok(row, "on the admin refunds list");
    assert.equal(row.refundReason, "amount-mismatch");
  });

  test("another currency: flagged, the amount to give back left to the admin (not in TND)", async () => {
    const h = await started();
    answer = paid({ currency: "978" });
    await check(h);
    const p = await paymentOf(h.paymentId);
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_due_tnd, null);
    assert.equal(await adminNotes(h.ref), 1);
  });

  test("another order number: flagged too", async () => {
    const h = await started();
    answer = (ref) => paid({ orderNumber: ref + "-X" })(ref);
    await check(h);
    assert.equal((await paymentOf(h.paymentId)).refund_needed, true);
    assert.equal(await adminNotes(h.ref), 1);
  });

  test("the hold then runs out: the seat goes back, the flag stays, it is still on the list", async () => {
    const h = await started();
    answer = paid({ amount: 39000 });
    await check(h);
    await sql`update bookings set payment_due_at = now() - interval '1 minute' where id = ${h.bookingId}`;
    await sql`update payments set hold_expires_at = now() - interval '1 minute', created_at = now() - interval '20 minutes' where id = ${h.paymentId}`;
    await runPaymentReconciliation({ onlyStudents: [h.student.id] });
    assert.equal(await bookingStatus(h.bookingId), "cancelled");
    const p = await paymentOf(h.paymentId);
    assert.equal(p.refund_needed, true);
    assert.ok(await listed(h.ref));
    assert.equal(await adminNotes(h.ref), 1, "still one alarm");
  });

  test("a matching « paid » is untouched by this: confirmed, nothing flagged", async () => {
    const h = await started();
    answer = paid();
    const r = await check(h);
    assert.equal(r.status, "paid");
    const p = await paymentOf(h.paymentId);
    assert.equal(p.refund_needed, false);
    assert.equal(p.refund_reason, null);
  });
});
