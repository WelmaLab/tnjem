import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { ClicToPayProvider } from "@tnajem/shared/clictopay";
import { CARD_PAYMENT_PATHS as P } from "@tnajem/shared/card-payment";
import { setCardProviderForTests } from "../src/lib/card-payments";
import { sql, startApp, stopApp, seedProfile, seedTutor, seedClass, login, call as fxCall, tunisMonthsAgo, type App } from "./support/fx";

/* pending-list · task 6 — a linked parent pays for their child's booking (fake bank). */

let app: App, bankStatus = 0;
const env = { ...process.env };
const call = async (m: "GET" | "POST", p: string, c: string | null, b?: unknown): Promise<any> => (await fxCall(app, m, p, c, b as any)).body;
const orders = new Map<string, Record<string, string>>();
const bank: typeof fetch = async (url, init) => {
  const q = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
  let a: unknown = {};
  if (String(url).endsWith("register.do")) { const orderId = `0f0f0f0f-0000-4000-8000-${String(orders.size + 1).padStart(12, "0")}`; orders.set(orderId, q); a = { orderId, formUrl: `https://test.clictopay.com/x?mdOrder=${orderId}` }; }
  else { const o = orders.get(q.orderId)!; a = { errorCode: "0", orderNumber: o.orderNumber, orderStatus: bankStatus, actionCode: 0, amount: Number(o.amount), currency: "788" }; }
  return new Response(JSON.stringify(a), { status: 200, headers: { "content-type": "application/json" } });
};
const minors: string[] = [];
before(async () => {
  Object.assign(process.env, { PAYMENTS_ENABLED: "1", PAYMENTS_PROVIDER: "clictopay", CLICTOPAY_RETURN_BASE_URL: "http://localhost:3000", ALLOW_MINORS: "1" });
  setCardProviderForTests(new ClicToPayProvider({ env: "test", userName: "fake", password: "fake", fetchImpl: bank, recetteLogPath: null, log: () => {} }));
  app = await startApp();
});
after(async () => {
  setCardProviderForTests(null);
  for (const k of ["PAYMENTS_ENABLED", "PAYMENTS_PROVIDER", "CLICTOPAY_RETURN_BASE_URL", "ALLOW_MINORS"]) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  if (minors.length) await sql`delete from consents where minor_id in ${sql(minors)}`;
  await stopApp(app);
});

async function family() {
  const d = tunisMonthsAgo(15 * 12);
  const parent = await seedProfile({ role: "guardian", fullName: "Parent Test" }), child = await seedProfile({ birthYear: d.year, birthMonth: d.month, fullName: "Rania Ben Ali" });
  minors.push(child.id);
  await sql`insert into consents (minor_id, guardian_name, guardian_email, consent_text, policy_version) values (${child.id}, 'Parent', ${parent.email}, 't', 't')`;
  const pc = await login(parent.id), cc = await login(child.id);
  await call("GET", "/guardian/children", pc); // the first visit links the account
  const c = await seedClass({ tutorId: (await seedTutor()).id, isFreeFirst: false });
  const b = await call("POST", "/bookings", cc, { classId: c.id });
  assert.equal(b.paymentDue, true, JSON.stringify(b));
  return { parent, child, pc, cc, classId: c.id, bookingId: b.bookingId as string };
}
const start = (c: string, bookingId: string) => call("POST", P.start, c, { bookingId, locale: "fr" });
const refOf = async (id: string) => (await sql`select order_number, payer_id, beneficiary_id from payments where booking_id = ${id} order by created_at desc limit 1`)[0] as any;

describe("a parent pays", () => {
  test("told, shown the amount, pays, and the CHILD's seat is confirmed", async () => {
    bankStatus = 0;
    const f = await family();
    assert.equal((await sql`select 1 from notifications where profile_id = ${f.parent.id} and msg_key = 'childSeatToPay'`).length, 1);
    const up = (await call("GET", "/guardian/children", f.pc))[0].upcoming[0];
    assert.equal(up.toPay.bookingId, f.bookingId);
    assert.equal((await start(f.pc, f.bookingId)).ok, true);
    const o = await refOf(f.bookingId);
    assert.deepEqual([o.payer_id, o.beneficiary_id], [f.parent.id, f.child.id]);
    assert.equal((await start(f.cc, f.bookingId)).ok, true, "the child gets the same page, never a second order");
    assert.equal((await sql`select 1 from payments where booking_id = ${f.bookingId}`).length, 1);
    bankStatus = 2;
    const r = await call("POST", P.check, f.pc, { ref: o.order_number });
    assert.deepEqual([r.status, r.asParent], ["paid", true]);
    assert.equal((await call("POST", P.check, f.cc, { ref: o.order_number })).asParent, undefined);
    assert.equal((await sql`select status from bookings where id = ${f.bookingId}`)[0].status, "paid");
    assert.equal((await call("GET", "/guardian/children", f.pc))[0].upcoming[0].toPay, undefined);
  });
  test("another parent, or one whose consent is withdrawn, cannot pay or look", async () => {
    bankStatus = 0;
    const a = await family(), b = await family();
    assert.equal((await start(b.pc, a.bookingId)).error, "not-found");
    assert.equal((await start(a.pc, a.bookingId)).ok, true);
    const { order_number: ref } = await refOf(a.bookingId);
    assert.equal((await call("POST", P.check, b.pc, { ref })).status, "unknown");
    await sql`update consents set withdrawn_at = now() where minor_id = ${b.child.id}`;
    assert.equal((await start(b.pc, b.bookingId)).error, "not-found");
    assert.equal((await call("GET", "/guardian/children", b.pc))[0].upcoming[0].toPay, undefined);
  });
  test("payments off: nothing to pay is shown", async () => {
    const f = await family();
    process.env.PAYMENTS_ENABLED = "";
    try {
      assert.equal((await call("GET", "/guardian/children", f.pc))[0].upcoming[0].toPay, undefined);
      assert.equal((await fxCall(app, "POST", P.start, f.pc, { bookingId: f.bookingId })).status, 404);
    } finally { process.env.PAYMENTS_ENABLED = "1"; }
  });
});
