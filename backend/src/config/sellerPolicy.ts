import type { Env } from './env.js';

/**
 * Admin access and seller application policy (seller portal 6.1a and 6.6a). One set of functions, used by startup
 * (assertStartupPolicy) and by every request (requireAdminMfa, applicationsOpen), so the two cannot disagree.
 */

/**
 * Set to true only by the admin MFA stage, together with the real per-session MFA check. A code constant, not
 * configuration: no environment variable can turn it on.
 */
export const ADMIN_MFA_IMPLEMENTED: boolean = false;

/** The settings these rules read. A subset of Env, so tests can build one without a whole environment. */
export type PolicyConfig = Pick<Env,
  'NODE_ENV' | 'DEPLOY_ENV' | 'ADMIN_API_ENABLED' | 'ADMIN_MFA_DEV_BYPASS' | 'SELLER_APPLICATIONS_ENABLED' | 'SELLER_REG_NUMBER_REQUIRED'>;

export type AdminMfaPolicy = {
  /** Why this server must not start, or null */
  startupError: string | null;
  /** The development bypass is active: admins pass the MFA check without MFA (a warning is logged per request) */
  bypass: boolean;
  /** An admin can get through the MFA check at all in this deployment (bypass, or real MFA once built) */
  adminCanPass: boolean;
};

const isDevOrTest = (c: PolicyConfig) => (c.DEPLOY_ENV === 'development' || c.DEPLOY_ENV === 'test') && c.NODE_ENV !== 'production';

/** The 6.6a table. mfaImplemented is a parameter only so tests can check the after-MFA rows; callers use the default. */
export function adminMfaPolicy(c: PolicyConfig, mfaImplemented = ADMIN_MFA_IMPLEMENTED): AdminMfaPolicy {
  const wantsBypass = c.ADMIN_MFA_DEV_BYPASS === 'true';
  const apiOn = c.ADMIN_API_ENABLED === 'true';
  let startupError: string | null = null;
  if (wantsBypass && !isDevOrTest(c)) {
    startupError = `ADMIN_MFA_DEV_BYPASS=true is refused here (DEPLOY_ENV=${c.DEPLOY_ENV}, NODE_ENV=${c.NODE_ENV}); it is allowed only in development and test.`;
  } else if (apiOn && !mfaImplemented && !isDevOrTest(c)) {
    startupError = `ADMIN_API_ENABLED=true is refused in ${c.DEPLOY_ENV} until admin MFA is built.`;
  }
  const bypass = wantsBypass && isDevOrTest(c);
  return { startupError, bypass, adminCanPass: bypass || mfaImplemented };
}

/** One review path: the admin API, or the D13 operator command (not built: D13 decided "no operator command") */
export type ReviewPath = { sellerReview: boolean; productReview: boolean };
/** What the code actually contains. Built from the routers, never from configuration (6.1a). */
export type ReviewCapabilities = { admin: ReviewPath; operator: ReviewPath | null };

function reviewPathUsable(c: PolicyConfig, path: ReviewPath | null, kind: 'admin' | 'operator', mfaImplemented: boolean): boolean {
  if (!path || !path.sellerReview || !path.productReview) return false;
  if (kind === 'operator') return true;
  return c.ADMIN_API_ENABLED === 'true' && adminMfaPolicy(c, mfaImplemented).adminCanPass;
}

/** True only when a deployment can complete BOTH seller review and product review (6.1a). */
export function sellerLifecycleOperational(c: PolicyConfig, caps: ReviewCapabilities, mfaImplemented = ADMIN_MFA_IMPLEMENTED): boolean {
  return reviewPathUsable(c, caps.admin, 'admin', mfaImplemented) || reviewPathUsable(c, caps.operator, 'operator', mfaImplemented);
}

/** Applications are accepted only when the owner opened them AND the whole review lifecycle works here. */
export function applicationsOpen(c: PolicyConfig, caps: ReviewCapabilities, mfaImplemented = ADMIN_MFA_IMPLEMENTED): boolean {
  return c.SELLER_APPLICATIONS_ENABLED === 'true' && sellerLifecycleOperational(c, caps, mfaImplemented);
}

/** Startup refusals. The same functions the requests use. Returns the reasons; empty means the server may start. */
export function startupPolicyErrors(c: PolicyConfig, caps: ReviewCapabilities, mfaImplemented = ADMIN_MFA_IMPLEMENTED): string[] {
  const errors: string[] = [];
  const mfa = adminMfaPolicy(c, mfaImplemented);
  if (mfa.startupError) errors.push(mfa.startupError);
  if (c.SELLER_APPLICATIONS_ENABLED === 'true' && !sellerLifecycleOperational(c, caps, mfaImplemented)) {
    errors.push('SELLER_APPLICATIONS_ENABLED=true is refused: no complete seller and product review path exists in this deployment (seller portal 6.1a).');
  }
  return errors;
}

export function assertStartupPolicy(c: PolicyConfig, caps: ReviewCapabilities): void {
  const errors = startupPolicyErrors(c, caps);
  if (errors.length) throw new Error(`Refusing to start:\n  - ${errors.join('\n  - ')}`);
}
