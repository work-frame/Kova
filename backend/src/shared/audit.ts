import { db, type Tx } from '../db/client.js';
import { auditEvents } from '../db/schema.js';
import { logger } from './logger.js';
import { trackBackground } from './background.js';

export type AuditType =
  | 'register' | 'login_success' | 'login_failed' | 'login_cooldown' | 'login_attack_suspected'
  | 'refresh_reuse_detected' | 'logout' | 'logout_all' | 'session_revoked' | 'session_limit_evicted'
  | 'password_changed' | 'password_reset_requested' | 'password_reset' | 'email_verified'
  | 'profile_updated'
  | 'outbox_failed' | 'outbox_retry'
  // seller portal 9.1 (step 2: store lifecycle)
  | 'seller_applied' | 'seller_application_updated' | 'seller_resubmitted' | 'seller_approved' | 'seller_rejected'
  | 'seller_suspended' | 'seller_reinstated' | 'seller_closed' | 'seller_reopened'
  // step 3: store profile, products and variants
  | 'seller_profile_updated'
  | 'product_created' | 'product_updated' | 'product_submitted' | 'product_withdrawn' | 'product_approved'
  | 'product_rejected' | 'product_taken_down' | 'product_archived' | 'product_restored'
  | 'variant_created' | 'variant_price_changed' | 'variant_toggled' | 'variant_sku_changed'
  // step 4: inventory
  | 'stock_adjusted';

/** Who did it and from where, for audit rows written by request handlers */
export type AuditActor = { userId: string | null; ip?: string; userAgent?: string };

/**
 * Write an audit row inside the caller's transaction (seller portal 9.1). Unlike audit(), it throws on failure, so the
 * change and its record commit together or not at all.
 */
export async function auditTx(
  tx: Tx,
  type: AuditType,
  ctx: AuditActor & { sellerId?: string | null; meta?: Record<string, unknown> },
): Promise<void> {
  await tx.insert(auditEvents).values({
    type,
    userId: ctx.userId,
    sellerId: ctx.sellerId ?? null,
    ip: ctx.ip,
    userAgent: ctx.userAgent?.slice(0, 300),
    meta: ctx.meta ?? {},
  });
}

/** Record a security event. Never throws: auditing must not break the request. */
/**
 * Write an audit row. Callers usually do not wait for it (`void audit(...)`); the write is tracked as background work
 * (shared/background.ts) so tests can wait for it.
 */
export function audit(
  type: AuditType,
  ctx: { userId?: string | null; ip?: string; userAgent?: string; meta?: Record<string, unknown> },
): Promise<void> {
  return trackBackground(async () => {
    try {
      await db.insert(auditEvents).values({
        type,
        userId: ctx.userId ?? null,
        ip: ctx.ip,
        userAgent: ctx.userAgent?.slice(0, 300),
        meta: ctx.meta ?? {},
      });
    } catch (err) {
      logger.error({ err, type }, 'audit write failed');
    }
  });
}
