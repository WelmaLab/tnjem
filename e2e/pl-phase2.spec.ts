import { test, expect } from "@playwright/test";
import { seedBooking, seedClass, seedProfile, seedTutor } from "./support/seed";
import { contextAs } from "./support/journey";

/* pending-list · 7 — a tutor adds a video for paying students only; a student with a free
   seat does not see it, one with a priced seat does. (Every account type against every
   audience: apps/api/test/pl-07-documents.test.ts.) */
test("« Élèves payants »: the free seat does not open it, the priced one does", async ({ browser }) => {
  const p = await seedProfile({ role: "tutor", fullName: "Sami Gharbi" });
  const t = await seedTutor({ profileId: p.id });
  const c = await seedClass({ tutorId: t.id, isFreeFirst: false });
  const [free, paying] = [await seedProfile({ role: "student" }), await seedProfile({ role: "student" })];
  await seedBooking({ classId: c.id, studentId: free.id, isFree: true });
  await seedBooking({ classId: c.id, studentId: paying.id, isFree: false });

  const tc = await contextAs(browser, p.id);
  const tp = await tc.newPage();
  await tp.goto("/fr/dashboard/materials");
  if (!(await tp.locator("[data-e2e=library-form]").isVisible())) await tp.locator("[data-e2e=library-toggle]").click();
  await tp.locator("#m-title").fill("Corrigé réservé");
  await tp.locator("[data-e2e=material-source] [data-value=youtube]").click();
  await tp.locator("#m-yt").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await tp.locator("[data-e2e=material-visibility] [data-value=paying]").click();
  await expect(tp.getByText("Une place gratuite ne suffit pas.")).toBeVisible();
  await tp.locator("[data-e2e=material-submit]").click();
  await expect(tp.locator("[data-e2e=fiche-row]").filter({ hasText: "Corrigé réservé" }).locator("[data-e2e=fiche-status]")).toHaveText("Élèves payants");

  for (const [who, sees] of [[free, 0], [paying, 1]] as const) {
    const ctx = await contextAs(browser, who.id);
    const page = await ctx.newPage();
    await page.goto("/fr/student/fiches");
    await expect(page.locator("main h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Corrigé réservé")).toHaveCount(sees);
    await ctx.close();
  }
  await tc.close();
});
