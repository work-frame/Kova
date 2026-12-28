import { sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { db, type Tx } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { auditTx, type AuditActor, type AuditType } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import { withTxRetry } from '../../shared/txRetry.js';
import { normalizeCacNumber } from '../seller/names.js';
import type { StoreStatus } from '../seller/permissions.js';
import { CHECKLIST_ITEMS } from '../seller/seller.schemas.js';
import { enqueueSellerEmail, MAX_RESUBMISSIONS, type SellerEmailType } from '../seller/seller.service.js';

/**
 * Admin seller review (seller portal 3.1, 3.3, 6.6). Every status change locks the store row FOR UPDATE (lock order
 * position 6), writes its audit row with auditTx and its email in the same transaction.
 */

type LockedStore = {
  id: string; userId: string; status: StoreStatus; resubmissions: number; businessType: string | null;
  businessRegNumber: string | null; contactEmail: string | null; contactPhone: string | null;
};

async function lockStore(tx: Tx, sellerId: string): Promise<LockedStore> {
  const { rows } = await tx.execute<LockedStore>(sql`
    SELECT id, user_id AS "userId", status, resubmissions, business_type AS "businessType",
           business_reg_number AS "businessRegNumber", contact_email AS "contactEmail", contact_phone AS "contactPhone"
    FROM sellers WHERE id = ${sellerId} FOR UPDATE`);
  if (!rows[0]) throw AppError.notFound('Store');
  return { ...rows[0], resubmissions: Number(rows[0].resubmissions) };
}

const wrongStatus = (status: StoreStatus, action: string) =>
  new AppError(409, 'STORE_STATUS_NOT_ALLOWED', `A ${status} store cannot be ${action}.`).with({ storeStatus: status });

export type ReviewHooks = {
  /** Tests only: runs inside the transaction right after the store row is locked */
  afterLock?: () => Promise<void>;
  /** Tests only: runs after the update, audit row and email, before commit (a throw rolls everything back) */
  beforeCommit?: () => Promise<void>;
  /** Tests only: transaction attempts (1 = no retry) */
  attempts?: number;
};

export type ReviewSettings = { regNumberRequired: boolean };

/** One status change: lock, check, update, audit, email. */
async function transition(
  sellerId: string,
  actor: AuditActor,
  hooks: ReviewHooks,
  step: (tx: Tx, store: LockedStore) => Promise<{
    set: PgUpdateSetSource<typeof s.sellers>; audit: AuditType; meta: Record<string, unknown>;
    email?: { type: SellerEmailType; payload?: Record<string, unknown> };
  }>,
) {
  await withTxRetry(async (tx) => {
    const store = await lockStore(tx, sellerId);
    await hooks.afterLock?.();
    const r = await step(tx, store);
    await tx.update(s.sellers).set({ ...r.set, updatedAt: sql`clock_timestamp()` }).where(sql`${s.sellers.id} = ${sellerId}`);
    await auditTx(tx, r.audit, { ...actor, sellerId, meta: { from: store.status, ...r.meta } });
    if (r.email) await enqueueSellerEmail(tx, r.email.type, sellerId, r.email.payload);
    await hooks.beforeCommit?.();
  }, { label: 'admin.seller.review', attempts: hooks.attempts });
  return getSeller(sellerId);
}

/**
 * Approval checklist (3.3). The admin must mark all six items; the route then checks items 2, 3 and 6 itself, so
 * approval never depends on judgement for those parts. Returns the failed items.
 */
export async function automaticChecklistFailures(tx: Tx, store: LockedStore, settings: ReviewSettings): Promise<{ failed: number[]; regNumber: 'provided' | 'not provided' }> {
  const failed: number[] = [];
  // Item 2: CAC form if given; a registered business without a number depends on SELLER_REG_NUMBER_REQUIRED (D5)
  const reg = store.businessRegNumber;
  if (!store.businessType) failed.push(2);
  else if (reg && normalizeCacNumber(reg) !== reg) failed.push(2);
  else if (!reg && store.businessType === 'REGISTERED_BUSINESS' && settings.regNumberRequired) failed.push(2);
  // Items 3 and 6 read the owner's account; the users row is the last lock (section 8)
  const { rows } = await tx.execute<{ status: string; verified: boolean }>(sql`
    SELECT status, email_verified_at IS NOT NULL AS verified FROM users WHERE id = ${store.userId} FOR SHARE`);
  const owner = rows[0];
  if (!store.contactEmail || !store.contactPhone || !owner?.verified) failed.push(3);
  if (!owner || owner.status !== 'ACTIVE' || !owner.verified) failed.push(6);
  return { failed, regNumber: reg ? 'provided' : 'not provided' };
}

export async function approveSeller(
  sellerId: string, actor: AuditActor, body: { checklist: number[]; commissionBps?: number }, settings: ReviewSettings, hooks: ReviewHooks = {},
) {
  const missing = CHECKLIST_ITEMS.filter((i) => !body.checklist.includes(i));
  if (missing.length) {
    throw new AppError(422, 'CHECKLIST_INCOMPLETE', `Check every review item first. Not checked: ${missing.join(', ')}.`,
      { checklist: `Not checked: ${missing.join(', ')}` }).with({ missing });
  }
  return transition(sellerId, actor, hooks, async (tx, store) => {
    if (store.status !== 'PENDING') throw wrongStatus(store.status, 'approved');
    const auto = await automaticChecklistFailures(tx, store, settings);
    if (auto.failed.length) {
      throw new AppError(422, 'CHECKLIST_FAILED', `This application fails review item ${auto.failed.join(', ')}. Reject it with a reason instead.`)
        .with({ failedItems: auto.failed });
    }
    const commissionBps = body.commissionBps ?? 1000;
    return {
      set: {
        status: 'APPROVED', commissionBps, approvedAt: sql`clock_timestamp()`,
        reviewedAt: sql`clock_timestamp()`, reviewedBy: actor.userId, statusReason: null,
      },
      audit: 'seller_approved',
      meta: {
        checklist: [...CHECKLIST_ITEMS], commissionBps,
        registrationNumber: auto.regNumber === 'provided' ? 'provided' : 'registration number not provided',
        regNumberRequired: settings.regNumberRequired,
      },
      email: { type: 'seller.approved' },
    };
  });
}

export async function rejectSeller(sellerId: string, actor: AuditActor, body: { reason: string; failedItems?: number[] }, hooks: ReviewHooks = {}) {
  return transition(sellerId, actor, hooks, async (_tx, store) => {
    if (store.status !== 'PENDING') throw wrongStatus(store.status, 'rejected');
    const failedItems = [...new Set(body.failedItems ?? [])].sort();
    return {
      set: { status: 'REJECTED', statusReason: body.reason, reviewedAt: sql`clock_timestamp()`, reviewedBy: actor.userId },
      audit: 'seller_rejected',
      meta: { reason: body.reason, failedItems, resubmissions: store.resubmissions },
      email: { type: 'seller.rejected', payload: { reason: body.reason, resubmissionsLeft: MAX_RESUBMISSIONS - store.resubmissions } },
    };
  });
}

export async function suspendSeller(sellerId: string, actor: AuditActor, body: { reason: string }, hooks: ReviewHooks = {}) {
  return transition(sellerId, actor, hooks, async (_tx, store) => {
    if (store.status !== 'APPROVED') throw wrongStatus(store.status, 'suspended');
    return {
      set: { status: 'SUSPENDED', statusReason: body.reason, reviewedAt: sql`clock_timestamp()`, reviewedBy: actor.userId },
      audit: 'seller_suspended', meta: { reason: body.reason },
      email: { type: 'seller.suspended', payload: { reason: body.reason } },
    };
  });
}

export async function reinstateSeller(sellerId: string, actor: AuditActor, hooks: ReviewHooks = {}) {
  return transition(sellerId, actor, hooks, async (_tx, store) => {
    if (store.status !== 'SUSPENDED') throw wrongStatus(store.status, 'reinstated');
    return {
      set: { status: 'APPROVED', statusReason: null, reviewedAt: sql`clock_timestamp()`, reviewedBy: actor.userId },
      audit: 'seller_reinstated', meta: {},
      email: { type: 'seller.reinstated' },
    };
  });
}

/**
 * Close (D3). Refused while any store order of this store is TO_FULFIL or SHIPPED, or AWAITING_PAYMENT with an
 * unexpired hold. Checked after the store row is locked FOR UPDATE; checkouts hold it FOR SHARE, so no new store order
 * can appear between the check and the commit. 9.2 lists no email for closing.
 */
export async function closeSeller(sellerId: string, actor: AuditActor, body: { reason: string }, hooks: ReviewHooks = {}) {
  return transition(sellerId, actor, hooks, async (tx, store) => {
    if (store.status === 'CLOSED') throw wrongStatus(store.status, 'closed');
    const { rows } = await tx.execute(sql`
      SELECT 1 FROM seller_orders so JOIN orders o ON o.id = so.order_id
      WHERE so.seller_id = ${sellerId}
        AND (so.status IN ('TO_FULFIL', 'SHIPPED')
             OR (so.status = 'AWAITING_PAYMENT' AND o.status = 'PENDING_PAYMENT' AND o.reserved_until > clock_timestamp()))
      LIMIT 1`);
    if (rows.length) {
      throw new AppError(409, 'STORE_HAS_OPEN_ORDERS', 'This store still has orders to fulfil, ship or that are awaiting payment. Close it once they are finished.');
    }
    return {
      set: { status: 'CLOSED', statusReason: body.reason, reviewedAt: sql`clock_timestamp()`, reviewedBy: actor.userId },
      audit: 'seller_closed', meta: { reason: body.reason, by: 'admin' },
    };
  });
}

/**
 * Reopen (3.1): only REJECTED with resubmissions = 3. Status stays REJECTED, the count goes back to 0, the reason is
 * shown to the owner. The owner must resubmit; reopen never moves the store to PENDING.
 */
export async function reopenSeller(sellerId: string, actor: AuditActor, body: { reason: string }, hooks: ReviewHooks = {}) {
  return transition(sellerId, actor, hooks, async (_tx, store) => {
    if (store.status !== 'REJECTED' || store.resubmissions !== MAX_RESUBMISSIONS) {
      throw new AppError(409, 'NOT_REOPENABLE', 'Only a rejected application that has used all 3 resubmissions can be reopened.')
        .with({ storeStatus: store.status, resubmissions: store.resubmissions });
    }
    return {
      set: { resubmissions: 0, statusReason: body.reason, reviewedAt: sql`clock_timestamp()`, reviewedBy: actor.userId },
      audit: 'seller_reopened', meta: { reason: body.reason, resubmissionsBefore: store.resubmissions },
      email: { type: 'seller.reopened', payload: { reason: body.reason } },
    };
  });
}

const sellerColumns = sql`
  s.id AS "sellerId", s.store_name AS "storeName", s.slug, s.status, s.status_reason AS "statusReason",
  s.resubmissions, s.business_type AS "businessType", s.business_reg_number AS "registrationNumber",
  s.business_city AS city, s.business_state AS state, s.contact_email AS "contactEmail", s.contact_phone AS "contactPhone",
  s.description, s.sku_prefix AS "skuPrefix", s.commission_bps AS "commissionBps", s.terms_accepted_at AS "termsAcceptedAt",
  s.submitted_at AS "submittedAt", s.reviewed_at AS "reviewedAt", s.reviewed_by AS "reviewedBy", s.approved_at AS "approvedAt",
  s.created_at AS "createdAt",
  u.id AS "ownerUserId", u.email AS "ownerEmail", u.status AS "ownerAccountStatus",
  u.email_verified_at IS NOT NULL AS "ownerEmailVerified"`;

export async function getSeller(sellerId: string) {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    SELECT ${sellerColumns}, (SELECT count(*)::int FROM seller_members WHERE seller_id = s.id) AS "memberCount"
    FROM sellers s JOIN users u ON u.id = s.user_id WHERE s.id = ${sellerId}`);
  if (!rows[0]) throw AppError.notFound('Store');
  return rows[0];
}

export async function listSellers(q: { status?: StoreStatus; page: number; pageSize: number }) {
  const where = q.status ? sql`WHERE s.status = ${q.status}` : sql``;
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    SELECT ${sellerColumns}, count(*) OVER()::int AS "totalCount"
    FROM sellers s JOIN users u ON u.id = s.user_id ${where}
    ORDER BY s.submitted_at ASC NULLS LAST, s.created_at ASC, s.id
    LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`);
  const total = Number(rows[0]?.totalCount ?? 0);
  return {
    items: rows.map(({ totalCount: _t, ...r }) => r),
    page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize),
  };
}
