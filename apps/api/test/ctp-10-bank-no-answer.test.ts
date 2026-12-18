import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, type App } from "./support/fx";

/* « The bank did not answer » is not « the bank said no » (review 18 Dec, H1;
   decision 18 Dec). A timeout, a dropped connection, an unreadable answer, an answer
   with no order status, and the bank's own errors 5 (access / try later) and 7
   (system error) all mean: we do not know. The order stays pending and is asked
   again on the next run; the seat is NEVER released on such a run and the order is
   NEVER failed or expired on it. The real sandbox does answer errorCode 7 (18 Dec).

   Only a real answer moves anything: unpaid at the deadline → the seat goes back;
   paid → confirmed. The bank is a fake (an injected fetch): no network. */

let answer: () => Response | Promise<Response> = () => json({});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  if (endpoint === "register.do") {
    const orderId = crypto.randomUUID();
    return json({ orderId, formUrl: `https://test.clictopay.com/payment/merchants/x/payment_fr.html?mdOrder=${orderId}` });
  }
  void init;
  return answer();
};
const bankError = (code: string, message: string) => () => json({ errorCode: code, errorMessage: message });
const bankDown = () => {
  throw new TypeError("fetch failed");
};
const noStatus = () => json({ errorCode: "0", errorMessage: "Success" });
let current = { ref: "" };
const unpaid = () => json({ errorCode: "0", orderNumber: current.ref, orderStatus: 0, amount: 40000, currency: "788" });
const paid = () =>
  json({ errorCode: "0", orderNumber: current.ref, orderStatus: 2, actionCode: 0, amount: 40000, currency: "788", cardAuthInfo: { pan: "411111**1111", approvalCode: "123456" } });

let app: App;
const env = { ...process.env };
before(async () => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
  process.env.CLICTOPAY_RETURN_BASE_URL = "http://localhost:3000";
  setCardProviderForTests(
    new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: fakeFetch, timeoutMs: 1_000, recetteLogPath: null, log: () => {} }),
  );
  app = await startApp();
});
after(async () => {
  setCardProviderForTests(null);
  Object.assign(process.env, env);
  await stopApp(app);
});
beforeEach(() => {
  process.env.PAYMENTS_ENABLED = "1";
});

async function ordered() {
  const s = await seedProfile();
  const cookie = await login(s.id);
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true);
  const st = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId: r.body.bookingId, locale: "fr" }, headers: { cookie } });
  assert.equal(st.json().ok, true);
  const [p] = await sql<{ order_number: string }[]>`select order_number from payments where booking_id = ${r.body.bookingId}`;
  current = { ref: p.order_number };
  return { studentId: s.id, cookie, bookingId: r.body.bookingId as string, ref: p.order_number, classId: cls.id };
}
/** The hold ran out `min` minutes ago (and the order is older than the job's 2 minutes). */
const pastDue = async (bookingId: string, min: number) => {
  await sql`update bookings set payment_due_at = now() - ${min} * interval '1 minute' where id = ${bookingId}`;
  await sql`update payments set hold_expires_at = now() - ${min} * interval '1 minute', created_at = now() - ${min + 15} * interval '1 minute'
            where booking_id = ${bookingId}`;
};
const state = async (o: { bookingId: string; ref: string; classId: string }) => {
  const [b] = await sql<{ status: string }[]>`select status from bookings where id = ${o.bookingId}`;
  const [p] = await sql<{ status: string }[]>`select status from payments where order_number = ${o.ref}`;
  const [c] = await sql<{ seats_taken: number }[]>`select seats_taken from classes where id = ${o.classId}`;
  return { booking: b.status, payment: p.status, seats: c.seats_taken };
};
const HELD = { booking: "reserved", payment: "pending", seats: 1 };

describe("review 18 Dec · H1 · a bank that does not answer changes nothing", () => {
  const noAnswers: [string, () => Response | Promise<Response>][] = [
    ["errorCode 7 « System error »", bankError("7", "System error")],
    ["errorCode 5 « Access denied »", bankError("5", "Access denied")],
    ["a timeout or dropped connection", bankDown],
    ["an answer with no order status", noStatus],
  ];

  for (const [what, bank] of noAnswers) {
    test(`at the deadline, ${what}: the seat stays held and the order pending`, async () => {
      const o = await ordered();
      await pastDue(o.bookingId, 1);
      answer = bank;
      const run = await runPaymentReconciliation({ onlyStudents: [o.studentId] });
      assert.deepEqual(await state(o), HELD);
      assert.equal(run.waiting, 1);
      assert.equal(run.released, 0);
    });
  }

  test("still no answer 3 hours after the deadline: never released, never failed or expired", async () => {
    const o = await ordered();
    await pastDue(o.bookingId, 180);
    answer = bankError("7", "System error");
    await runPaymentReconciliation({ onlyStudents: [o.studentId] });
    answer = bankDown;
    await runPaymentReconciliation({ onlyStudents: [o.studentId] });
    assert.deepEqual(await state(o), HELD);
  });

  test("the seat no longer held (the student cancelled), the bank errors: the order stays pending, asked again later", async () => {
    const o = await ordered();
    await call(app, "POST", "/bookings/cancel", o.cookie, { bookingId: o.bookingId });
    await pastDue(o.bookingId, 5);
    answer = bankError("7", "System error");
    await runPaymentReconciliation({ onlyStudents: [o.studentId] });
    const [p] = await sql<{ status: string }[]>`select status from payments where order_number = ${o.ref}`;
    assert.equal(p.status, "pending");
  });

  test("the return page while the bank errors: « pending », nothing moves", async () => {
    const o = await ordered();
    answer = bankError("7", "System error");
    const r = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.check, payload: { ref: o.ref }, headers: { cookie: o.cookie } });
    assert.equal(r.json().status, "pending");
    assert.deepEqual(await state(o), HELD);
  });

  test("once the bank answers again: paid → confirmed", async () => {
    const o = await ordered();
    await pastDue(o.bookingId, 45);
    answer = bankError("7", "System error");
    await runPaymentReconciliation({ onlyStudents: [o.studentId] });
    answer = paid;
    await runPaymentReconciliation({ onlyStudents: [o.studentId] });
    assert.deepEqual(await state(o), { booking: "paid", payment: "paid", seats: 1 });
  });

  test("a real answer still moves things: unpaid at the deadline → the seat goes back", async () => {
    const o = await ordered();
    await pastDue(o.bookingId, 1);
    answer = unpaid;
    await runPaymentReconciliation({ onlyStudents: [o.studentId] });
    assert.deepEqual(await state(o), { booking: "cancelled", payment: "expired", seats: 0 });
  });
});
