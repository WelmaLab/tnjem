-- Review 18 Dec · H4: a refund owed after a cancellation is done by hand in the
-- payment portal; the admin records it here (« remboursé »). Additive only.
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "refund_done_at" timestamp with time zone;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "refund_done_by" uuid REFERENCES "profiles"("id") ON DELETE SET NULL;
-- The admin list: what is still owed, oldest first.
CREATE INDEX IF NOT EXISTS "payments_refund_owed_idx" ON "payments" ("updated_at") WHERE "refund_needed" AND "refund_done_at" IS NULL;
