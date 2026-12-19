import { and, eq, inArray, isNull, isNotNull, sql as raw, bookings, classes, payments, notify } from "@tnajem/db";
import { logEvent } from "@tnajem/shared/observability";
import { db } from "../db";
import { checkAndSettle, PAYMENT_EXPIRED_REASON, type SettleRow } from "./payment-settle";
import { releaseBookings, type ReleasableBooking } from "./booking-release";

/* THE RECONCILIATION JOB (brief 4.2, 4.4) — run by /cron/payments every 2 minutes.

   1. SEATS WHOSE HOLD ENDED. A reserved, priced seat past bookings.payment_due_at:
      its pending order (if any) gets ONE last look at the bank. Paid → it is
      settled like any paid order. Otherwise the order becomes `expired` and the
      seat goes back (lib/booking-release.ts: system, waived, payment-expired,
      worth 0) and the student is told. When the bank does not answer (a timeout,
      errors 5 and 7, an answer with no status — payment-settle BANK_NO_ANSWER_CODES),
      the seat waits for the next run, however long that takes: an order is never
      released, failed or expired on « we do not know » (decision 18 Dec, H1; this
      replaced a 30-minute release-anyway).
   2. ORDERS LEFT PENDING. Older than 2 minutes (the student who paid and closed
      the tab before the return page loaded): checked and settled. One that never
      got an order id (register.do did not come back) is closed as failed. One
      whose hold has ended and whose booking is no longer held is expired.
   3. LATE PAYMENTS (Q3). An order the bank knows (it has an orderId), expired or
      failed, with no FINAL status from the bank yet (2 paid, 3 cancelled, 4 refunded,
      6 declined) is looked at again: the bank's page outlives our hold, and the job
      or the bank can be down for a while. Every run for LATE_EVERY_RUN_MS after the
      hold ended, then at most once every LATE_RECHECK_MS, for LATE_WINDOW_MS (review
      18 Dec · H2: this used to stop after 2 hours, so a payment first seen later was
      never noticed). A final status ends it.

   Small batches, small concurrency: a handful of bank calls per run. Idempotent:
   every write is conditional, so overlapping runs are harmless. */

export const CHECK_AFTER_MS = 2 * 60_000;
/** Review 18 Dec · H2: how long an order with no final status is still looked for. */
export const LATE_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** …asked on every run for this long after its hold ended… */
export const LATE_EVERY_RUN_MS = 2 * 60 * 60_000;
/** …then at most once per this. */
export const LATE_RECHECK_MS = 60 * 60_000;
/** The bank's final order statuses: nothing changes after these. */
export const FINAL_ORDER_STATUSES = [2, 3, 4, 6] as const;
export const BATCH = 25;
export const CONCURRENCY = 4;

export type ReconcileRun = { checked: number; paid: number; failed: number; expired: number; released: number; waiting: number };

const settleCols = {
  id: payments.id,
  bookingId: payments.bookingId,
  payerId: payments.payerId,
  orderNumber: payments.orderNumber,
  providerRef: payments.providerRef,
  amountMillimes: payments.amountMillimes,
  amountTnd: payments.amountTnd,
  currency: payments.currency,
  status: payments.status,
};

async function inPool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const worker = async () => {
    while (i < items.length) await fn(items[i++]);
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

/** `onlyStudents`: TESTS ONLY — limit the run to these students' seats and orders, so a
    test file never touches rows another file (sharing the database) is asserting on. */
export async function runPaymentReconciliation(opts: { onlyStudents?: string[] } = {}): Promise<ReconcileRun> {
  const scopeB = opts.onlyStudents ? inArray(bookings.studentId, opts.onlyStudents) : undefined;
  const scopeP = opts.onlyStudents ? inArray(payments.payerId, opts.onlyStudents) : undefined;
  const run: ReconcileRun = { checked: 0, paid: 0, failed: 0, expired: 0, released: 0, waiting: 0 };
  const seen = new Set<string>();

  const settle = async (row: SettleRow) => {
    seen.add(row.id);
    const before = row.status;
    const r = await checkAndSettle(row);
    run.checked++;
    if (r.status === "paid" && before !== "paid") run.paid++;
    if (r.status === "failed" && before === "pending") run.failed++;
    return r;
  };

  /* ── 1. Seats whose hold ended ─────────────────────────────────────────── */
  const due = await db
    .select({
      id: bookings.id,
      classId: classes.id,
      studentId: bookings.studentId,
      isFree: bookings.isFree,
      scheduledAt: classes.scheduledAt,
      priceTnd: classes.priceTnd,
      tutorId: classes.tutorId,
      title: classes.title,
      bookedPriceTnd: bookings.priceTnd,
      subscriptionId: bookings.subscriptionId,
      promotionId: bookings.promotionId,
    })
    .from(bookings)
    .innerJoin(classes, eq(bookings.classId, classes.id))
    .where(and(eq(bookings.status, "reserved"), isNotNull(bookings.paymentDueAt), raw`${bookings.paymentDueAt} <= now()`, scopeB))
    .orderBy(bookings.paymentDueAt)
    .limit(BATCH);

  await inPool(due, CONCURRENCY, async (b) => {
    const pending = await db.select(settleCols).from(payments).where(and(eq(payments.bookingId, b.id), eq(payments.status, "pending")));
    let unanswered = false;
    for (const p of pending) {
      if (!p.providerRef) continue; // never reached the bank: nothing to ask, expired below
      const r = await settle(p);
      if (r.status === "paid") return; // settled: the seat is paid, not released
      if (r.status === "pending" && r.answered === false) unanswered = true; // the bank did not answer
    }
    if (unanswered) {
      run.waiting++;
      return;
    }
    // Close the orders first (only those still pending), then give the seat back.
    const closed = await db
      .update(payments)
      .set({ status: "expired", updatedAt: raw`now()` })
      .where(and(eq(payments.bookingId, b.id), eq(payments.status, "pending")))
      .returning({ id: payments.id });
    run.expired += closed.length;
    const releasable: ReleasableBooking = {
      id: b.id, classId: b.classId, isFree: b.isFree, scheduledAt: b.scheduledAt, priceTnd: b.priceTnd, tutorId: b.tutorId,
      bookedPriceTnd: b.bookedPriceTnd, subscriptionId: b.subscriptionId, promotionId: b.promotionId,
    };
    const { released } = await releaseBookings([releasable], { actorProfileId: null, reason: PAYMENT_EXPIRED_REASON, unpaidHoldOnly: true });
    if (released) {
      run.released++;
      await notify(db, b.studentId, {
        key: "seatPaymentExpired",
        params: { classTitle: b.title, at: new Date(b.scheduledAt).toISOString(), classId: b.classId },
        href: `/class/${b.classId}`,
      });
    }
  });

  /* ── 2. Orders left pending ────────────────────────────────────────────── */
  // Never reached the bank (register.do crashed or timed out before we stored the id).
  const stuck = await db
    .update(payments)
    .set({ status: "failed", providerErrorCode: "no-order", updatedAt: raw`now()` })
    .where(and(
      eq(payments.status, "pending"),
      eq(payments.rail, "clictopay"),
      isNull(payments.providerRef),
      raw`${payments.createdAt} < now() - ${CHECK_AFTER_MS} * interval '1 millisecond'`,
      scopeP,
    ))
    .returning({ id: payments.id });
  run.failed += stuck.length;

  const stale = await db
    .select({ ...settleCols, holdPassed: raw<boolean>`coalesce(${payments.holdExpiresAt} <= now(), false)` })
    .from(payments)
    .where(and(
      eq(payments.status, "pending"),
      eq(payments.rail, "clictopay"),
      isNotNull(payments.providerRef),
      raw`${payments.createdAt} < now() - ${CHECK_AFTER_MS} * interval '1 millisecond'`,
      scopeP,
    ))
    .orderBy(payments.createdAt)
    .limit(BATCH);
  await inPool(stale.filter((p) => !seen.has(p.id)), CONCURRENCY, async (p) => {
    const r = await settle(p);
    if (r.status !== "pending" || !p.holdPassed) return;
    if (r.answered === false) return; // the bank did not answer: still pending, asked again next run (H1)
    /* Its hold ended and its seat is not held any more (cancelled, or re-held by a
       newer order): it stops being « pending ». A payment landing later is still
       caught by (3). A seat still held is (1)'s business. */
    const closed = await db
      .update(payments)
      .set({ status: "expired", updatedAt: raw`now()` })
      .where(and(
        eq(payments.id, p.id),
        eq(payments.status, "pending"),
        raw`not exists (select 1 from ${bookings} b where b.id = ${payments.bookingId} and b.status = 'reserved' and b.payment_due_at > now())`,
      ))
      .returning({ id: payments.id });
    run.expired += closed.length;
  });

  /* ── 3. Late payments: orders with no final answer yet (Q3, H2) ───────── */
  const holdEnded = raw`coalesce(${payments.holdExpiresAt}, ${payments.createdAt})`;
  const late = await db
    .select(settleCols)
    .from(payments)
    .where(and(
      inArray(payments.status, ["expired", "failed"]),
      eq(payments.rail, "clictopay"),
      isNotNull(payments.providerRef),
      raw`(${payments.orderStatus} is null or ${payments.orderStatus} not in (${raw.raw(FINAL_ORDER_STATUSES.join(", "))}))`,
      raw`${holdEnded} > now() - ${LATE_WINDOW_MS} * interval '1 millisecond'`,
      raw`(${holdEnded} > now() - ${LATE_EVERY_RUN_MS} * interval '1 millisecond'
           or ${payments.lastCheckedAt} is null
           or ${payments.lastCheckedAt} < now() - ${LATE_RECHECK_MS} * interval '1 millisecond')`,
      scopeP,
    ))
    .orderBy(raw`${payments.lastCheckedAt} asc nulls first`)
    .limit(BATCH);
  await inPool(late.filter((p) => !seen.has(p.id)), CONCURRENCY, async (p) => {
    await settle(p);
  });

  if (run.waiting) logEvent("warn", "card_payment_bank_unanswered", { waiting: run.waiting });
  return run;
}
