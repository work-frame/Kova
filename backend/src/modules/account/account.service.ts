import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { addresses, users } from '../../db/schema.js';
import { AppError } from '../../shared/errors.js';
import { audit } from '../../shared/audit.js';
import { toUserProfile } from '../auth/user.presenter.js';
import type { Client } from '../auth/sessions.service.js';

export async function updateProfile(
  userId: string,
  input: { firstName?: string; lastName?: string; phone?: string | null; editorialNewsletter?: boolean; orderUpdatesEmail?: boolean },
  client: Client,
) {
  // explicit field mapping: request keys are never spread into the update
  const [user] = await db
    .update(users)
    .set({
      ...(input.firstName !== undefined && { firstName: input.firstName }),
      ...(input.lastName !== undefined && { lastName: input.lastName }),
      ...(input.phone !== undefined && { phone: input.phone }),
      ...(input.editorialNewsletter !== undefined && { marketingOptIn: input.editorialNewsletter }),
      ...(input.orderUpdatesEmail !== undefined && { orderUpdatesEmail: input.orderUpdatesEmail }),
    })
    .where(eq(users.id, userId))
    .returning();
  void audit('profile_updated', { userId, ...client, meta: { fields: Object.keys(input) } });
  return toUserProfile(user);
}

// ---- Address book. Every query is scoped to the signed-in user: another user's id returns 404.

type AddressInput = {
  label?: string; firstName: string; lastName: string; phone: string; addressLine1: string;
  addressLine2?: string; city: string; state: string; postalCode?: string; country: string; isDefault?: boolean;
};

const owned = (userId: string, id: string) => and(eq(addresses.id, id), eq(addresses.userId, userId));

export function listAddresses(userId: string) {
  return db.select().from(addresses).where(eq(addresses.userId, userId)).orderBy(desc(addresses.isDefault), asc(addresses.createdAt));
}

export async function createAddress(userId: string, input: AddressInput) {
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: addresses.id }).from(addresses).where(eq(addresses.userId, userId));
    const makeDefault = input.isDefault ?? existing.length === 0; // first address becomes the default
    if (makeDefault) await tx.update(addresses).set({ isDefault: false }).where(eq(addresses.userId, userId));
    const [row] = await tx
      .insert(addresses)
      .values({
        userId,
        label: input.label ?? 'Delivery address',
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        addressLine1: input.addressLine1,
        addressLine2: input.addressLine2,
        city: input.city,
        state: input.state,
        postalCode: input.postalCode,
        country: input.country,
        isDefault: makeDefault,
      })
      .returning();
    return row;
  });
}

export async function updateAddress(userId: string, id: string, input: Partial<Omit<AddressInput, 'isDefault'>>) {
  const [row] = await db
    .update(addresses)
    .set({
      ...(input.label !== undefined && { label: input.label }),
      ...(input.firstName !== undefined && { firstName: input.firstName }),
      ...(input.lastName !== undefined && { lastName: input.lastName }),
      ...(input.phone !== undefined && { phone: input.phone }),
      ...(input.addressLine1 !== undefined && { addressLine1: input.addressLine1 }),
      ...(input.addressLine2 !== undefined && { addressLine2: input.addressLine2 }),
      ...(input.city !== undefined && { city: input.city }),
      ...(input.state !== undefined && { state: input.state }),
      ...(input.postalCode !== undefined && { postalCode: input.postalCode }),
      ...(input.country !== undefined && { country: input.country }),
    })
    .where(owned(userId, id))
    .returning();
  if (!row) throw AppError.notFound('Address');
  return row;
}

export async function setDefaultAddress(userId: string, id: string) {
  return db.transaction(async (tx) => {
    const [target] = await tx.select({ id: addresses.id }).from(addresses).where(owned(userId, id)).for('update');
    if (!target) throw AppError.notFound('Address');
    await tx.update(addresses).set({ isDefault: false }).where(eq(addresses.userId, userId));
    const [row] = await tx.update(addresses).set({ isDefault: true }).where(owned(userId, id)).returning();
    return row;
  });
}

export async function deleteAddress(userId: string, id: string) {
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(addresses).where(owned(userId, id)).returning();
    if (!row) throw AppError.notFound('Address');
    if (row.isDefault) {
      // promote the oldest remaining address to default
      const [next] = await tx.select({ id: addresses.id }).from(addresses).where(eq(addresses.userId, userId)).orderBy(asc(addresses.createdAt)).limit(1);
      if (next) await tx.update(addresses).set({ isDefault: true }).where(eq(addresses.id, next.id));
    }
  });
}
