import { db } from '../db/client.js';
import { auditEvents } from '../db/schema.js';
import { logger } from './logger.js';
import { trackBackground } from './background.js';

export type AuditType =
  | 'register' | 'login_success' | 'login_failed' | 'login_cooldown' | 'login_attack_suspected'
  | 'refresh_reuse_detected' | 'logout' | 'logout_all' | 'session_revoked' | 'session_limit_evicted'
  | 'password_changed' | 'password_reset_requested' | 'password_reset' | 'email_verified'
  | 'profile_updated'
  | 'outbox_failed' | 'outbox_retry';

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
