import { test, expect } from "@playwright/test";
import { seedAdmin, seedBooking, seedClass, seedProfile, seedTutor } from "./support/seed";
import { contextAs } from "./support/journey";
import { sql } from "./support/db";

/* pending-list · phase 1, with payments OFF (what production serves). */

test("payments off: the order page is a 404 and no fiche shows « Acheter »", async ({ page }) => {
  expect((await page.goto("/fr/paiement/commande?type=plan&id=pro"))?.status()).toBe(404);
  const t = await seedTutor({});
  await sql`insert into packs (tutor_id, title, price_tnd) values (${t.id}, 'Fiche test', '10')`;
  await page.goto(`/fr/${t.slug}`);
  await expect(page.getByText("Fiche test")).toBeVisible();
  await expect(page.locator("[data-e2e=pack-buy]")).toHaveCount(0);
});

test("the cancellation rule reads the same at checkout and in help, in both languages", async ({ browser }) => {
  const t = await seedTutor({});
  const c = await seedClass({ tutorId: t.id, isFreeFirst: false });
  const s = await seedProfile({ role: "student" });
  const ctx = await contextAs(browser, s.id);
  const page = await ctx.newPage();
  for (const l of ["fr", "ar"]) {
    await page.goto(`/${l}/aide`);
    const lines = await page.locator("#annulation li").allInnerTexts();
    await page.goto(`/${l}/checkout?class=${c.id}`);
    const rule = await page.locator("[data-e2e=checkout-cancel-rule]").innerText();
    for (const line of lines.slice(1, 5)) expect(rule).toContain(line);
  }
  await ctx.close();
});

test("a class that ended: the student reports the tutor absent, an admin refuses, the tutor marks attendance", async ({ browser }) => {
  const p = await seedProfile({ role: "tutor", fullName: "Sami Gharbi" });
  const t = await seedTutor({ profileId: p.id });
  const c = await seedClass({ tutorId: t.id, isFreeFirst: false, hoursFromNow: -4 });
  const s = await seedProfile({ role: "student", fullName: "Rania Ben Ali" });
  const b = await seedBooking({ classId: c.id, studentId: s.id, isFree: false });

  const sc = await contextAs(browser, s.id);
  const sp = await sc.newPage();
  await sp.goto(`/fr/student/cours/${b.id}`);
  await sp.locator("[data-e2e=no-show-report]").click();
  await sp.getByRole("dialog").getByRole("button", { name: "Signaler" }).click();
  await expect(sp.locator("[data-e2e=no-show-status]")).toHaveAttribute("data-status", "open");

  const ac = await contextAs(browser, (await seedAdmin()).id);
  const ap = await ac.newPage();
  await ap.goto("/fr/admin/absences");
  const row = ap.locator(`[data-class-id="${c.id}"]`);
  await row.locator("[data-e2e=absence-reject]").click();
  await ap.getByRole("dialog").getByRole("button", { name: "La séance a eu lieu" }).click();
  await expect(row).toHaveCount(0);

  const tc = await contextAs(browser, p.id);
  const tp = await tc.newPage();
  await tp.goto(`/fr/dashboard/classes/${c.id}`);
  await expect(tp.locator("[data-e2e=attendance-summary]")).toHaveText("0 présent sur 1");
  await tp.locator("[data-e2e=mark-present]").click();
  await expect(tp.locator("[data-e2e=attendance-summary]")).toHaveText("1 présent sur 1");
  await tp.goto("/fr/dashboard/stats");
  await expect(tp.locator("[data-e2e=st-present]")).toHaveText("1");
  await sp.reload();
  await expect(sp.locator("[data-e2e=my-attendance]")).toBeVisible();
  for (const x of [sc, ac, tc]) await x.close();
});

test("every admin page answers for an admin", async ({ browser }) => {
  const ctx = await contextAs(browser, (await seedAdmin()).id);
  const page = await ctx.newPage();
  for (const p of ["verifications", "accounts", "moderation", "plans", "leads", "exports", "refunds", "absences", "counters"]) {
    expect((await page.goto(`/fr/admin/${p}`))?.status(), p).toBe(200);
    await expect(page.locator(`[data-e2e=admin-nav] [aria-current=page]`), p).toHaveAttribute("href", `/fr/admin/${p}`);
  }
  await ctx.close();
});
