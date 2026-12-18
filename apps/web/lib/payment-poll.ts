/* THE RETURN PAGE'S POLLING RULE (components/payment/PaymentReturn.tsx). Pure: no
   React, no network — tested by apps/api/test/ctp-11-return-poll.test.ts.

   Decision 18 Dec (review M6): the page never stops asking, and never shows a
   failure the bank did not state. A check that throws (our 10-second call timed out,
   the network dropped), a refused or rate-limited call, and « pending » all mean
   « vérification en cours » and another ask — every POLL_MS for the first minute,
   then backing off to POLL_MAX_MS. Only an answer ends it: paid, failed (the bank
   said refused), expired (the hold ran out), unknown (not this student's order). */

export const POLL_MS = 3_000;
/** The first minute at POLL_MS (the bank can take a moment after 3-D Secure). */
export const POLL_FAST_FOR_MS = 60_000;
/** After that, each delay ×1.5, up to this. */
export const POLL_MAX_MS = 30_000;

export type PollStatus = "paid" | "pending" | "failed" | "expired" | "unknown";
export type PollInput =
  | { outcome: "threw" }
  | { outcome: "refused"; retryAfterSec?: number }
  | { outcome: "answer"; status: PollStatus };
export type PollState = { elapsedMs: number; slowPolls: number };
export type PollStep = { view: "pending" | "slow" | "final"; delayMs: number | null; slowPolls: number };

export function nextPoll(state: PollState, input: PollInput): PollStep {
  if (input.outcome === "answer" && input.status !== "pending") {
    return { view: "final", delayMs: null, slowPolls: state.slowPolls };
  }
  const slow = state.elapsedMs >= POLL_FAST_FOR_MS;
  let delayMs = slow ? Math.min(POLL_MAX_MS, Math.round(POLL_MS * 1.5 ** (state.slowPolls + 1))) : POLL_MS;
  if (input.outcome === "refused" && input.retryAfterSec && input.retryAfterSec > 0) {
    delayMs = Math.max(delayMs, input.retryAfterSec * 1000);
  }
  return { view: slow ? "slow" : "pending", delayMs, slowPolls: slow ? state.slowPolls + 1 : state.slowPolls };
}
