import { test, describe, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClicToPayProvider, clicToPayConfigFromEnv } from "@tnajem/shared/clictopay";
import { bootSecretProblems } from "../src/env";

/* Review 18 Dec · M3 (go-live blocker): a blank CLICTOPAY_ENV meant « test », and
   nothing guarded production against it — a production API with card payments on
   would have « confirmed » sandbox payments where no money moves, and written the
   recette log (raw answers, cardholder names) to disk. Now, in production:
   - the API refuses to boot when card payments are on and CLICTOPAY_ENV is not
     exactly « production » (blank or « test »), naming the variable, never a value;
   - the adapter refuses to build from a blank CLICTOPAY_ENV;
   - the recette log is never written, whatever CLICTOPAY_ENV says. */

const prod = (over: Record<string, string>) => ({
  NODE_ENV: "production",
  AUTH_SECRET: "k".repeat(40),
  CRON_SECRET: "c".repeat(32),
  DOC_ENCRYPTION_KEY: "ab".repeat(32),
  ...over,
});
const cardsOn = { PAYMENTS_ENABLED: "1", PAYMENTS_PROVIDER: "clictopay", CLICTOPAY_USERNAME: "u-value", CLICTOPAY_PASSWORD: "p-value" };
const names = (env: NodeJS.ProcessEnv) => bootSecretProblems(env).map((p) => p.name);

describe("review 18 Dec · M3 · production says « production »", () => {
  test("card payments on, CLICTOPAY_ENV blank: refused at boot, by name", () => {
    const found = bootSecretProblems(prod(cardsOn));
    assert.deepEqual(found.map((p) => p.name), ["CLICTOPAY_ENV"]);
    assert.ok(!found[0].message.includes("p-value") && !found[0].message.includes("u-value"));
  });

  test("card payments on, CLICTOPAY_ENV=test: refused at boot", () => {
    assert.deepEqual(names(prod({ ...cardsOn, CLICTOPAY_ENV: "test" })), ["CLICTOPAY_ENV"]);
  });

  test("card payments on, CLICTOPAY_ENV=production: boots", () => {
    assert.deepEqual(names(prod({ ...cardsOn, CLICTOPAY_ENV: "production" })), []);
  });

  test("production as it is today (payments off, no ClicToPay variables): boots, as before", () => {
    assert.deepEqual(names(prod({})), []);
  });

  test("development is not touched: blank still means the sandbox", () => {
    assert.deepEqual(names({ NODE_ENV: "development", ...cardsOn }), []);
    assert.equal(clicToPayConfigFromEnv({ NODE_ENV: "development", CLICTOPAY_USERNAME: "u", CLICTOPAY_PASSWORD: "p" }).env, "test");
  });

  test("the adapter will not build from a blank CLICTOPAY_ENV in production", () => {
    assert.throws(
      () => clicToPayConfigFromEnv({ NODE_ENV: "production", CLICTOPAY_USERNAME: "u", CLICTOPAY_PASSWORD: "p" }),
      /CLICTOPAY_ENV/,
    );
    assert.equal(clicToPayConfigFromEnv({ NODE_ENV: "production", CLICTOPAY_ENV: "production", CLICTOPAY_USERNAME: "u", CLICTOPAY_PASSWORD: "p" }).env, "production");
  });
});

describe("review 18 Dec · M3 · no recette log in production", () => {
  const nodeEnv = process.env.NODE_ENV;
  const dir = mkdtempSync(join(tmpdir(), "ctp-m3-"));
  const path = join(dir, "recette.log");
  const enabled = process.env.PAYMENTS_ENABLED;
  before(() => { process.env.PAYMENTS_ENABLED = "1"; }); // the adapter refuses while payments are off
  after(() => { process.env.PAYMENTS_ENABLED = enabled; });
  afterEach(() => {
    process.env.NODE_ENV = nodeEnv;
    rmSync(path, { force: true });
  });
  const provider = () =>
    new ClicToPayProvider({
      env: "test", userName: "fake", password: "fake", recetteLogPath: path, log: () => {},
      fetchImpl: async () => Response.json({ errorCode: "6", errorMessage: "Order not found" }),
    });

  test("NODE_ENV=production with the sandbox adapter: nothing written", async () => {
    process.env.NODE_ENV = "production";
    await provider().orderStatus("00000000-0000-0000-0000-000000000000");
    assert.equal(existsSync(path), false);
  });

  test("development with the sandbox adapter: written, as for the recette", async () => {
    process.env.NODE_ENV = "development";
    await provider().orderStatus("00000000-0000-0000-0000-000000000000");
    assert.equal(existsSync(path), true);
  });
});
