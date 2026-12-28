import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { and, eq, inArray, isNotNull, sql as raw, packs, payments, studentSubscriptions, tutors } from "@tnajem/db";
import { isUuid, vSlug } from "@tnajem/shared";
import { CARD_PAYMENT_PATHS, PAYMENT_HOLD_MS, PRODUCT_KINDS, newOrderNumber, type PlanPeriod, type ProductQuote } from "@tnajem/shared/card-payment";
import { db } from "../db";
import { getSession, type Session } from "../lib/session";
import { checkRateLimit } from "../lib/rate-limit";
import { isUniqueViolation } from "../lib/db-errors";
import { minorGate } from "../lib/minor-gate";
import { cardPaymentsOn, cardProvider, pageViewFor, payLocale, returnBaseUrl, returnUrls, START_FAILED_MESSAGE } from "../lib/card-payments";
import { paidPackIds, resolveMonthly, resolvePack, resolvePlan, type ProductOrder, type Resolved } from "../lib/payment-products";
import { START_PER_USER_PER_MIN } from "./payments";

/* PAYING FOR SOMETHING THAT IS NOT A SEAT — pending-list · task 1 (lib/payment-products.ts).

   GET  /payments/clictopay/product?kind=&id=&period=&promo=   the order page: what, how much
   POST /payments/clictopay/product {kind,id,period?,promo?,locale,mobile}  → the bank's page
   GET  /payments/clictopay/mine?slug=                         what this student already bought there

   The amount is never in the request. The return page, the check, the reconciliation job
   and the admin refunds list are the ones a seat uses. 404 while card payments are off. */

const query = z.object({
  kind: z.enum(PRODUCT_KINDS), id: z.string().max(64),
  period: z.enum(["month", "year"]).optional(), promo: z.string().max(40).nullable().optional(),
});
const startBody = query.extend({ locale: z.string().max(5).optional(), mobile: z.boolean().optional() });
type Ask = z.infer<typeof query>;
type StartAnswer = { ok: true; formUrl: string } | { ok: false; error: string; message?: string; retryAfter?: number; until?: string };

async function resolve(session: Session, ask: Ask): Promise<Resolved> {
  const uid = session.profile.id;
  if (ask.kind === "plan") {
    if (session.profile.role !== "tutor") return { ok: false, error: "not-a-tutor" };
    return resolvePlan(uid, ask.id, (ask.period ?? "month") as PlanPeriod);
  }
  if (session.profile.role !== "student") return { ok: false, error: "students-only" };
  const gate = await minorGate(session);
  if (!gate.ok) return gate;
  if (!isUuid(ask.id)) return { ok: false, error: "not-found" };
  return ask.kind === "pack" ? resolvePack(uid, ask.id, ask.promo) : resolveMonthly(uid, ask.id);
}

/** The open order for this product, whoever's click opened it. */
const pendingWhere = (o: ProductOrder) => and(
  eq(payments.status, "pending"), eq(payments.kind, o.quote.kind),
  o.packId ? and(eq(payments.packId, o.packId), eq(payments.beneficiaryId, o.beneficiaryId as string))
    : o.studentSubscriptionId ? eq(payments.studentSubscriptionId, o.studentSubscriptionId)
      : eq(payments.tutorId, o.tutorId),
);

/** Its page while it runs at the same price and for the same thing; « busy » while it is being
    opened; null (and closed) when it is over — a late payment on it is still settled. */
async function reuse(o: ProductOrder, payerId: string): Promise<StartAnswer | null> {
  const [p] = await db.select().from(payments).where(pendingWhere(o)).limit(1);
  if (!p) return null;
  const alive = p.holdExpiresAt && new Date(p.holdExpiresAt).getTime() > Date.now();
  const same = p.amountMillimes === o.amountMillimes && p.planCode === o.planCode && p.planPeriod === (o.planCode ? o.quote.period : null) && p.payerId === payerId;
  if (alive && same && p.formUrl) return { ok: true, formUrl: p.formUrl };
  if (alive && !p.formUrl && Date.now() - new Date(p.createdAt).getTime() < 60_000) return { ok: false, error: "busy" };
  await db.update(payments).set({ status: "expired", updatedAt: raw`now()` }).where(and(eq(payments.id, p.id), eq(payments.status, "pending")));
  return null;
}

export async function paymentProductRoutes(app: FastifyInstance): Promise<void> {
  app.get(CARD_PAYMENT_PATHS.product, async (req, reply): Promise<{ ok: true; quote: ProductQuote } | { ok: false; error: string; until?: string } | void> => {
    if (!cardPaymentsOn()) return reply.code(404).send({ ok: false, error: "not-found" });
    const parsed = query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: "bad-request" });
    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const r = await resolve(session, parsed.data);
    return r.ok ? { ok: true, quote: r.order.quote } : r;
  });

  app.get<{ Querystring: { slug?: string } }>(CARD_PAYMENT_PATHS.mine, async (req, reply) => {
    if (!cardPaymentsOn()) return reply.code(404).send({ ok: false, error: "not-found" });
    const slug = vSlug(req.query.slug);
    if (!slug.ok) return { ok: false, error: "not-found" };
    const session = await getSession(req);
    // Signed out: payments are on, nothing bought. The order page asks them to sign in.
    const [t] = await db.select({ id: tutors.id }).from(tutors).where(eq(tutors.slug, slug.value)).limit(1);
    if (!t) return { ok: false, error: "not-found" };
    // A fiche can be sold only when it has a file to hand over.
    const sellable = (await db.select({ id: packs.id }).from(packs).where(and(eq(packs.tutorId, t.id), isNotNull(packs.materialId), raw`${packs.priceTnd} > 0`)).limit(200)).map((p) => p.id);
    if (!session) return { ok: true, sellable, packs: [], payableSubscriptionId: null };
    const [sub] = await db.select({ id: studentSubscriptions.id }).from(studentSubscriptions).where(and(
      eq(studentSubscriptions.tutorId, t.id), eq(studentSubscriptions.studentProfileId, session.profile.id),
      inArray(studentSubscriptions.status, ["requested", "active"]),
    )).limit(1);
    return { ok: true, sellable, packs: await paidPackIds(session.profile.id, [t.id]), payableSubscriptionId: sub?.id ?? null };
  });

  app.post(CARD_PAYMENT_PATHS.product, async (req, reply): Promise<StartAnswer | void> => {
    if (!cardPaymentsOn()) return reply.code(404).send({ ok: false, error: "not-found" });
    const parsed = startBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: "bad-request" });
    const session = await getSession(req);
    if (!session) return { ok: false, error: "not-authenticated" };
    const uid = session.profile.id;
    const rl = await checkRateLimit(`ctp:start:${uid}`, START_PER_USER_PER_MIN, 60_000); // one budget with the seats
    if (!rl.ok) return { ok: false, error: "too-many-requests", retryAfter: rl.retryAfter };

    const r = await resolve(session, parsed.data);
    if (!r.ok) return r;
    const o = r.order;
    const base = returnBaseUrl();
    if (!base) {
      req.log.error("CLICTOPAY_RETURN_BASE_URL is not set or not an http(s) URL — card payment refused");
      return { ok: false, error: "not-configured", message: START_FAILED_MESSAGE };
    }
    const again = await reuse(o, uid);
    if (again) return again;

    // The row first: the partial unique indexes of 0052 decide a race before the bank is called.
    const orderNumber = newOrderNumber();
    let paymentId: string;
    try {
      const [row] = await db.insert(payments).values({
        kind: o.quote.kind, payerId: uid, beneficiaryId: o.beneficiaryId, tutorId: o.tutorId,
        packId: o.packId, studentSubscriptionId: o.studentSubscriptionId,
        planCode: o.planCode, planPeriod: o.planCode ? o.quote.period : null, promotionId: o.promotionId,
        itemTitle: o.quote.title,
        amountTnd: (o.amountMillimes / 1000).toFixed(2), amountMillimes: o.amountMillimes, platformFeeTnd: o.feeTnd.toFixed(2),
        rail: "clictopay", status: "pending", orderNumber, holdExpiresAt: new Date(Date.now() + PAYMENT_HOLD_MS),
      }).returning({ id: payments.id });
      paymentId = row.id;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return (await reuse(o, uid)) ?? { ok: false, error: "busy" };
    }

    const locale = payLocale(parsed.data.locale);
    const fail = async (code: string) => {
      await db.update(payments).set({ status: "failed", providerErrorCode: code, updatedAt: raw`now()` })
        .where(and(eq(payments.id, paymentId), eq(payments.status, "pending")));
    };
    let result: Awaited<ReturnType<ReturnType<typeof cardProvider>["register"]>>;
    try {
      result = await cardProvider().register({
        orderNumber, amountMillimes: o.amountMillimes, ...returnUrls(base, locale, orderNumber),
        description: o.quote.title.replace(/\s+/g, " ").trim().slice(0, 60), language: locale,
        pageView: parsed.data.mobile === undefined ? pageViewFor(req.headers["user-agent"]) : parsed.data.mobile ? "MOBILE" : "DESKTOP",
      });
    } catch (e) {
      req.log.error({ orderNumber, err: (e as Error).name }, "card payment: the adapter refused to start");
      await fail("config");
      return { ok: false, error: "not-configured", message: START_FAILED_MESSAGE };
    }
    if (result.kind === "ok") {
      const { orderId, formUrl } = result.data;
      // The page goes out only if the order is still open; the bank's id is kept either way.
      const [open] = await db.update(payments).set({ providerRef: orderId, formUrl, updatedAt: raw`now()` })
        .where(and(eq(payments.id, paymentId), eq(payments.status, "pending"))).returning({ id: payments.id });
      if (open) return { ok: true, formUrl };
      await db.update(payments).set({ providerRef: orderId, updatedAt: raw`now()` }).where(eq(payments.id, paymentId));
      return { ok: false, error: "provider-unreachable", message: START_FAILED_MESSAGE };
    }
    const code = result.kind === "provider-error" ? String(result.errorCode) : result.kind === "unreachable" ? `unreachable:${result.reason}` : "invalid-response";
    req.log.warn({ orderNumber, outcome: result.kind, code }, "card payment: register.do did not open an order");
    await fail(code);
    return { ok: false, error: result.kind === "unreachable" ? "provider-unreachable" : "provider-refused", message: START_FAILED_MESSAGE };
  });
}
