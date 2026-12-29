import type { RequestHandler, Response } from 'express';
import { sql, type SQL } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import { authOf } from '../../middleware/auth.js';
import { AppError } from '../../shared/errors.js';
import { roleAllows, type Permission, type StoreRole, type StoreStatus } from './permissions.js';

/**
 * Store context (seller portal 5.1 and 5.2). The store always comes from the signed-in user's membership, read from
 * the database on every request; no seller route takes a store id. Writes check again under a lock (rule 4).
 */
export type StoreContext = { sellerId: string; userId: string; role: StoreRole; status: StoreStatus };

export const storeOf = (res: Response) => res.locals.store as StoreContext;

export const adminNotAllowed = () =>
  new AppError(403, 'ADMIN_ACCOUNT_NOT_ALLOWED', 'Admin accounts cannot hold a store. Use a separate account to sell.');
export const noStore = () => new AppError(404, 'NO_STORE', 'You are not a member of a store.');

const statusMessage: Record<StoreStatus, string> = {
  PENDING: 'Your store application is waiting for review.',
  REJECTED: 'Your store application was not approved.',
  APPROVED: 'Your store is approved.',
  SUSPENDED: 'Your store is suspended.',
  CLOSED: 'Your store is closed.',
};
export const statusNotAllowed = (status: StoreStatus) =>
  new AppError(409, 'STORE_STATUS_NOT_ALLOWED', `${statusMessage[status]} This action is not available now.`).with({ storeStatus: status });

/** Membership plus store for one user: 0 or 1 row (a user belongs to at most one store) */
export async function findMembership(userId: string): Promise<StoreContext | null> {
  const { rows } = await db.execute<{ sellerId: string; role: StoreRole; status: StoreStatus }>(sql`
    SELECT m.seller_id AS "sellerId", m.role, s.status
    FROM seller_members m JOIN sellers s ON s.id = m.seller_id
    WHERE m.user_id = ${userId}`);
  return rows[0] ? { ...rows[0], userId } : null;
}

/**
 * After requireAuth. ADMIN accounts are refused before any lookup, even if a membership row exists (D8). Sets
 * res.locals.store. Named so the route-table test (S1) can find it on every seller route.
 */
export const loadStoreContext: RequestHandler = async (_req, res, next) => {
  try {
    const auth = authOf(res);
    if (auth.role === 'ADMIN') return next(adminNotAllowed());
    const store = await findMembership(auth.userId);
    if (!store) return next(noStore());
    res.locals.store = store;
    next();
  } catch (err) {
    next(err);
  }
};
Object.defineProperty(loadStoreContext, 'name', { value: 'loadStoreContext' });

type PermissionGuard = RequestHandler & { permission: Permission | readonly Permission[]; statuses: readonly StoreStatus[] | null };

export const permissionDenied = () => new AppError(403, 'STORE_PERMISSION_DENIED', 'Your role in this store does not allow this.');

/**
 * Role check (5.3, 403) then store status check (3.2, 409). `statuses` null means every status. Tagged with its
 * permission so the S2 tests can read the route table. With a list, the caller needs at least ONE of the permissions:
 * used when the body decides which one applies, and the handler then checks every field sent (PATCH variant, 5.3).
 */
export function requireStorePermission(permission: Permission | readonly Permission[], statuses: readonly StoreStatus[] | null = null): PermissionGuard {
  const guard: RequestHandler = (_req, res, next) => {
    const store = storeOf(res);
    if (!store) return next(noStore());
    if (![permission].flat().some((p) => roleAllows(store.role, p as Permission))) return next(permissionDenied());
    if (statuses && !statuses.includes(store.status)) return next(statusNotAllowed(store.status));
    next();
  };
  Object.defineProperty(guard, 'name', { value: 'requireStorePermission' });
  return Object.assign(guard, { permission, statuses });
}

/**
 * Write re-check (5.1 rule 4, lock order section 8: sellers 6, then seller_members 6b). Locks the store row (FOR SHARE,
 * or FOR UPDATE when the transaction will update the store row itself; never FOR SHARE first and then an update, which
 * can deadlock) and the caller's member row FOR SHARE, then checks membership, role and status again. A suspension or
 * member removal that committed after the guard ran is seen here and the write is refused. With a list, the caller
 * needs ALL of the permissions.
 */
export async function lockStoreForWrite(
  tx: Tx,
  store: Pick<StoreContext, 'sellerId' | 'userId'>,
  permission: Permission | readonly Permission[],
  opts: { statuses?: readonly StoreStatus[]; storeLock?: 'share' | 'update' } = {},
): Promise<StoreContext> {
  const lock = opts.storeLock === 'update' ? sql`FOR UPDATE` : sql`FOR SHARE`;
  const { rows: sellerRows } = await tx.execute<{ status: StoreStatus }>(
    sql`SELECT status FROM sellers WHERE id = ${store.sellerId} ${lock}`);
  if (!sellerRows[0]) throw noStore();
  const { rows: memberRows } = await tx.execute<{ role: StoreRole }>(
    sql`SELECT role FROM seller_members WHERE seller_id = ${store.sellerId} AND user_id = ${store.userId} FOR SHARE`);
  if (!memberRows[0]) throw noStore();
  const fresh: StoreContext = { sellerId: store.sellerId, userId: store.userId, role: memberRows[0].role, status: sellerRows[0].status };
  if (![permission].flat().every((p) => roleAllows(fresh.role, p as Permission))) throw permissionDenied();
  if (opts.statuses && !opts.statuses.includes(fresh.status)) throw statusNotAllowed(fresh.status);
  return fresh;
}

// ---- Products (build step 3) ----

export type ProductStatus = 'DRAFT' | 'PENDING_REVIEW' | 'ACTIVE' | 'REJECTED' | 'ARCHIVED';

const DRAFT_WORK: readonly StoreStatus[] = ['PENDING', 'REJECTED', 'APPROVED'];
const LIVE_WORK: readonly StoreStatus[] = ['APPROVED'];

/**
 * What can be done to a product, by its status and by the store's status (3.2 and 3.4, with the owner's decisions of
 * 2026-12-28: M1-B, M2-A, Q7b-A). A status that is not listed is refused. The only place this is written; the route
 * check and the check under the locks both use it.
 */
export const PRODUCT_OPS = {
  /** Content and images (D4 Option A on ACTIVE), prices, variant on/off */
  edit: { DRAFT: DRAFT_WORK, REJECTED: DRAFT_WORK, ACTIVE: LIVE_WORK },
  /** Colours, sizes and new variants (M1-B on ACTIVE: a new variant starts switched off) */
  parts: { DRAFT: DRAFT_WORK, REJECTED: DRAFT_WORK, ACTIVE: LIVE_WORK },
  /** Model and variant SKUs (Q7b-A) */
  sku: { DRAFT: DRAFT_WORK, REJECTED: DRAFT_WORK },
  /** Stock adjustments. While waiting for review too (step 4, Q2-A): stock is not something the review looks at */
  stock: { DRAFT: DRAFT_WORK, REJECTED: DRAFT_WORK, PENDING_REVIEW: LIVE_WORK, ACTIVE: LIVE_WORK },
  submit: { DRAFT: LIVE_WORK, REJECTED: LIVE_WORK },
  withdraw: { PENDING_REVIEW: LIVE_WORK },
  /** M2-A: DRAFT and REJECTED too */
  archive: { DRAFT: DRAFT_WORK, REJECTED: DRAFT_WORK, ACTIVE: LIVE_WORK },
  restore: { ARCHIVED: LIVE_WORK },
} as const satisfies Record<string, Partial<Record<ProductStatus, readonly StoreStatus[]>>>;
export type ProductOp = keyof typeof PRODUCT_OPS;

const statusText: Record<ProductStatus, string> = {
  DRAFT: 'a draft', PENDING_REVIEW: 'waiting for review', ACTIVE: 'live', REJECTED: 'not approved', ARCHIVED: 'archived',
};
export const productStatusNotAllowed = (status: ProductStatus) =>
  new AppError(409, 'PRODUCT_STATUS_NOT_ALLOWED', `This product is ${statusText[status]}. This action is not available now.`)
    .with({ productStatus: status });

/** Store statuses in which the store profile and drafts can be edited (3.2) */
export const PROFILE_EDIT_STATUSES = DRAFT_WORK;
/** Store statuses for submit, withdraw and restore (3.2) */
export const LIVE_STATUSES = LIVE_WORK;

/** Product status first, then the store status that this product status needs. Throws 409. */
export function assertProductOp(op: ProductOp, productStatus: ProductStatus, storeStatus: StoreStatus): void {
  const stores = (PRODUCT_OPS[op] as Partial<Record<ProductStatus, readonly StoreStatus[]>>)[productStatus];
  if (!stores) throw productStatusNotAllowed(productStatus);
  if (!stores.includes(storeStatus)) throw statusNotAllowed(storeStatus);
}

export type ProductRef = { id: string; status: ProductStatus };
export const productOf = (res: Response) => res.locals.product as ProductRef;

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/**
 * Store scoping for resource lookups (5.1 rule 2): a row of another store is answered exactly like a missing row
 * (404, never 403), so ids cannot be probed. Every seller resource lookup goes through a scoped query like this one.
 */
export async function findStoreProduct(
  exec: Pick<Tx, 'execute'>,
  sellerId: string,
  productId: string,
  lock: 'none' | 'share' | 'update' = 'none',
): Promise<ProductRef> {
  const suffix = lock === 'update' ? sql`FOR UPDATE` : lock === 'share' ? sql`FOR SHARE` : sql``;
  if (!isUuid(productId)) throw AppError.notFound('Product');
  const { rows } = await exec.execute<ProductRef>(
    sql`SELECT id, status FROM products WHERE id = ${productId} AND seller_id = ${sellerId} ${suffix}`);
  if (!rows[0]) throw AppError.notFound('Product');
  return rows[0];
}

const CHILDREN = {
  colorId: { table: sql`product_colors`, name: 'Colour' },
  sizeId: { table: sql`product_sizes`, name: 'Size' },
  imageId: { table: sql`product_images`, name: 'Image' },
} as const satisfies Record<string, { table: SQL; name: string }>;

/**
 * Scoped lookup in the route, before the body is validated: another store's product, an unknown id and text that is
 * not an id all get the same 404. A colour, size or image must belong to that product, or it is the same kind of 404.
 * Then the status check for the operation (409). Sets res.locals.product. The service checks it all again under locks.
 */
export function loadStoreProduct(op: ProductOp | null, child?: keyof typeof CHILDREN): RequestHandler {
  const handler: RequestHandler = async (req, res, next) => {
    try {
      const store = storeOf(res);
      const product = await findStoreProduct(db, store.sellerId, String(req.params.productId));
      if (child) {
        const id = String(req.params[child]);
        const { rows } = isUuid(id)
          ? await db.execute(sql`SELECT 1 FROM ${CHILDREN[child].table} WHERE id = ${id} AND product_id = ${product.id}`) : { rows: [] };
        if (!rows.length) throw AppError.notFound(CHILDREN[child].name);
      }
      if (op) assertProductOp(op, product.status, store.status);
      res.locals.product = product;
      next();
    } catch (err) {
      next(err);
    }
  };
  Object.defineProperty(handler, 'name', { value: 'loadStoreProduct' });
  return handler;
}

/** The same for /seller/variants/:variantId, whose product comes from the variant */
export function loadStoreVariant(op: ProductOp | null): RequestHandler {
  const handler: RequestHandler = async (req, res, next) => {
    try {
      const store = storeOf(res);
      const variantId = String(req.params.variantId);
      const { rows } = isUuid(variantId)
        ? await db.execute<ProductRef>(sql`
            SELECT p.id, p.status FROM product_variants v JOIN products p ON p.id = v.product_id
            WHERE v.id = ${variantId} AND p.seller_id = ${store.sellerId}`)
        : { rows: [] };
      if (!rows[0]) throw AppError.notFound('Variant');
      if (op) assertProductOp(op, rows[0].status, store.status);
      res.locals.product = rows[0];
      next();
    } catch (err) {
      next(err);
    }
  };
  Object.defineProperty(handler, 'name', { value: 'loadStoreVariant' });
  return handler;
}
