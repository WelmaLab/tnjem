-- 0049 — card payments through ClicToPay (TEST sandbox first; payments stay OFF in
-- production until legal sign-off and ClicToPay's validation).
--
--   pay_rail   + 'clictopay'
--   pay_status + 'expired'   a payment whose seat hold ended unpaid (the seat went back)
--
--   payments (the table 0000 created and nothing used until now), one row per
--   ClicToPay order:
--     order_number         OUR reference, sent as orderNumber (unique per merchant, ≤32)
--     provider_ref         (exists) ClicToPay's orderId, a UUID, stored right after register.do
--     amount_millimes      the exact integer sent (1 TND = 1000 millimes); the paid rule
--                          compares ClicToPay's amount to THIS, never to a float
--     currency             ISO 4217, 788 = TND
--     form_url             ClicToPay's payment page, reused while the hold runs
--     hold_expires_at      when an unpaid order stops holding the seat
--     last_checked_at      the last getOrderStatusExtended.do
--     paid_at              when OUR check confirmed it (orderStatus 2 + amount/currency/ref)
--     updated_at
--     provider_error_code  register.do / getOrderStatusExtended.do errorCode, when not 0
--     order_status, action_code  the last values ClicToPay reported
--     approval_code        the authorisation code (6 characters)
--     masked_pan           as ClicToPay masks it (« 410000**9143 »). Never the full number;
--                          no CVV, no cardholder name, anywhere.
--     refund_needed, refund_due_tnd  a paid booking was cancelled: refund by hand from the
--                          ClicToPay portal (the Basic API has no refund call)
--
--   bookings.payment_due_at
--     With payments ON, a PRICED seat is held until this moment and then released
--     (system cancellation, waived, reason payment-expired) unless it is paid. Set at
--     reservation, pushed back to the order's hold when a payment starts. NULL for
--     every free or covered seat, and for every booking made while payments are off.
--
-- IDEMPOTENT. Additive only: two enum values, nullable columns or columns with a
-- constant default, and indexes. Nothing existing changes meaning.
-- No BEGIN/COMMIT: db:sql runs each file in its own transaction. ADD VALUE is
-- allowed there (PostgreSQL ≥ 12) because nothing below USES the new values.
--
-- ROLLBACK (manual; enum values cannot be dropped, they stay harmless):
--   DROP INDEX IF EXISTS "payments_order_number_unique", "payments_booking_id_idx",
--     "payments_one_pending_per_booking", "payments_pending_created_at_idx",
--     "bookings_payment_due_at_idx";
--   ALTER TABLE "payments" DROP COLUMN IF EXISTS "order_number", DROP COLUMN IF EXISTS "amount_millimes",
--     DROP COLUMN IF EXISTS "currency", DROP COLUMN IF EXISTS "form_url", DROP COLUMN IF EXISTS "hold_expires_at",
--     DROP COLUMN IF EXISTS "last_checked_at", DROP COLUMN IF EXISTS "paid_at", DROP COLUMN IF EXISTS "updated_at",
--     DROP COLUMN IF EXISTS "provider_error_code", DROP COLUMN IF EXISTS "order_status",
--     DROP COLUMN IF EXISTS "action_code", DROP COLUMN IF EXISTS "approval_code", DROP COLUMN IF EXISTS "masked_pan",
--     DROP COLUMN IF EXISTS "refund_needed", DROP COLUMN IF EXISTS "refund_due_tnd";
--   ALTER TABLE "bookings" DROP COLUMN IF EXISTS "payment_due_at";

ALTER TYPE "public"."pay_rail" ADD VALUE IF NOT EXISTS 'clictopay';
ALTER TYPE "public"."pay_status" ADD VALUE IF NOT EXISTS 'expired';

ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "order_number" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "amount_millimes" integer;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "currency" smallint DEFAULT 788 NOT NULL;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "form_url" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "hold_expires_at" timestamp with time zone;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "last_checked_at" timestamp with time zone;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "paid_at" timestamp with time zone;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "provider_error_code" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "order_status" smallint;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "action_code" integer;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "approval_code" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "masked_pan" text;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "refund_needed" boolean DEFAULT false NOT NULL;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "refund_due_tnd" numeric(7, 2);

ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "payment_due_at" timestamp with time zone;

-- Our reference is unique: a second register.do with it would be ClicToPay's error 1.
CREATE UNIQUE INDEX IF NOT EXISTS "payments_order_number_unique" ON "payments" ("order_number");
-- « this booking's payments » (start, check, cancel → refund_needed).
CREATE INDEX IF NOT EXISTS "payments_booking_id_idx" ON "payments" ("booking_id");
-- At most ONE pending order per booking: two « Payer » clicks racing cannot register
-- two orders (the loser gets the winner's form_url).
CREATE UNIQUE INDEX IF NOT EXISTS "payments_one_pending_per_booking" ON "payments" ("booking_id") WHERE "status" = 'pending';
-- The reconciliation job: pending orders, oldest first.
CREATE INDEX IF NOT EXISTS "payments_pending_created_at_idx" ON "payments" ("created_at") WHERE "status" = 'pending';
-- The reconciliation job: priced seats whose hold ends.
CREATE INDEX IF NOT EXISTS "bookings_payment_due_at_idx" ON "bookings" ("payment_due_at") WHERE "payment_due_at" IS NOT NULL;
