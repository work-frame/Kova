import { z } from 'zod';
import { password } from '../auth/auth.schemas.js';

const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number, e.g. +234 803 000 0000.');

/** Only these fields can change. Email, role and status are not updatable here (mass-assignment safe). */
export const updateProfileBody = z
  .object({
    firstName: z.string().trim().min(1).max(60),
    lastName: z.string().trim().min(1).max(60),
    phone: phone.nullable(),
    editorialNewsletter: z.boolean(),
    orderUpdatesEmail: z.boolean(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

export const changePasswordBody = z
  .object({ currentPassword: z.string().min(1).max(128), newPassword: password })
  .strict()
  .refine((v) => v.currentPassword !== v.newPassword, { path: ['newPassword'], message: 'Choose a different password.' });

export const addressFields = {
  label: z.string().trim().min(1).max(40).default('Delivery address'),
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  phone,
  addressLine1: z.string().trim().min(3).max(120),
  addressLine2: z.string().trim().max(120).optional(),
  city: z.string().trim().min(1).max(60),
  state: z.string().trim().min(1).max(60),
  postalCode: z.string().trim().max(20).optional(),
  country: z.string().trim().min(2).max(60),
  isDefault: z.boolean().optional(),
};

export const createAddressBody = z.object(addressFields).strict();
export const updateAddressBody = z
  .object(addressFields)
  .omit({ isDefault: true })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

export const idParam = z.object({ id: z.string().uuid('Not found.') });
