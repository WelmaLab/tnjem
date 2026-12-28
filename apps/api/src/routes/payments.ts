import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq, sql as raw, bookings, classes, payments, tutors } from "@tnajem/db";
import { vUuid, commissionOn, publicTutorName } from "@tnajem/shared";
import { CARD_PAYMENT_PATHS, PAYMENT_HOLD_MAX_MS, PAYMENT_HOLD_MS, PAYMENT_START_CUTOFF_MS, newOrderNumber, orderPath, tndToMillimes, type PlanPeriod, type ProductKind } from "@tnajem/shared/card-payment";
import { db } from "../db";
import { getSession } from "../lib/session";
import { mayPayFor } from "./guardian"; // pending-list · 6
import { checkRateLimit } from "../lib/rate-limit";
import { isUniqueViolation } from "../lib/db-errors";
import {
  cardPaymentsOn, cardProvider, payLocale, returnBaseUrl, returnUrls, orderDescription, pageViewFor, START_FAILED_MESSAGE,
} from "../lib/card-payments";
import { checkAndSettle, paymentByOrderNumber, type SettleStatus } from "../lib/payment-settle";

/* CARD PAYMENT OF A BOOKING (ClicToPay, brief §4). Server actions call these; a
   browser never does, and never sees a credential (P5).

   POST /payments/clictopay/start {bookingId, locale}
     The caller's own held seat → one order at the bank → its payment page.
     The amount is OUR booking's price (after its promotion), from OUR database,
     never from the request (4.1.2). While the hold runs, a second « Payer » gets the
     same page back (4.1.8); the partial unique index of 0049 makes two concurrent
     clicks register at most one order.

   POST /payments/clictopay/check {ref}
     The return page's question: is MY order paid? Our row by our reference; the
     bank asked with the orderId WE stored; the answer settled by
     lib/payment-settle.ts (P2, P3). A reference that is not the caller's — or no
     session at all — is « unknown »: nothing is read, nothing changes (CTP-05).
     `issue` (the failUrl's &issue=1) is accepted and changes nothing here: it only
     changes the page's wording while it waits.

   Everything here answers 404 while card payments are off (P10). */

/** The constraint 0049 names: at most one pending order per booking. */
const ONE_PENDING_KEY = "payments_one_pending_per_booking";

/** Per student, and per booking: generous for a person, a wall for a loop. */
export const START_PER_USER_PER_MIN = 10;
export const START_PER_BOOKING_PER_MIN = 5;

const startBody = z.object({ bookingId: z.string(), locale: z.string().max(5).optional(), mobile: z.boolean().optional() });
const checkBody = z.object({ ref: z.string().max(64), issue: z.boolean().optional() });
/** Our order numbers (newOrderNumber), and the recette's fixed ones: short, plain. */
const REF_RE = /^[A-Z0-9][A-Z0-9-]{0,31}$/i;
/** The return page polls every few seconds for a minute: well under this. */
export const CHECK_PER_USER_PER_MIN = 40;

type CheckAnswer =
  | { ok: true; status: SettleStatus | "unknown"; product?: { kind: string; title: string; retry: string }; classId?: string; asParent?: true; refundNeeded?: true; booking?: { classId: string; title: string; at: string; tutorName: string | null } }
  | { ok: false; error: string; retryAfter?: number };

type StartAnswer =
  | { ok: true; formUrl: string }
  | { ok: false; error: string; message?: string; retryAfter?: number };

export async function paymentRoutes(app: FastifyInstance): Promise<void> {
  await checkRoute(app);
  app.post(CARD_PAYMENT_PATHS.start, async (req, reply): Promise<StartAnswer | void> => {
    if (!cardPaymentsOn()) return reply.code(404).send({ ok: false, error: "not-found" });
    const parsed = startBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: "bad-request" });

    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const uid = session.profile.id;

    const id = vUuid(parsed.data.bookingId, { field: "booking" });
    if (!id.ok) return { ok: false, error: "not-found" };
    const bookingId = id.value;
    const locale = payLocale(parsed.data.locale);

    const perUser = await checkRateLimit(`ctp:start:${uid}`, START_PER_USER_PER_MIN, 60_000);
    if (!perUser.ok) return { ok: false, error: "too-many-requests", retryAfter: perUser.retryAfter };

    const [bk] = await db
      .select({
        id: bookings.id,
        studentId: bookings.studentId,
        status: bookings.status,
        isFree: bookings.isFree,
        subscriptionId: bookings.subscriptionId,
        bookedPriceTnd: bookings.priceTnd,
        paymentDueAt: bookings.paymentDueAt,
        reservedAt: bookings.createdAt, // review 18 Dec · H5: the hold's ceiling counts from here
        classTitle: classes.title,
        scheduledAt: classes.scheduledAt,
        classStatus: classes.status,
        classPriceTnd: classes.priceTnd,
      })
      .from(bookings)
      .innerJoin(classes, eq(bookings.classId, classes.id))
      .where(eq(bookings.id, bookingId))
      .limit(1);
    // Someone else's booking is indistinguishable from none (no IDOR, no oracle).
    // pending-list · 6: or the student's linked parent, whose consent stands.
    if (!bk || !bk.studentId || (bk.studentId !== uid && !(await mayPayFor({ id: uid, email: session.profile.email ?? null }, bk.studentId)))) return { ok: false, error: "not-found" };
    // Counted after ownership (review 18 Dec · L2): a stranger cannot use up this booking's tries.
    const perBooking = await checkRateLimit(`ctp:start:b:${bookingId}`, START_PER_BOOKING_PER_MIN, 60_000);
    if (!perBooking.ok) return { ok: false, error: "too-many-requests", retryAfter: perBooking.retryAfter };
    if (bk.status === "paid" || bk.status === "attended") return { ok: false, error: "already-paid" };

    /* Still payable: the seat is held, the class has not started and still runs, and
       the seat costs something on its own (a free first session or a subscriber's
       seat is never charged). */
    const now = Date.now();
    if (bk.status === "cancelled") return { ok: false, error: "not-payable" };
    if (bk.classStatus === "cancelled" || bk.classStatus === "done") return { ok: false, error: "not-payable" };
    if (new Date(bk.scheduledAt).getTime() <= now) return { ok: false, error: "not-payable" };
    if (bk.isFree || bk.subscriptionId) return { ok: false, error: "not-payable" };
    let amountMillimes: number;
    try {
      amountMillimes = tndToMillimes(bk.bookedPriceTnd ?? bk.classPriceTnd ?? "0");
    } catch {
      req.log.error({ bookingId }, "card payment: the booking's price is not a TND amount");
      return { ok: false, error: "not-payable" };
    }
    if (amountMillimes <= 0) return { ok: false, error: "not-payable" };
    // The hold ran out: the reconciliation job gives the seat back (4.2).
    if (bk.paymentDueAt && new Date(bk.paymentDueAt).getTime() <= now) return { ok: false, error: "expired" };
    /* Review 18 Dec · H5: the hold has a ceiling. Each « Payer » after a refused card
       used to give 15 more minutes, so one student could sit on the last seat. The
       deadline never goes past PAYMENT_HOLD_MAX_MS after the reservation (a re-book
       is a new reservation), and paying is refused once the class is about to start. */
    if (new Date(bk.scheduledAt).getTime() - now < PAYMENT_START_CUTOFF_MS) return { ok: false, error: "too-late" };
    const holdCeiling = new Date(bk.reservedAt).getTime() + PAYMENT_HOLD_MAX_MS;
    if (holdCeiling <= now) return { ok: false, error: "expired" };

    const base = returnBaseUrl();
    if (!base) {
      req.log.error("CLICTOPAY_RETURN_BASE_URL is not set or not an http(s) URL — card payment refused");
      return { ok: false, error: "not-configured", message: START_FAILED_MESSAGE };
    }

    // 4.1.8: a pending order whose hold still runs is reused, never registered twice.
    const reuse = await pendingOrderOf(bookingId, amountMillimes);
    if (reuse) return reuse;

    /* 4.1.3: the row FIRST, so the unique index decides a race before anyone calls
       the bank. Amount in millimes (exact) and in TND (the existing column). */
    const amountTnd = (amountMillimes / 1000).toFixed(2);
    const orderNumber = newOrderNumber();
    const holdExpiresAt = new Date(Math.min(now + PAYMENT_HOLD_MS, holdCeiling)); // H5
    let paymentId: string;
    try {
      const [row] = await db
        .insert(payments)
        .values({
          bookingId,
          payerId: uid,
          beneficiaryId: bk.studentId, // pending-list · 6: the parent may be the payer
          amountTnd,
          amountMillimes,
          platformFeeTnd: commissionOn(amountMillimes / 1000).toFixed(2),
          rail: "clictopay",
          status: "pending",
          orderNumber,
          holdExpiresAt,
        })
        .returning({ id: payments.id });
      paymentId = row.id;
    } catch (e) {
      if (!isUniqueViolation(e, ONE_PENDING_KEY)) throw e;
      // The other click won: its page if it is ready, otherwise « one moment ».
      return (await pendingOrderOf(bookingId, amountMillimes)) ?? { ok: false, error: "busy" };
    }

    const { returnUrl, failUrl } = returnUrls(base, locale, orderNumber);
    let result: Awaited<ReturnType<ReturnType<typeof cardProvider>["register"]>>;
    try {
      result = await cardProvider().register({
        orderNumber,
        amountMillimes,
        returnUrl,
        failUrl,
        description: orderDescription(bk.classTitle, bk.scheduledAt),
        language: locale,
        // The web's server action knows the browser; a direct caller is judged by its own User-Agent.
        pageView: parsed.data.mobile === undefined ? pageViewFor(req.headers["user-agent"]) : parsed.data.mobile ? "MOBILE" : "DESKTOP",
      });
    } catch (e) {
      // A bad CLICTOPAY_* config (named, never valued) or payments switched off mid-flight.
      req.log.error({ orderNumber, err: (e as Error).name }, "card payment: the adapter refused to start");
      await failOrder(paymentId, "config");
      return { ok: false, error: "not-configured", message: START_FAILED_MESSAGE };
    }

    if (result.kind === "ok") {
      const { orderId, formUrl } = result.data;
      /* The page goes out only if, NOW, the order is still pending and the seat still
         held (review 18 Dec). register.do can outlast the reconciliation job, which
         meanwhile closes an order it never saw an id for (no-order) or releases the
         seat at its deadline; a page handed out then is a payment we never settle.
         Payment row first, then the booking: the order lib/payment-settle.ts locks in. */
      const opened = await db.transaction(async (tx) => {
        const [p] = await tx.select({ status: payments.status }).from(payments).where(eq(payments.id, paymentId)).for("update");
        if (p?.status !== "pending") {
          // The bank's order exists whatever happened here: keep its id for the record, never its page.
          await tx.update(payments).set({ providerRef: orderId, updatedAt: new Date() }).where(eq(payments.id, paymentId));
          return p?.status === "expired" ? "expired" : "closed";
        }
        // The seat's deadline follows this order's hold (a booking never outlives its payment window).
        const held = await tx
          .update(bookings)
          .set({ paymentDueAt: holdExpiresAt })
          .where(and(
            eq(bookings.id, bookingId),
            eq(bookings.status, "reserved"),
            raw`(${bookings.paymentDueAt} is null or ${bookings.paymentDueAt} > now())`,
          ))
          .returning({ id: bookings.id });
        if (held.length === 0) {
          await tx.update(payments).set({ providerRef: orderId, status: "expired", updatedAt: new Date() }).where(eq(payments.id, paymentId));
          return "expired";
        }
        await tx.update(payments).set({ providerRef: orderId, formUrl, updatedAt: new Date() }).where(eq(payments.id, paymentId));
        return "ok";
      });
      if (opened === "ok") return { ok: true, formUrl };
      req.log.warn({ orderNumber, outcome: opened }, "card payment: the order was closed while register.do ran — no page handed out");
      return opened === "expired"
        ? { ok: false, error: "expired" }
        : { ok: false, error: "provider-unreachable", message: START_FAILED_MESSAGE };
    }

    // 4.1.6: failed with the code; the raw answer is in the adapter's log (and the recette log in TEST).
    const code = result.kind === "provider-error" ? String(result.errorCode) : result.kind === "unreachable" ? `unreachable:${result.reason}` : "invalid-response";
    req.log.warn({ orderNumber, outcome: result.kind, code }, "card payment: register.do did not open an order");
    await failOrder(paymentId, code);
    return {
      ok: false,
      error: result.kind === "unreachable" ? "provider-unreachable" : "provider-refused",
      message: START_FAILED_MESSAGE,
    };
  });
}

async function checkRoute(app: FastifyInstance): Promise<void> {
  app.post(CARD_PAYMENT_PATHS.check, async (req, reply): Promise<CheckAnswer | void> => {
    if (!cardPaymentsOn()) return reply.code(404).send({ ok: false, error: "not-found" });
    const parsed = checkBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: "bad-request" });
    const unknown: CheckAnswer = { ok: true, status: "unknown" };

    const session = await getSession(req);
    if (!session) return unknown;
    const uid = session.profile.id;
    const rl = await checkRateLimit(`ctp:check:${uid}`, CHECK_PER_USER_PER_MIN, 60_000);
    if (!rl.ok) return { ok: false, error: "too-many-requests", retryAfter: rl.retryAfter };

    const ref = parsed.data.ref.trim();
    if (!REF_RE.test(ref)) return unknown;
    const row = await paymentByOrderNumber(ref);
    // Not ours, or not there: the same answer, and the bank is not asked (CTP-05).
    if (!row) return unknown;
    /* pending-list · 6: a seat may be paid by the student or by their linked parent, and one
       bank page may serve both — either may ask about it. */
    const [seat] = row.kind === "booking" && row.bookingId
      ? await db.select({ studentId: bookings.studentId }).from(bookings).where(eq(bookings.id, row.bookingId)).limit(1)
      : [];
    const asParent = Boolean(seat?.studentId && seat.studentId !== uid);
    if (row.payerId !== uid && seat?.studentId !== uid
      && !(seat?.studentId && (await mayPayFor({ id: uid, email: session.profile.email ?? null }, seat.studentId)))) return unknown;

    const settled = row.status === "paid"
      ? { status: "paid" as const, refundNeeded: row.refundNeeded }
      : await checkAndSettle(row);

    // pending-list · 1: not a seat — what it was, and the order page « Réessayer » goes back to.
    if (row.kind !== "booking") {
      const id = row.packId ?? row.studentSubscriptionId ?? row.planCode ?? "";
      const retry = orderPath(row.kind as ProductKind, id, row.planPeriod ? { period: row.planPeriod as PlanPeriod } : {});
      return {
        ok: true, status: settled.status,
        ...(settled.status === "paid" && settled.refundNeeded ? { refundNeeded: true as const } : {}),
        product: { kind: row.kind, title: row.itemTitle ?? "—", retry },
      };
    }

    // The class, so « Réessayer » can go back to its checkout (the caller's own booking only).
    const [own] = row.bookingId
      ? await db.select({ classId: bookings.classId }).from(bookings).where(eq(bookings.id, row.bookingId)).limit(1)
      : [];
    const classId = { ...(own ? { classId: own.classId } : {}), ...(asParent ? { asParent: true as const } : {}) };
    if (settled.status !== "paid") return { ok: true, status: settled.status, ...classId };
    if (settled.refundNeeded || !row.bookingId) return { ok: true, status: "paid", refundNeeded: true, ...classId };
    const [b] = await db
      .select({ classId: classes.id, title: classes.title, at: classes.scheduledAt, tutorName: tutors.fullName })
      .from(bookings)
      .innerJoin(classes, eq(bookings.classId, classes.id))
      .innerJoin(tutors, eq(classes.tutorId, tutors.id))
      .where(eq(bookings.id, row.bookingId))
      .limit(1);
    return {
      ok: true,
      status: "paid",
      ...classId,
      ...(b ? { booking: { classId: b.classId, title: b.title, at: new Date(b.at).toISOString(), tutorName: publicTutorName(b.tutorName) ?? null } } : {}),
    };
  });
}

/** The booking's pending order, as an answer: its page while the hold runs, « busy » while it is being opened. */
async function pendingOrderOf(bookingId: string, amountMillimes: number): Promise<StartAnswer | null> {
  const [p] = await db
    .select({ id: payments.id, amountMillimes: payments.amountMillimes, formUrl: payments.formUrl, holdExpiresAt: payments.holdExpiresAt })
    .from(payments)
    .where(and(eq(payments.bookingId, bookingId), eq(payments.status, "pending")))
    .limit(1);
  if (!p) return null;
  /* Review 18 Dec · M1: opened when the seat had another price (cancelled, then booked
     again). Its page is not handed out: closed, and a payment landing on it anyway is
     given back (lib/payment-settle.ts). */
  if (p.formUrl && p.amountMillimes !== amountMillimes) {
    await db.update(payments).set({ status: "expired", updatedAt: raw`now()` }).where(and(eq(payments.id, p.id), eq(payments.status, "pending")));
    return null;
  }
  if (p.formUrl && p.holdExpiresAt && new Date(p.holdExpiresAt).getTime() > Date.now()) return { ok: true, formUrl: p.formUrl };
  /* Being registered right now, or its hold has ended and the reconciliation job
     has not closed it yet: never a second order beside it. */
  return { ok: false, error: "busy" };
}

async function failOrder(paymentId: string, code: string): Promise<void> {
  await db
    .update(payments)
    .set({ status: "failed", providerErrorCode: code, updatedAt: raw`now()` })
    .where(and(eq(payments.id, paymentId), eq(payments.status, "pending")));
}
