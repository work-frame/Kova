import { z } from 'zod';
import { addressFields } from '../account/account.schemas.js';
import { normalizeCacNumber, SKU_PREFIX_FORMAT } from './names.js';

/**
 * Seller application bodies (seller portal 6.1). Strict: unknown keys are refused, so a seller can never send a
 * server-only field (5.1 rule 6: seller_id, status, commission_bps, approved_at, review_note, any *_at time, ...).
 */

const storeName = z.string().trim().min(2, 'Store name is too short.').max(80, 'Store name is at most 80 characters.')
  .refine((v) => /[a-z0-9]/i.test(v), 'Store name needs at least one letter or digit.');

const registrationNumber = z.string().trim().max(20)
  .transform((v, ctx) => {
    if (v === '') return null;
    const n = normalizeCacNumber(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'Use the CAC form: RC, BN or IT, then 1 to 8 digits (e.g. RC 1234567).' });
      return z.NEVER;
    }
    return n;
  });

const applicationFields = {
  storeName,
  businessType: z.enum(['INDIVIDUAL', 'REGISTERED_BUSINESS']),
  registrationNumber: registrationNumber.nullable().optional(),
  city: addressFields.city,
  state: addressFields.state,
  contactEmail: z.email('Enter a valid email address.').trim().toLowerCase().max(254),
  contactPhone: addressFields.phone,
  description: z.string().trim().min(20, 'Say in a sentence or two what the store sells.').max(2000),
};

export const createApplicationBody = z.strictObject({
  ...applicationFields,
  acceptTerms: z.literal(true, 'You must accept the seller terms.'),
  skuPrefix: z.string().trim().toUpperCase().regex(SKU_PREFIX_FORMAT, 'Use 2 to 6 letters or digits.').optional(),
});
export type CreateApplicationBody = z.infer<typeof createApplicationBody>;

/** Edit while PENDING or REJECTED. The SKU prefix is chosen once, at application. */
export const updateApplicationBody = z.strictObject(applicationFields).partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');
export type UpdateApplicationBody = z.infer<typeof updateApplicationBody>;

/** Admin review (6.6) */
export const CHECKLIST_ITEMS = [1, 2, 3, 4, 5, 6] as const;
export const sellerIdParam = z.object({ sellerId: z.uuid('Invalid store id') });
const reason = z.string().trim().min(3, 'Give a reason.').max(500);

export const approveBody = z.strictObject({
  checklist: z.array(z.number().int().min(1).max(6)).max(6),
  commissionBps: z.number().int().min(0).max(10_000).optional(),
});
export const rejectBody = z.strictObject({
  reason,
  failedItems: z.array(z.number().int().min(1).max(6)).max(6).optional(),
});
export const reasonBody = z.strictObject({ reason });
export const listSellersQuery = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'CLOSED']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
