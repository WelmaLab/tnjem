-- pending-list · 1: card orders for more than a seat, and each tutor's 3 free months.
-- Additive and idempotent: no column is dropped, renamed or retyped.

-- ── THE 3 FREE MONTHS ───────────────────────────────────────────────────────
-- Written once per tutor row. A tutor already here gets 3 months from the day THIS
-- file is applied (gate amendment 5 of the December sprint); a new tutor gets 3 months
-- from sign-up (the column default). Read by lib/entitlements.ts: until this date a
-- tutor with no plan keeps the full offer, even once PAYMENTS_ENABLED is on.
ALTER TABLE "tutors" ADD COLUMN IF NOT EXISTS "free_until" timestamp with time zone DEFAULT (now() + interval '3 months') NOT NULL;

-- ── WHAT AN ORDER PAYS FOR ──────────────────────────────────────────────────
-- booking (every row before this file) | pack | monthly (a student's subscription) | plan (a tutor's own)
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'booking' NOT NULL;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "beneficiary_id" uuid;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "tutor_id" uuid;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "student_subscription_id" uuid;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "plan_code" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "plan_period" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "promotion_id" uuid;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "item_title" text;

DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_kind_check" CHECK ("kind" in ('booking', 'pack', 'monthly', 'plan'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_plan_period_check" CHECK ("plan_period" is null or "plan_period" in ('month', 'year'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_beneficiary_id_profiles_id_fk" FOREIGN KEY ("beneficiary_id") REFERENCES "profiles"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_tutor_id_tutors_id_fk" FOREIGN KEY ("tutor_id") REFERENCES "tutors"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_student_subscription_id_fk" FOREIGN KEY ("student_subscription_id") REFERENCES "student_subscriptions"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- At most ONE open order per person and product, as 0049 does per booking.
CREATE UNIQUE INDEX IF NOT EXISTS "payments_one_pending_pack" ON "payments" ("beneficiary_id", "pack_id") WHERE "status" = 'pending' AND "kind" = 'pack';
CREATE UNIQUE INDEX IF NOT EXISTS "payments_one_pending_monthly" ON "payments" ("student_subscription_id") WHERE "status" = 'pending' AND "kind" = 'monthly';
CREATE UNIQUE INDEX IF NOT EXISTS "payments_one_pending_plan" ON "payments" ("tutor_id") WHERE "status" = 'pending' AND "kind" = 'plan';
CREATE INDEX IF NOT EXISTS "payments_beneficiary_id_idx" ON "payments" ("beneficiary_id");
CREATE INDEX IF NOT EXISTS "payments_tutor_id_idx" ON "payments" ("tutor_id");
