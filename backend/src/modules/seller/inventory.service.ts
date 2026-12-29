import { sql } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import * as s from '../../db/schema.js';
import { auditTx, type AuditActor } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import type { ListInventoryQuery, ListMovementsQuery, StockAdjustmentBody } from './inventory.schemas.js';
import { productWrite, requestIdReused } from './products.service.js';
import { STORE_QUOTAS } from './quotas.js';
import type { WriteHooks } from './seller.service.js';
import type { StoreContext } from './store-context.js';

/** Units added by RESTOCK and RETURNED, removed by DAMAGED, either way for CORRECTION (7.3a) */
const DIRECTION: Record<StockAdjustmentBody['reason'], 1 | -1 | null> = { RESTOCK: 1, RETURNED: 1, DAMAGED: -1, CORRECTION: null };

type Numbers = { stock: number; held: number; available: number; lowStock: boolean };
/** Low means available is at or below the store's number, whatever the status of the product or variant (S1) */
const numbers = (stock: number, held: number, threshold: number): Numbers =>
  ({ stock, held, available: stock - held, lowStock: stock - held <= threshold });

/** One ledger line as sellers see it: the person's name only, never an email or a user id. System rows have no name. */
const LINE = {
  number: s.inventoryMovements.movementNo,
  delta: s.inventoryMovements.delta,
  stockAfter: s.inventoryMovements.stockAfter,
  reason: s.inventoryMovements.reason,
  note: s.inventoryMovements.note,
  createdAt: s.inventoryMovements.createdAt,
  by: sql<string | null>`CASE WHEN ${s.users.id} IS NOT NULL THEN ${s.users.firstName} || ' ' || ${s.users.lastName} END`,
};
const lines = (exec: Pick<Tx, 'select'>) => exec.select(LINE).from(s.inventoryMovements)
  .leftJoin(s.users, sql`${s.users.id} = ${s.inventoryMovements.actorUserId}`).$dynamic();

/**
 * POST /seller/variants/:variantId/stock-adjustments (7.3). Locks: store, member and product FOR SHARE, then the
 * variant FOR UPDATE. Every checkout locks the variant too, so the held units counted after that lock cannot grow
 * before this commits. Stock, ledger line and audit row are one transaction.
 *
 * `requestId` is the Idempotency-Key. A request that already succeeded is answered from its ledger line and writes
 * nothing; this is checked before expectedStock and the held units, because the stock has moved on since. A refused
 * request keeps nothing, so its key can be used again.
 */
export async function adjustStock(
  ctx: StoreContext, productId: string, variantId: string, actor: AuditActor, requestId: string, body: StockAdjustmentBody, hooks: WriteHooks = {},
) {
  const direction = DIRECTION[body.reason];
  if (direction !== null && Math.sign(body.delta) !== direction) {
    throw new AppError(422, 'ADJUSTMENT_DIRECTION_INVALID', `${body.reason} can only ${direction > 0 ? 'add' : 'remove'} units.`,
      { delta: direction > 0 ? 'Must be above 0.' : 'Must be below 0.' });
  }
  return productWrite(ctx, productId, 'stock', hooks, async ({ tx }) => {
    const { rows: [variant] } = await tx.execute<{ stock: number }>(
      sql`SELECT stock FROM product_variants WHERE id = ${variantId} AND product_id = ${productId} FOR UPDATE`);
    if (!variant) throw AppError.notFound('Variant');
    // A new statement after the lock, so it sees every hold committed while this one waited
    const { rows: [now] } = await tx.execute<{ held: number; threshold: number }>(sql`
      WITH t AS MATERIALIZED (SELECT clock_timestamp() AS at)
      SELECT (SELECT COALESCE(sum(r.quantity), 0)::int FROM stock_reservations r, t
              WHERE r.variant_id = ${variantId} AND r.status = 'ACTIVE' AND r.expires_at > t.at) AS held,
             (SELECT low_stock_threshold FROM sellers WHERE id = ${ctx.sellerId}) AS threshold`);
    const { stock } = variant;
    const { held, threshold } = now;
    const current = numbers(stock, held, threshold);

    const [earlier] = await tx.select().from(s.inventoryMovements)
      .where(sql`${s.inventoryMovements.sellerId} = ${ctx.sellerId} AND ${s.inventoryMovements.requestId} = ${requestId}`);
    if (earlier) {
      const same = earlier.variantId === variantId && earlier.delta === body.delta && earlier.reason === body.reason
        && earlier.note === body.note && earlier.actorUserId === actor.userId;
      if (!same) throw requestIdReused();
      const [movement] = await lines(tx).where(sql`${s.inventoryMovements.id} = ${earlier.id}`);
      return { variantId, ...current, repeated: true, movement };
    }

    if (body.expectedStock !== undefined && body.expectedStock !== stock) {
      throw new AppError(409, 'STOCK_CHANGED', `The stock is now ${stock}, not ${body.expectedStock}. Check it and try again.`).with(current);
    }
    const next = stock + body.delta;
    if (next < held) {
      throw new AppError(409, 'STOCK_BELOW_HELD', held > 0
        ? `Buyers have reserved ${held} of these units in unpaid orders. The stock cannot go below that.`
        : `There are only ${stock} units. The stock cannot go below 0.`).with(current);
    }
    if (next > STORE_QUOTAS.stockPerVariant) {
      throw AppError.validation({ delta: `The stock of a variant is at most ${STORE_QUOTAS.stockPerVariant.toLocaleString('en-NG')}.` });
    }

    await tx.update(s.productVariants).set({ stock: next, updatedAt: sql`clock_timestamp()` }).where(sql`${s.productVariants.id} = ${variantId}`);
    const [row] = await tx.insert(s.inventoryMovements).values({
      variantId, sellerId: ctx.sellerId, delta: body.delta, stockAfter: next, reason: body.reason, note: body.note,
      actorUserId: actor.userId, requestId, createdAt: sql`clock_timestamp()`,
    }).returning({ id: s.inventoryMovements.id });
    // The note stays in the ledger: no seller text in audit rows (9.1)
    await auditTx(tx, 'stock_adjusted', { ...actor, sellerId: ctx.sellerId, meta: {
      productId, variantId, movementId: row.id, delta: body.delta, reason: body.reason, stockBefore: stock, stockAfter: next,
    } });
    const [movement] = await lines(tx).where(sql`${s.inventoryMovements.id} = ${row.id}`);
    return { variantId, ...numbers(next, held, threshold), repeated: false, movement };
  }, { permission: ['inventory.adjust'], productLock: 'share' });
}

/**
 * GET /seller/inventory (6.4): every variant of the store with stock, held, available and low stock. The holds are
 * added up once for the whole store; calling variant_available for each row is about 20 times slower at 20,000 variants.
 * `at` is for tests, which compare both ways at one fixed time.
 */
export async function listInventory(sellerId: string, q: ListInventoryQuery, at?: Date) {
  const time = at ? sql`${at.toISOString()}::timestamptz` : sql`statement_timestamp()`;
  const like = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const from = sql`
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    JOIN sellers st ON st.id = p.seller_id
    LEFT JOIN product_colors c ON c.id = v.color_id
    LEFT JOIN product_sizes z ON z.id = v.size_id
    LEFT JOIN (SELECT r.variant_id, sum(r.quantity)::int AS held
               FROM stock_reservations r JOIN product_variants rv ON rv.id = r.variant_id JOIN products rp ON rp.id = rv.product_id
               WHERE rp.seller_id = ${sellerId} AND r.status = 'ACTIVE' AND r.expires_at > ${time}
               GROUP BY r.variant_id) h ON h.variant_id = v.id
    WHERE p.seller_id = ${sellerId}
      AND ${q.status ? sql`p.status = ${q.status}` : sql`p.status <> 'ARCHIVED'`}
      ${like ? sql`AND (p.name ILIKE ${like} OR v.sku ILIKE ${like})` : sql``}
      ${q.lowStock ? sql`AND v.stock - COALESCE(h.held, 0) <= st.low_stock_threshold` : sql``}`;
  const { rows: [{ total }] } = await db.execute<{ total: number }>(sql`SELECT count(*)::int AS total ${from}`);
  const { rows } = await db.execute<Record<string, unknown> & { stock: number; held: number; threshold: number }>(sql`
    SELECT v.id AS "variantId", p.id AS "productId", p.name AS "productName", p.status AS "productStatus", v.sku,
           c.name AS color, z.label AS size, v.is_active AS "isActive", v.stock, COALESCE(h.held, 0) AS held, st.low_stock_threshold AS threshold
    ${from}
    ORDER BY p.name, v.sku, v.id
    LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`);
  const items = rows.map(({ stock, held, threshold, ...v }) => ({ ...v, ...numbers(stock, held, threshold) }));
  return { items, page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) };
}

/** GET /seller/variants/:variantId/stock-movements: newest first by number, never by time (Q4-B) */
export async function listMovements(sellerId: string, variantId: string, q: ListMovementsQuery) {
  const mine = sql`${s.inventoryMovements.variantId} = ${variantId} AND ${s.inventoryMovements.sellerId} = ${sellerId}`;
  const total = await db.$count(s.inventoryMovements, mine);
  const items = await lines(db).where(mine).orderBy(sql`${s.inventoryMovements.movementNo} DESC`)
    .limit(q.pageSize).offset((q.page - 1) * q.pageSize);
  return { items, page: q.page, pageSize: q.pageSize, total, totalPages: Math.ceil(total / q.pageSize) };
}
