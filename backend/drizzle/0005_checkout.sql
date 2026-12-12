CREATE TYPE "public"."outbox_status" AS ENUM('PENDING', 'SENDING', 'SENT', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."stock_reservation_status" AS ENUM('ACTIVE', 'CONSUMED', 'RELEASED');--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "outbox_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" text,
	"lease_until" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "outbox_lease_consistent" CHECK (("outbox_events"."status" = 'SENDING' AND "outbox_events"."lease_owner" IS NOT NULL AND "outbox_events"."lease_until" IS NOT NULL) OR ("outbox_events"."status" <> 'SENDING' AND "outbox_events"."lease_owner" IS NULL AND "outbox_events"."lease_until" IS NULL)),
	CONSTRAINT "outbox_attempts_nonneg" CHECK ("outbox_events"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"status" "stock_reservation_status" DEFAULT 'ACTIVE' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	"release_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_reservations_order_variant_uq" UNIQUE("order_id","variant_id"),
	CONSTRAINT "stock_reservations_qty_range" CHECK ("stock_reservations"."quantity" BETWEEN 1 AND 10)
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ALTER COLUMN "expires_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "seller_orders" ALTER COLUMN "commission_kobo" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD COLUMN "order_id" uuid;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "color_hex" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "vat_on_delivery" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "coupon_funded_by" "coupon_funding";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "coupon_platform_share_bps" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "seller_orders" ADD COLUMN "discount_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seller_orders" ADD COLUMN "shipping_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seller_orders" ADD COLUMN "vat_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seller_orders" ADD COLUMN "total_kobo" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seller_orders" ADD COLUMN "commission_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seller_orders" ADD COLUMN "is_self_purchase" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD COLUMN "allowed_states" text[];--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_events_due_idx" ON "outbox_events" USING btree ("next_attempt_at") WHERE "outbox_events"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "outbox_events_lease_idx" ON "outbox_events" USING btree ("lease_until") WHERE "outbox_events"."status" = 'SENDING';--> statement-breakpoint
CREATE INDEX "stock_reservations_active_idx" ON "stock_reservations" USING btree ("variant_id") WHERE "stock_reservations"."status" = 'ACTIVE';--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "seller_orders_self_purchase_idx" ON "seller_orders" USING btree ("created_at") WHERE "seller_orders"."is_self_purchase";--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_checkout_permanent" CHECK ("idempotency_keys"."scope" <> 'checkout' OR "idempotency_keys"."expires_at" IS NULL);--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_price_ceiling" CHECK ("product_variants"."price_kobo" <= 100000000000);--> statement-breakpoint
ALTER TABLE "seller_orders" ADD CONSTRAINT "seller_orders_total_consistent" CHECK ("seller_orders"."total_kobo" = "seller_orders"."subtotal_kobo" - "seller_orders"."discount_kobo" + "seller_orders"."shipping_kobo" + "seller_orders"."vat_kobo");--> statement-breakpoint
ALTER TABLE "seller_orders" ADD CONSTRAINT "seller_orders_amounts_valid" CHECK ("seller_orders"."subtotal_kobo" >= 0 AND "seller_orders"."discount_kobo" BETWEEN 0 AND "seller_orders"."subtotal_kobo" AND "seller_orders"."shipping_kobo" >= 0 AND "seller_orders"."vat_kobo" >= 0);--> statement-breakpoint
-- ===== Hand-written part (Drizzle can't generate functions or triggers). Approved design, docs/checkout-and-orders.md =====
-- Same-day delivery is Lagos only (section 2, delivery rules)
UPDATE "shipping_rates" SET "allowed_states" = ARRAY['Lagos'] WHERE "code" = 'priority';--> statement-breakpoint
-- Section 4: units available to sell at time p_at. Callers pass the checkout cutoff (clock_timestamp() after locks)
-- or statement_timestamp() on read-only paths; never now().
CREATE FUNCTION variant_available(p_variant uuid, p_at timestamptz) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT v.stock - coalesce((SELECT sum(r.quantity) FROM stock_reservations r
                             WHERE r.variant_id = v.id AND r.status = 'ACTIVE' AND r.expires_at > p_at), 0)
  FROM product_variants v WHERE v.id = p_variant
$$;--> statement-breakpoint
-- Section 7a: one order's money is consistent (order = sum of store orders; store order = sum of items)
CREATE FUNCTION check_order_money(p_order uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE; bad uuid;
        s_sub numeric; s_disc numeric; s_ship numeric; s_vat numeric; s_total numeric;
BEGIN
  SELECT * INTO o FROM orders WHERE id = p_order;
  IF NOT FOUND THEN RETURN; END IF;

  IF NOT EXISTS (SELECT 1 FROM seller_orders WHERE order_id = p_order) THEN
    RAISE EXCEPTION 'order % has no store orders', p_order USING ERRCODE = '23514';
  END IF;

  SELECT sum(subtotal_kobo), sum(discount_kobo), sum(shipping_kobo), sum(vat_kobo), sum(total_kobo)
    INTO s_sub, s_disc, s_ship, s_vat, s_total
    FROM seller_orders WHERE order_id = p_order;
  IF (o.subtotal_kobo, o.discount_kobo, o.shipping_kobo, o.vat_kobo, o.total_kobo)
     IS DISTINCT FROM (s_sub, s_disc, s_ship, s_vat, s_total) THEN
    RAISE EXCEPTION 'order % totals differ from its store orders', p_order USING ERRCODE = '23514';
  END IF;

  SELECT so.id INTO bad FROM seller_orders so
   WHERE so.order_id = p_order
     AND so.subtotal_kobo IS DISTINCT FROM
         (SELECT sum(oi.line_total_kobo) FROM order_items oi WHERE oi.seller_order_id = so.id)
   LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'store order % subtotal differs from its items', bad USING ERRCODE = '23514';
  END IF;

  IF EXISTS (SELECT 1 FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id
              WHERE (oi.order_id = p_order OR so.order_id = p_order) AND oi.order_id <> so.order_id) THEN
    RAISE EXCEPTION 'order % has items filed under another order', p_order USING ERRCODE = '23514';
  END IF;
END $$;--> statement-breakpoint
CREATE FUNCTION trg_check_order_money() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_new uuid; v_old uuid;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := NEW.id; END IF;
  ELSE
    IF TG_OP IN ('INSERT', 'UPDATE') THEN v_new := NEW.order_id; END IF;
    IF TG_OP IN ('UPDATE', 'DELETE') THEN v_old := OLD.order_id; END IF;
  END IF;

  -- Serialize checks per order (write skew): lock affected orders, lowest id first, before reading
  PERFORM 1 FROM orders WHERE id IN (v_new, v_old) ORDER BY id FOR NO KEY UPDATE;

  IF v_new IS NOT NULL THEN PERFORM check_order_money(v_new); END IF;
  IF v_old IS NOT NULL AND v_old IS DISTINCT FROM v_new THEN PERFORM check_order_money(v_old); END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_money_check
  AFTER INSERT OR UPDATE OF subtotal_kobo, discount_kobo, shipping_kobo, vat_kobo, total_kobo
  ON orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_check_order_money();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER seller_orders_money_check
  AFTER INSERT OR DELETE OR UPDATE OF order_id, subtotal_kobo, discount_kobo, shipping_kobo, vat_kobo, total_kobo
  ON seller_orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_check_order_money();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER order_items_money_check
  AFTER INSERT OR DELETE OR UPDATE OF order_id, seller_order_id, unit_price_kobo, quantity, line_total_kobo
  ON order_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_check_order_money();
