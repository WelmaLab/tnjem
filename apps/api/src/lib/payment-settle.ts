import { and, eq, isNotNull, sql as raw, bookings, cancellations, classes, payments, profiles, tutors, notify, desc } from "@tnajem/db";
import { TND_CURRENCY, type OrderStatus } from "@tnajem/shared/clictopay";
import { logEvent } from "@tnajem/shared/observability";
import { db } from "../db";
import { cardProvider } from "./card-payments";
import { confirmBookingSideEffects } from "./booking-confirm";
import { claimPromotionUse } from "./promotions";
import { recomputeTutorStats } from "./stats";
import { fulfilProduct, tellProductOutcome, type ProductOutcome } from "./payment-products"; // pending-list · 1

/* SETTLING ONE CARD ORDER — the one place a booking becomes PAID.

   Called by POST /payments/clictopay/check (the return page) and by the
   reconciliation job. Both ask the bank (getOrderStatusExtended.do), then come here.

   P2 — SERVER-SIDE TRUTH ONLY. Paid when, and only when, the bank answered cleanly
        (errorCode 0 or absent — the adapter turns anything else into a
        provider-error, which never reaches isPaid) AND orderStatus is 2 AND the
        amount, the currency and the orderNumber are exactly OUR row's. Anything
        else that says « 2 » is logged loudly and stays pending: a human looks.
   P3 — IDEMPOTENT. The payment row is locked (FOR UPDATE) and moved only from
        pending (or expired, Q3) to paid; whoever moved it sends the confirmation.
        A second check finds it paid and does nothing.
   Q3 — LATE. Paid after the hold ended and the seat went back: the seat is
        re-claimed atomically if one is free; otherwise the payment stays paid with
        refund_needed, and the student and the admins are told. A booking already
        paid by another order flags this one for refund too. */

export type SettleRow = {
  id: string;
  bookingId: string | null;
  payerId: string | null;
  orderNumber: string | null;
  providerRef: string | null;
  amountMillimes: number | null;
  amountTnd: string;
  currency: number;
  status: string | null;
};

export type SettleStatus = "paid" | "pending" | "failed" | "expired";
/** `answered`: the bank gave a usable answer — false when it did not (BANK_DID_NOT_ANSWER),
    and on such a run nothing may be released, failed or expired (decision 18 Dec, H1). */
export type Settled = { status: SettleStatus; confirmed: boolean; refundNeeded: boolean; answered?: boolean };

/* « We do not know », never « no » (review 18 Dec, H1): a timeout or dropped connection,
   an unreadable answer, an answer with no order status, and the bank's own errors
   5 (access denied / try later) and 7 (system error — the sandbox does answer it).
   The order stays pending and is asked again on the next run. */
export const BANK_NO_ANSWER_CODES: ReadonlySet<number> = new Set([5, 7]);

/** Our status as the page reads it, without asking the bank. */
export function statusOfRow(status: string | null): SettleStatus {
  if (status === "paid") return "paid";
  if (status === "failed" || status === "refunded") return "failed";
  if (status === "expired") return "expired";
  return "pending";
}

/** Review 18 Dec · M2: a slower check never writes over what a settled order recorded. */
const stillOpen = (id: string) => and(eq(payments.id, id), raw`${payments.status} in ('pending', 'expired', 'failed')`);

/** The P2 rule, alone (exported for its test). */
export function paidPerP2(row: Pick<SettleRow, "amountMillimes" | "currency" | "orderNumber">, d: OrderStatus): boolean {
  return (
    d.errorCode === 0 &&
    d.orderStatus === 2 &&
    row.amountMillimes !== null &&
    d.amountMillimes === row.amountMillimes &&
    d.currency === TND_CURRENCY &&
    row.currency === TND_CURRENCY &&
    row.orderNumber !== null &&
    d.orderNumber === row.orderNumber
  );
}

/** Ask the bank about one order and settle it. Never throws for a bank problem: « pending ». */
export async function checkAndSettle(row: SettleRow, opts: { ctpCase?: string } = {}): Promise<Settled> {
  const none: Settled = { status: statusOfRow(row.status), confirmed: false, refundNeeded: false };
  // Only an order the bank knows (pending, or expired/failed and maybe paid late — H2) is worth a call.
  if (!row.providerRef || (row.status !== "pending" && row.status !== "expired" && row.status !== "failed")) return none;

  let res: Awaited<ReturnType<ReturnType<typeof cardProvider>["orderStatus"]>>;
  try {
    res = await cardProvider().orderStatus(row.providerRef, opts);
  } catch (e) {
    logEvent("error", "card_payment_check_failed", { orderNumber: row.orderNumber, detail: (e as Error).name });
    return { ...none, answered: false };
  }

  if (res.kind !== "ok") {
    const answered = res.kind === "provider-error" && !BANK_NO_ANSWER_CODES.has(res.errorCode);
    await db
      .update(payments)
      .set({
        lastCheckedAt: new Date(),
        updatedAt: new Date(),
        ...(res.kind === "provider-error" ? { providerErrorCode: String(res.errorCode) } : {}),
      })
      .where(stillOpen(row.id));
    return { ...none, answered };
  }

  const d = res.data;
  /* What the bank said, kept: never the cardholder name, never a full number —
     the PAN is ClicToPay's masked form (P4). */
  const seen = {
    orderStatus: d.orderStatus,
    actionCode: d.actionCode,
    approvalCode: d.approvalCode,
    maskedPan: d.maskedPan,
    lastCheckedAt: new Date(),
    updatedAt: new Date(),
  };

  if (paidPerP2(row, d)) return settlePaid(row, seen);

  if (d.orderStatus === 2) {
    /* The bank says paid and OUR numbers disagree. Never confirmed (P2) — but money
       may have been taken (review 18 Dec · H3): flagged for a refund, once, with what
       the bank says it took when that is in TND, and every admin told. The hold then
       runs its course: the seat goes back, the flag stays on the admin list. */
    logEvent("error", "card_payment_mismatch", {
      orderNumber: row.orderNumber,
      orderId: row.providerRef,
      amountOk: d.amountMillimes === row.amountMillimes,
      currencyOk: d.currency === TND_CURRENCY,
      orderNumberOk: d.orderNumber === row.orderNumber,
    });
    const taken = d.currency === TND_CURRENCY && d.amountMillimes !== null ? (d.amountMillimes / 1000).toFixed(2) : null;
    const [flagged] = await db
      .update(payments)
      .set({ ...seen, refundNeeded: true, refundDueTnd: taken, refundReason: "amount-mismatch" })
      .where(and(stillOpen(row.id), eq(payments.refundNeeded, false)))
      .returning({ id: payments.id });
    if (flagged) await tellMismatch(row);
    else await db.update(payments).set(seen).where(stillOpen(row.id));
    return { ...none, answered: true };
  }

  if (d.orderStatus === 3 || d.orderStatus === 6) {
    const [moved] = await db
      .update(payments)
      .set({ ...seen, status: "failed" })
      .where(and(eq(payments.id, row.id), eq(payments.status, "pending")))
      .returning({ id: payments.id });
    if (!moved) await db.update(payments).set(seen).where(stillOpen(row.id));
    return { status: moved ? "failed" : statusOfRow(row.status), confirmed: false, refundNeeded: false };
  }

  if (d.orderStatus === 4) {
    // Refunded from the portal: the order is over (the booking is the cancellation's business).
    await db
      .update(payments)
      .set({ ...seen, status: "refunded" })
      .where(and(eq(payments.id, row.id), raw`${payments.status} in ('pending', 'expired', 'failed')`));
    return { status: "failed", confirmed: false, refundNeeded: false };
  }

  // 0 registered · 5 3DS in progress · 1 pre-authorised (two-phase: never used) · absent.
  if (d.orderStatus === 1) logEvent("warn", "card_payment_preauthorised", { orderNumber: row.orderNumber });
  await db.update(payments).set(seen).where(stillOpen(row.id));
  // No order status at all is not an answer (H1); 0, 1 and 5 are: not paid, yet.
  return { ...none, answered: d.orderStatus !== null };
}

type Seen = {
  orderStatus: number | null;
  actionCode: number | null;
  approvalCode: string | null;
  maskedPan: string | null;
  lastCheckedAt: Date;
  updatedAt: Date;
};

async function settlePaid(row: SettleRow, seen: Seen): Promise<Settled> {
  type Out = { moved: boolean; confirmed: boolean; refund: boolean; classId: string | null; studentId: string | null; tutorId: string | null; product?: ProductOutcome };
  const out: Out = await db.transaction(async (tx): Promise<Out> => {
    // P3: one writer. The loser waits here, then sees « paid » and does nothing.
    const [cur] = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, row.id))
      .for("update");
    if (!cur || (cur.status !== "pending" && cur.status !== "expired" && cur.status !== "failed")) {
      return { moved: false, confirmed: false, refund: false, classId: null, studentId: null, tutorId: null };
    }
    await tx.update(payments).set({ ...seen, status: "paid", paidAt: new Date() }).where(eq(payments.id, row.id));

    /* pending-list · 1: a fiche, a monthly offer or a tutor's plan — no seat involved. */
    if (cur.kind !== "booking") {
      const product = await fulfilProduct(tx, cur);
      if (!product.ok) {
        await tx.update(payments).set({ refundNeeded: true, refundDueTnd: cur.amountTnd, refundReason: "paid-not-usable" }).where(eq(payments.id, row.id));
      }
      return { moved: true, confirmed: product.ok, refund: !product.ok, classId: null, studentId: cur.payerId, tutorId: cur.tutorId, product };
    }

    const [bk] = row.bookingId
      ? await tx
          .select({
            id: bookings.id,
            priceTnd: bookings.priceTnd,
            status: bookings.status,
            classId: bookings.classId,
            studentId: bookings.studentId,
            promotionId: bookings.promotionId,
            tutorId: classes.tutorId,
          })
          .from(bookings)
          .innerJoin(classes, eq(bookings.classId, classes.id))
          .where(eq(bookings.id, row.bookingId))
          .for("update", { of: bookings })
      : [];
    const flagRefund = async (): Promise<Out> => {
      await tx.update(payments).set({ refundNeeded: true, refundDueTnd: row.amountTnd, refundReason: "paid-no-seat" }).where(eq(payments.id, row.id));
      return { moved: true, confirmed: false, refund: true, classId: bk?.classId ?? null, studentId: bk?.studentId ?? row.payerId, tutorId: null };
    };
    if (!bk) return flagRefund();
    /* Review 18 Dec · M1: an order opened at another price (the seat was cancelled and
       booked again since) never pays the seat at today's price: given back instead. */
    if (bk.priceTnd !== null && Number(bk.priceTnd) !== Number(cur.amountTnd)) return flagRefund();

    // The seat is still held: it is paid now.
    if (bk.status === "reserved") {
      await tx.update(bookings).set({ status: "paid", paymentDueAt: null }).where(eq(bookings.id, bk.id));
      return { moved: true, confirmed: true, refund: false, classId: bk.classId, studentId: bk.studentId, tutorId: bk.tutorId };
    }
    // Already paid by another order (or attended): this money is owed back.
    if (bk.status !== "cancelled") return flagRefund();

    /* Q3: cancelled. Re-claimed ONLY if the hold's expiry released it (the last
       ledger row says payment-expired) — a seat the student, the tutor or an admin
       cancelled stays cancelled. Then the same atomic claim POST /bookings uses. */
    const [last] = await tx
      .select({ reason: cancellations.reason })
      .from(cancellations)
      .where(eq(cancellations.bookingId, bk.id))
      .orderBy(desc(cancellations.cancelledAt))
      .limit(1);
    if (last?.reason !== PAYMENT_EXPIRED_REASON) return flagRefund();
    const claimed = await tx
      .update(classes)
      .set({ seatsTaken: raw`coalesce(${classes.seatsTaken}, 0) + 1` })
      .where(
        and(
          eq(classes.id, bk.classId),
          raw`coalesce(${classes.seatsTaken}, 0) < coalesce(${classes.seats}, 0)`,
          raw`${classes.scheduledAt} > now()`,
          raw`coalesce(${classes.status}, 'scheduled') not in ('cancelled', 'done')`,
        ),
      )
      .returning({ id: classes.id });
    if (claimed.length === 0) return flagRefund();
    await tx.update(bookings).set({ status: "paid", paymentDueAt: null }).where(eq(bookings.id, bk.id));
    // The promotion use the expiry gave back is taken again when it is still live; the price paid stands either way.
    if (bk.promotionId) await claimPromotionUse(tx, bk.promotionId);
    await recomputeTutorStats(bk.tutorId, tx);
    return { moved: true, confirmed: true, refund: false, classId: bk.classId, studentId: bk.studentId, tutorId: bk.tutorId };
  });

  if (!out.moved) {
    // Someone else settled it first: report what is there now.
    const [now] = await db.select({ status: payments.status, refundNeeded: payments.refundNeeded }).from(payments).where(eq(payments.id, row.id));
    return { status: statusOfRow(now?.status ?? null), confirmed: false, refundNeeded: Boolean(now?.refundNeeded) };
  }

  if (out.product) {
    await tellProductOutcome(row, out.product);
    return { status: "paid", confirmed: out.confirmed, refundNeeded: out.refund };
  }
  if (out.confirmed && out.classId && out.studentId) await sendConfirmation(out.classId, out.studentId);
  if (out.refund) await tellRefundNeeded(row, out.classId, out.studentId);
  return { status: "paid", confirmed: out.confirmed, refundNeeded: out.refund };
}

/** The ledger reason the reconciliation job writes when an unpaid hold gives its seat back. */
export const PAYMENT_EXPIRED_REASON = "payment-expired";

async function sendConfirmation(classId: string, studentId: string): Promise<void> {
  const [r] = await db
    .select({
      id: classes.id, title: classes.title, scheduledAt: classes.scheduledAt,
      tutorName: tutors.fullName, tutorProfileId: tutors.profileId,
    })
    .from(classes)
    .innerJoin(tutors, eq(classes.tutorId, tutors.id))
    .where(eq(classes.id, classId));
  const [st] = await db.select({ fullName: profiles.fullName }).from(profiles).where(eq(profiles.id, studentId));
  if (!r) return;
  await confirmBookingSideEffects({
    cls: { id: r.id, title: r.title, scheduledAt: r.scheduledAt },
    tutor: { fullName: r.tutorName, profileId: r.tutorProfileId },
    student: { id: studentId, fullName: st?.fullName ?? null },
  });
}

async function tellRefundNeeded(row: SettleRow, classId: string | null, studentId: string | null): Promise<void> {
  logEvent("error", "card_payment_refund_needed", { orderNumber: row.orderNumber, orderId: row.providerRef, amountTnd: row.amountTnd });
  const [cls] = classId ? await db.select({ title: classes.title }).from(classes).where(eq(classes.id, classId)) : [];
  const classTitle = cls?.title ?? "—";
  if (studentId) {
    await notify(db, studentId, { key: "paymentLateRefund", params: { classTitle, amountTnd: row.amountTnd }, href: "/student", sms: true });
  }
  // pending-list · 6: a parent paid — the money goes back to them, so they are told too.
  if (row.payerId && row.payerId !== studentId) {
    await notify(db, row.payerId, { key: "paymentLateRefund", params: { classTitle, amountTnd: row.amountTnd }, href: "/guardian", sms: true });
  }
  const admins = await db.select({ id: profiles.id }).from(profiles).where(isNotNull(profiles.adminGrantedAt));
  for (const a of admins) {
    await notify(db, a.id, {
      key: "paymentRefundNeeded",
      params: { classTitle, amountTnd: row.amountTnd, orderNumber: row.orderNumber ?? "" },
      href: "/admin/refunds", // review 18 Dec · H4: the list where it is marked « remboursé »
    });
  }
}

/** Review 18 Dec · H3: every admin, once per order (the caller flagged it first). Never throws. */
async function tellMismatch(row: SettleRow): Promise<void> {
  try {
    const [cls] = row.bookingId
      ? await db.select({ title: classes.title }).from(bookings).innerJoin(classes, eq(classes.id, bookings.classId)).where(eq(bookings.id, row.bookingId))
      : [];
    const admins = await db.select({ id: profiles.id }).from(profiles).where(isNotNull(profiles.adminGrantedAt));
    for (const a of admins) {
      await notify(db, a.id, {
        key: "paymentMismatch",
        params: { classTitle: cls?.title ?? "—", orderNumber: row.orderNumber ?? "" },
        href: "/admin/refunds",
      });
    }
  } catch (err) {
    // The flag is committed and the admin list shows it: a failed notification loses nothing.
    logEvent("error", "card_payment_mismatch_notify_failed", { orderNumber: row.orderNumber, error: String(err) });
  }
}

/** The row checkAndSettle needs, by our reference. */
export async function paymentByOrderNumber(orderNumber: string) {
  const [p] = await db
    .select({
      id: payments.id,
      bookingId: payments.bookingId,
      payerId: payments.payerId,
      orderNumber: payments.orderNumber,
      providerRef: payments.providerRef,
      amountMillimes: payments.amountMillimes,
      amountTnd: payments.amountTnd,
      currency: payments.currency,
      status: payments.status,
      refundNeeded: payments.refundNeeded,
      kind: payments.kind, // pending-list · 1
      itemTitle: payments.itemTitle,
      packId: payments.packId,
      studentSubscriptionId: payments.studentSubscriptionId,
      planCode: payments.planCode,
      planPeriod: payments.planPeriod,
      beneficiaryId: payments.beneficiaryId,
    })
    .from(payments)
    .where(eq(payments.orderNumber, orderNumber))
    .limit(1);
  return p ?? null;
}
