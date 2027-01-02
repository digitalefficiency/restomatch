-- 0074_credits_in_payment: a supplier's credit comes off a payment, once.
--
-- payment_deductions (0071) becomes the ONE ledger of what came off a payment.
--   credit_note_id   which credit came off (or which credit document closed a gap that came
--                    off before it). Same-tenant composite FK, NO ACTION: a credit that was
--                    used cannot be deleted under its row.
--   invoice_id       may be NULL: the credit was settled outside the system, so no invoice
--                    carries it. CHECK: a row always names an invoice or a credit.
-- credit_notes.total_agorot  the credit's value INCLUDING VAT, as printed or at the rate of the
--                    day it was recorded (amount_agorot stays before VAT). Frozen, so a later
--                    change of a VAT rate never makes a used credit reappear. NULL on older
--                    rows: computed when read, written at the first use.
--
-- 0073 belongs to another open proposal. Nothing here depends on it.
--
-- Locks and re-runs: the 0071/0072 prelude (set_config timeouts, one DO block, NOWAIT loop).
-- Both tables are small. No row is read or updated. Additive and idempotent.
-- Rollback (app first):
--   DELETE FROM payment_deductions WHERE invoice_id IS NULL;
--   ALTER TABLE payment_deductions DROP CONSTRAINT payment_deductions_target_check,
--     DROP COLUMN credit_note_id, ALTER COLUMN invoice_id SET NOT NULL;
--   ALTER TABLE credit_notes DROP COLUMN total_agorot;
SELECT set_config('restomatch.prev_statement_timeout', current_setting('statement_timeout'), true),
       set_config('lock_timeout', '5s', true),
       set_config('statement_timeout', '6s', true);--> statement-breakpoint
DO $$
BEGIN
  LOOP
    BEGIN
      LOCK TABLE "credit_notes", "payment_deductions" IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
END $$;--> statement-breakpoint
SELECT set_config('statement_timeout',
  coalesce(nullif(current_setting('restomatch.prev_statement_timeout', true), ''), current_setting('statement_timeout')),
  true);--> statement-breakpoint
ALTER TABLE "credit_notes" ADD COLUMN IF NOT EXISTS "total_agorot" bigint;--> statement-breakpoint
ALTER TABLE "payment_deductions" ADD COLUMN IF NOT EXISTS "credit_note_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_deductions" ALTER COLUMN "invoice_id" DROP NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'credit_notes_total_positive') THEN
    ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_total_positive" CHECK ("total_agorot" > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_deductions_target_check') THEN
    ALTER TABLE "payment_deductions" ADD CONSTRAINT "payment_deductions_target_check"
      CHECK ("invoice_id" IS NOT NULL OR "credit_note_id" IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_deductions_credit_note_same_tenant_fk') THEN
    ALTER TABLE "payment_deductions" ADD CONSTRAINT "payment_deductions_credit_note_same_tenant_fk"
      FOREIGN KEY ("credit_note_id","restaurant_id") REFERENCES "credit_notes"("id","restaurant_id");
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_deductions_credit_note_idx" ON "payment_deductions" ("credit_note_id","restaurant_id");
