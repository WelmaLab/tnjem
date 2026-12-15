import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { payments, bookings } from "@tnajem/db";
import { PAYMENT_HOLD_MINUTES, newOrderNumber, tndToMillimes, MAX_ORDER_NUMBER_LENGTH } from "@tnajem/shared/card-payment";
import { sql, seedProfile, seedTutor, seedClass, seedBooking, cleanup } from "./support/fx";

/* ClicToPay step 2 — the data model (0049_clictopay_payments.sql + schema.ts).
   Additive only: two enum values, columns on `payments`, bookings.payment_due_at.
   The guarantees the flow will lean on are tested HERE, in the database itself. */

after(async () => {
  await cleanup();
  await sql.end({ timeout: 5 });
});

async function aBooking() {
  const tutor = await seedTutor();
  const cls = await seedClass({ tutorId: tutor.id });
  const student = await seedProfile();
  const booking = await seedBooking({ classId: cls.id, studentId: student.id });
  return { student, booking };
}

async function insertPayment(o: { bookingId: string; payerId: string; status?: string; orderNumber?: string }) {
  const [row] = await sql<{ id: string; currency: number; refund_needed: boolean; updated_at: Date; status: string }[]>`
    insert into payments (booking_id, payer_id, amount_tnd, amount_millimes, rail, status, order_number)
    values (${o.bookingId}, ${o.payerId}, '40.00', 40000, 'clictopay', ${o.status ?? "pending"}, ${o.orderNumber ?? newOrderNumber()})
    returning id, currency, refund_needed, updated_at, status`;
  return row;
}

describe("ClicToPay · 0049 in the database", () => {
  test("the two enum values exist", async () => {
    const [{ rails }] = await sql<{ rails: string[] }[]>`select enum_range(null::pay_rail)::text[] as rails`;
    const [{ statuses }] = await sql<{ statuses: string[] }[]>`select enum_range(null::pay_status)::text[] as statuses`;
    assert.ok(rails.includes("clictopay"));
    assert.ok(statuses.includes("expired"));
    // Nothing removed (P7).
    for (const r of ["flouci", "konnect", "d17"]) assert.ok(rails.includes(r));
    for (const s of ["pending", "paid", "failed", "refunded"]) assert.ok(statuses.includes(s));
  });

  test("a payment row gets currency 788, refund_needed false, an updated_at", async () => {
    const { student, booking } = await aBooking();
    const row = await insertPayment({ bookingId: booking.id, payerId: student.id });
    assert.equal(row.currency, 788);
    assert.equal(row.refund_needed, false);
    assert.ok(row.updated_at && !Number.isNaN(new Date(row.updated_at).getTime()), "updated_at is set");
  });

  test("at most ONE pending order per booking; failed or expired ones do not count", async () => {
    const { student, booking } = await aBooking();
    await insertPayment({ bookingId: booking.id, payerId: student.id, status: "failed" });
    await insertPayment({ bookingId: booking.id, payerId: student.id, status: "expired" });
    await insertPayment({ bookingId: booking.id, payerId: student.id });
    await assert.rejects(
      insertPayment({ bookingId: booking.id, payerId: student.id }),
      (e: { constraint_name?: string }) => e.constraint_name === "payments_one_pending_per_booking",
    );
  });

  test("our order reference is unique", async () => {
    const a = await aBooking();
    const b = await aBooking();
    const ref = newOrderNumber();
    await insertPayment({ bookingId: a.booking.id, payerId: a.student.id, orderNumber: ref });
    await assert.rejects(
      insertPayment({ bookingId: b.booking.id, payerId: b.student.id, orderNumber: ref }),
      (e: { constraint_name?: string }) => e.constraint_name === "payments_order_number_unique",
    );
  });

  test("bookings.payment_due_at is null unless set (every existing booking keeps no deadline)", async () => {
    const { booking } = await aBooking();
    const [row] = await sql<{ due: Date | null }[]>`select payment_due_at as due from bookings where id = ${booking.id}`;
    assert.equal(row.due, null);
  });

  test("schema.ts declares every column the SQL adds (db:check compares the rest)", () => {
    const declared: Record<string, { name: string }> = {
      orderNumber: payments.orderNumber, amountMillimes: payments.amountMillimes, currency: payments.currency,
      formUrl: payments.formUrl, holdExpiresAt: payments.holdExpiresAt, lastCheckedAt: payments.lastCheckedAt,
      paidAt: payments.paidAt, updatedAt: payments.updatedAt, providerErrorCode: payments.providerErrorCode,
      orderStatus: payments.orderStatus, actionCode: payments.actionCode, approvalCode: payments.approvalCode,
      maskedPan: payments.maskedPan, refundNeeded: payments.refundNeeded, refundDueTnd: payments.refundDueTnd,
      paymentDueAt: bookings.paymentDueAt,
    };
    const snake = (k: string) => k.replace(/[A-Z]/g, (m) => "_" + m.toLowerCase());
    for (const [k, col] of Object.entries(declared)) assert.equal(col?.name, snake(k), k);
    assert.match(randomUUID(), /^[0-9a-f-]{36}$/);
  });
});

describe("ClicToPay · the shared money helpers", () => {
  test("the hold is 15 minutes (decision 15 Dec)", () => {
    assert.equal(PAYMENT_HOLD_MINUTES, 15);
  });

  test("TND → millimes is exact: decimal strings, never float arithmetic", () => {
    assert.equal(tndToMillimes("40.00"), 40000);
    assert.equal(tndToMillimes("10"), 10000);
    assert.equal(tndToMillimes("12.5"), 12500);
    assert.equal(tndToMillimes("10.10"), 10100);
    assert.equal(tndToMillimes("0.29"), 290); // 0.29 * 1000 = 289.99999999999994 in floats
    assert.equal(tndToMillimes("1.005"), 1005);
    assert.equal(tndToMillimes(36), 36000);
    assert.equal(tndToMillimes(4.35), 4350);
    for (const bad of ["", "abc", "-1", "1.0005", "1e3", "NaN"]) assert.throws(() => tndToMillimes(bad), RangeError, bad);
  });

  test("order numbers: TNJ-<time>-<random>, ≤ 32 characters (AN..32), unique", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const n = newOrderNumber();
      assert.match(n, /^TNJ-[0-9A-Z]+-[0-9A-Z]{6}$/);
      assert.ok(n.length <= MAX_ORDER_NUMBER_LENGTH);
      seen.add(n);
    }
    assert.equal(seen.size, 2000);
    assert.equal(MAX_ORDER_NUMBER_LENGTH, 32);
  });
});
