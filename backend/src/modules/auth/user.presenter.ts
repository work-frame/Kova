import type { InferSelectModel } from 'drizzle-orm';
import type { users } from '../../db/schema.js';

type UserRow = InferSelectModel<typeof users>;

/** API shape for a user. Matches the frontend UserProfile type; never includes passwordHash. */
export function toUserProfile(u: UserRow) {
  return {
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    phone: u.phone ?? undefined,
    avatarInitials: `${u.firstName[0] ?? ''}${u.lastName[0] ?? ''}`.toUpperCase() || 'K',
    memberSince: u.createdAt.toISOString(),
    role: u.role,
    emailVerified: Boolean(u.emailVerifiedAt),
    preferences: {
      orderUpdatesEmail: u.orderUpdatesEmail,
      orderUpdatesSms: false,
      editorialNewsletter: u.marketingOptIn,
      preferredCurrency: 'NGN' as const,
    },
  };
}
