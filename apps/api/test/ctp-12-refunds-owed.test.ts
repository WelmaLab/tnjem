import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, grantAdmin, type App } from "./support/fx";

/* Review 18 Dec · H4 (go-live blocker): a refund owed after a cancellation must
   reach someone. A paid booking cancelled (by the student, the tutor or the
   platform) flags its order refund_needed — and now every admin is told, the admin
   list shows what is still owed, and « remboursé » records who did it and when.
   Nothing here calls the bank: the refund itself is done by hand in the portal. */

type Sent = { endpoint: string; params: Record<string, string> };
let sent: Sent[] = [];
let status: (params: Record<string, string>) => unknown = () => ({});
const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  const body = endpoint === "register.do"
    ? { orderId: crypto.randomUUID(), formUrl: "https://test.clictopay.com/payment/merchants/x/payment_fr.html" }
    : status(params);
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
const paidAnswer = (ref: string) => ({
  errorCode: "0", orderNumber: ref, orderStatus: 2, actionCode: 0, amount: 40000, currency: "788",
  cardAuthInfo: { pan: "411111**1111", approvalCode: "123456" },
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
beforeEach(() => {
  sent = [];
  process.env.PAYMENTS_ENABLED = "1";
});

/** A student who booked a 40 TND seat and paid it. */
async function paid() {
  const student = await seedProfile();
  const cookie = await login(student.id);
  const tutor = await seedTutor();
  const tutorCookie = await login(tutor.profileId);
  const cls = await seedClass({ tutorId: tutor.id });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true);
  const bookingId = r.body.bookingId as string;
  const s = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId, locale: "fr" }, headers: { cookie } });
  assert.equal(s.json().ok, true);
  const [{ order_number: ref, id: paymentId }] = await sql<{ order_number: string; id: string }[]>`
    select order_number, id from payments where booking_id = ${bookingId}`;
  status = () => paidAnswer(ref);
  const c = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.check, payload: { ref }, headers: { cookie } });
  assert.equal(c.json().status, "paid");
  return { student, cookie, tutor, tutorCookie, cls, bookingId, ref, paymentId };
}

/** The admin's notifications about this order. */
const adminNotes = async (ref: string) =>
  sql<{ msg_key: string; msg_params: Record<string, string>; href: string | null }[]>`
    select msg_key, msg_params, href from notifications
    where profile_id = ${admin.id} and msg_params->>'orderNumber' = ${ref}`;

const list = (cookie: string) => app.inject({ method: "GET", url: "/admin/payments/refunds", headers: { cookie } }).then((r) => r.json() as any);
const done = (cookie: string, payload: unknown) =>
  app.inject({ method: "POST", url: "/admin/payments/refunds/done", payload: payload as object, headers: { cookie } }).then((r) => r.json() as any);

describe("review 18 Dec · H4 · a refund owed reaches the admins", () => {
  test("the student cancels a paid seat: every admin is told what to refund, once", async () => {
    const h = await paid();
    const r = await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });
    assert.equal(r.body.ok, true);
    const notes = await adminNotes(h.ref);
    assert.equal(notes.length, 1, "one notification per admin");
    assert.equal(notes[0].msg_key, "paymentRefundOwed");
    assert.equal(notes[0].msg_params.amountTnd, "40.00");
    assert.equal(notes[0].href, "/admin/refunds");
  });

  test("the tutor cancels the class: the admins are told too", async () => {
    const h = await paid();
    const r = await call(app, "POST", `/classes/${h.cls.id}/cancel`, h.tutorCookie, {});
    assert.equal(r.body.ok, true);
    assert.equal((await adminNotes(h.ref)).length, 1);
  });

  test("the student cancels late: the admins are told the part that is owed (60 %)", async () => {
    const h = await paid();
    await sql`update classes set scheduled_at = now() + interval '5 hours' where id = ${h.cls.id}`;
    await sql`update bookings set created_at = now() - interval '1 hour' where id = ${h.bookingId}`;
    const r = await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });
    assert.equal(r.body.late, true);
    const [n] = await adminNotes(h.ref);
    assert.equal(n.msg_params.amountTnd, "24.00");
  });
});

describe("review 18 Dec · H4 · the admin list and « remboursé »", () => {
  test("only an admin sees the list", async () => {
    const someone = await seedProfile();
    assert.equal((await list(await login(someone.id))).ok, false);
    assert.equal((await list("")).ok, false);
  });

  test("an owed refund is listed with what the admin needs to find it in the portal", async () => {
    const h = await paid();
    await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });
    const r = await list(adminCookie);
    assert.equal(r.ok, true);
    const row = r.refunds.find((x: any) => x.orderNumber === h.ref);
    assert.ok(row, "listed");
    assert.equal(row.refundDueTnd, "40.00");
    assert.equal(row.amountTnd, "40.00");
    assert.ok(row.providerRef, "the bank's order id, to find it in the portal");
    assert.ok(row.classTitle);
    assert.equal(row.doneAt, null);
  });

  test("« remboursé »: recorded once with who and when, audited, then off the list", async () => {
    const h = await paid();
    await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });

    const someone = await seedProfile();
    assert.equal((await done(await login(someone.id), { paymentId: h.paymentId })).ok, false, "not for a non-admin");

    const r = await done(adminCookie, { paymentId: h.paymentId });
    assert.equal(r.ok, true);
    const [p] = await sql<{ refund_done_at: Date | null; refund_done_by: string | null; refund_needed: boolean }[]>`
      select refund_done_at, refund_done_by, refund_needed from payments where id = ${h.paymentId}`;
    assert.ok(p.refund_done_at);
    assert.equal(p.refund_done_by, admin.id);
    assert.equal(p.refund_needed, true, "the flag stays: it says a refund was owed");
    const [{ n }] = await sql<{ n: number }[]>`
      select count(*)::int n from admin_actions where admin_profile_id = ${admin.id} and action = 'payment.refund_done' and subject_id = ${h.paymentId}`;
    assert.equal(n, 1);

    const again = await done(adminCookie, { paymentId: h.paymentId });
    assert.equal(again.ok, false);
    assert.equal(again.error, "already-done");
    const after = await list(adminCookie);
    assert.equal(after.refunds.some((x: any) => x.orderNumber === h.ref), false, "off the list of what is owed");
  });

  test("« remboursé » on a payment that owes nothing, or an unknown id: not-found", async () => {
    const h = await paid(); // paid, not cancelled: nothing owed
    assert.equal((await done(adminCookie, { paymentId: h.paymentId })).error, "not-found");
    assert.equal((await done(adminCookie, { paymentId: crypto.randomUUID() })).error, "not-found");
    assert.equal((await done(adminCookie, { paymentId: "nope" })).error, "not-found");
  });
});
