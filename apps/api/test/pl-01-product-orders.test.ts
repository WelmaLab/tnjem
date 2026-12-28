import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS } from "@tnajem/shared/card-payment";
import { effectivePlan, inFreeMonths } from "@tnajem/shared";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { planForTutor } from "../src/lib/entitlements";
import { runPaymentReconciliation } from "../src/lib/payment-reconcile";
import { sql, startApp, stopApp, seedProfile, seedTutor, login, call, grantAdmin, type App } from "./support/fx";

/* pending-list · task 1 — card orders that are not a seat (a fiche, a monthly offer, a
   tutor's plan), and each tutor's 3 free months. The bank is a fake: nothing leaves. */

let sent: { endpoint: string; params: Record<string, string> }[] = [];
let orderStatus = 2;
let amountOverride: number | null = null;
const fakeFetch: typeof fetch = async (url, init) => {
  const endpoint = String(url).split("/").pop() ?? "";
  const params = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  sent.push({ endpoint, params });
  let body: unknown;
  if (endpoint === "register.do") {
    body = { orderId: crypto.randomUUID(), formUrl: `https://test.clictopay.com/payment/${params.orderNumber}.html` };
  } else {
    const [p] = await sql<{ order_number: string; amount_millimes: number }[]>`select order_number, amount_millimes from payments where provider_ref = ${params.orderId}`;
    body = { errorCode: "0", orderNumber: p.order_number, orderStatus, actionCode: 0, amount: amountOverride ?? p.amount_millimes, currency: "788" };
  }
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

let app: App;
let admin: { id: string };
const env = { ...process.env };
before(async () => {
  process.env.PAYMENTS_ENABLED = "1";
  process.env.PAYMENTS_PROVIDER = "clictopay";
  process.env.CLICTOPAY_RETURN_BASE_URL = "http://localhost:3000";
  setCardProviderForTests(new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: fakeFetch, recetteLogPath: null, log: () => {} }));
  app = await startApp();
  admin = await seedProfile();
  await grantAdmin(admin.id);
});
after(async () => {
  setCardProviderForTests(null);
  for (const k of ["PAYMENTS_ENABLED", "PAYMENTS_PROVIDER", "CLICTOPAY_RETURN_BASE_URL"]) {
    if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  }
  await stopApp(app);
});
beforeEach(() => {
  sent = []; orderStatus = 2; amountOverride = null;
  process.env.PAYMENTS_ENABLED = "1";
});

const P = CARD_PAYMENT_PATHS.product;
const pay = (cookie: string, body: object) => call(app, "POST", P, cookie, body);
const check = (cookie: string, ref: string) => call(app, "POST", CARD_PAYMENT_PATHS.check, cookie, { ref });
const refOf = (formUrl: string) => /payment\/(.+)\.html$/.exec(formUrl)![1];
const order = async (ref: string) => (await sql<any[]>`select * from payments where order_number = ${ref}`)[0];
const notes = async (who: string, key: string) => (await sql`select 1 from notifications where profile_id = ${who} and msg_key = ${key}`).length;

async function person(role: "student" | "tutor" = "student") {
  const p = await seedProfile({ role });
  return { ...p, cookie: await login(p.id) };
}
async function shop() {
  const t = await seedTutor();
  const [m] = await sql<{ id: string }[]>`insert into materials (tutor_id, kind, visibility, title, file_name, mime, size_bytes, storage_path)
    values (${t.id}, 'file', 'private', 'Résumé', 'r.pdf', 'application/pdf', 10, ${`fx/${crypto.randomUUID()}`}) returning id`;
  const [k] = await sql<{ id: string }[]>`insert into packs (tutor_id, title, price_tnd, material_id) values (${t.id}, 'Résumé Intégrales', '10', ${m.id}) returning id`;
  return { t, materialId: m.id, packId: k.id, cookie: await login(t.profileId) };
}
async function monthly(status = "requested") {
  const s = await shop();
  const st = await person();
  const [o] = await sql<{ id: string }[]>`insert into tutor_offers (tutor_id, title, sessions_per_month, price_tnd_per_month) values (${s.t.id}, '4 séances', 4, '80') returning id`;
  const [sub] = await sql<{ id: string }[]>`insert into student_subscriptions (offer_id, tutor_id, student_profile_id, status, sessions_per_month, price_tnd)
    values (${o.id}, ${s.t.id}, ${st.id}, ${status}, 4, '80') returning id`;
  return { ...s, st, subId: sub.id };
}
const subRow = async (id: string) => (await sql<any[]>`select * from student_subscriptions where id = ${id}`)[0];
const days = (a: Date | string, b: Date | string) => Math.round((+new Date(a) - +new Date(b)) / 86_400_000);

describe("the 3 free months", () => {
  test("the rule: full offer until the date, then the plan paid for or Gratuit", () => {
    const now = Date.UTC(2027, 0, 1);
    const later = new Date(now + 1000);
    assert.equal(effectivePlan(null, true, later, now).code, "pilot");
    assert.equal(effectivePlan(null, true, new Date(now), now).code, "gratuit", "the date itself is over");
    assert.equal(effectivePlan("essentiel", true, later, now).code, "pilot", "a plan bought early never lowers the free months");
    assert.equal(effectivePlan("pro", true, later, now).code, "pro");
    assert.equal(effectivePlan("essentiel", true, new Date(now - 1), now).code, "essentiel");
    assert.equal(inFreeMonths(null), false);
  });
  test("payments switched on: a tutor in their free months keeps everything, one past them is on Gratuit", async () => {
    const t = await seedTutor();
    const [{ free_until }] = await sql<{ free_until: Date }[]>`select free_until from tutors where id = ${t.id}`;
    assert.ok(days(free_until, new Date()) >= 88, "a new tutor row gets 3 months by itself");
    assert.equal((await planForTutor(t.id)).code, "pilot");
    const shell = await call(app, "GET", "/tutor/shell", await login(t.profileId));
    assert.deepEqual(shell.body.plan, { code: "pilot", isPilot: true });
    await sql`update tutors set free_until = now() - interval '1 minute' where id = ${t.id}`;
    assert.equal((await planForTutor(t.id)).code, "gratuit");
    process.env.PAYMENTS_ENABLED = "0";
    assert.equal((await planForTutor(t.id)).code, "pilot", "with payments off nobody is limited");
  });
});

describe("a fiche paid by card", () => {
  test("nothing is given before the bank says paid; then the file opens, once, and the tutor is told", async () => {
    const s = await shop();
    const st = await person();
    const q = await call(app, "GET", `${P}?kind=pack&id=${s.packId}`, st.cookie);
    assert.equal(q.body.quote.amountTnd, 10);
    const r = await pay(st.cookie, { kind: "pack", id: s.packId, amount: 1 });
    assert.equal(r.body.ok, true);
    assert.equal(sent.find((x) => x.endpoint === "register.do")!.params.amount, "10000", "our price, never the request's");
    const ref = refOf(r.body.formUrl);
    const seen = async () => (await call(app, "GET", `/tutors/${s.t.slug}/materials`, st.cookie)).body.length;
    assert.equal(await seen(), 0, "still private while unpaid");

    orderStatus = 0;
    assert.equal((await check(st.cookie, ref)).body.status, "pending");
    assert.equal(await seen(), 0);
    assert.equal((await pay(st.cookie, { kind: "pack", id: s.packId })).body.formUrl, r.body.formUrl, "a second click gets the same page");

    orderStatus = 2;
    const [a, b] = await Promise.all([check(st.cookie, ref), check(st.cookie, ref)]);
    assert.equal(a.body.status, "paid"); assert.equal(b.body.status, "paid");
    assert.equal(a.body.product.kind, "pack");
    assert.equal(await seen(), 1);
    assert.equal(await notes(st.id, "orderPaidPack"), 1, "a double callback tells them once");
    assert.equal(await notes(s.t.profileId, "orderSold"), 1);
    assert.equal(Number((await order(ref)).platform_fee_tnd), 1, "10 %");
    const mine = await call(app, "GET", "/student/fiches", st.cookie);
    assert.ok(mine.body.fiches.some((f: any) => f.id === s.materialId), "listed in Mes fiches though they never booked");
    assert.equal((await pay(st.cookie, { kind: "pack", id: s.packId })).body.error, "already-paid");
    // A sold file cannot be pulled from the buyer.
    assert.equal((await call(app, "POST", `/packs/${s.packId}/delete`, s.cookie, {})).body.error, "already-sold");
    assert.equal((await call(app, "POST", `/materials/${s.materialId}/delete`, s.cookie, {})).body.error, "already-sold");
  });
  test("refused by the bank: nothing opens and they can try again", async () => {
    const s = await shop(); const st = await person();
    const ref = refOf((await pay(st.cookie, { kind: "pack", id: s.packId })).body.formUrl);
    orderStatus = 6;
    const r = await check(st.cookie, ref);
    assert.equal(r.body.status, "failed");
    assert.match(r.body.product.retry, /^\/paiement\/commande\?type=pack&id=/);
    const again = await pay(st.cookie, { kind: "pack", id: s.packId });
    assert.notEqual(refOf(again.body.formUrl), ref);
  });
  test("two orders both paid: the second is flagged for a refund and the admins are told", async () => {
    const s = await shop(); const st = await person();
    const first = refOf((await pay(st.cookie, { kind: "pack", id: s.packId })).body.formUrl);
    await sql`update payments set hold_expires_at = now() - interval '1 minute' where order_number = ${first}`;
    const second = refOf((await pay(st.cookie, { kind: "pack", id: s.packId })).body.formUrl);
    assert.notEqual(first, second);
    assert.equal((await order(first)).status, "expired");
    assert.equal((await check(st.cookie, second)).body.refundNeeded, undefined);
    assert.equal((await check(st.cookie, first)).body.refundNeeded, true);
    const row = await order(first);
    assert.equal(row.refund_needed, true); assert.equal(row.refund_due_tnd, "10.00");
    const [n] = await sql`select 1 from notifications where profile_id = ${admin.id} and msg_params->>'orderNumber' = ${first}`;
    assert.ok(n);
    const list = await call(app, "GET", "/admin/payments/refunds", await login(admin.id));
    assert.equal(list.body.refunds.find((x: any) => x.orderNumber === first).classTitle, "Résumé Intégrales");
  });
  test("an amount that is not ours is never accepted", async () => {
    const s = await shop(); const st = await person();
    const ref = refOf((await pay(st.cookie, { kind: "pack", id: s.packId })).body.formUrl);
    amountOverride = 1;
    assert.equal((await check(st.cookie, ref)).body.status, "pending");
    assert.equal((await order(ref)).refund_reason, "amount-mismatch");
  });
  test("the browser was closed: the job settles it; an abandoned page expires", async () => {
    const s = await shop(); const st = await person(); const quit = await person();
    const ref = refOf((await pay(st.cookie, { kind: "pack", id: s.packId })).body.formUrl);
    await sql`update payments set created_at = now() - interval '5 minutes' where order_number = ${ref}`;
    await runPaymentReconciliation({ onlyStudents: [st.id] });
    assert.equal((await order(ref)).status, "paid");
    const left = refOf((await pay(quit.cookie, { kind: "pack", id: s.packId })).body.formUrl);
    await sql`update payments set created_at = now() - interval '20 minutes', hold_expires_at = now() - interval '1 minute' where order_number = ${left}`;
    orderStatus = 0;
    await runPaymentReconciliation({ onlyStudents: [quit.id] });
    assert.equal((await order(left)).status, "expired");
  });
  test("refused: someone else's order, a tutor, a fiche with no file, payments off", async () => {
    const s = await shop(); const st = await person(); const other = await person();
    const ref = refOf((await pay(st.cookie, { kind: "pack", id: s.packId })).body.formUrl);
    assert.equal((await check(other.cookie, ref)).body.status, "unknown");
    assert.equal((await pay(s.cookie, { kind: "pack", id: s.packId })).body.error, "students-only");
    await sql`update packs set material_id = null where id = ${s.packId}`;
    assert.equal((await pay(other.cookie, { kind: "pack", id: s.packId })).body.error, "no-file");
    assert.equal((await pay("", { kind: "pack", id: s.packId })).body.error, "not-authenticated");
    process.env.PAYMENTS_ENABLED = "0";
    for (const r of [await pay(st.cookie, { kind: "pack", id: s.packId }), await call(app, "GET", `${CARD_PAYMENT_PATHS.mine}?slug=${s.t.slug}`, st.cookie)]) assert.equal(r.status, 404);
  });
});

describe("a monthly offer paid by card", () => {
  test("paid → active for a month; paid again → one month more", async () => {
    const h = await monthly();
    const mine = await call(app, "GET", `${CARD_PAYMENT_PATHS.mine}?slug=${h.t.slug}`, h.st.cookie);
    assert.equal(mine.body.payableSubscriptionId, h.subId);
    const ref = refOf((await pay(h.st.cookie, { kind: "monthly", id: h.subId })).body.formUrl);
    assert.equal((await subRow(h.subId)).status, "requested");
    await check(h.st.cookie, ref);
    const one = await subRow(h.subId);
    assert.equal(one.status, "active");
    assert.ok(days(one.period_end, new Date()) >= 27);
    const ref2 = refOf((await pay(h.st.cookie, { kind: "monthly", id: h.subId })).body.formUrl);
    await check(h.st.cookie, ref2);
    const two = await subRow(h.subId);
    assert.ok(days(two.period_end, one.period_end) >= 28);
    assert.equal(two.period_start, one.period_start);
    assert.equal(await notes(h.st.id, "orderPaidMonthly"), 2);
  });
  test("cancelled while the bank's page was open: refunded, not revived", async () => {
    const h = await monthly();
    const ref = refOf((await pay(h.st.cookie, { kind: "monthly", id: h.subId })).body.formUrl);
    await call(app, "POST", `/subscriptions/${h.subId}/cancel`, h.st.cookie, {});
    assert.equal((await check(h.st.cookie, ref)).body.refundNeeded, true);
    assert.equal((await subRow(h.subId)).status, "cancelled");
  });
  test("the TUTOR ends a paid month: the full amount is owed back; the student ending it owes nothing automatically", async () => {
    const h = await monthly();
    const ref = refOf((await pay(h.st.cookie, { kind: "monthly", id: h.subId })).body.formUrl);
    await check(h.st.cookie, ref);
    await call(app, "POST", `/tutor/subscriptions/${h.subId}/cancel`, h.cookie, {});
    assert.equal((await order(ref)).refund_due_tnd, "80.00");
    const k = await monthly();
    const ref2 = refOf((await pay(k.st.cookie, { kind: "monthly", id: k.subId })).body.formUrl);
    await check(k.st.cookie, ref2);
    await call(app, "POST", `/subscriptions/${k.subId}/cancel`, k.st.cookie, {});
    assert.equal((await order(ref2)).refund_needed, false);
  });
  test("someone else's subscription cannot be paid or seen", async () => {
    const h = await monthly();
    assert.equal((await pay((await person()).cookie, { kind: "monthly", id: h.subId })).body.error, "not-found");
  });
});

describe("a tutor pays their plan", () => {
  test("during the free months it starts when they end; paying again adds a month; another plan waits", async () => {
    const t = await seedTutor(); const cookie = await login(t.profileId);
    const [{ free_until }] = await sql<{ free_until: Date }[]>`select free_until from tutors where id = ${t.id}`;
    const r = await pay(cookie, { kind: "plan", id: "essentiel", period: "month" });
    const ref = refOf(r.body.formUrl);
    assert.equal(sent.find((x) => x.endpoint === "register.do")!.params.amount, "29000");
    await check(cookie, ref);
    const live = async () => (await sql<any[]>`select * from subscriptions where tutor_id = ${t.id} and status = 'active'`);
    const [s1] = await live();
    assert.equal(s1.plan_code, "essentiel");
    assert.ok(days(s1.expires_at, free_until) >= 28, "the free months are not eaten");
    assert.equal((await planForTutor(t.id)).code, "pilot", "still the full offer until they end");
    assert.equal(Number((await order(ref)).platform_fee_tnd), 0);
    await check(cookie, refOf((await pay(cookie, { kind: "plan", id: "essentiel" })).body.formUrl));
    const rows = await live();
    assert.equal(rows.length, 1);
    assert.ok(days(rows[0].expires_at, s1.expires_at) >= 28);
    assert.equal((await pay(cookie, { kind: "plan", id: "pro" })).body.error, "plan-running");
    await sql`update tutors set free_until = now() - interval '1 day' where id = ${t.id}`;
    assert.equal((await planForTutor(t.id)).code, "essentiel");
  });
  test("the year costs the year's price; a row past its end does not block; the free plans are not sold", async () => {
    const t = await seedTutor(); const cookie = await login(t.profileId);
    await sql`update tutors set free_until = now() - interval '1 day' where id = ${t.id}`;
    await sql`insert into subscriptions (tutor_id, plan_code, status, expires_at) values (${t.id}, 'pro', 'active', now() - interval '1 hour')`;
    const r = await pay(cookie, { kind: "plan", id: "prestige", period: "year" });
    assert.equal(sent.find((x) => x.endpoint === "register.do")!.params.amount, "990000");
    await check(cookie, refOf(r.body.formUrl));
    assert.equal((await planForTutor(t.id)).code, "prestige");
    for (const id of ["gratuit", "pilot", "x"]) assert.equal((await pay(cookie, { kind: "plan", id })).body.error, "unknown-plan");
    assert.equal((await pay((await person()).cookie, { kind: "plan", id: "pro" })).body.error, "not-a-tutor");
  });
});
