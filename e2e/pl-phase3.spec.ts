import { test, expect } from "@playwright/test";
import { sql } from "./support/db";
import { seedAdmin, seedClass, seedProfile, seedTutor } from "./support/seed";
import { loginAs } from "./support/session";

/* pending-list · 9 — the centre space, from the admin to the student. The suite's server has
   CENTRE_SPACE_ENABLED=1; the second one (:3212, the same build) has it off. */

const OFF = process.env.E2E_PILOT_BASE_URL ?? "http://localhost:3212";
const NAME = `E2E Centre ${Date.now().toString(36)}`;
test.afterAll(async () => { await sql`delete from centres where name = ${NAME}`; });

test("off: both pages are a 404, and the admin page shows no way in", async ({ browser }) => {
  const admin = await seedAdmin();
  const ctx = await browser.newContext(); await loginAs(ctx, admin.id);
  for (const l of ["fr", "ar"]) for (const p of ["espace-centre", "admin/centres"]) expect((await ctx.request.get(`${OFF}/${l}/${p}`)).status(), `${l}/${p}`).toBe(404);
  await ctx.close();
});

test("an admin opens a centre; its manager, a teacher and a student join, each by accepting", async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = await seedAdmin(), boss = await seedProfile({ role: "student", birthYear: 1985 }), stu = await seedProfile({ role: "student", birthYear: 1999 });
  const tutor = await seedTutor({ profileId: (await seedProfile({ role: "tutor", birthYear: 1985, fullName: "Hedi Prof" })).id }); const klass = await seedClass({ tutorId: tutor.id });
  const [{ profile_id: profId, email: profEmail, title }] = await sql<{ profile_id: string; email: string; title: string }[]>`
    select t.profile_id, p.email, c.title from tutors t join profiles p on p.id = t.profile_id join classes c on c.tutor_id = t.id where c.id = ${klass.id}`;
  const mail = async (id: string) => (await sql<{ email: string }[]>`select email from profiles where id = ${id}`)[0].email;
  const page = async (id: string, url: string, phone = false) => {
    const ctx = await browser.newContext({ reducedMotion: "reduce", ...(phone ? { viewport: { width: 390, height: 844 } } : {}) });
    await loginAs(ctx, id); const p = await ctx.newPage(); await p.goto(url); return p;
  };

  const a = await page(admin.id, "/fr/admin/leads");
  await a.locator("[data-e2e=admin-centres-link]").click();
  await a.locator("[data-e2e=ac-name]").fill(NAME); await a.locator("[data-e2e=ac-city]").fill("Sfax"); await a.locator("[data-e2e=ac-managerEmail]").fill(await mail(boss.id));
  await a.locator("[data-e2e=ac-create]").click();
  const row = a.locator("[data-e2e=ac-row]", { hasText: NAME });
  await row.locator("[data-e2e=ac-pack]").click(); await a.getByRole("option", { name: "Stage en ligne" }).click();
  const d = new Date(Date.now() + 40 * 86_400_000);
  await row.locator(".aps-dp-inp input").fill(`${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`);
  await row.locator("[data-e2e=ac-activate]").click();
  await expect(row).toContainText("Pack actif jusqu'au");

  const m = await page(boss.id, "/fr/espace-centre");
  await expect(m.locator("[data-e2e=cs-space]")).toHaveCount(0); // invited is not a member
  await m.locator("[data-e2e=cs-accept]").click();
  for (const [tab, email] of [["teachers", profEmail], ["students", await mail(stu.id)]]) {
    await m.locator(`[data-e2e=cs-tab-${tab}]`).click();
    await m.locator("[data-e2e=cs-emails]").fill(email); await m.locator("[data-e2e=cs-send]").click();
    await expect(m.locator("[data-e2e=cs-member]", { hasText: email })).toHaveAttribute("data-status", "invited");
  }

  const t = await page(profId, "/fr/espace-centre");
  await t.locator("[data-e2e=cs-accept]").click();
  const sw = t.getByRole("switch", { name: title }); await sw.click(); await expect(sw).toHaveAttribute("aria-checked", "true");
  await expect.poll(async () => (await sql`select 1 from centre_classes where class_id = ${klass.id}`).length).toBe(1);

  const s = await page(stu.id, "/ar/espace-centre", true);
  await expect(s.locator("[data-e2e=cs-invite]")).toContainText("المركز يشوف اسمك"); // told what the centre will see, before accepting
  await s.locator("[data-e2e=cs-accept]").click();
  await expect(s.locator("[data-e2e=cs-student-class]")).toContainText(title);
  expect(await s.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  // The pack stops: the student sees nothing more, the manager still reads.
  await row.locator("[data-e2e=ac-stop]").click(); await a.locator("dialog[open]").getByRole("button", { name: "Arrêter le pack" }).click();
  await expect(row).toContainText("Aucun pack actif");
  await s.reload(); await expect(s.locator("[data-e2e=cs-pack-off]")).toBeVisible(); await expect(s.locator("[data-e2e=cs-student-class]")).toHaveCount(0);
  await m.reload(); await expect(m.locator("[data-e2e=cs-stat-students]")).toHaveText("1");
  for (const p of [a, m, t, s]) await p.context().close();
});
