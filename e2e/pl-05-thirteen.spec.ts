import { test, expect } from "@playwright/test";
import { chooseBirthDate } from "./support/select-ui";

/* pending-list · 5 — the 13+ texts, on the suite's own server (ALLOW_MINORS=1). The 18+
   texts, as production serves them, are in pilot-tag, ds-b, ds-d and legal-truth. */
const T = {
  fr: { young: "Tnajem est ouvert à partir de 13 ans.", centre: "Les élèves sont acceptés dès 13 ans.", terms: "Élève de 13 à 17 ans", old: "réservé aux 18 ans et plus" },
  ar: { young: "Tnajem مفتوح من 13 سنة لفوق.", centre: "نقبلو التلامذة من 13 سنة.", terms: "تلميذ عمرو بين 13 و17 سنة", old: "تنجّم كان للّي عمرهم 18 سنة وفوق" },
} as const;
for (const l of ["fr", "ar"] as const) {
  test(`/${l}: under 13 cannot go on; the public pages say the 13+ rule and never the 18+ one`, async ({ page }) => {
    await page.goto(`/${l}/signup/eleve`, { waitUntil: "networkidle" });
    await chooseBirthDate(page, { month: 1, year: new Date().getFullYear() - 10, locale: l });
    await expect(page.locator("[data-e2e=signup-minor]")).toContainText(T[l].young);
    await page.goto(`/${l}/pour-les-centres`);
    await expect(page.locator("[data-e2e=centres-know]")).toContainText(T[l].centre);
    for (const p of ["terms", "privacy"]) {
      await page.goto(`/${l}/${p}`);
      await expect(page.locator("main")).toContainText(p === "terms" ? T[l].terms : /13/);
      await expect(page.locator("main")).not.toContainText(T[l].old);
    }
  });
}
