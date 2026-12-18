import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { cancelClassForEveryone } from "../src/lib/class-cancel";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, type App } from "./support/fx";

/* CHAOS · the check, the settlement and the reconciliation job when the bank is
   flaky, when everything runs at once, and when the seat moves under a payment
   (adversarial review, 18 Dec).

   The bank is a FAKE (an injected fetch, as in ctp-04/05): no network. Its status
   answers can be held behind a barrier until N callers are waiting, so « at the
   same moment » is a fact, not a hope. The job is always run scoped to this file's
   students (onlyStudents), like ctp-05.

   What is correct (brief P2, P3, Q3, 4.6): one booking transition and one
   confirmation per paid order whoever asks; never paid on a mismatched answer; a
   bank outage only delays; a late payment re-claims a free seat or flags a refund;
   a paid order on a class that will not run is ALWAYS flagged for refund; seats_taken
   never exceeds seats. */

type Sent = { endpoint: string; params: Record<string, string> };
let sent: Sent[] = [];
/** What getOrderStatusExtended.do answers, per our orderNumber (looked up by orderId). */
let answerFor: (ref: string) => unknown = () => ({});
let mode: "ok" | "network" | "http500" | "html" = "ok";
/** When set, status calls wait here until `waitingFor` callers have arrived (or the fallback). */
let barrier: { waitingFor: number; arrived: number; release: () => void; released: Promise<void> } | null = null;
const orderIdToRef = new Map<string, string>();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  if (endpoint === "register.do") {
    const orderId = crypto.randomUUID();
    orderIdToRef.set(orderId, params.orderNumber);
    return json({ orderId, formUrl: `https://test.clictopay.com/payment/merchants/x/payment_fr.html?mdOrder=${orderId}` });
  }
  if (barrier) {
    const b = barrier;
    b.arrived++;
    if (b.arrived >= b.waitingFor) b.release();
    await b.released;
  }
  if (mode === "network") throw new TypeError("fetch failed");
  if (mode === "http500") return json({ errorCode: "7", errorMessage: "System error" }, 500);
  if (mode === "html") return new Response("<html>maintenance</html>", { status: 200 });
  return json(answerFor(orderIdToRef.get(params.orderId) ?? ""));
};
function setBarrier(n: number, fallbackMs = 5_000) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const t = setTimeout(() => release(), fallbackMs);
  barrier = { waitingFor: n, arrived: 0, release: () => { clearTimeout(t); release(); }, released };
  return barrier;
}

const unpaid = (ref: string) => ({ errorCode: "0", orderNumber: ref, orderStatus: 0, amount: 40000, currency: "788" });
const paid = (ref: string, over: Record<string, unknown> = {}) => ({
  errorCode: "0", errorMessage: "Success", orderNumber: ref, orderStatus: 2, actionCode: 0, amount: 40000, currency: "788",
  cardAuthInfo: { pan: "411111**1111", approvalCode: "123456" }, ...over,
});

let app: App;
const env = { ...process.env };
const refs: string[] = [];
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
  if (refs.length) await sql`delete from notifications where msg_key = 'paymentRefundNeeded' and msg_params->>'orderNumber' in ${sql(refs)}`;
  await stopApp(app);
});
beforeEach(() => {
  sent = [];
  mode = "ok";
  barrier = null;
  answerFor = (ref) => unpaid(ref);
  process.env.PAYMENTS_ENABLED = "1";
});

const check = (cookie: string, ref: string) =>
  app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.check, payload: { ref }, headers: { cookie } })
    .then((r) => ({ status: r.statusCode, body: r.json() as any }));
const reconcile = (students: string[]) => runPaymentReconciliation({ onlyStudents: students });
const paymentOf = async (ref: string) =>
  (await sql<{ status: string; refund_needed: boolean; refund_due_tnd: string | null; order_status: number | null }[]>`
    select status, refund_needed, refund_due_tnd, order_status from payments where order_number = ${ref}`)[0];
const bookingOf = async (id: string) =>
  (await sql<{ status: string }[]>`select status from bookings where id = ${id}`)[0].status;
const seats = async (classId: string) =>
  (await sql<{ seats: number; seats_taken: number; status: string }[]>`select seats, seats_taken, status from classes where id = ${classId}`)[0];
const notes = async (profileId: string, key: string) =>
  (await sql<{ n: number }[]>`select count(*)::int n from notifications where profile_id = ${profileId} and msg_key = ${key}`)[0].n;
const statusCalls = () => sent.filter((s) => s.endpoint === "getOrderStatusExtended.do").length;

async function student() {
  const s = await seedProfile();
  return { ...s, cookie: await login(s.id) };
}
/** A student holding a priced seat with an order started at the bank. */
async function ordered(o: { seats?: number; cls?: { id: string; title: string }; tutor?: Awaited<ReturnType<typeof seedTutor>> } = {}) {
  const st = await student();
  const tutor = o.tutor ?? (await seedTutor());
  const cls = o.cls ?? (await seedClass({ tutorId: tutor.id, seats: o.seats }));
  const r = await call(app, "POST", "/bookings", st.cookie, { classId: cls.id });
  assert.equal(r.body.paymentDue, true, `reserve: ${JSON.stringify(r.body)}`);
  const s = await app.inject({ method: "POST", url: CARD_PAYMENT_PATHS.start, payload: { bookingId: r.body.bookingId, locale: "fr" }, headers: { cookie: st.cookie } });
  assert.equal(s.json().ok, true);
  const [p] = await sql<{ order_number: string }[]>`select order_number from payments where booking_id = ${r.body.bookingId} and status = 'pending'`;
  refs.push(p.order_number);
  sent = [];
  return { student: st, tutor, cls, bookingId: r.body.bookingId as string, ref: p.order_number };
}
/** The order is older than the job's 2-minute threshold; its hold still runs. */
const aged = (bookingId: string) => sql`update payments set created_at = now() - interval '5 minutes' where booking_id = ${bookingId}`;
/** The hold ran out `min` minutes ago. */
const pastDue = async (bookingId: string, min = 1) => {
  await sql`update bookings set payment_due_at = now() - ${min} * interval '1 minute' where id = ${bookingId}`;
  await sql`update payments set hold_expires_at = now() - ${min} * interval '1 minute', created_at = now() - ${min + 15} * interval '1 minute'
            where booking_id = ${bookingId}`;
};
const cancelClass = (o: { cls: { id: string; title: string }; tutor: { id: string; profileId: string } }) =>
  cancelClassForEveryone({ id: o.cls.id, title: o.cls.title, scheduledAt: new Date(Date.now() + 72 * 3600_000), priceTnd: "40", tutorId: o.tutor.id },
    { actor: "tutor", actorProfileId: o.tutor.profileId, reason: "chaos: the tutor called it off", notifyKey: "classCancelledByTutor" });

describe("chaos · everyone settles the same paid order at once (P3)", () => {
  test("5 return-page checks + the job, all inside the bank call together: paid once, ONE confirmation", async () => {
    const o = await ordered();
    await aged(o.bookingId); // the job's « pending older than 2 minutes » picks it too
    answerFor = (ref) => paid(ref);
    setBarrier(6);
    const results = await Promise.all([
      ...Array.from({ length: 5 }, () => check(o.student.cookie, o.ref)),
      reconcile([o.student.id]),
    ]);
    assert.equal(statusCalls(), 6, "all six asked the bank at the same moment");
    for (const r of results.slice(0, 5) as { body: any }[]) assert.equal(r.body.status, "paid");
    assert.equal((await paymentOf(o.ref)).status, "paid");
    assert.equal(await bookingOf(o.bookingId), "paid");
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
    assert.equal(await notes(o.tutor.profileId, "bookingNew"), 1);
    assert.equal((await seats(o.cls.id)).seats_taken, 1);
    assert.equal((await paymentOf(o.ref)).refund_needed, false);
  });

  test("two job runs overlapping on a seat whose hold just ended, the bank says paid: settled once, not released", async () => {
    const o = await ordered();
    await pastDue(o.bookingId);
    answerFor = (ref) => paid(ref);
    setBarrier(2);
    await Promise.all([reconcile([o.student.id]), reconcile([o.student.id])]);
    assert.equal(await bookingOf(o.bookingId), "paid");
    assert.equal((await seats(o.cls.id)).seats_taken, 1);
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
    assert.equal(await notes(o.student.id, "seatPaymentExpired"), 0);
  });
});

describe("chaos · the bank says paid but the numbers are wrong (P2)", () => {
  const wrong: [string, (ref: string) => unknown][] = [
    ["the amount is 1 millime short", (ref) => paid(ref, { amount: 39999 })],
    ["the amount is 1 millime over", (ref) => paid(ref, { amount: 40001 })],
    ["the currency is EUR", (ref) => paid(ref, { currency: "978" })],
    ["the orderNumber is another order's", (ref) => paid(ref, { orderNumber: "TNJ-SOMEONE-ELSE" })],
  ];
  for (const [what, ans] of wrong) {
    test(`${what}: never paid, via the return page AND the job, the seat never confirmed`, async () => {
      const o = await ordered();
      await aged(o.bookingId);
      answerFor = ans;
      assert.notEqual((await check(o.student.cookie, o.ref)).body.status, "paid");
      await reconcile([o.student.id]);
      await pastDue(o.bookingId);
      await reconcile([o.student.id]);
      assert.notEqual((await paymentOf(o.ref)).status, "paid");
      assert.notEqual(await bookingOf(o.bookingId), "paid");
      assert.equal(await notes(o.student.id, "bookingConfirmed"), 0);
    });
  }
});

describe("chaos · the bank is unreachable while we settle, then answers", () => {
  for (const m of ["network", "http500", "html"] as const) {
    test(`${m} on the return page and on the job, then paid: ends paid ONCE, seat kept`, async () => {
      const o = await ordered();
      await aged(o.bookingId);
      answerFor = (ref) => paid(ref); // the money is taken; we just cannot hear it yet
      mode = m;
      assert.equal((await check(o.student.cookie, o.ref)).body.status, "pending");
      await reconcile([o.student.id]);
      assert.equal((await paymentOf(o.ref)).status, "pending");
      assert.equal(await bookingOf(o.bookingId), "reserved");
      mode = "ok";
      const [a] = await Promise.all([check(o.student.cookie, o.ref), reconcile([o.student.id])]);
      assert.equal(a.body.status, "paid");
      await reconcile([o.student.id]);
      assert.equal(await bookingOf(o.bookingId), "paid");
      assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
      assert.equal((await seats(o.cls.id)).seats_taken, 1);
    });
  }

  test("the hold ends during the outage: the seat waits for the bank, then is paid, not released", async () => {
    const o = await ordered();
    await pastDue(o.bookingId, 2);
    answerFor = (ref) => paid(ref);
    mode = "network";
    const r1 = await reconcile([o.student.id]);
    assert.equal(r1.waiting, 1);
    assert.equal(await bookingOf(o.bookingId), "reserved");
    mode = "ok";
    await reconcile([o.student.id]);
    assert.equal(await bookingOf(o.bookingId), "paid");
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
    assert.equal(await notes(o.student.id, "seatPaymentExpired"), 0);
  });
});

describe("chaos · the hold ends while the student is on the bank page (Q3)", () => {
  test("the job gives the seat back, then the bank says paid: the seat is re-claimed, confirmed once", async () => {
    const o = await ordered();
    await pastDue(o.bookingId);
    await reconcile([o.student.id]); // last look: unpaid → expired, released
    assert.equal(await bookingOf(o.bookingId), "cancelled");
    assert.equal((await seats(o.cls.id)).seats_taken, 0);
    answerFor = (ref) => paid(ref);
    await reconcile([o.student.id]);
    assert.equal((await paymentOf(o.ref)).status, "paid");
    assert.equal(await bookingOf(o.bookingId), "paid");
    assert.equal((await seats(o.cls.id)).seats_taken, 1);
    assert.equal((await paymentOf(o.ref)).refund_needed, false);
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 1);
  });

  test("…but the freed seat was sold meanwhile (class full): paid, refund_needed, seats never oversold", async () => {
    const o = await ordered({ seats: 1 });
    await pastDue(o.bookingId);
    await reconcile([o.student.id]);
    const other = await student();
    const b = await call(app, "POST", "/bookings", other.cookie, { classId: o.cls.id });
    assert.equal(b.body.paymentDue, true, "the other student takes the freed seat");
    answerFor = (ref) => paid(ref);
    const [r] = await Promise.all([check(o.student.cookie, o.ref), reconcile([o.student.id])]);
    assert.equal(r.body.status, "paid");
    const p = await paymentOf(o.ref);
    assert.equal(p.status, "paid");
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_due_tnd, "40.00");
    assert.equal(await bookingOf(o.bookingId), "cancelled");
    const c = await seats(o.cls.id);
    assert.ok(c.seats_taken <= c.seats, `seats_taken ${c.seats_taken} > seats ${c.seats}`);
    assert.equal(c.seats_taken, 1);
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 0);
    assert.equal(await notes(o.student.id, "paymentLateRefund"), 1);
  });

  test("a late payment first seen 3 hours after its hold (job down or bank down meanwhile) is still settled, never left « expired »", { todo: "review 18 Dec (high): the late window is 2 h — after the recette (reconciliation report)" }, async () => {
    const o = await ordered();
    await pastDue(o.bookingId);
    await reconcile([o.student.id]); // expired, released
    // Then the student paid on the bank page, closed the tab, and nothing could reach the bank for 3 hours.
    await sql`update payments set hold_expires_at = now() - interval '3 hours', created_at = now() - interval '3 hours 15 minutes' where order_number = ${o.ref}`;
    answerFor = (ref) => paid(ref);
    await reconcile([o.student.id]);
    const p = await paymentOf(o.ref);
    assert.equal(p.status, "paid", "the bank holds the money; our row still says « expired » and nothing will ever look again");
    assert.ok(p.refund_needed || (await bookingOf(o.bookingId)) === "paid", "either the seat or a refund");
  });
});

describe("chaos · two students, one last seat, reserve + pay", () => {
  test("both reserve at once: one seat, one hold; both pay: one paid seat, the other never charged a seat", async () => {
    const tutor = await seedTutor();
    const cls = await seedClass({ tutorId: tutor.id, seats: 1 });
    const a = await student();
    const b = await student();
    const [ra, rb] = await Promise.all([
      call(app, "POST", "/bookings", a.cookie, { classId: cls.id }),
      call(app, "POST", "/bookings", b.cookie, { classId: cls.id }),
    ]);
    const winners = [ra, rb].filter((r) => r.body.paymentDue);
    assert.equal(winners.length, 1, `one hold: ${JSON.stringify([ra.body, rb.body])}`);
    assert.equal([ra, rb].filter((r) => r.body.error === "full").length, 1);
    assert.equal((await seats(cls.id)).seats_taken, 1);
  });

  test("A's hold runs out on the bank page, B takes and pays the seat, then A's payment lands, all settling at once: B seated, A refunded, never 2 seats", async () => {
    const o = await ordered({ seats: 1 });
    await pastDue(o.bookingId);
    await reconcile([o.student.id]); // A's seat goes back
    const b = await ordered({ cls: o.cls, tutor: o.tutor });
    await aged(b.bookingId);
    await sql`update payments set created_at = now() - interval '5 minutes' where order_number = ${o.ref}`;
    answerFor = (ref) => paid(ref);
    setBarrier(3); // the job asks for B (stage 2) and only then for A (stage 3): 3 callers at once
    const [ca, cb] = await Promise.all([
      check(o.student.cookie, o.ref),
      check(b.student.cookie, b.ref),
      reconcile([o.student.id, b.student.id]),
    ]);
    assert.equal(ca.body.status, "paid");
    assert.equal(cb.body.status, "paid");
    const c = await seats(o.cls.id);
    assert.equal(c.seats_taken, 1, `seats_taken ${c.seats_taken} for 1 seat`);
    assert.equal(await bookingOf(b.bookingId), "paid");
    assert.equal(await bookingOf(o.bookingId), "cancelled");
    assert.equal((await paymentOf(o.ref)).refund_needed, true);
    assert.equal((await paymentOf(b.ref)).refund_needed, false);
    assert.equal(await notes(b.student.id, "bookingConfirmed"), 1);
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 0);
  });
});

describe("chaos · the tutor cancels the class while a payment is pending", () => {
  test("then the bank says paid (return page): refund flagged in full, the seat not counted, no confirmation", async () => {
    const o = await ordered();
    await cancelClass(o);
    answerFor = (ref) => paid(ref);
    const r = await check(o.student.cookie, o.ref);
    assert.equal(r.body.status, "paid");
    assert.equal(r.body.refundNeeded, true);
    const p = await paymentOf(o.ref);
    assert.equal(p.status, "paid");
    assert.equal(p.refund_needed, true);
    assert.equal(p.refund_due_tnd, "40.00");
    assert.equal(await bookingOf(o.bookingId), "cancelled");
    assert.equal((await seats(o.cls.id)).seats_taken, 0);
    assert.equal(await notes(o.student.id, "bookingConfirmed"), 0);
  });

  test("then the bank says paid (only the job sees it, after the hold): refund flagged, seat not counted", async () => {
    const o = await ordered();
    await cancelClass(o);
    await pastDue(o.bookingId);
    await reconcile([o.student.id]);
    answerFor = (ref) => paid(ref);
    await reconcile([o.student.id]);
    const p = await paymentOf(o.ref);
    assert.equal(p.status, "paid");
    assert.equal(p.refund_needed, true);
    assert.equal(await bookingOf(o.bookingId), "cancelled");
    assert.equal((await seats(o.cls.id)).seats_taken, 0);
  });

  test("the seat had gone back on expiry, then the class is cancelled, then the payment lands: refund, not re-claimed", async () => {
    const o = await ordered();
    await pastDue(o.bookingId);
    await reconcile([o.student.id]);
    await cancelClass(o);
    answerFor = (ref) => paid(ref);
    const r = await check(o.student.cookie, o.ref);
    assert.equal(r.body.refundNeeded, true);
    assert.equal(await bookingOf(o.bookingId), "cancelled");
    assert.equal((await seats(o.cls.id)).seats_taken, 0);
  });

  test("RACE: a late payment re-claims its seat WHILE the tutor cancels the class: the paid order is still flagged for refund", { todo: "review 18 Dec (critical): fixed in the next commit" }, async () => {
    /* Order of events, forced with a row lock on the class:
       1. the late payment's settlement is waiting to re-claim the seat (classes row);
       2. the class cancel has read its list of live bookings (this one is cancelled
          by the expiry, so not in it) and waits on the same row;
       3. the settlement wins the row: seat re-claimed, booking PAID, commit;
       4. the cancel flips every non-cancelled booking — ours included — to cancelled. */
    const o = await ordered();
    await pastDue(o.bookingId);
    await reconcile([o.student.id]); // expired, seat released (payment-expired)
    answerFor = (ref) => paid(ref);

    let unlock!: () => void;
    const unlocked = new Promise<void>((r) => (unlock = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = sql.begin(async (tx) => {
      await tx`select id from classes where id = ${o.cls.id} for update`;
      locked();
      await unlocked;
    });
    await isLocked;
    const waitingOnClasses = async () =>
      (await sql<{ n: number }[]>`select count(*)::int n from pg_stat_activity
        where wait_event_type = 'Lock' and query ilike '%update "classes"%' and datname = current_database()`)[0].n;
    const until = async (n: number) => {
      const end = Date.now() + 5_000;
      while ((await waitingOnClasses()) < n) {
        if (Date.now() > end) throw new Error(`expected ${n} waiters on the class row`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    const settling = check(o.student.cookie, o.ref);
    await until(1); // the settlement waits to re-claim the seat
    const cancelling = cancelClass(o);
    await until(2); // the cancel has read its list and waits too
    unlock();
    await holder;
    const [r] = await Promise.all([settling, cancelling]);

    assert.equal(r.body.status, "paid");
    assert.equal((await seats(o.cls.id)).status, "cancelled");
    assert.equal(await bookingOf(o.bookingId), "cancelled");
    assert.equal((await seats(o.cls.id)).seats_taken, 0);
    const p = await paymentOf(o.ref);
    assert.equal(p.status, "paid");
    assert.equal(p.refund_needed, true, "paid at the bank, class cancelled, booking cancelled — and no refund flagged");
  });
});
