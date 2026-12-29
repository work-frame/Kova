-- Migration 0008: inventory adjustments (seller portal build step 4; owner's decisions Q1-A, Q3-C, Q4-B of 2026-12-29).
-- Only adds things; no existing value changes. movement_no starts at 1 for every existing ledger row: before this step
-- a variant has at most one row, its OPENING. If any variant had two, the unique index below fails and the whole
-- migration is refused with nothing changed.
ALTER TABLE "inventory_movements" ADD COLUMN "movement_no" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "low_stock_threshold" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_movements_variant_no_idx" ON "inventory_movements" USING btree ("variant_id","movement_no");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_movements_seller_request_idx" ON "inventory_movements" USING btree ("seller_id","request_id");--> statement-breakpoint
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_low_stock_threshold_range" CHECK ("sellers"."low_stock_threshold" BETWEEN 0 AND 1000);--> statement-breakpoint
-- The ledger number (1, 2, 3 for each variant). The variant row is locked first, so writers of one variant wait for
-- each other, and the second statement sees every row committed while this one waited (READ COMMITTED). Every normal
-- writer holds this lock already, or has just inserted the variant. A number sent by code is always replaced.
CREATE FUNCTION trg_inventory_movements_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "product_variants" WHERE "id" = NEW."variant_id" FOR UPDATE;
  SELECT COALESCE(max("movement_no"), 0) + 1 INTO NEW."movement_no"
    FROM "inventory_movements" WHERE "variant_id" = NEW."variant_id";
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "inventory_movements_number"
  BEFORE INSERT ON "inventory_movements"
  FOR EACH ROW EXECUTE FUNCTION trg_inventory_movements_number();
