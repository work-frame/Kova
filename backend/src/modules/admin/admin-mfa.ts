import type { RequestHandler } from 'express';
import { adminMfaPolicy, type PolicyConfig } from '../../config/sellerPolicy.js';
import { AppError } from '../../shared/errors.js';
import { logger } from '../../shared/logger.js';
import { authOf } from '../../middleware/auth.js';

/**
 * Admin MFA gate (seller portal 6.6a, control 2). Runs after requireAuth and requireRole('ADMIN') on every admin route.
 * Sessions have no MFA field until the admin MFA stage, so no session passes, except through the development bypass
 * that adminMfaPolicy allows only in development and test. The same policy function decides startup.
 */
export function requireAdminMfa(config: PolicyConfig): RequestHandler {
  const policy = adminMfaPolicy(config);
  const guard: RequestHandler = (req, res, next) => {
    if (policy.bypass) {
      logger.warn({ userId: authOf(res)?.userId, path: req.originalUrl }, 'ADMIN MFA BYPASS ACTIVE: admin request allowed without MFA (development/test only)');
      return next();
    }
    // When ADMIN_MFA_IMPLEMENTED becomes true, the admin MFA stage adds the per-session check here.
    return next(new AppError(403, 'ADMIN_MFA_REQUIRED', 'Admin access needs two-step verification, which is not available yet.'));
  };
  Object.defineProperty(guard, 'name', { value: 'requireAdminMfa' });
  return guard;
}
