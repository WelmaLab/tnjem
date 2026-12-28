import {
  and, eq, gt, inArray, isNotNull, ne, sql as raw,
  notify, packs, payments, profiles, studentSubscriptions, subscriptions, tutorOffers, tutors,
} from "@tnajem/db";
import { commissionOn, inFreeMonths, planByCode, publicDisplayName, publicTutorName, type Plan } from "@tnajem/shared";
import { tndToMillimes, type PlanPeriod, type ProductKind, type ProductQuote } from "@tnajem/shared/card-payment";
import { logEvent } from "@tnajem/shared/observability";
import { db } from "../db";
import { claimPromotionUse, quoteItem } from "./promotions";

/* CARD ORDERS THAT ARE NOT A SEAT — pending-list · task 1.

     pack      a student buys a tutor's fiche           → its file opens for them
     monthly   a student pays their monthly offer       → active one month, or one month more
     plan      a tutor pays their own Tnajem plan       → live for the month or year paid

   The same rules as a seat (lib/payment-settle.ts): the price is OURS, read from the
   database when the order opens; nothing is given before the bank, asked by the server,
   says paid (P2); the order row is locked and moves to paid once (P3), and what it buys
   is written in that same transaction. Money that can no longer be used — bought twice,
   the offer cancelled meanwhile — is flagged for a refund, never kept in silence. */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type PaymentRow = typeof payments.$inferSelect;

/** The plan names, as sold. Proper names: the same in both languages. */
export const PLAN_NAMES: Record<string, string> = { essentiel: "Essentiel", pro: "Pro", prestige: "Prestige" };

/** A paid, not refunded order. */
const PAID = and(eq(payments.status, "paid"), eq(payments.refundNeeded, false));

export type ProductOrder = {
  quote: ProductQuote;
  amountMillimes: number;
  /** The commission on this order. A tutor's plan is Tnajem's own sale: none is owed on it. */
  feeTnd: number;
  beneficiaryId: string | null;
  tutorId: string;
  packId: string | null;
  studentSubscriptionId: string | null;
  planCode: string | null;
  promotionId: string | null;
};
export type Resolved = { ok: true; order: ProductOrder } | { ok: false; error: string; until?: string };

const iso = (d: Date | string) => new Date(d).toISOString();
const publicTutor = (t: { status: string | null; suspendedAt: Date | null; erasedAt: Date | null }) =>
  t.status === "verified" && !t.suspendedAt && !t.erasedAt;

function addPeriod(from: Date, period: PlanPeriod): Date {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + (period === "year" ? 12 : 1));
  if (d.getUTCDate() !== day) d.setUTCDate(0); // 31 January + 1 month = the last day of February
  return d;
}

/** A fiche: the price shown (its best promotion applied), for `studentId`. */
export async function resolvePack(studentId: string, packId: string, promoCode?: string | null): Promise<Resolved> {
  const [r] = await db
    .select({ p: packs, t: tutors })
    .from(packs).innerJoin(tutors, eq(tutors.id, packs.tutorId))
    .where(eq(packs.id, packId)).limit(1);
  if (!r || !publicTutor(r.t)) return { ok: false, error: "unavailable" };
  if (r.t.profileId === studentId) return { ok: false, error: "own-item" };
  // Without a file there is nothing to hand over: never sold.
  if (!r.p.materialId) return { ok: false, error: "no-file" };
  if (await ownsPack(db, studentId, packId)) return { ok: false, error: "already-paid" };
  const base = Number(r.p.priceTnd);
  const { quote } = await quoteItem(db, r.t.id, { kind: "pack", id: r.p.id, priceTnd: base }, promoCode);
  const price = quote.promotion ? quote.finalTnd : base;
  if (!(price > 0)) return { ok: false, error: "not-payable" };
  return {
    ok: true,
    order: {
      quote: { kind: "pack", title: r.p.title, tutorName: publicTutorName(r.t.fullName) ?? null, tutorSlug: r.t.slug, amountTnd: price, period: null, startsAt: null, endsAt: null },
      amountMillimes: tndToMillimes(price.toFixed(2)),
      feeTnd: commissionOn(price),
      beneficiaryId: studentId, tutorId: r.t.id, packId: r.p.id, studentSubscriptionId: null, planCode: null,
      promotionId: quote.promotion?.id ?? null,
    },
  };
}

/** The student's monthly offer, at the price agreed when they asked for it. */
export async function resolveMonthly(studentId: string, subscriptionId: string): Promise<Resolved> {
  const [r] = await db
    .select({ s: studentSubscriptions, o: tutorOffers, t: tutors })
    .from(studentSubscriptions)
    .innerJoin(tutorOffers, eq(tutorOffers.id, studentSubscriptions.offerId))
    .innerJoin(tutors, eq(tutors.id, studentSubscriptions.tutorId))
    .where(eq(studentSubscriptions.id, subscriptionId)).limit(1);
  if (!r || r.s.studentProfileId !== studentId) return { ok: false, error: "not-found" };
  if (!publicTutor(r.t)) return { ok: false, error: "unavailable" };
  if (!["requested", "active", "expired"].includes(r.s.status)) return { ok: false, error: "not-payable" };
  if (r.s.status === "expired" && r.o.archivedAt) return { ok: false, error: "unavailable" };
  if (r.s.status === "expired" && (await otherLiveSubscription(db, r.s))) return { ok: false, error: "not-payable" };
  const price = Number(r.s.priceTnd);
  if (!(price > 0)) return { ok: false, error: "not-payable" };
  const now = new Date();
  const from = r.s.status === "active" && r.s.periodEnd && new Date(r.s.periodEnd) > now ? new Date(r.s.periodEnd) : now;
  return {
    ok: true,
    order: {
      quote: { kind: "monthly", title: r.o.title, tutorName: publicTutorName(r.t.fullName) ?? null, tutorSlug: r.t.slug, amountTnd: price, period: "month", startsAt: iso(from), endsAt: iso(addPeriod(from, "month")) },
      amountMillimes: tndToMillimes(price.toFixed(2)),
      feeTnd: commissionOn(price),
      beneficiaryId: studentId, tutorId: r.t.id, packId: null, studentSubscriptionId: r.s.id, planCode: null, promotionId: null,
    },
  };
}

/** The tutor's own plan. It starts after the free months, or after what is already paid. */
export async function resolvePlan(tutorProfileId: string, code: string, period: PlanPeriod): Promise<Resolved> {
  const plan = planByCode(code);
  if (!plan || !plan.listed || plan.monthlyMillimes <= 0) return { ok: false, error: "unknown-plan" };
  const [t] = await db.select().from(tutors).where(eq(tutors.profileId, tutorProfileId)).limit(1);
  if (!t) return { ok: false, error: "no-storefront" };
  const w = await planWindow(db, t, plan, period);
  if (!w.ok) return w;
  const amountMillimes = period === "year" ? plan.yearlyMillimes : plan.monthlyMillimes;
  return {
    ok: true,
    order: {
      quote: { kind: "plan", title: PLAN_NAMES[plan.code] ?? plan.code, tutorName: null, tutorSlug: null, amountTnd: amountMillimes / 1000, period, startsAt: iso(w.from), endsAt: iso(w.to) },
      amountMillimes, feeTnd: 0,
      beneficiaryId: null, tutorId: t.id, packId: null, studentSubscriptionId: null, planCode: plan.code, promotionId: null,
    },
  };
}

type Q = Tx | typeof db;

/** What a plan payment covers now. Paying again for the running plan adds to its end; a
    different plan is refused while one runs (no rule says what its remaining days are
    worth), and so is an open-ended plan given by the team. */
async function planWindow(q: Q, t: { id: string; freeUntil: Date }, plan: Plan, period: PlanPeriod): Promise<{ ok: true; from: Date; to: Date; extend: string | null } | { ok: false; error: string; until?: string }> {
  const [live] = await q.select().from(subscriptions).where(and(
    eq(subscriptions.tutorId, t.id), eq(subscriptions.status, "active"),
    raw`(${subscriptions.expiresAt} is null or ${subscriptions.expiresAt} > now())`,
  )).limit(1);
  if (live) {
    if (live.planCode !== plan.code || !live.expiresAt) return { ok: false, error: "plan-running", ...(live.expiresAt ? { until: iso(live.expiresAt) } : {}) };
    const from = new Date(live.expiresAt);
    return { ok: true, from, to: addPeriod(from, period), extend: live.id };
  }
  const from = inFreeMonths(t.freeUntil) ? new Date(t.freeUntil) : new Date();
  return { ok: true, from, to: addPeriod(from, period), extend: null };
}

async function ownsPack(q: Q, studentId: string, packId: string, exceptPaymentId?: string): Promise<boolean> {
  const [p] = await q.select({ id: payments.id }).from(payments).where(and(
    eq(payments.kind, "pack"), eq(payments.packId, packId), eq(payments.beneficiaryId, studentId), PAID,
    exceptPaymentId ? ne(payments.id, exceptPaymentId) : undefined,
  )).limit(1);
  return Boolean(p);
}

/** The fiches this student paid for (for what they may open). */
export async function paidPackIds(studentId: string, tutorIds?: readonly string[]): Promise<string[]> {
  const rows = await db.select({ id: payments.packId }).from(payments).where(and(
    eq(payments.kind, "pack"), eq(payments.beneficiaryId, studentId), PAID, isNotNull(payments.packId),
    tutorIds ? inArray(payments.tutorId, [...tutorIds]) : undefined,
  ));
  return [...new Set(rows.map((r) => r.id as string))];
}

async function otherLiveSubscription(q: Q, s: { id: string; tutorId: string; studentProfileId: string }): Promise<boolean> {
  const [other] = await q.select({ id: studentSubscriptions.id }).from(studentSubscriptions).where(and(
    eq(studentSubscriptions.tutorId, s.tutorId), eq(studentSubscriptions.studentProfileId, s.studentProfileId),
    inArray(studentSubscriptions.status, ["requested", "active", "paused"]), ne(studentSubscriptions.id, s.id),
  )).limit(1);
  return Boolean(other);
}

export type ProductOutcome = { ok: boolean; payment: PaymentRow; until: string | null };

/** Inside settlePaid's transaction, the order row locked and just marked paid: hand over what it buys. */
export async function fulfilProduct(tx: Tx, p: PaymentRow): Promise<ProductOutcome> {
  const no: ProductOutcome = { ok: false, payment: p, until: null };
  if (p.kind === "pack") {
    if (!p.packId || !p.beneficiaryId) return no;
    // One at a time per student and fiche, or two paid orders would each see no other.
    await tx.execute(raw`select pg_advisory_xact_lock(hashtext(${`pack:${p.beneficiaryId}:${p.packId}`}))`);
    if (await ownsPack(tx, p.beneficiaryId, p.packId, p.id)) return no;
    if (p.promotionId) await claimPromotionUse(tx, p.promotionId); // the price paid stands either way
    return { ok: true, payment: p, until: null };
  }

  if (p.kind === "monthly") {
    if (!p.studentSubscriptionId) return no;
    const [s] = await tx.select().from(studentSubscriptions).where(eq(studentSubscriptions.id, p.studentSubscriptionId)).for("update");
    if (!s || !["requested", "active", "expired"].includes(s.status)) return no; // cancelled or paused meanwhile
    if (s.status === "expired" && (await otherLiveSubscription(tx, s))) return no;
    const running = s.status === "active" && s.periodEnd && new Date(s.periodEnd).getTime() > Date.now();
    const [row] = await tx.update(studentSubscriptions).set({
      status: "active",
      ...(running
        ? { periodEnd: raw`${studentSubscriptions.periodEnd} + interval '1 month'`, renewedAt: raw`now()` }
        : { periodStart: raw`now()`, periodEnd: raw`now() + interval '1 month'`, ...(s.status === "requested" ? { confirmedAt: raw`now()` } : { renewedAt: raw`now()` }) }),
      reminderSentFor: null, paymentsEnabled: true, updatedAt: raw`now()`,
    }).where(eq(studentSubscriptions.id, s.id)).returning({ periodEnd: studentSubscriptions.periodEnd });
    return { ok: true, payment: p, until: row?.periodEnd ? iso(row.periodEnd) : null };
  }

  if (p.kind === "plan") {
    const plan = planByCode(p.planCode);
    if (!p.tutorId || !plan) return no;
    const [t] = await tx.select({ id: tutors.id, freeUntil: tutors.freeUntil }).from(tutors).where(eq(tutors.id, p.tutorId)).for("update");
    if (!t) return no;
    const w = await planWindow(tx, t, plan, p.planPeriod === "year" ? "year" : "month");
    if (!w.ok) return no;
    if (w.extend) await tx.update(subscriptions).set({ expiresAt: w.to }).where(eq(subscriptions.id, w.extend));
    else {
      // A row past its end that the nightly sweep has not closed yet holds the one « active » slot.
      await tx.update(subscriptions).set({ status: "expired" }).where(and(eq(subscriptions.tutorId, t.id), eq(subscriptions.status, "active")));
      await tx.insert(subscriptions).values({ tutorId: t.id, planCode: plan.code, status: "active", grantedBy: null, note: `card ${p.orderNumber ?? ""}`.trim(), expiresAt: w.to });
    }
    return { ok: true, payment: p, until: iso(w.to) };
  }
  return no;
}

/** After the commit: tell the people concerned. Never throws. */
export async function tellProductOutcome(row: { orderNumber: string | null; amountTnd: string }, out: ProductOutcome): Promise<void> {
  const p = out.payment;
  const itemTitle = p.itemTitle ?? "—";
  try {
    const buyers = [...new Set([p.payerId, p.beneficiaryId].filter((x): x is string => Boolean(x)))];
    if (!out.ok) {
      logEvent("error", "card_payment_refund_needed", { orderNumber: row.orderNumber, kind: p.kind, amountTnd: row.amountTnd });
      if (p.payerId) await notify(db, p.payerId, { key: "orderRefundBuyer", params: { itemTitle, amountTnd: row.amountTnd }, href: p.kind === "plan" ? "/dashboard/plan" : "/student" });
      await tellAdminsOrderRefund({ itemTitle, amountTnd: row.amountTnd, orderNumber: row.orderNumber });
      return;
    }
    const [t] = p.tutorId ? await db.select({ profileId: tutors.profileId, slug: tutors.slug }).from(tutors).where(eq(tutors.id, p.tutorId)) : [];
    for (const id of buyers) {
      if (p.kind === "pack") await notify(db, id, { key: "orderPaidPack", params: { itemTitle }, href: "/student/fiches" });
      else if (p.kind === "monthly" && out.until) await notify(db, id, { key: "orderPaidMonthly", params: { itemTitle, until: out.until }, href: t ? `/${t.slug}` : "/student" });
      else if (p.kind === "plan" && out.until) await notify(db, id, { key: "orderPaidPlan", params: { itemTitle, until: out.until }, href: "/dashboard/plan" });
    }
    if (p.kind !== "plan" && t?.profileId && p.beneficiaryId) {
      const [st] = await db.select({ fullName: profiles.fullName }).from(profiles).where(eq(profiles.id, p.beneficiaryId));
      await notify(db, t.profileId, {
        key: "orderSold",
        params: { who: publicDisplayName(st?.fullName), itemTitle, amountTnd: row.amountTnd },
        href: p.kind === "monthly" ? "/dashboard/subscriptions" : "/dashboard/materials",
        aboutProfileId: p.beneficiaryId,
      });
    }
  } catch (err) {
    logEvent("error", "card_payment_product_notify_failed", { orderNumber: row.orderNumber, error: String(err) });
  }
}

export async function tellAdminsOrderRefund(o: { itemTitle: string; amountTnd: string; orderNumber: string | null }): Promise<void> {
  try {
    const admins = await db.select({ id: profiles.id }).from(profiles).where(isNotNull(profiles.adminGrantedAt));
    for (const a of admins) {
      await notify(db, a.id, { key: "orderRefundAdmin", params: { itemTitle: o.itemTitle, amountTnd: o.amountTnd, orderNumber: o.orderNumber ?? "" }, href: "/admin/refunds" });
    }
  } catch (err) {
    logEvent("error", "card_payment_refund_notify_failed", { orderNumber: o.orderNumber, error: String(err) });
  }
}

/** The TUTOR ends a month the student paid by card: the months not started or still
    running are owed back in full, like a class the tutor cancels. In the cancel's own
    transaction; returns what the admins are told after it commits. */
export async function flagRefundForCancelledMonthly(tx: Tx, s: { id: string; periodEnd: Date | null }): Promise<{ itemTitle: string; amountTnd: string; orderNumber: string | null }[]> {
  if (!s.periodEnd) return [];
  const left = new Date(s.periodEnd).getTime() - Date.now();
  if (left <= 0) return [];
  const months = Math.ceil(left / (31 * 86_400_000));
  const rows = await tx.select({ id: payments.id, amountTnd: payments.amountTnd, itemTitle: payments.itemTitle, orderNumber: payments.orderNumber })
    .from(payments)
    .where(and(eq(payments.studentSubscriptionId, s.id), eq(payments.kind, "monthly"), PAID, gt(payments.paidAt, raw`now() - interval '1 year'`)))
    .orderBy(raw`${payments.paidAt} desc`).limit(months).for("update");
  for (const r of rows) {
    await tx.update(payments).set({ refundNeeded: true, refundDueTnd: r.amountTnd, refundReason: "cancelled", updatedAt: raw`now()` }).where(eq(payments.id, r.id));
  }
  return rows.map((r) => ({ itemTitle: r.itemTitle ?? "—", amountTnd: r.amountTnd, orderNumber: r.orderNumber }));
}
