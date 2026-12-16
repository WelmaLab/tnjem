import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { bearerAuthorised } from "../lib/bearer";
import { cardPaymentsOn } from "../lib/card-payments";
import { runPaymentReconciliation } from "../lib/payment-reconcile";
import { logEvent } from "@tnajem/shared/observability";

/* POST|GET /cron/payments — the card-payment reconciliation job (brief 4.4).

   Every 2 minutes (DEPLOY.md §7.1): seats whose payment hold ended are given back
   after one last look at the bank, pending orders are checked, recently expired
   orders are looked at again for a late payment (lib/payment-reconcile.ts).

   Authenticated exactly like /cron/reminders: a CRON_SECRET bearer compared in
   constant time, 503 — not 401 — when the secret is unset. With card payments off
   it answers 200 and does nothing, so the crontab line can exist before the switch
   is flipped. The body is counts only. */

export async function cronPaymentRoutes(app: FastifyInstance): Promise<void> {
  const handle = async (req: FastifyRequest, reply: FastifyReply) => {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) {
      req.log.error("CRON_SECRET is not set — refusing to run the payment job");
      return reply.code(503).send({ ok: false, error: "not-configured" });
    }
    if (!bearerAuthorised(req.headers.authorization, secret)) {
      return reply.code(401).send({ ok: false, error: "unauthorised" });
    }
    if (!cardPaymentsOn()) return reply.code(200).send({ ok: true, skipped: "payments-off" });

    try {
      const run = await runPaymentReconciliation();
      req.log.info({ ...run }, "payment reconciliation");
      return reply.code(200).send({ ok: true, ...run });
    } catch (e) {
      logEvent("error", "payment_job_failed", { detail: (e as { code?: string }).code ?? (e as Error).name });
      return reply.code(500).send({ ok: false, error: "failed" });
    }
  };

  app.get("/cron/payments", handle);
  app.post("/cron/payments", handle);
}
