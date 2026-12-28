import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { isOldEnough } from "@tnajem/shared";
import { startApp, stopApp, seedProfile, seedTutor, seedClass, login, call, sql, type App, fxClientIp, fxSignupEmail, otpVerify, tunisMonthsAgo, cleanupIp } from "./support/fx";

/* pending-list · task 5 — 13 and over, a parent's consent from 13 to 17, tutors 18+.
   Everything here is behind ALLOW_MINORS; off, a24-adult-pilot.test.ts still holds. */

const IP = fxClientIp();
let app: App;
const seeded: string[] = [];
const before13 = () => tunisMonthsAgo(13 * 12), at13 = () => tunisMonthsAgo(13 * 12 + 1); // the birthday month itself waits
before(async () => { process.env.ALLOW_MINORS = "1"; app = await startApp(); });
after(async () => {
  delete process.env.ALLOW_MINORS;
  if (seeded.length) await sql`delete from consents where minor_id in ${sql(seeded)}`;
  await cleanupIp(IP); await stopApp(app);
});
const signUp = (role: "student" | "tutor", d: { year: number; month: number }, identifier = fxSignupEmail()) => otpVerify(app, IP, { identifier, role, birthYear: d.year, birthMonth: d.month });

describe("ALLOW_MINORS=1", () => {
  test("sign-up: under 13 refused and nothing kept, 13 accepted, a tutor still 18", async () => {
    const mail = fxSignupEmail();
    assert.equal((await signUp("student", before13(), mail)).body.error, "too-young");
    assert.equal((await sql`select 1 from profiles where email = ${mail}`).length, 0);
    assert.equal((await signUp("student", at13())).body.ok, true);
    assert.equal((await signUp("tutor", at13())).body.error, "minor-cannot-teach");
  });
  test("booking and following: under 13 never, 13 to 17 with a parent's consent", async () => {
    const t = await seedTutor();
    const c = await seedClass({ tutorId: t.id, isFreeFirst: true });
    const run = async (d: { year: number; month: number }, consent: boolean) => {
      const p = await seedProfile({ birthYear: d.year, birthMonth: d.month }); seeded.push(p.id);
      if (consent) await sql`insert into consents (minor_id, guardian_name, guardian_email, consent_text, policy_version) values (${p.id}, 'Parent', ${`parent-${p.id}@tnajem.invalid`}, 't', 't')`;
      const ck = await login(p.id);
      return [(await call(app, "POST", "/bookings", ck, { classId: c.id })).body, (await call(app, "POST", "/follows", ck, { slug: t.slug })).body].map((b) => b.ok ? "ok" : b.error);
    };
    assert.equal((await run(before13(), true))[0], "too-young", "a consent does not lower the floor");
    assert.equal((await run(at13(), false))[0], "needs-consent");
    assert.equal((await run(at13(), true))[0], "ok");
  });
  test("an unknown date is never old enough", () => {
    assert.equal(isOldEnough(null, 3), false); assert.equal(isOldEnough(2000, null), false); assert.equal(isOldEnough(2000, 1), true);
  });
});
