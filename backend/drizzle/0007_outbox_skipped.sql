-- Migration 0007: outbox status SKIPPED (proposed amendment 7.2, B4 as revised at review). An email that no longer
-- applies (order.created after the order stopped awaiting payment) is recorded as SKIPPED with when and why, never as
-- SENT, and sent_at stays NULL. The CHECK compares status::text because the new enum value cannot be used in the
-- same transaction that adds it.
ALTER TYPE "public"."outbox_status" ADD VALUE 'SKIPPED';--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "skipped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "skipped_reason" text;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_skipped_consistent" CHECK (("outbox_events"."status"::text = 'SKIPPED') = ("outbox_events"."skipped_at" IS NOT NULL)
      AND ("outbox_events"."status"::text = 'SKIPPED') = ("outbox_events"."skipped_reason" IS NOT NULL)
      AND ("outbox_events"."status"::text <> 'SKIPPED' OR "outbox_events"."sent_at" IS NULL));