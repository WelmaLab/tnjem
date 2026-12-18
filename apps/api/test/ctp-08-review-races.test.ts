import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, type App } from "./support/fx";

/* Races found by the adversarial review of 18 Dec, each forced with a row lock held
   by the test, the way a settlement (lib/payment-settle.ts) holds it:

   1. A student cancels while their payment is being settled. The cancel read the
      booking as an unpaid hold (worth 0), the settlement then made it paid, and the
      cancel went on: booking cancelled, money kept, no refund flag.
   2. A student re-books a seat released by the expiry while a late payment re-claims
      it. The re-book read the booking as cancelled, claimed a second seat, and
      turned the PAID booking back into an unpaid hold.

   The bank is a fake (an injected fetch): no network. */

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  if (endpoint === "register.do") {
    const orderId = crypto.randomUUID();
    return json({ orderId, formUrl: `https://test.clictopay.com/payment/merchants/x/payment_fr.html?mdOrder=${orderId}` });
  }
  return json({ errorCode: "0", orderNumber: params.orderNumber ?? "", orderStatus: 0, amount: 40000, currency: "788" });
};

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

/** A student holding a priced (40 TND) seat, with an order open at the bank. */
async function ordered() {
  const s = await seedProfile();
  const st = { ...s, cookie: await login(s.id) };
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id });
  const r = await call(app, "POST", "/bookings", st.cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true, `reserve: ${JSON.stringify(r.body)}`);
  const started = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId: r.body.bookingId, locale: "fr" }, headers: { cookie: st.cookie } });
  assert.equal(started.json().ok, true);
  const [p] = await sql<{ order_number: string }[]>`select order_number from payments where booking_id = ${r.body.bookingId} and status = 'pending'`;
  return { student: st, cls, bookingId: r.body.bookingId as string, ref: p.order_number };
}

/** Wait until some other session of this database is blocked on a row lock touching `table`. */
async function someoneWaitsOn(table: "bookings" | "classes") {
  const end = Date.now() + 5_000;
  for (;;) {
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int n from pg_stat_activity
      where wait_event_type = 'Lock' and datname = current_database() and query ilike ${`%"${table}"%`}`;
    if (n > 0) return;
    if (Date.now() > end) throw new Error(`nobody waited on ${table}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Hold the rows a settlement holds, run `during` while held, then apply `settle` and commit. */
async function asSettlement(lock: (tx: typeof sql) => Promise<unknown>, settle: (tx: typeof sql) => Promise<unknown>, during: () => Promise<void>) {
  let go!: () => void;
  const proceed = new Promise<void>((r) => (go = r));
  let held!: () => void;
  const isHeld = new Promise<void>((r) => (held = r));
  const holder = sql.begin(async (tx) => {
    await lock(tx as unknown as typeof sql);
    held();
    await proceed;
    await settle(tx as unknown as typeof sql);
  });
  await isHeld;
  await during();
  go();
  await holder;
}

describe("review 18 Dec · a cancel or a re-book racing a settlement", () => {
  test("the student cancels while the payment is being settled: the paid order is flagged for a refund", async () => {
    const o = await ordered();
    let cancelling!: Promise<{ body: any }>;
    await asSettlement(
      (tx) => tx`select id from bookings where id = ${o.bookingId} for update`,
      async (tx) => {
        await tx`update payments set status = 'paid', paid_at = now() where order_number = ${o.ref}`;
        await tx`update bookings set status = 'paid', payment_due_at = null where id = ${o.bookingId}`;
      },
      async () => {
        cancelling = call(app, "POST", "/bookings/cancel", o.student.cookie, { bookingId: o.bookingId });
        await someoneWaitsOn("bookings");
      },
    );
    const r = await cancelling;
    assert.equal(r.body.ok, true);

    const [b] = await sql<{ status: string }[]>`select status from bookings where id = ${o.bookingId}`;
    assert.equal(b.status, "cancelled");
    const [p] = await sql<{ status: string; refund_needed: boolean; refund_due_tnd: string | null }[]>`
      select status, refund_needed, refund_due_tnd from payments where order_number = ${o.ref}`;
    assert.equal(p.status, "paid");
    // Cancelled within 15 minutes of booking: everything goes back (lf3-c grace).
    assert.equal(p.refund_needed, true, "paid, then cancelled by the student — and no refund flagged");
    assert.equal(p.refund_due_tnd, "40.00");
    const [led] = await sql<{ amount_tnd: string }[]>`select amount_tnd from cancellations where booking_id = ${o.bookingId}`;
    assert.equal(led.amount_tnd, "40.00", "the ledger values a PAID seat at its price, not as an unpaid hold");
  });

  test("the student re-books while a late payment re-claims the seat: one seat, and the booking stays paid", { todo: "review 18 Dec (critical): fixed in the next commit" }, async () => {
    const o = await ordered();
    // The hold ran out and the job released the seat (payment-expired).
    await sql`update bookings set payment_due_at = now() - interval '1 minute' where id = ${o.bookingId}`;
    await sql`update payments set hold_expires_at = now() - interval '1 minute', created_at = now() - interval '16 minutes' where booking_id = ${o.bookingId}`;
    await runPaymentReconciliation({ onlyStudents: [o.student.id] });
    const [released] = await sql<{ status: string; seats_taken: number }[]>`
      select b.status, c.seats_taken from bookings b join classes c on c.id = b.class_id where b.id = ${o.bookingId}`;
    assert.deepEqual(released, { status: "cancelled", seats_taken: 0 });

    let rebooking!: Promise<{ body: any }>;
    await asSettlement(
      // payment-settle.ts locks the booking, then re-claims the seat on the class row.
      async (tx) => {
        await tx`select id from bookings where id = ${o.bookingId} for update`;
        await tx`update classes set seats_taken = seats_taken + 1 where id = ${o.cls.id}`;
      },
      async (tx) => {
        await tx`update payments set status = 'paid', paid_at = now() where order_number = ${o.ref}`;
        await tx`update bookings set status = 'paid', payment_due_at = null where id = ${o.bookingId}`;
      },
      async () => {
        rebooking = call(app, "POST", "/bookings", o.student.cookie, { classId: o.cls.id });
        await someoneWaitsOn(/* the old code waits on the seat, the fixed one on the booking */ "classes").catch(() => someoneWaitsOn("bookings"));
      },
    );
    const r = await rebooking;
    assert.equal(r.body.ok, true);

    const [after] = await sql<{ status: string; payment_due_at: Date | null; seats_taken: number }[]>`
      select b.status, b.payment_due_at, c.seats_taken from bookings b join classes c on c.id = b.class_id where b.id = ${o.bookingId}`;
    assert.equal(after.status, "paid", "a paid booking turned back into an unpaid hold");
    assert.equal(after.payment_due_at, null);
    assert.equal(after.seats_taken, 1, "one student, one booking — and two seats taken");
  });
});
