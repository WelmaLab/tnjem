import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS, PAYMENT_HOLD_MAX_MS, PAYMENT_START_CUTOFF_MS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, type App } from "./support/fx";

/* Review 18 Dec · H5: the hold could be pushed back without limit — each new order
   after a refused card moved payment_due_at another 15 minutes, so one student could
   sit on the last seat. Now a seat's payment deadline never goes past
   PAYMENT_HOLD_MAX_MS after it was reserved (a re-book is a new reservation), and
   « Payer » is refused once the class starts within PAYMENT_START_CUTOFF_MS. */

const API_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
let registered = 0;
let answer: (ref: string) => unknown = () => ({});
const refOf = new Map<string, string>();
const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  if (endpoint === "register.do") {
    registered++;
    const orderId = crypto.randomUUID();
    refOf.set(orderId, params.orderNumber);
    return Response.json({ orderId, formUrl: "https://test.clictopay.com/payment/merchants/x/payment_fr.html" });
  }
  return Response.json(answer(refOf.get(params.orderId) ?? ""));
};
const declined = (ref: string) => ({ errorCode: "0", orderNumber: ref, orderStatus: 6, actionCode: 116, amount: 40000, currency: "788" });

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
  registered = 0;
  answer = declined;
  process.env.PAYMENTS_ENABLED = "1";
});

async function reserved(o: { hoursFromNow?: number } = {}) {
  const student = await seedProfile();
  const cookie = await login(student.id);
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id, hoursFromNow: o.hoursFromNow });
  const r = await call(app, "POST", "/bookings", cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true);
  return { cookie, cls, bookingId: r.body.bookingId as string };
}
const start = (h: { cookie: string; bookingId: string }) =>
  app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId: h.bookingId, locale: "fr" }, headers: { cookie: h.cookie } })
    .then((r) => r.json() as any);
/** The student's last order was refused by the bank (the return page asked). */
async function refuseLast(h: { cookie: string; bookingId: string }) {
  const [{ order_number: ref }] = await sql<{ order_number: string }[]>`
    select order_number from payments where booking_id = ${h.bookingId} order by created_at desc limit 1`;
  const c = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.check, payload: { ref }, headers: { cookie: h.cookie } });
  assert.equal(c.json().status, "failed");
}
const dueOf = async (bookingId: string) => {
  const [r] = await sql<{ due: string; created: string }[]>`select payment_due_at due, created_at created from bookings where id = ${bookingId}`;
  return { due: new Date(r.due), created: new Date(r.created) };
};

describe("review 18 Dec · H5 · the hold has a ceiling", () => {
  test("refused card, retry, refused, retry…: the deadline never passes reservation + the cap", async () => {
    const h = await reserved();
    for (let i = 0; i < 3; i++) {
      // Each attempt a few minutes later than the last.
      await sql`update bookings set created_at = created_at - interval '8 minutes',
                payment_due_at = payment_due_at - interval '8 minutes' where id = ${h.bookingId}`;
      await sql`update payments set created_at = created_at - interval '8 minutes',
                hold_expires_at = hold_expires_at - interval '8 minutes' where booking_id = ${h.bookingId}`;
      const r = await start(h);
      assert.equal(r.ok, true, JSON.stringify(r));
      const { due, created } = await dueOf(h.bookingId);
      assert.ok(due.getTime() - created.getTime() <= PAYMENT_HOLD_MAX_MS + 1000, `attempt ${i + 1}: ${(due.getTime() - created.getTime()) / 60000} min`);
      await refuseLast(h);
    }
  });

  test("past the cap: « Payer » answers « expired », no new order at the bank", async () => {
    const h = await reserved();
    await sql`update bookings set created_at = now() - ${PAYMENT_HOLD_MAX_MS + 60_000} * interval '1 millisecond',
              payment_due_at = now() + interval '5 minutes' where id = ${h.bookingId}`;
    const r = await start(h);
    assert.equal(r.ok, false);
    assert.equal(r.error, "expired");
    assert.equal(registered, 0);
  });

  test("the class starts within the cutoff: « Payer » refused (too-late), no order at the bank", async () => {
    const h = await reserved();
    await sql`update classes set scheduled_at = now() + ${PAYMENT_START_CUTOFF_MS - 60_000} * interval '1 millisecond' where id = ${h.cls.id}`;
    const r = await start(h);
    assert.equal(r.ok, false);
    assert.equal(r.error, "too-late");
    assert.equal(registered, 0);
  });

  test("a normal first « Payer »: 15 minutes from now, as before", async () => {
    const h = await reserved();
    const r = await start(h);
    assert.equal(r.ok, true);
    const { due } = await dueOf(h.bookingId);
    const left = due.getTime() - Date.now();
    assert.ok(left > 14 * 60_000 && left <= 15 * 60_000 + 1000, `${left / 60000} min`);
  });

  test("the checkout says why when it is too late to pay", () => {
    const src = readFileSync(join(API_ROOT, "..", "web", "components", "checkout", "CheckoutInner.tsx"), "utf8");
    assert.match(src, /"too-late"/);
    assert.match(src, /errPayTooLate/);
  });
});
