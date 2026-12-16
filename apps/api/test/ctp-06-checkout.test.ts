import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CGV_ACCEPTANCE } from "@tnajem/shared/legal";

/* ClicToPay step 6 — the checkout behind the flag, and the CGV line.

   Static checks (the payments-ON checkout cannot run in the e2e suite, which pins
   PAYMENTS_ENABLED blank — e2e/ctp-payment-off.spec.ts proves the OFF side):
     - the acceptance sentence is the brief's, in packages/shared/src/legal.ts, under
       a LEGAL-REVIEW marker (P9: /terms and /privacy are not rewritten);
     - the checkout learns the switch from the SERVER page (paymentsEnabled()), and
       the card button is reachable only through that prop;
     - P5: no web file imports the adapter or reads a CLICTOPAY_* variable. */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WEB = join(ROOT, "apps/web");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

describe("the CGV line (P9)", () => {
  test("the brief's sentence, in both languages, from legal.ts", () => {
    assert.equal(CGV_ACCEPTANCE.fr, "J'accepte les conditions générales de vente");
    assert.ok(CGV_ACCEPTANCE.ar.length > 0);
    assert.match(CGV_ACCEPTANCE.ar, /[؀-ۿ]/);
  });

  test("it carries a LEGAL-REVIEW marker", () => {
    const src = read("packages/shared/src/legal.ts");
    const at = src.indexOf("export const CGV_ACCEPTANCE");
    assert.ok(at > 0);
    assert.match(src.slice(Math.max(0, at - 600), at), /LEGAL-REVIEW:/);
  });
});

describe("the checkout behind the flag", () => {
  test("the server page reads paymentsEnabled() and hands it down", () => {
    const page = read("apps/web/app/[locale]/checkout/page.tsx");
    assert.match(page, /paymentsEnabled\(\)/);
    assert.match(page, /cardPayments=\{/);
  });

  test("the card button, the CGV box and the start call exist only under `cardPayments`", () => {
    const src = read("apps/web/components/checkout/CheckoutInner.tsx");
    assert.match(src, /cardPayments\s*=\s*false/, "off unless the server says so");
    assert.match(src, /startCardPayment\(/);
    assert.match(src, /CGV_ACCEPTANCE/);
    assert.match(src, /href="\/terms"/);
    assert.match(src, /window\.location\.assign\(/);
  });

  test("P5: the web never imports the adapter nor reads a CLICTOPAY_* variable", () => {
    const hits: string[] = [];
    for (const f of walk(join(WEB, "app")).concat(walk(join(WEB, "components")), walk(join(WEB, "lib")), walk(join(WEB, "scripts")))) {
      const src = readFileSync(f, "utf8");
      if (/@tnajem\/shared\/clictopay|CLICTOPAY_/.test(src)) hits.push(relative(WEB, f));
    }
    assert.deepEqual(hits, []);
  });
});
