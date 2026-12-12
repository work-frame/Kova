import { z } from 'zod';
import { STORE } from '../../config/store.js';

/** Strict bodies: a price, total or discount sent by the browser is rejected, not ignored. */
export const addItemBody = z.strictObject({
  variantId: z.uuid('Invalid variant'),
  quantity: z.number().int().min(1).max(STORE.maxQtyPerLine).default(1),
});

export const setQuantityBody = z.strictObject({
  quantity: z.number().int().min(1).max(STORE.maxQtyPerLine),
});

export const lineParam = z.object({ id: z.uuid('Invalid bag line') });

export const deliveryBody = z
  .strictObject({
    country: z.string().trim().min(2).max(56).regex(/^[\p{L} .'()-]+$/u, 'Invalid country').optional(),
    method: z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid delivery method').optional(),
  })
  .refine((b) => b.country !== undefined || b.method !== undefined, { message: 'Nothing to change', path: ['method'] });

export const couponBody = z.strictObject({
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/, 'Invalid code').transform((c) => c.toUpperCase()),
});

export const wishlistBody = z.strictObject({ productId: z.uuid('Invalid product') });
export const productParam = z.object({ productId: z.uuid('Invalid product') });

/** Prices the customer was shown. Only compared with the database, never stored or charged. */
export const acknowledgeBody = z.strictObject({
  items: z.array(z.strictObject({ itemId: z.uuid(), unitPrice: z.number().nonnegative().max(100_000_000) })).min(1).max(STORE.maxBagLines),
});
