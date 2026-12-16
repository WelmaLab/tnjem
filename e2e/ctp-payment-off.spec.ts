import { test, expect } from "@playwright/test";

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
