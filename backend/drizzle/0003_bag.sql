CREATE TYPE "public"."coupon_funding" AS ENUM('PLATFORM', 'SELLER', 'SHARED');--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "price_seen_kobo" integer;--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "funded_by" "coupon_funding" DEFAULT 'PLATFORM' NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "seller_id" uuid;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "platform_share_bps" integer;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_qty_max" CHECK ("cart_items"."quantity" <= 10);--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_funding_scope" CHECK ("coupons"."funded_by" = 'PLATFORM' OR "coupons"."seller_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_shared_split" CHECK (("coupons"."funded_by" = 'SHARED') = ("coupons"."platform_share_bps" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_shared_range" CHECK ("coupons"."platform_share_bps" IS NULL OR "coupons"."platform_share_bps" BETWEEN 1 AND 9999);