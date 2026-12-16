import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { PAYMENT_HOLD_MS, CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, seedBooking, login, call, type App } from "./support/fx";

/* ClicToPay step 3 — POST /payments/clictopay/start and the seat hold.

   The bank is a FAKE (an injected fetch): no network, no credentials. Payments are
   switched on for THIS process only; every other test file keeps them off (P10). */

const RETURN_BASE = "http://localhost:3000";
type Sent = { endpoint: string; params: Record<string, string> };
let sent: Sent[] = [];
let answer: (endpoint: string, params: Record<string, string>) => unknown = () => ({});
let fetchFails = false;

const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  if (fetchFails) throw new TypeError("fetch failed");
  return new Response(JSON.stringify(answer(endpoint, params)), { status: 200, headers: { "content-type": "application/json" } });
};
const registered = (params: Record<string, string>) => ({
  orderId: `0f0f0f0f-0000-4000-8000-${params.orderNumber.replace(/[^0-9A-Z]/g, "").slice(-12).padStart(12, "0").toLowerCase()}`,
  formUrl: `https://test.clictopay.com/payment/merchants/x/payment_fr.html?mdOrder=${params.orderNumber}`,
});

let app: App;
const env = { ...process.env };
before(async () => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
  process.env.CLICTOPAY_RETURN_BASE_URL = RETURN_BASE;
  setCardProviderForTests(
    new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: fakeFetch, recetteLogPath: null, log: () => {} }),
  );
  app = await startApp();
});
after(async () => {
  setCardProviderForTests(null);
  Object.assign(process.env, env);
  await stopApp(app);
});
beforeEach(() => {
  sent = [];
  fetchFails = false;
  answer = (endpoint, params) => (endpoint === "register.do" ? registered(params) : {});
  process.env.PAYMENTS_ENABLED = "1";
});

async function student() {
  const p = await seedProfile();
  return { ...p, cookie: await login(p.id) };
}
async function pricedClass(o: { hoursFromNow?: number } = {}) {
  const tutor = await seedTutor();
  return { tutor, cls: await seedClass({ tutorId: tutor.id, hoursFromNow: o.hoursFromNow }) };
}
const notificationsOf = async (profileId: string) =>
  (await sql<{ n: number }[]>`select count(*)::int n from notifications where profile_id = ${profileId}`)[0].n;
const bookingRow = async (id: string) =>
  (await sql<{ status: string; payment_due_at: string | null; price_tnd: string | null }[]>`
    select status, payment_due_at, price_tnd from bookings where id = ${id}`)[0];
const paymentsOf = async (bookingId: string) =>
  sql<{
    status: string; order_number: string; provider_ref: string | null; form_url: string | null; amount_millimes: number;
    amount_tnd: string; platform_fee_tnd: string; currency: number; rail: string; hold_expires_at: string | null;
    provider_error_code: string | null; payer_id: string;
  }[]>`select * from payments where booking_id = ${bookingId} order by created_at`;
const start = (app: App, cookie: string | null, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: body as object, headers: { ...(cookie ? { cookie } : {}), ...headers } })
    .then((r) => ({ status: r.statusCode, body: r.json() as any }));

describe("POST /bookings with card payments ON — the hold starts at the reservation (Q2 revised)", () => {
  test("a priced seat: held 15 minutes, no confirmation yet, the booking id comes back", async () => {
    const s = await student();
    const { tutor, cls } = await pricedClass();
    const t0 = Date.now();
    const r = await call(app, "POST", "/bookings", s.cookie, { classId: cls.id });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.paymentDue, true);
    assert.match(r.body.bookingId, /^[0-9a-f-]{36}$/);
    const b = await bookingRow(r.body.bookingId);
    assert.equal(b.status, "reserved");
    const due = new Date(b.payment_due_at!).getTime();
    assert.ok(due >= t0 + PAYMENT_HOLD_MS - 5_000 && due <= Date.now() + PAYMENT_HOLD_MS + 5_000, "due ≈ now + 15 min");
    // Q2: confirmation (in-app, SMS, email) only once PAID.
    assert.equal(await notificationsOf(s.id), 0);
    assert.equal(await notificationsOf(tutor.profileId), 0);
  });

  test("coming back to the checkout: « already » carries the held booking so it can be paid", async () => {
    const s = await student();
    const { cls } = await pricedClass();
    const first = await call(app, "POST", "/bookings", s.cookie, { classId: cls.id });
    const again = await call(app, "POST", "/bookings", s.cookie, { classId: cls.id });
    assert.equal(again.body.already, true);
    assert.equal(again.body.paymentDue, true);
    assert.equal(again.body.bookingId, first.body.bookingId);
  });

  test("a FREE first session: no hold, confirmed at once as today", async () => {
    const s = await student();
    const tutor = await seedTutor({ offersFreeFirstSession: true });
    const cls = await seedClass({ tutorId: tutor.id, isFreeFirst: true });
    const r = await call(app, "POST", "/bookings", s.cookie, { classId: cls.id });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.paymentDue, undefined);
    const [b] = await sql<{ payment_due_at: string | null }[]>`select payment_due_at from bookings where class_id = ${cls.id}`;
    assert.equal(b.payment_due_at, null);
    assert.ok((await notificationsOf(s.id)) >= 1);
  });

  test("payments OFF: exactly as today — no hold, confirmed at once (P10)", async () => {
    process.env.PAYMENTS_ENABLED = "";
    const s = await student();
    const { cls } = await pricedClass();
    const r = await call(app, "POST", "/bookings", s.cookie, { classId: cls.id });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.paymentDue, undefined);
    assert.equal(r.body.bookingId, undefined);
    const [b] = await sql<{ payment_due_at: string | null }[]>`select payment_due_at from bookings where class_id = ${cls.id}`;
    assert.equal(b.payment_due_at, null);
    assert.ok((await notificationsOf(s.id)) >= 1);
  });
});

describe("POST /payments/clictopay/start", () => {
  async function heldBooking() {
    const s = await student();
    const { cls } = await pricedClass();
    const r = await call(app, "POST", "/bookings", s.cookie, { classId: cls.id });
    return { s, cls, bookingId: r.body.bookingId as string };
  }

  test("CTP-01 path: registers OUR amount from OUR database, returns the bank's page", async () => {
    const { s, bookingId } = await heldBooking();
    const t0 = Date.now();
    // A client-sent amount is ignored (4.1.2).
    const r = await start(app, s.cookie, { bookingId, locale: "fr", amount: 1 });
    assert.equal(r.body.ok, true);
    assert.match(r.body.formUrl, /^https:\/\/test\.clictopay\.com\//);
    assert.equal(sent.length, 1);
    const p = sent[0];
    assert.equal(p.endpoint, "register.do");
    assert.equal(p.params.amount, "40000"); // seeded class: 40 TND
    assert.equal(p.params.currency, "788");
    assert.match(p.params.orderNumber, /^TNJ-[0-9A-Z]+-[0-9A-Z]{6}$/);
    assert.equal(p.params.returnUrl, `${RETURN_BASE}/fr/paiement/retour?ref=${p.params.orderNumber}`);
    assert.equal(p.params.failUrl, `${RETURN_BASE}/fr/paiement/retour?ref=${p.params.orderNumber}&issue=1`);
    assert.equal(p.params.language, "fr");
    assert.equal(p.params.pageView, "DESKTOP");
    assert.match(p.params.description, /^FX Class .{0,40}· \d\d\/\d\d \d\d:\d\d$/);

    const [row] = await paymentsOf(bookingId);
    assert.equal(row.status, "pending");
    assert.equal(row.rail, "clictopay");
    assert.equal(row.order_number, p.params.orderNumber);
    assert.equal(row.amount_millimes, 40000);
    assert.equal(row.amount_tnd, "40.00");
    assert.equal(row.platform_fee_tnd, "4.00"); // commissionOn: 10 %
    assert.equal(row.currency, 788);
    assert.equal(row.payer_id, s.id);
    assert.ok(row.provider_ref && row.form_url === r.body.formUrl);
    const hold = new Date(row.hold_expires_at!).getTime();
    assert.ok(hold >= t0 + PAYMENT_HOLD_MS - 5_000 && hold <= Date.now() + PAYMENT_HOLD_MS + 5_000);
    // The seat's deadline follows the order's hold.
    assert.equal(new Date((await bookingRow(bookingId)).payment_due_at!).getTime(), hold);
  });

  test("Arabic and a phone: language ar, pageView MOBILE, the /ar return pages", async () => {
    const { s, bookingId } = await heldBooking();
    const r = await start(app, s.cookie, { bookingId, locale: "ar" }, {
      "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    });
    assert.equal(r.body.ok, true);
    assert.equal(sent[0].params.language, "ar");
    assert.equal(sent[0].params.pageView, "MOBILE");
    assert.ok(sent[0].params.returnUrl.startsWith(`${RETURN_BASE}/ar/paiement/retour?ref=`));
  });

  test("the price AFTER the promotion, exactly (bookings.price_tnd)", async () => {
    const { s, bookingId } = await heldBooking();
    await sql`update bookings set price_tnd = '25.50' where id = ${bookingId}`;
    await start(app, s.cookie, { bookingId, locale: "fr" });
    assert.equal(sent[0].params.amount, "25500");
    assert.equal((await paymentsOf(bookingId))[0].platform_fee_tnd, "2.55");
  });

  test("a second « Payer » while the hold runs reuses the same order (4.1.8)", async () => {
    const { s, bookingId } = await heldBooking();
    const a = await start(app, s.cookie, { bookingId, locale: "fr" });
    const b = await start(app, s.cookie, { bookingId, locale: "fr" });
    assert.equal(b.body.ok, true);
    assert.equal(b.body.formUrl, a.body.formUrl);
    assert.equal(sent.length, 1);
    assert.equal((await paymentsOf(bookingId)).length, 1);
  });

  test("two « Payer » at once: ONE order at the bank", async () => {
    const { s, bookingId } = await heldBooking();
    const rs = await Promise.all([start(app, s.cookie, { bookingId, locale: "fr" }), start(app, s.cookie, { bookingId, locale: "fr" })]);
    assert.equal(sent.length, 1, "register.do called once");
    assert.equal((await paymentsOf(bookingId)).filter((p) => p.status === "pending").length, 1);
    assert.ok(rs.some((r) => r.body.ok === true));
    for (const r of rs) if (!r.body.ok) assert.equal(r.body.error, "busy");
  });

  test("the bank refuses (errorCode 5): the row is failed with the code, a clean French message", async () => {
    const { s, bookingId } = await heldBooking();
    answer = () => ({ errorCode: "5", errorMessage: "Access denied" });
    const r = await start(app, s.cookie, { bookingId, locale: "fr" });
    assert.equal(r.body.ok, false);
    assert.equal(r.body.error, "provider-refused");
    assert.match(r.body.message, /paiement/i);
    assert.doesNotMatch(JSON.stringify(r.body), /Access denied|errorCode/);
    const [row] = await paymentsOf(bookingId);
    assert.equal(row.status, "failed");
    assert.equal(row.provider_error_code, "5");
    // After a failure a new « Payer » registers a NEW order.
    answer = (endpoint, params) => (endpoint === "register.do" ? registered(params) : {});
    const again = await start(app, s.cookie, { bookingId, locale: "fr" });
    assert.equal(again.body.ok, true);
    assert.equal((await paymentsOf(bookingId)).length, 2);
  });

  test("the bank is unreachable: failed, no crash, a clean message", async () => {
    const { s, bookingId } = await heldBooking();
    fetchFails = true;
    const r = await start(app, s.cookie, { bookingId, locale: "fr" });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.error, "provider-unreachable");
    assert.match(r.body.message, /paiement/i);
    assert.equal((await paymentsOf(bookingId))[0].status, "failed");
  });

  test("who and what can be paid", async () => {
    const { s, bookingId } = await heldBooking();
    // Not signed in.
    assert.equal((await start(app, null, { bookingId, locale: "fr" })).body.error, "not-authenticated");
    // Someone else's booking looks like no booking at all.
    const other = await student();
    assert.equal((await start(app, other.cookie, { bookingId, locale: "fr" })).body.error, "not-found");
    // Not a uuid.
    assert.equal((await start(app, s.cookie, { bookingId: "nope", locale: "fr" })).body.error, "not-found");
    assert.equal(sent.length, 0);

    // Already paid.
    await sql`update bookings set status = 'paid' where id = ${bookingId}`;
    assert.equal((await start(app, s.cookie, { bookingId, locale: "fr" })).body.error, "already-paid");

    // A free seat, a cancelled seat, a class that has started: nothing to pay.
    const tutor = await seedTutor();
    const free = await seedBooking({ classId: (await seedClass({ tutorId: tutor.id })).id, studentId: s.id, isFree: true });
    assert.equal((await start(app, s.cookie, { bookingId: free.id, locale: "fr" })).body.error, "not-payable");
    const gone = await seedBooking({ classId: (await seedClass({ tutorId: tutor.id })).id, studentId: s.id, status: "cancelled" });
    assert.equal((await start(app, s.cookie, { bookingId: gone.id, locale: "fr" })).body.error, "not-payable");
    const past = await seedBooking({ classId: (await seedClass({ tutorId: tutor.id, hoursFromNow: -1 })).id, studentId: s.id });
    assert.equal((await start(app, s.cookie, { bookingId: past.id, locale: "fr" })).body.error, "not-payable");
    assert.equal(sent.length, 0);
  });

  test("a hold that has run out cannot be paid any more", async () => {
    const { s, bookingId } = await heldBooking();
    await sql`update bookings set payment_due_at = now() - interval '1 minute' where id = ${bookingId}`;
    const r = await start(app, s.cookie, { bookingId, locale: "fr" });
    assert.equal(r.body.error, "expired");
    assert.equal(sent.length, 0);
  });

  test("rate limit per booking", async () => {
    const { s, bookingId } = await heldBooking();
    const codes: string[] = [];
    for (let i = 0; i < 8; i++) codes.push((await start(app, s.cookie, { bookingId, locale: "fr" })).body.error ?? "ok");
    assert.ok(codes.includes("too-many-requests"), codes.join(","));
  });

  test("payments OFF: the route does not exist", async () => {
    const { s, bookingId } = await heldBooking();
    process.env.PAYMENTS_ENABLED = "";
    const r = await start(app, s.cookie, { bookingId, locale: "fr" });
    assert.equal(r.status, 404);
    assert.equal(sent.length, 0);
  });
});
