import { sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';

/**
 * Set products.min_price_kobo to the lowest active variant price, or 0 when no variant is active (7.2). Call it in the
 * same transaction as every price change, variant on/off and variant creation, with the product row locked FOR UPDATE.
 */
export async function recomputeMinPrice(tx: Tx, productId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE products SET updated_at = clock_timestamp(), min_price_kobo = COALESCE(
      (SELECT min(price_kobo) FROM product_variants WHERE product_id = ${productId} AND is_active), 0)
    WHERE id = ${productId}`);
}
