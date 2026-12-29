import { sql } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { auditTx, type AuditActor } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import { withTxRetry } from '../../shared/txRetry.js';
import type { Role } from '../auth/jwt.js';
import { generatedSkuPrefixes, isReservedStoreName, isUsableSkuPrefix, slugify } from './names.js';
import { APPLICATION_EDIT_STATUSES } from './permissions.js';
import { assertImageUrl } from './image-url.js';
import type { UpdateStoreBody } from './products.schemas.js';
import { STORE_QUOTAS } from './quotas.js';
import type { CreateApplicationBody, UpdateApplicationBody } from './seller.schemas.js';
import { adminNotAllowed, findMembership, lockStoreForWrite, noStore, PROFILE_EDIT_STATUSES, type StoreContext } from './store-context.js';

/** Most applications and resubmissions a store can make before an admin reopen (3.1) */
export const MAX_RESUBMISSIONS = 3;
/** Full transaction retries when a generated SKU prefix is taken by a parallel application (7.4) */
export const SKU_PREFIX_ATTEMPTS = 5;

/** Seller lifecycle emails (9.2). Each is inserted in the same transaction as its change. */
export type SellerEmailType =
  | 'seller.application_received' | 'seller.approved' | 'seller.rejected' | 'seller.suspended' | 'seller.reinstated'
  | 'seller.reopened';

export async function enqueueSellerEmail(tx: Tx, type: SellerEmailType, sellerId: string, payload: Record<string, unknown> = {}) {
  await tx.insert(s.outboxEvents).values({ type, aggregateId: sellerId, payload: { sellerId, ...payload } });
}

/** The PostgreSQL error under a Drizzle error, if any */
export function pgError(e: unknown): { code?: string; constraint?: string; message?: string } {
  const err = e as { code?: string; constraint?: string; message?: string; cause?: unknown };
  if (err?.code) return err;
  const cause = err?.cause as { code?: string; constraint?: string; message?: string } | undefined;
  return cause?.code ? cause : {};
}

const applicationsClosed = () =>
  new AppError(503, 'SELLER_APPLICATIONS_CLOSED', 'KOVA is not accepting new seller applications at the moment. Please check back later.');
const alreadyInStore = () => new AppError(409, 'ALREADY_IN_STORE', 'Your account already belongs to a store.');
const nameTaken = () => new AppError(409, 'STORE_NAME_TAKEN', 'A store with this name already exists. Choose another name.', { storeName: 'This name is taken.' });
const nameReserved = () => new AppError(422, 'STORE_NAME_RESERVED', 'This store name is reserved. Choose another name.', { storeName: 'This name is reserved.' });
const prefixTaken = (suggestions: string[]) =>
  new AppError(409, 'SKU_PREFIX_TAKEN', suggestions.length
    ? 'This SKU prefix is not available. Choose one of the suggestions, or leave it empty.'
    : 'We could not find a free SKU prefix for this store name. Please suggest one (2 to 6 letters or digits).',
  ).with({ suggestions });

/** Name and slug checks shared by create and edit. Returns the slug. */
async function checkStoreName(tx: Tx, storeName: string, exceptSellerId: string | null): Promise<string> {
  const slug = slugify(storeName);
  if (!slug || isReservedStoreName(storeName) || isReservedStoreName(slug)) throw nameReserved();
  const { rows } = await tx.execute(sql`
    SELECT 1 FROM sellers
    WHERE (lower(store_name) = lower(${storeName}) OR slug = ${slug})
      AND (${exceptSellerId}::uuid IS NULL OR id <> ${exceptSellerId}::uuid)
    LIMIT 1`);
  if (rows.length) throw nameTaken();
  return slug;
}

async function freePrefixes(tx: Tx, candidates: string[]): Promise<string[]> {
  if (!candidates.length) return [];
  const { rows } = await tx.execute<{ sku_prefix: string }>(
    sql`SELECT sku_prefix FROM sellers WHERE sku_prefix IN (${sql.join(candidates.map((c) => sql`${c}`), sql`, `)})`);
  const taken = new Set(rows.map((r) => r.sku_prefix));
  return candidates.filter((c) => !taken.has(c));
}

export type ApplicantContext = { userId: string; role: Role };
export type ApplicationHooks = {
  /** Tests only: runs inside the transaction after the prefix is chosen, before the insert */
  afterPrefixChosen?: (prefix: string, attempt: number) => Promise<void>;
  /** Tests only: runs after every write of the transaction, before commit (a throw rolls everything back) */
  beforeCommit?: () => Promise<void>;
  /** Tests only: transaction attempts for deadlocks and lock timeouts */
  attempts?: number;
};

/**
 * POST /seller/application (6.1, 5.4, 7.4). Checks, in this order: not an ADMIN account (D8), not already a member,
 * applications open. Then one transaction: the store (PENDING), its OWNER member, its quota guard row, the audit row
 * and the email, store first (5.3a). A generated SKU prefix taken by a parallel application is retried in a new
 * transaction, at most 5 attempts; a seller-suggested prefix is never retried. Inside each of those rounds, withTxRetry
 * repeats the transaction for a deadlock or lock timeout.
 */
export async function createApplication(
  applicant: ApplicantContext,
  actor: AuditActor,
  body: CreateApplicationBody,
  open: boolean,
  hooks: ApplicationHooks = {},
) {
  if (applicant.role === 'ADMIN') throw adminNotAllowed();
  if (await findMembership(applicant.userId)) throw alreadyInStore();
  if (!open) throw applicationsClosed();

  for (let attempt = 1; attempt <= SKU_PREFIX_ATTEMPTS; attempt++) {
    try {
      const sellerId = await withTxRetry(async (tx) => {
        const slug = await checkStoreName(tx, body.storeName, null);
        let prefix: string;
        if (body.skuPrefix) {
          const suggestions = (await freePrefixes(tx, generatedSkuPrefixes(slug))).slice(0, 3);
          if (!isUsableSkuPrefix(body.skuPrefix) || !(await freePrefixes(tx, [body.skuPrefix])).length) throw prefixTaken(suggestions);
          prefix = body.skuPrefix;
        } else {
          const free = await freePrefixes(tx, generatedSkuPrefixes(slug));
          if (!free.length) throw prefixTaken([]);
          prefix = free[0];
        }
        await hooks.afterPrefixChosen?.(prefix, attempt);
        const [store] = await tx.insert(s.sellers).values({
          userId: applicant.userId,
          storeName: body.storeName,
          slug,
          description: body.description,
          contactEmail: body.contactEmail,
          contactPhone: body.contactPhone,
          businessCity: body.city,
          businessState: body.state,
          businessType: body.businessType,
          businessRegNumber: body.registrationNumber ?? null,
          skuPrefix: prefix,
          status: 'PENDING',
          termsAcceptedAt: sql`clock_timestamp()`,
          submittedAt: sql`clock_timestamp()`,
        }).returning({ id: s.sellers.id });
        // The D8 trigger locks the users row here, last in the lock order (5.1 rule 7)
        await tx.insert(s.sellerMembers).values({ sellerId: store.id, userId: applicant.userId, role: 'OWNER', addedBy: applicant.userId });
        await tx.insert(s.sellerQuotaGuards).values({ sellerId: store.id });
        await auditTx(tx, 'seller_applied', { ...actor, sellerId: store.id, meta: { skuPrefix: prefix } });
        await enqueueSellerEmail(tx, 'seller.application_received', store.id, { resubmission: 0 });
        await hooks.beforeCommit?.();
        return store.id;
      }, { label: 'seller.apply', attempts: hooks.attempts });
      return getApplication({ sellerId, userId: applicant.userId });
    } catch (e) {
      const pg = pgError(e);
      if (pg.code === '23505') {
        if (pg.constraint === 'sellers_sku_prefix_unique') {
          if (body.skuPrefix) {
            const suggestions = await db.transaction(async (tx) => (await freePrefixes(tx, generatedSkuPrefixes(slugify(body.storeName)))).slice(0, 3));
            throw prefixTaken(suggestions);
          }
          continue; // a parallel application took the generated prefix: run again from the start
        }
        if (pg.constraint === 'sellers_slug_unique') throw nameTaken();
        if (pg.constraint === 'sellers_user_id_unique' || pg.constraint === 'seller_members_user_id_unique') throw alreadyInStore();
      }
      if (pg.code === '23514' && pg.message?.includes('(D8)')) throw adminNotAllowed();
      throw e;
    }
  }
  throw prefixTaken([]);
}

export type ApplicationView = {
  sellerId: string; storeName: string; slug: string; status: string; statusReason: string | null; resubmissions: number;
  businessType: string | null; registrationNumber: string | null; city: string; state: string; contactEmail: string;
  contactPhone: string; description: string | null; skuPrefix: string; termsAcceptedAt: string | null;
  submittedAt: string | null; reviewedAt: string | null; approvedAt: string | null; role: string;
  resubmissionsLeft: number | null;
};

/** The application as its members see it (GET /seller/application) */
export async function getApplication(store: Pick<StoreContext, 'sellerId' | 'userId'>): Promise<ApplicationView> {
  const { rows } = await db.execute<Omit<ApplicationView, 'resubmissionsLeft'>>(sql`
    SELECT s.id AS "sellerId", s.store_name AS "storeName", s.slug, s.status, s.status_reason AS "statusReason",
           s.resubmissions, s.business_type AS "businessType", s.business_reg_number AS "registrationNumber",
           s.business_city AS city, s.business_state AS state, s.contact_email AS "contactEmail",
           s.contact_phone AS "contactPhone", s.description, s.sku_prefix AS "skuPrefix",
           s.terms_accepted_at AS "termsAcceptedAt", s.submitted_at AS "submittedAt", s.reviewed_at AS "reviewedAt",
           s.approved_at AS "approvedAt", m.role
    FROM sellers s JOIN seller_members m ON m.seller_id = s.id AND m.user_id = ${store.userId}
    WHERE s.id = ${store.sellerId}`);
  const row = rows[0];
  if (!row) throw noStore();
  const resubmissions = Number(row.resubmissions);
  return { ...row, resubmissionsLeft: row.status === 'REJECTED' ? Math.max(0, MAX_RESUBMISSIONS - resubmissions) : null };
}

export type WriteHooks = {
  /** Tests only: runs inside the transaction after the store and member locks and the re-check */
  afterLock?: () => Promise<void>;
  /** Tests only: runs after every write of the transaction, before commit (a throw rolls everything back) */
  beforeCommit?: () => Promise<void>;
  /** Tests only: transaction attempts (1 = no retry, so a wrong lock is not hidden) */
  attempts?: number;
};

const fieldColumns = {
  storeName: 'storeName', businessType: 'businessType', registrationNumber: 'businessRegNumber', city: 'businessCity',
  state: 'businessState', contactEmail: 'contactEmail', contactPhone: 'contactPhone', description: 'description',
} as const satisfies Record<keyof UpdateApplicationBody, keyof typeof s.sellers.$inferSelect>;

/**
 * PATCH /seller/application: PENDING or REJECTED only (3.2). The audit row lists changed field names only; seller text
 * is never copied into audit rows (9.1). An edit that changes nothing writes nothing.
 */
export async function updateApplication(store: StoreContext, actor: AuditActor, body: UpdateApplicationBody, hooks: WriteHooks = {}) {
  await withTxRetry(async (tx) => {
    // FOR UPDATE, because this transaction updates the store row. Two edits holding FOR SHARE would deadlock on the update.
    await lockStoreForWrite(tx, store, 'application.write', { statuses: APPLICATION_EDIT_STATUSES, storeLock: 'update' });
    await hooks.afterLock?.();
    const [current] = await tx.select().from(s.sellers).where(sql`${s.sellers.id} = ${store.sellerId}`);
    const changes: Partial<typeof s.sellers.$inferInsert> = {};
    const changed: string[] = [];
    for (const [field, column] of Object.entries(fieldColumns) as [keyof UpdateApplicationBody, keyof typeof current][]) {
      const next = body[field];
      if (next === undefined) continue;
      if ((current[column] ?? null) === (next ?? null)) continue;
      (changes as Record<string, unknown>)[column] = next;
      changed.push(field);
    }
    if (!changed.length) return;
    if (changes.storeName !== undefined) changes.slug = await checkStoreName(tx, changes.storeName, store.sellerId);
    try {
      await tx.update(s.sellers).set({ ...changes, updatedAt: sql`clock_timestamp()` }).where(sql`${s.sellers.id} = ${store.sellerId}`);
    } catch (e) {
      if (pgError(e).constraint === 'sellers_slug_unique') throw nameTaken();
      throw e;
    }
    await auditTx(tx, 'seller_application_updated', { ...actor, sellerId: store.sellerId, meta: { fields: changed } });
    await hooks.beforeCommit?.();
  }, { label: 'seller.application.update', attempts: hooks.attempts });
  return getApplication(store);
}

/**
 * POST /seller/application/resubmit: REJECTED -> PENDING, at most 3 times. Locks the store row FOR UPDATE (a status
 * change), so parallel requests cannot pass the limit (6.7a).
 */
export async function resubmitApplication(store: StoreContext, actor: AuditActor, open: boolean, hooks: WriteHooks = {}) {
  if (!open) throw applicationsClosed();
  await withTxRetry(async (tx) => {
    await lockStoreForWrite(tx, store, 'application.write', { statuses: ['REJECTED'], storeLock: 'update' });
    await hooks.afterLock?.();
    const { rows } = await tx.execute<{ resubmissions: number }>(sql`SELECT resubmissions FROM sellers WHERE id = ${store.sellerId}`);
    const used = Number(rows[0].resubmissions);
    if (used >= MAX_RESUBMISSIONS) {
      throw new AppError(409, 'RESUBMISSION_LIMIT', 'This application has been resubmitted 3 times. Contact KOVA support to have it reopened.');
    }
    await tx.update(s.sellers).set({
      status: 'PENDING', resubmissions: used + 1, statusReason: null,
      submittedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()`,
    }).where(sql`${s.sellers.id} = ${store.sellerId}`);
    await auditTx(tx, 'seller_resubmitted', { ...actor, sellerId: store.sellerId, meta: { resubmission: used + 1 } });
    await enqueueSellerEmail(tx, 'seller.application_received', store.sellerId, { resubmission: used + 1 });
    await hooks.beforeCommit?.();
  }, { label: 'seller.application.resubmit', attempts: hooks.attempts });
  return getApplication(store);
}

/** GET /seller/store (6.1): profile, status, commission rate, SKU prefix, quotas used */
export async function getStore(store: StoreContext) {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    SELECT s.id AS "sellerId", s.store_name AS "storeName", s.slug, s.description, s.logo_url AS "logoUrl",
           s.contact_email AS "contactEmail", s.contact_phone AS "contactPhone", s.business_city AS city,
           s.business_state AS state, s.status, s.status_reason AS "statusReason", s.commission_bps AS "commissionBps",
           s.sku_prefix AS "skuPrefix", s.low_stock_threshold AS "lowStockThreshold", s.approved_at AS "approvedAt",
           (SELECT count(*)::int FROM seller_members WHERE seller_id = s.id)
             + (SELECT count(*)::int FROM seller_invitations WHERE seller_id = s.id AND accepted_at IS NULL
                  AND revoked_at IS NULL AND expires_at > clock_timestamp()) AS members,
           (SELECT count(*)::int FROM products WHERE seller_id = s.id AND status <> 'ARCHIVED') AS products
    FROM sellers s WHERE s.id = ${store.sellerId}`);
  if (!rows[0]) throw noStore();
  const { members, products, ...profile } = rows[0];
  return { ...profile, role: store.role, quotas: {
    products: { used: products, limit: STORE_QUOTAS.products },
    membersAndInvitations: { used: members, limit: STORE_QUOTAS.membersAndInvitations },
  } };
}

/**
 * PATCH /seller/store (6.1): description, logo, contact email and phone, low-stock number, for OWNER and MANAGER, in PENDING, REJECTED
 * and APPROVED stores. The store row is locked FOR UPDATE first, because this transaction updates it. The audit row
 * lists field names only (9.1). An edit that changes nothing writes nothing.
 */
export async function updateStore(
  store: StoreContext, actor: AuditActor, body: UpdateStoreBody, imageOrigins: readonly string[], hooks: WriteHooks = {},
) {
  if (body.logoUrl) assertImageUrl(body.logoUrl, imageOrigins, 'logoUrl');
  const fresh = await withTxRetry(async (tx) => {
    const locked = await lockStoreForWrite(tx, store, 'store.profile.write', { statuses: PROFILE_EDIT_STATUSES, storeLock: 'update' });
    await hooks.afterLock?.();
    const [current] = await tx.select().from(s.sellers).where(sql`${s.sellers.id} = ${store.sellerId}`);
    const fields = (['description', 'logoUrl', 'contactEmail', 'contactPhone', 'lowStockThreshold'] as const)
      .filter((f) => body[f] !== undefined && body[f] !== current[f]);
    if (!fields.length) return locked;
    await tx.update(s.sellers).set({ ...Object.fromEntries(fields.map((f) => [f, body[f]])), updatedAt: sql`clock_timestamp()` })
      .where(sql`${s.sellers.id} = ${store.sellerId}`);
    await auditTx(tx, 'seller_profile_updated', { ...actor, sellerId: store.sellerId, meta: { fields } });
    await hooks.beforeCommit?.();
    return locked;
  }, { label: 'seller.store.update', attempts: hooks.attempts });
  return getStore(fresh);
}
