import type { RequestHandler, Response } from 'express';
import { sql } from 'drizzle-orm';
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

type PermissionGuard = RequestHandler & { permission: Permission; statuses: readonly StoreStatus[] | null };

/**
 * Role check (5.3, 403) then store status check (3.2, 409). `statuses` null means every status. Tagged with its
 * permission so the S2 tests can read the route table.
 */
export function requireStorePermission(permission: Permission, statuses: readonly StoreStatus[] | null = null): PermissionGuard {
  const guard: RequestHandler = (_req, res, next) => {
    const store = storeOf(res);
    if (!store) return next(noStore());
    if (!roleAllows(store.role, permission)) {
      return next(new AppError(403, 'STORE_PERMISSION_DENIED', 'Your role in this store does not allow this.'));
    }
    if (statuses && !statuses.includes(store.status)) return next(statusNotAllowed(store.status));
    next();
  };
  Object.defineProperty(guard, 'name', { value: 'requireStorePermission' });
  return Object.assign(guard, { permission, statuses });
}

/**
 * Write re-check (5.1 rule 4, lock order section 8: sellers 6, then seller_members 6b). Locks the store row (FOR SHARE,
 * or FOR UPDATE when the transaction will update the store row itself; never FOR SHARE first and then an update, which
 * can deadlock) and the caller's member row FOR SHARE, then checks membership, role and status again. A suspension or member removal that committed after the guard ran is seen here and the write is refused.
 */
export async function lockStoreForWrite(
  tx: Tx,
  store: Pick<StoreContext, 'sellerId' | 'userId'>,
  permission: Permission,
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
  if (!roleAllows(fresh.role, permission)) throw new AppError(403, 'STORE_PERMISSION_DENIED', 'Your role in this store does not allow this.');
  if (opts.statuses && !opts.statuses.includes(fresh.status)) throw statusNotAllowed(fresh.status);
  return fresh;
}

/**
 * Store scoping for resource lookups (5.1 rule 2): a row of another store is answered exactly like a missing row
 * (404, never 403), so ids cannot be probed. Every seller resource lookup goes through a scoped query like this one.
 */
export async function findStoreProduct(
  exec: Pick<Tx, 'execute'>,
  sellerId: string,
  productId: string,
  lock: 'none' | 'share' | 'update' = 'none',
): Promise<{ id: string; status: string }> {
  const suffix = lock === 'update' ? sql`FOR UPDATE` : lock === 'share' ? sql`FOR SHARE` : sql``;
  const { rows } = await exec.execute<{ id: string; status: string }>(
    sql`SELECT id, status FROM products WHERE id = ${productId} AND seller_id = ${sellerId} ${suffix}`);
  if (!rows[0]) throw AppError.notFound('Product');
  return rows[0];
}
