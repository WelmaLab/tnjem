import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { nextPoll, POLL_MS, POLL_FAST_FOR_MS, POLL_MAX_MS } from "../../web/lib/payment-poll";

/* The return page while the bank is slow or our check fails (review 18 Dec, M6;
   decision 18 Dec). It never stops asking and never shows a failure the bank did not
   state: a thrown check, a timeout, a refused or rate-limited call and « pending » all
   show « vérification en cours » and ask again, with a growing delay. Only an answer
   ends it: paid, failed (the bank said refused), expired, unknown. No network. */

const API_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

describe("review 18 Dec · M6 · the return page keeps checking", () => {
  test("a check that throws (timeout, network): still « checking », asked again — never an error", () => {
    const n = nextPoll({ elapsedMs: 0, slowPolls: 0 }, { outcome: "threw" });
    assert.equal(n.view, "pending");
    assert.equal(n.delayMs, POLL_MS);
  });

  test("a refused or rate-limited call: still « checking », and never sooner than the server asked", () => {
    const n = nextPoll({ elapsedMs: 5_000, slowPolls: 0 }, { outcome: "refused", retryAfterSec: 20 });
    assert.equal(n.view, "pending");
    assert.ok(n.delayMs !== null && n.delayMs >= 20_000);
  });

  test("pending past the first minute: « on vérifie encore », and it keeps asking", () => {
    const n = nextPoll({ elapsedMs: POLL_FAST_FOR_MS, slowPolls: 0 }, { outcome: "answer", status: "pending" });
    assert.equal(n.view, "slow");
    assert.ok(n.delayMs !== null && n.delayMs > 0);
  });

  test("errors past the first minute: the same « on vérifie encore », not an error", () => {
    const n = nextPoll({ elapsedMs: POLL_FAST_FOR_MS + 1, slowPolls: 3 }, { outcome: "threw" });
    assert.equal(n.view, "slow");
    assert.ok(n.delayMs !== null);
  });

  test("the delay grows after the first minute and stays capped", () => {
    let state = { elapsedMs: POLL_FAST_FOR_MS, slowPolls: 0 };
    const delays: number[] = [];
    for (let i = 0; i < 12; i++) {
      const n = nextPoll(state, { outcome: "threw" });
      assert.ok(n.delayMs !== null);
      delays.push(n.delayMs);
      state = { elapsedMs: state.elapsedMs + n.delayMs, slowPolls: n.slowPolls };
    }
    for (let i = 1; i < delays.length; i++) assert.ok(delays[i] >= delays[i - 1], `delays never shrink: ${delays.join(",")}`);
    assert.ok(delays[delays.length - 1] > POLL_MS, "it backs off");
    assert.equal(Math.max(...delays), POLL_MAX_MS, "…up to the cap");
  });

  test("only an answer ends it", () => {
    for (const status of ["paid", "failed", "expired", "unknown"] as const) {
      const n = nextPoll({ elapsedMs: 1_000, slowPolls: 0 }, { outcome: "answer", status });
      assert.equal(n.view, "final", status);
      assert.equal(n.delayMs, null, status);
    }
  });

  test("the page uses this rule and has no « the check did not work » screen", () => {
    const src = readFileSync(join(API_ROOT, "..", "web", "components", "payment", "PaymentReturn.tsx"), "utf8");
    assert.match(src, /nextPoll\(/);
    assert.doesNotMatch(src, /errorBody/, "an error screen is a failure the bank never stated");
    assert.doesNotMatch(src, /kind: "error"/);
  });
});
