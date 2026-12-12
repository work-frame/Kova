import { z } from 'zod';
import { addressFields } from '../account/account.schemas.js';

export const idempotencyKeyHeader = z.uuid('Send an Idempotency-Key header with a UUID for each checkout.');

/** The same rules as the address book (design section 14: one way to validate an address) */
const inlineAddress = z.strictObject({
  firstName: addressFields.firstName,
  lastName: addressFields.lastName,
  phone: addressFields.phone,
  addressLine1: addressFields.addressLine1,
  addressLine2: addressFields.addressLine2,
  city: addressFields.city,
  state: addressFields.state,
  postalCode: addressFields.postalCode,
  country: addressFields.country,
});
export type InlineAddress = z.infer<typeof inlineAddress>;

/**
 * Checkout body. Items, prices, coupon and delivery come from the bag; anything else (prices, items, totals
 * computed by the browser) is rejected. `expectedTotal` is the total the customer was shown, compared only.
 */
export const checkoutBody = z
  .strictObject({
    addressId: z.uuid().optional(),
    address: inlineAddress.optional(),
    saveAddress: z.boolean().optional(),
    expectedTotal: z.number().nonnegative().max(1_000_000_000_000),
  })
  .refine((b) => (b.addressId ? !b.address : !!b.address), { message: 'Send either addressId or address.', path: ['addressId'] })
  .refine((b) => !b.address || b.saveAddress !== undefined, { message: 'Say whether to save this address.', path: ['saveAddress'] })
  .refine((b) => !b.addressId || b.saveAddress === undefined, { message: 'saveAddress only applies to a new address.', path: ['saveAddress'] });
export type CheckoutBody = z.infer<typeof checkoutBody>;

export const orderNumberParam = z.object({ orderNumber: z.string().regex(/^KV-[A-Z0-9-]{4,30}$/, 'Invalid order number') });

export const listOrdersQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});
