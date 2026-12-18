-- Migration 0006: seller portal. Approved design: docs/seller-portal.md revision 13 (owner, 2026-12-18), section 4.
-- Generated part (Drizzle) first, except that sku_prefix is added nullable and made NOT NULL after its backfill.
-- Section 4.3 step 0, D8 preflight: no existing store may be owned by an ADMIN account. Runs before anything else;
-- the migration runs in one transaction, so a failure here changes nothing.
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(format('store %s (%s) owned by %s', s.slug, s.id, u.email), '; ' ORDER BY s.slug)
    INTO bad
    FROM sellers s JOIN users u ON u.id = s.user_id
   WHERE u.role = 'ADMIN';
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'D8 preflight failed: these stores are owned by ADMIN accounts; move each to a separate non-admin account first: %', bad;
  END IF;
END $$;--> statement-breakpoint
CREATE TYPE "public"."business_type" AS ENUM('INDIVIDUAL', 'REGISTERED_BUSINESS');--> statement-breakpoint
CREATE TYPE "public"."inventory_reason" AS ENUM('OPENING', 'RESTOCK', 'CORRECTION', 'DAMAGED', 'RETURNED', 'SALE');--> statement-breakpoint
CREATE TYPE "public"."invitation_revoke_reason" AS ENUM('REVOKED', 'EXPIRED', 'REPLACED', 'KEY_REVOKED');--> statement-breakpoint
CREATE TYPE "public"."seller_member_role" AS ENUM('OWNER', 'MANAGER', 'STAFF');--> statement-breakpoint
ALTER TYPE "public"."seller_status" ADD VALUE 'CLOSED';--> statement-breakpoint
CREATE TABLE "inventory_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"stock_after" integer NOT NULL,
	"reason" "inventory_reason" NOT NULL,
	"note" text,
	"actor_user_id" uuid,
	"order_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_movements_delta_nonzero" CHECK ("inventory_movements"."delta" <> 0),
	CONSTRAINT "inventory_movements_stock_after_nonneg" CHECK ("inventory_movements"."stock_after" >= 0),
	CONSTRAINT "inventory_movements_note_length" CHECK (char_length("inventory_movements"."note") <= 200),
	CONSTRAINT "inventory_movements_direction" CHECK (("inventory_movements"."reason" IN ('OPENING', 'RESTOCK', 'RETURNED') AND "inventory_movements"."delta" > 0)
      OR ("inventory_movements"."reason" IN ('DAMAGED', 'SALE') AND "inventory_movements"."delta" < 0)
      OR ("inventory_movements"."reason" = 'CORRECTION')),
	CONSTRAINT "inventory_movements_sale_order" CHECK (("inventory_movements"."reason" = 'SALE') = ("inventory_movements"."order_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "invitation_key_revocations" (
	"key_id" text PRIMARY KEY NOT NULL,
	"revoked_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"reason" text NOT NULL,
	"operator" text NOT NULL,
	"invitations_revoked" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "invitation_key_revocations_count_nonneg" CHECK ("invitation_key_revocations"."invitations_revoked" >= 0)
);
--> statement-breakpoint
CREATE TABLE "seller_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seller_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "seller_member_role" NOT NULL,
	"token_hash" text NOT NULL,
	"token_key_id" text NOT NULL,
	"invited_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"revoked_at" timestamp with time zone,
	"revoke_reason" "invitation_revoke_reason",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "seller_invitations_not_owner" CHECK ("seller_invitations"."role" <> 'OWNER'),
	CONSTRAINT "seller_invitations_email_lower" CHECK ("seller_invitations"."email" = lower("seller_invitations"."email")),
	CONSTRAINT "seller_invitations_revoke_pair" CHECK (("seller_invitations"."revoked_at" IS NULL) = ("seller_invitations"."revoke_reason" IS NULL)),
	CONSTRAINT "seller_invitations_accept_or_revoke" CHECK (NOT ("seller_invitations"."accepted_at" IS NOT NULL AND "seller_invitations"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "seller_members" (
	"seller_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "seller_member_role" NOT NULL,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_members_seller_id_user_id_pk" PRIMARY KEY("seller_id","user_id"),
	CONSTRAINT "seller_members_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "seller_quota_guards" (
	"seller_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "product_images" DROP CONSTRAINT "product_images_color_id_product_colors_id_fk";
--> statement-breakpoint
ALTER TABLE "product_variants" DROP CONSTRAINT "product_variants_color_id_product_colors_id_fk";
--> statement-breakpoint
ALTER TABLE "product_variants" DROP CONSTRAINT "product_variants_size_id_product_sizes_id_fk";
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "seller_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "seller_orders" ADD COLUMN "carrier" text;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "sku_prefix" text;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "business_type" "business_type";--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "business_reg_number" text;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "sellers" ADD COLUMN "resubmissions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "reauthenticated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_invitations" ADD CONSTRAINT "seller_invitations_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_invitations" ADD CONSTRAINT "seller_invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_invitations" ADD CONSTRAINT "seller_invitations_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_members" ADD CONSTRAINT "seller_members_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_members" ADD CONSTRAINT "seller_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_members" ADD CONSTRAINT "seller_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_quota_guards" ADD CONSTRAINT "seller_quota_guards_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inventory_movements_variant_created_idx" ON "inventory_movements" USING btree ("variant_id","created_at");--> statement-breakpoint
CREATE INDEX "inventory_movements_seller_created_idx" ON "inventory_movements" USING btree ("seller_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "seller_invitations_one_open_idx" ON "seller_invitations" USING btree ("seller_id","email") WHERE "seller_invitations"."accepted_at" IS NULL AND "seller_invitations"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "seller_members_one_owner_idx" ON "seller_members" USING btree ("seller_id") WHERE "seller_members"."role" = 'OWNER';--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_seller_created_idx" ON "audit_events" USING btree ("seller_id","created_at");--> statement-breakpoint
CREATE INDEX "order_events_seller_order_created_idx" ON "order_events" USING btree ("seller_order_id","created_at");--> statement-breakpoint
ALTER TABLE "product_colors" ADD CONSTRAINT "product_colors_product_id_uq" UNIQUE("product_id","id");--> statement-breakpoint
ALTER TABLE "product_sizes" ADD CONSTRAINT "product_sizes_product_id_uq" UNIQUE("product_id","id");--> statement-breakpoint
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_sku_prefix_unique" UNIQUE("sku_prefix");--> statement-breakpoint
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_sku_prefix_format" CHECK ("sellers"."sku_prefix" ~ '^[A-Z0-9]{2,6}$');--> statement-breakpoint
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_resubmissions_range" CHECK ("sellers"."resubmissions" BETWEEN 0 AND 3);--> statement-breakpoint

-- ===== Hand-written part (Drizzle can't generate functions, triggers, backfills or column-list foreign keys) =====
-- 4.3 step 1: one OWNER member and one quota guard per existing store, before the owner check exists
INSERT INTO "seller_members" ("seller_id", "user_id", "role") SELECT "id", "user_id", 'OWNER' FROM "sellers";--> statement-breakpoint
INSERT INTO "seller_quota_guards" ("seller_id") SELECT "id" FROM "sellers";--> statement-breakpoint
-- 4.3 step 2: SKU prefixes. Pass 1: stores with SKUs keep the part before the first hyphen, if all their product and
-- variant SKUs share one. Pass 2: stores without SKUs get one from their slug (section 7.4). Both passes in store id
-- order, so the same data always gives the same prefixes. KV is reserved for KOVA Studio (slug kova-studio).
DO $$
DECLARE
  st record;
  found text[];
  pfx text;
  base text;
  cand text;
  d int;
  reserved CONSTANT text[] := ARRAY['KV', 'KOVA', 'ADMIN', 'ADM', 'TEST', 'SYS'];
BEGIN
  FOR st IN SELECT "id", "slug" FROM "sellers" ORDER BY "id" LOOP
    SELECT array_agg(DISTINCT CASE WHEN position('-' IN x.sku) > 0 THEN split_part(x.sku, '-', 1) END)
      INTO found
      FROM (SELECT p."sku" FROM "products" p WHERE p."seller_id" = st."id" AND p."sku" IS NOT NULL
            UNION ALL
            SELECT v."sku" FROM "product_variants" v JOIN "products" p ON p."id" = v."product_id"
             WHERE p."seller_id" = st."id") x;
    CONTINUE WHEN found IS NULL;
    IF array_length(found, 1) <> 1 OR found[1] IS NULL THEN
      RAISE EXCEPTION 'SKU prefix backfill: store % (%) has SKUs with different or missing prefixes: %; map it explicitly',
        st."slug", st."id", array_to_string(found, ', ', '(none)');
    END IF;
    pfx := found[1];
    IF pfx !~ '^[A-Z0-9]{2,6}$' THEN
      RAISE EXCEPTION 'SKU prefix backfill: store % has SKU prefix % which is not 2 to 6 upper-case letters or digits', st."slug", pfx;
    END IF;
    IF pfx = ANY (reserved) AND NOT (pfx = 'KV' AND st."slug" = 'kova-studio') THEN
      RAISE EXCEPTION 'SKU prefix backfill: store % uses reserved prefix %', st."slug", pfx;
    END IF;
    IF EXISTS (SELECT 1 FROM "sellers" WHERE "sku_prefix" = pfx) THEN
      RAISE EXCEPTION 'SKU prefix backfill: prefix % is used by more than one store (latest: %)', pfx, st."slug";
    END IF;
    UPDATE "sellers" SET "sku_prefix" = pfx WHERE "id" = st."id";
  END LOOP;

  FOR st IN SELECT "id", "slug" FROM "sellers" WHERE "sku_prefix" IS NULL ORDER BY "id" LOOP
    base := upper(regexp_replace(st."slug", '[^A-Za-z0-9]', '', 'g'));
    pfx := NULL;
    cand := left(base, 4);
    IF length(cand) >= 2 AND NOT cand = ANY (reserved)
       AND NOT EXISTS (SELECT 1 FROM "sellers" WHERE "sku_prefix" = cand) THEN
      pfx := cand;
    END IF;
    IF pfx IS NULL AND length(left(base, 3)) >= 1 THEN
      FOR d IN 2..9 LOOP
        cand := left(base, 3) || d;
        IF length(cand) >= 2 AND NOT cand = ANY (reserved)
           AND NOT EXISTS (SELECT 1 FROM "sellers" WHERE "sku_prefix" = cand) THEN
          pfx := cand;
          EXIT;
        END IF;
      END LOOP;
    END IF;
    IF pfx IS NULL THEN
      RAISE EXCEPTION 'SKU prefix backfill: no free prefix for store % (%); map it explicitly', st."slug", st."id";
    END IF;
    UPDATE "sellers" SET "sku_prefix" = pfx WHERE "id" = st."id";
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "sellers" ALTER COLUMN "sku_prefix" SET NOT NULL;--> statement-breakpoint
-- 4.3 step 3: one OPENING movement per variant with stock, so the ledger adds up from day one
INSERT INTO "inventory_movements" ("variant_id", "seller_id", "delta", "stock_after", "reason")
SELECT v."id", p."seller_id", v."stock", v."stock", 'OPENING'
  FROM "product_variants" v JOIN "products" p ON p."id" = v."product_id"
 WHERE v."stock" > 0
 ORDER BY v."id";--> statement-breakpoint
-- 4.3 step 4: no variant or image may point at another product's colour or size; then the composite keys (4.2)
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(x.what, '; ') INTO bad FROM (
    SELECT format('variant %s colour %s', v."id", v."color_id") AS what FROM "product_variants" v
     WHERE v."color_id" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "product_colors" c WHERE c."id" = v."color_id" AND c."product_id" = v."product_id")
    UNION ALL
    SELECT format('variant %s size %s', v."id", v."size_id") FROM "product_variants" v
     WHERE v."size_id" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "product_sizes" z WHERE z."id" = v."size_id" AND z."product_id" = v."product_id")
    UNION ALL
    SELECT format('image %s colour %s', i."id", i."color_id") FROM "product_images" i
     WHERE i."color_id" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "product_colors" c WHERE c."id" = i."color_id" AND c."product_id" = i."product_id")
  ) x;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'These rows use another product''s colour or size; fix them first: %', bad;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_color_same_product_fk"
  FOREIGN KEY ("product_id", "color_id") REFERENCES "public"."product_colors" ("product_id", "id") ON DELETE SET NULL ("color_id");--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_size_same_product_fk"
  FOREIGN KEY ("product_id", "size_id") REFERENCES "public"."product_sizes" ("product_id", "id") ON DELETE SET NULL ("size_id");--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_color_same_product_fk"
  FOREIGN KEY ("product_id", "color_id") REFERENCES "public"."product_colors" ("product_id", "id") ON DELETE SET NULL ("color_id");--> statement-breakpoint
-- 4.1 / 5.3a: every store has exactly one OWNER member and it is sellers.user_id, checked at commit
CREATE FUNCTION check_seller_owner(p_seller uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE owner_user uuid; n int; member_user uuid;
BEGIN
  SELECT "user_id" INTO owner_user FROM "sellers" WHERE "id" = p_seller;
  IF NOT FOUND THEN RETURN; END IF;  -- the store was deleted in the same transaction
  SELECT count(*), (array_agg("user_id"))[1] INTO n, member_user
    FROM "seller_members" WHERE "seller_id" = p_seller AND "role" = 'OWNER';
  IF n <> 1 THEN
    RAISE EXCEPTION 'store % must have exactly one OWNER member (found %)', p_seller, n USING ERRCODE = '23514';
  END IF;
  IF member_user <> owner_user THEN
    RAISE EXCEPTION 'store %: the OWNER member is not sellers.user_id', p_seller USING ERRCODE = '23514';
  END IF;
END $$;--> statement-breakpoint
CREATE FUNCTION trg_seller_owner_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'sellers' THEN
    PERFORM check_seller_owner(NEW."id");
  ELSE
    IF TG_OP IN ('INSERT', 'UPDATE') THEN PERFORM check_seller_owner(NEW."seller_id"); END IF;
    IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD."seller_id" IS DISTINCT FROM NEW."seller_id") THEN
      PERFORM check_seller_owner(OLD."seller_id");
    END IF;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "seller_owner_check"
  AFTER INSERT OR UPDATE OF "user_id" ON "sellers"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_seller_owner_check();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "seller_owner_check"
  AFTER INSERT OR UPDATE OR DELETE ON "seller_members"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_seller_owner_check();--> statement-breakpoint
-- 5.1 rule 7 (D8): ADMIN accounts are never store members. Both triggers serialize on the user row lock:
-- the member trigger locks it FOR UPDATE before reading the role; a promotion's UPDATE already holds it.
CREATE FUNCTION trg_seller_members_no_admin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r "role";
BEGIN
  SELECT u."role" INTO r FROM "users" u WHERE u."id" = NEW."user_id" FOR UPDATE;
  IF r = 'ADMIN' THEN
    RAISE EXCEPTION 'ADMIN accounts cannot be store members (D8)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "seller_members_no_admin"
  BEFORE INSERT OR UPDATE OF "user_id" ON "seller_members"
  FOR EACH ROW EXECUTE FUNCTION trg_seller_members_no_admin();--> statement-breakpoint
CREATE FUNCTION trg_users_admin_not_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."role" = 'ADMIN' AND EXISTS (SELECT 1 FROM "seller_members" m WHERE m."user_id" = NEW."id") THEN
    RAISE EXCEPTION 'a store member cannot become an ADMIN account (D8)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "users_admin_not_member"
  BEFORE UPDATE OF "role" ON "users"
  FOR EACH ROW EXECUTE FUNCTION trg_users_admin_not_member();--> statement-breakpoint
-- 7.1: a product never moves to another store
CREATE FUNCTION trg_products_seller_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."seller_id" IS DISTINCT FROM OLD."seller_id" THEN
    RAISE EXCEPTION 'a product cannot move to another store' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "products_seller_fixed"
  BEFORE UPDATE OF "seller_id" ON "products"
  FOR EACH ROW EXECUTE FUNCTION trg_products_seller_fixed();--> statement-breakpoint
-- 4.1: ledger rows belong to the variant's own store, are never changed or removed, and the table is never truncated
-- except by a member of the test-only role (created only by tests/globalSetup.ts, never by a migration or roles.sql)
CREATE FUNCTION trg_inventory_movements_store() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE variant_store uuid;
BEGIN
  SELECT p."seller_id" INTO variant_store
    FROM "product_variants" v JOIN "products" p ON p."id" = v."product_id"
   WHERE v."id" = NEW."variant_id";
  IF variant_store IS DISTINCT FROM NEW."seller_id" THEN
    RAISE EXCEPTION 'inventory movement store does not match the variant''s store' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "inventory_movements_store"
  BEFORE INSERT ON "inventory_movements"
  FOR EACH ROW EXECUTE FUNCTION trg_inventory_movements_store();--> statement-breakpoint
CREATE FUNCTION trg_inventory_movements_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inventory_movements is append-only: % refused; add a CORRECTION row instead', TG_OP;
END $$;--> statement-breakpoint
CREATE TRIGGER "inventory_movements_append_only"
  BEFORE UPDATE OR DELETE ON "inventory_movements"
  FOR EACH ROW EXECUTE FUNCTION trg_inventory_movements_append_only();--> statement-breakpoint
CREATE FUNCTION trg_inventory_movements_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kova_test_reset') THEN
    IF pg_has_role(current_user, 'kova_test_reset', 'MEMBER') THEN
      RETURN NULL;
    END IF;
  END IF;
  RAISE EXCEPTION 'inventory_movements cannot be truncated';
END $$;--> statement-breakpoint
CREATE TRIGGER "inventory_movements_no_truncate"
  BEFORE TRUNCATE ON "inventory_movements"
  FOR EACH STATEMENT EXECUTE FUNCTION trg_inventory_movements_no_truncate();--> statement-breakpoint
-- 5.3a: check every existing store once now that the owner check exists
DO $$
DECLARE st record;
BEGIN
  FOR st IN SELECT "id" FROM "sellers" ORDER BY "id" LOOP
    PERFORM check_seller_owner(st."id");
  END LOOP;
END $$;
