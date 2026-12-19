-- Review 18 Dec · H3: why an order is on the admin refunds list. Additive only.
--   cancelled        a paid seat was cancelled (what the rule releases is owed back)
--   paid-no-seat     paid after the seat was gone, or twice for one seat
--   amount-mismatch  the bank says paid, but its amount, currency or order number is not ours
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "refund_reason" text;
