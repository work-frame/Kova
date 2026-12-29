import { z } from 'zod';
import { line, page, pageSize, productStatus } from './products.schemas.js';
import { STORE_QUOTAS } from './quotas.js';

/** Reasons a person can give (7.3a). OPENING and SALE are written by the system only, so they are refused here. */
const adjustmentReason = z.enum(['RESTOCK', 'RETURNED', 'DAMAGED', 'CORRECTION']);
const NOTE_REQUIRED: readonly string[] = ['DAMAGED', 'CORRECTION'];

/** POST /seller/variants/:variantId/stock-adjustments. The direction rule is in the service: it has its own code. */
export const stockAdjustmentBody = z.strictObject({
  delta: z.number('Enter a whole number.').int('Enter a whole number.').min(-STORE_QUOTAS.stockPerVariant).max(STORE_QUOTAS.stockPerVariant)
    .refine((n) => n !== 0, 'Enter how many units to add or remove.'),
  reason: adjustmentReason,
  /** An empty note is the same as no note */
  note: line.max(200, 'A note is at most 200 characters.').optional().transform((v) => v || null),
  /** The count the person saw. When it is sent, a change based on an old count is refused. */
  expectedStock: z.number('Enter a whole number.').int('Enter a whole number.').min(0).max(STORE_QUOTAS.stockPerVariant).optional(),
}).refine((b) => b.note !== null || !NOTE_REQUIRED.includes(b.reason), { path: ['note'], message: 'Say what happened. This reason needs a note.' });
export type StockAdjustmentBody = z.infer<typeof stockAdjustmentBody>;

export const listInventoryQuery = z.object({
  search: line.min(1).max(100).optional(),
  /** Archived products are listed only when asked for */
  status: productStatus.optional(),
  lowStock: z.literal('true').transform(() => true).optional(),
  page, pageSize,
});
export type ListInventoryQuery = z.infer<typeof listInventoryQuery>;
export const listMovementsQuery = z.object({ page, pageSize });
export type ListMovementsQuery = z.infer<typeof listMovementsQuery>;
