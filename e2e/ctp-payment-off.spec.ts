import { test, expect } from "@playwright/test";
import { seedTutor, seedClass, seedProfile } from "./support/seed";
import { loginAs } from "./support/session";

/* ClicToPay — with payments OFF (the suite's setting, P10) the card flow does not
   exist on the web: the bank's return page is a 404 in both locales, whatever the
   query says. ADDED, never edited into an existing spec. */

for (const locale of ["fr", "ar"] as const) {
  test(`/${locale}/paiement/retour is not there while payments are off`, async ({ page }) => {
    const res = await page.goto(`/${locale}/paiement/retour?ref=TNJ-0-AAAAAA&issue=1`);
    expect(res?.status()).toBe(404);
    await expect(page.locator("[data-e2e=payment-return]")).toHaveCount(0);
  });
}

test("the checkout of a priced class is exactly the pilot one: no card button, no CGV box, 0 TND", async ({ page }) => {
  const tutor = await seedTutor({ status: "verified" });
  const klass = await seedClass({ tutorId: tutor.id, isFreeFirst: false, priceTnd: 25, hoursFromNow: 96 });
  const student = await seedProfile({ role: "student", birthYear: 1990 });
  await loginAs(page.context(), student.id);
  await page.goto(`/fr/checkout?class=${klass.id}`);
  await expect(page.getByRole("button", { name: "Confirmer ma place" })).toBeVisible();
  await expect(page.locator("[data-e2e=checkout-cgv]")).toHaveCount(0);
  await expect(page.locator("[data-e2e=checkout-pay]")).toHaveCount(0);
  await expect(page.getByText("Payer par carte")).toHaveCount(0);
  await expect(page.getByText("0 TND", { exact: true })).toBeVisible();
});
