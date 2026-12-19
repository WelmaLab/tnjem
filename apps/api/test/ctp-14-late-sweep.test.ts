import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, type App } from "./support/fx";

/* Review 18 Dec · H2 (go-live blocker): a paid order first seen more than 2 hours
   after its hold ended was never noticed — the late window was 2 h, so money could
   be taken with no seat and no flag. Now an order the bank knows (it has an orderId)
   and that has no FINAL status yet (2 paid, 3 cancelled, 4 refunded, 6 declined) is
   looked at again for 7 days: every run for the first 2 hours, then at most once an
   hour. A final status ends it. */

const asked: string[] = [];
let answer: (orderId: string, ref: string) => unknown = () => ({});
const refOf = new Map<string, string>();
const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  if (endpoint === "register.do") {
    const orderId = crypto.randomUUID();
    refOf.set(orderId, params.orderNumber);
    return Response.json({ orderId, formUrl: "https://test.clictopay.com/payment/merchants/x/payment_fr.html" });
  }
  asked.push(params.orderId);
  return Response.json(answer(params.orderId, refOf.get(params.orderId) ?? ""));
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
  asked.length = 0;
  answer = (_id, ref) => pendingAnswer(ref);
  process.env.PAYMENTS_ENABLED = "1";
});

/** An order whose hold ran out and that the job already expired (the seat went back). */
async function expired() {
  const student = await seedProfile();
  const cookie = await login(student.id);
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  const bookingId = r.body.bookingId as string;
  const s = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId, locale: "fr" }, headers: { cookie } });
  assert.equal(s.json().ok, true);
  const [{ order_number: ref, provider_ref: orderId }] = await sql<{ order_number: string; provider_ref: string }[]>`
    select order_number, provider_ref from payments where booking_id = ${bookingId}`;
  await sql`update bookings set payment_due_at = now() - interval '1 minute' where id = ${bookingId}`;
  await sql`update payments set hold_expires_at = now() - interval '1 minute', created_at = now() - interval '20 minutes' where order_number = ${ref}`;
  await runPaymentReconciliation({ onlyStudents: [student.id] });
  const [p] = await sql<{ status: string }[]>`select status from payments where order_number = ${ref}`;
  assert.equal(p.status, "expired");
  asked.length = 0;
  return { student, bookingId, ref, orderId, cls };
}
/** Its hold ended `hours` ago and the bank was last asked `lastAskedHours` ago. */
const age = (ref: string, hours: number, lastAskedHours: number) =>
  sql`update payments set hold_expires_at = now() - ${hours} * interval '1 hour', created_at = now() - ${hours} * interval '1 hour' - interval '15 minutes',
      last_checked_at = now() - ${lastAskedHours} * interval '1 hour', updated_at = now() - ${lastAskedHours} * interval '1 hour'
      where order_number = ${ref}`;
const reconcile = (studentId: string) => runPaymentReconciliation({ onlyStudents: [studentId] });
const paymentOf = async (ref: string) =>
  (await sql<{ status: string; refund_needed: boolean }[]>`select status, refund_needed from payments where order_number = ${ref}`)[0];
const bookingOf = async (id: string) => (await sql<{ status: string }[]>`select status from bookings where id = ${id}`)[0].status;

describe("review 18 Dec · H2 · late payments are looked for, for 7 days", () => {
  test("paid, first seen 3 hours after the hold: settled — the seat or a refund, never left « expired »", async () => {
    const o = await expired();
    await age(o.ref, 3, 3); // the job or the bank was down meanwhile
    answer = (_id, ref) => paidAnswer(ref);
    await reconcile(o.student.id);
    assert.deepEqual(asked, [o.orderId]);
    const p = await paymentOf(o.ref);
    assert.equal(p.status, "paid");
    assert.ok(p.refund_needed || (await bookingOf(o.bookingId)) === "paid", "either the seat or a refund");
  });

  test("6 days after the hold, not final yet: still asked", async () => {
    const o = await expired();
    await age(o.ref, 6 * 24, 2);
    await reconcile(o.student.id);
    assert.deepEqual(asked, [o.orderId]);
  });

  test("8 days after the hold: no longer asked", async () => {
    const o = await expired();
    await age(o.ref, 8 * 24, 2);
    await reconcile(o.student.id);
    assert.deepEqual(asked, []);
  });

  test("past the first 2 hours: at most once an hour", async () => {
    const o = await expired();
    await age(o.ref, 5, 0.25); // asked 15 minutes ago
    await reconcile(o.student.id);
    assert.deepEqual(asked, [], "asked a moment ago: not again yet");
    await age(o.ref, 5, 1.1);
    await reconcile(o.student.id);
    assert.deepEqual(asked, [o.orderId]);
  });

  test("a final answer ends it: declined (6) is never asked again", async () => {
    const o = await expired();
    answer = (_id, ref) => ({ ...pendingAnswer(ref), orderStatus: 6, actionCode: 116 });
    await age(o.ref, 3, 2);
    await reconcile(o.student.id);
    assert.deepEqual(asked, [o.orderId]);
    asked.length = 0;
    await age(o.ref, 4, 2);
    await reconcile(o.student.id);
    assert.deepEqual(asked, []);
  });

  test("a FAILED order the bank knows, with no final status: asked too, and paid is caught", async () => {
    const o = await expired();
    await sql`update payments set status = 'failed', order_status = null where order_number = ${o.ref}`;
    await age(o.ref, 3, 2);
    answer = (_id, ref) => paidAnswer(ref);
    await reconcile(o.student.id);
    assert.deepEqual(asked, [o.orderId]);
    const p = await paymentOf(o.ref);
    assert.equal(p.status, "paid");
    assert.ok(p.refund_needed || (await bookingOf(o.bookingId)) === "paid");
  });
});
