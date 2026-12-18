import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, type App } from "./support/fx";

/* ClicToPay step 5 — GET|POST /cron/payments (the reconciliation job, brief 4.2/4.4)
   and the refund flag on a cancelled paid booking (4.6).

   Every run: a held seat whose deadline passed gets ONE last look at the bank, then
   its order is `expired` and the seat goes back (system, waived, payment-expired);
   pending orders older than 2 minutes are checked (the student who paid and closed
   the tab); recently expired orders are looked at again (Q3, the late payment). */

const SECRET = "s".repeat(40);
type Sent = { endpoint: string; params: Record<string, string> };
let sent: Sent[] = [];
let status: (params: Record<string, string>) => unknown = () => ({});
let fetchFails = false;

const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  if (fetchFails) throw new TypeError("fetch failed");
  const body = endpoint === "register.do"
    ? { orderId: crypto.randomUUID(), formUrl: "https://test.clictopay.com/payment/merchants/x/payment_fr.html" }
    : status(params);
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
const pendingAnswer = (ref: string) => ({ errorCode: "0", orderNumber: ref, orderStatus: 0, amount: 40000, currency: "788" });
const paidAnswer = (ref: string) => ({
  errorCode: "0", orderNumber: ref, orderStatus: 2, actionCode: 0, amount: 40000, currency: "788",
  cardAuthInfo: { pan: "411111**1111", approvalCode: "123456" },
});

let app: App;
const env = { ...process.env };
before(async () => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
  process.env.CLICTOPAY_RETURN_BASE_URL = "http://localhost:3000";
  process.env.CRON_SECRET = SECRET;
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
  status = (p) => pendingAnswer(String(p.orderId));
  process.env.PAYMENTS_ENABLED = "1";
  process.env.CRON_SECRET = SECRET;
});

/* The job, scoped to this file's students: the database is shared with other test
   files running in parallel, and an unscoped run would settle THEIR orders. The
   route itself is driven only where it does nothing global (auth, payments off). */
let scope: string[] = [];
const reconcile = () => runPaymentReconciliation({ onlyStudents: scope });
const cron = (bearer: string | null = SECRET) =>
  app.inject({ method: "POST", url: "/cron/payments", headers: bearer ? { authorization: `Bearer ${bearer}` } : {} })
    .then((r) => ({ status: r.statusCode, body: r.json() as any }));

const bookingOf = async (id: string) =>
  (await sql<{ status: string; payment_due_at: string | null }[]>`select status, payment_due_at from bookings where id = ${id}`)[0];
const paymentOf = async (ref: string) =>
  (await sql<{ status: string; refund_needed: boolean; refund_due_tnd: string | null }[]>`select status, refund_needed, refund_due_tnd from payments where order_number = ${ref}`)[0];
const seatsTaken = async (classId: string) =>
  (await sql<{ n: number }[]>`select seats_taken n from classes where id = ${classId}`)[0].n;
const notes = async (profileId: string, key: string) =>
  (await sql<{ n: number }[]>`select count(*)::int n from notifications where profile_id = ${profileId} and msg_key = ${key}`)[0].n;
const ledger = async (bookingId: string) =>
  sql<{ actor: string; reason: string | null; amount_tnd: string; retained_tnd: string; released_tnd: string; actor_profile_id: string | null }[]>`
    select actor, reason, amount_tnd, retained_tnd, released_tnd, actor_profile_id from cancellations where booking_id = ${bookingId} order by cancelled_at`;

/** A student holding a priced seat (optionally with an order started). */
async function held(o: { order?: boolean; hoursFromNow?: number } = {}) {
  const student = await seedProfile();
  const cookie = await login(student.id);
  const tutor = await seedTutor();
  const tutorCookie = await login(tutor.profileId);
  const cls = await seedClass({ tutorId: tutor.id, hoursFromNow: o.hoursFromNow });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true);
  const bookingId = r.body.bookingId as string;
  let ref = "";
  if (o.order) {
    const s = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId, locale: "fr" }, headers: { cookie } });
    assert.equal(s.json().ok, true);
    ref = (await sql<{ order_number: string }[]>`select order_number from payments where booking_id = ${bookingId}`)[0].order_number;
    status = (p) => pendingAnswer(ref);
  }
  sent = [];
  scope = [student.id];
  return { student, cookie, tutor, tutorCookie, cls, bookingId, ref };
}
/** The hold ran out `min` minutes ago (the seat and its order). */
const pastDue = async (bookingId: string, min = 1) => {
  await sql`update bookings set payment_due_at = now() - ${min} * interval '1 minute' where id = ${bookingId}`;
  await sql`update payments set hold_expires_at = now() - ${min} * interval '1 minute', created_at = now() - ${min + 15} * interval '1 minute'
            where booking_id = ${bookingId}`;
};

describe("the cron contract (like /cron/reminders)", () => {
  test("503 without CRON_SECRET, 401 with a wrong bearer", async () => {
    delete process.env.CRON_SECRET;
    assert.equal((await cron()).status, 503);
    process.env.CRON_SECRET = SECRET;
    assert.equal((await cron("nope")).status, 401);
    assert.equal((await cron(null)).status, 401);
    process.env.PAYMENTS_ENABLED = ""; // a 200 that runs nothing global
    const ok = await cron();
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
  });

  test("payments OFF: 200, nothing done, the bank never asked", async () => {
    const h = await held({ order: true });
    await pastDue(h.bookingId);
    process.env.PAYMENTS_ENABLED = "";
    const r = await cron();
    assert.equal(r.status, 200);
    assert.equal(r.body.skipped, "payments-off");
    assert.equal(sent.length, 0);
    assert.equal((await bookingOf(h.bookingId)).status, "reserved");
  });
});

describe("the hold ends", () => {
  test("no payment ever started: the seat goes back (system, waived, payment-expired), the student is told", async () => {
    const h = await held();
    await pastDue(h.bookingId);
    assert.equal(await seatsTaken(h.cls.id), 1);
    const r = await reconcile();
    assert.ok(r.released >= 1);
    assert.equal((await bookingOf(h.bookingId)).status, "cancelled");
    assert.equal(await seatsTaken(h.cls.id), 0);
    const [row] = await ledger(h.bookingId);
    assert.equal(row.actor, "system");
    assert.equal(row.reason, "payment-expired");
    assert.equal(row.actor_profile_id, null);
    // Nothing was paid, so nothing is « owed » or « released » in the ledger.
    assert.equal(row.amount_tnd, "0.00");
    assert.equal(row.retained_tnd, "0.00");
    assert.equal(await notes(h.student.id, "seatPaymentExpired"), 1);
    assert.equal(sent.length, 0);
  });

  test("an order still unpaid at the last look: expired, seat back", async () => {
    const h = await held({ order: true });
    await pastDue(h.bookingId);
    await reconcile();
    assert.ok(sent.some((s) => s.endpoint === "getOrderStatusExtended.do"), "one last look at the bank");
    assert.equal((await paymentOf(h.ref)).status, "expired");
    assert.equal((await bookingOf(h.bookingId)).status, "cancelled");
    assert.equal(await seatsTaken(h.cls.id), 0);
  });

  test("paid at the last look: paid, NOT released, confirmed once", async () => {
    const h = await held({ order: true });
    await pastDue(h.bookingId);
    status = () => paidAnswer(h.ref);
    await reconcile();
    assert.equal((await paymentOf(h.ref)).status, "paid");
    assert.equal((await bookingOf(h.bookingId)).status, "paid");
    assert.equal(await seatsTaken(h.cls.id), 1);
    assert.equal((await ledger(h.bookingId)).length, 0);
    assert.equal(await notes(h.student.id, "bookingConfirmed"), 1);
  });

  test("the bank does not answer at the last look: the seat waits for the next run", async () => {
    const h = await held({ order: true });
    await pastDue(h.bookingId);
    fetchFails = true;
    await reconcile();
    assert.equal((await bookingOf(h.bookingId)).status, "reserved");
    assert.equal((await paymentOf(h.ref)).status, "pending");
  });

  /* Decision 18 Dec (review H1): this used to release the seat anyway 30 minutes past
     the deadline. A seat is never released on « the bank did not answer »: it waits. */
  test("…however long: 31 minutes past the deadline, still no answer, the seat still waits", async () => {
    const h = await held({ order: true });
    await pastDue(h.bookingId, 31);
    fetchFails = true;
    await reconcile();
    assert.equal((await bookingOf(h.bookingId)).status, "reserved");
    assert.equal((await paymentOf(h.ref)).status, "pending");
  });

  test("a hold still running is left alone", async () => {
    const h = await held({ order: true });
    await reconcile();
    assert.equal((await bookingOf(h.bookingId)).status, "reserved");
    assert.equal(sent.length, 0, "a 0-minute-old order is not checked yet");
  });

  test("a second run changes nothing (idempotent)", async () => {
    const h = await held();
    await pastDue(h.bookingId);
    await reconcile();
    await reconcile();
    assert.equal((await ledger(h.bookingId)).length, 1);
    assert.equal(await seatsTaken(h.cls.id), 0);
    assert.equal(await notes(h.student.id, "seatPaymentExpired"), 1);
  });
});

describe("the student who paid and closed the tab", () => {
  test("a pending order older than 2 minutes is checked and settled", async () => {
    const h = await held({ order: true });
    await sql`update payments set created_at = now() - interval '3 minutes' where order_number = ${h.ref}`;
    status = () => paidAnswer(h.ref);
    const r = await reconcile();
    assert.ok(r.checked >= 1);
    assert.equal((await bookingOf(h.bookingId)).status, "paid");
    assert.equal(await notes(h.student.id, "bookingConfirmed"), 1);
  });

  test("a late payment on an expired order is caught by the job (Q3) and the seat re-claimed", async () => {
    const h = await held({ order: true });
    await pastDue(h.bookingId);
    await reconcile(); // expired, seat back
    assert.equal((await bookingOf(h.bookingId)).status, "cancelled");
    status = () => paidAnswer(h.ref);
    await reconcile();
    assert.equal((await paymentOf(h.ref)).status, "paid");
    assert.equal((await bookingOf(h.bookingId)).status, "paid");
    assert.equal(await seatsTaken(h.cls.id), 1);
  });

  test("an order whose register.do never came back is closed as failed", async () => {
    const h = await held();
    await sql`insert into payments (booking_id, payer_id, amount_tnd, amount_millimes, rail, status, order_number, hold_expires_at, created_at)
              values (${h.bookingId}, ${h.student.id}, '40.00', 40000, 'clictopay', 'pending', ${"TNJ-STUCK-" + h.bookingId.slice(0, 6).toUpperCase()},
                      now() + interval '10 minutes', now() - interval '3 minutes')`;
    await reconcile();
    const [p] = await sql<{ status: string }[]>`select status from payments where booking_id = ${h.bookingId}`;
    assert.equal(p.status, "failed");
    assert.equal(sent.length, 0);
  });
});

describe("4.6 — a PAID booking cancelled: refund_needed, by hand from the portal", () => {
  async function paid() {
    const h = await held({ order: true });
    status = () => paidAnswer(h.ref);
    const r = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.check, payload: { ref: h.ref }, headers: { cookie: h.cookie } });
    assert.equal(r.json().status, "paid");
    return h;
  }

  test("the student cancels in time: the full amount is due back", async () => {
    const h = await paid();
    const r = await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });
    assert.equal(r.body.ok, true);
    const p = await paymentOf(h.ref);
    assert.equal(p.status, "paid");
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_due_tnd, "40.00");
  });

  test("the student cancels late: what the rule releases (60 %) is due back", async () => {
    const h = await paid();
    await sql`update classes set scheduled_at = now() + interval '5 hours' where id = ${h.cls.id}`;
    await sql`update bookings set created_at = now() - interval '1 hour' where id = ${h.bookingId}`; // past the 15-min grace
    const r = await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });
    assert.equal(r.body.late, true);
    const p = await paymentOf(h.ref);
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_due_tnd, "24.00");
  });

  test("the tutor cancels the class: the full amount is due back", async () => {
    const h = await paid();
    const r = await call(app, "POST", `/classes/${h.cls.id}/cancel`, h.tutorCookie, {});
    assert.equal(r.body.ok, true);
    const p = await paymentOf(h.ref);
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_due_tnd, "40.00");
  });

  test("an UNPAID held seat cancelled late: nothing owed in the ledger, nothing to refund", async () => {
    const h = await held({ order: true });
    await sql`update classes set scheduled_at = now() + interval '5 hours' where id = ${h.cls.id}`;
    await sql`update bookings set created_at = now() - interval '1 hour' where id = ${h.bookingId}`;
    const r = await call(app, "POST", "/bookings/cancel", h.cookie, { bookingId: h.bookingId });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.retainedTnd, 0);
    const [row] = await ledger(h.bookingId);
    assert.equal(row.amount_tnd, "0.00");
    assert.equal(row.retained_tnd, "0.00");
    assert.equal((await paymentOf(h.ref)).refund_needed, false);
  });
});
