import { describe, expect, it } from 'vitest';
import { parseEnv, resolveDeployEnv } from '../src/config/env.js';
import {
  ADMIN_MFA_IMPLEMENTED, adminMfaPolicy, applicationsOpen, sellerLifecycleOperational, startupPolicyErrors,
  type PolicyConfig, type ReviewCapabilities,
} from '../src/config/sellerPolicy.js';
import { createApp } from '../src/app.js';
import { createAdminRouter, reviewCapabilitiesOf } from '../src/modules/admin/admin.routes.js';

/** Seller portal 6.1a and 6.6a: environment policy, the same answer at startup and per request (S2) */

const base: PolicyConfig = {
  NODE_ENV: 'test', DEPLOY_ENV: 'test', ADMIN_API_ENABLED: 'false', ADMIN_MFA_DEV_BYPASS: 'false',
  SELLER_APPLICATIONS_ENABLED: 'false', SELLER_REG_NUMBER_REQUIRED: 'false',
};
const both: ReviewCapabilities = { admin: { sellerReview: true, productReview: true }, operator: null };
const sellerOnly: ReviewCapabilities = { admin: { sellerReview: true, productReview: false }, operator: null };

const minimalEnv = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/kova', REDIS_URL: 'redis://localhost:6379', CORS_ORIGIN: 'http://localhost:5173',
  JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40),
};
const prodEnv = {
  ...minimalEnv, NODE_ENV: 'production', MONITOR_TOKEN: 'm'.repeat(30), EMAIL_TRANSPORT: 'smtp', EMAIL_NO_IDEMPOTENCY_ACCEPTED: 'true',
};

describe('DEPLOY_ENV (6.6a)', () => {
  it('defaults to NODE_ENV in development and test, and must equal it when set', () => {
    expect(resolveDeployEnv('development', undefined)).toBe('development');
    expect(resolveDeployEnv('test', undefined)).toBe('test');
    expect(resolveDeployEnv('test', 'test')).toBe('test');
    expect(() => resolveDeployEnv('development', 'production')).toThrow(/must equal NODE_ENV/);
    expect(() => resolveDeployEnv('test', 'staging')).toThrow(/must equal NODE_ENV/);
  });

  it('NODE_ENV=production refuses DEPLOY_ENV missing, development or test; accepts staging and production', () => {
    expect(() => parseEnv({ ...prodEnv })).toThrow(/DEPLOY_ENV must be set to staging or production/);
    expect(() => parseEnv({ ...prodEnv, DEPLOY_ENV: 'development' })).toThrow(/DEPLOY_ENV must be set/);
    expect(() => parseEnv({ ...prodEnv, DEPLOY_ENV: 'test' })).toThrow(/DEPLOY_ENV must be set/);
    expect(parseEnv({ ...prodEnv, DEPLOY_ENV: 'staging' }).DEPLOY_ENV).toBe('staging');
    expect(parseEnv({ ...prodEnv, DEPLOY_ENV: 'production' }).DEPLOY_ENV).toBe('production');
  });

  it('new settings default to off', () => {
    const e = parseEnv({ ...minimalEnv, NODE_ENV: 'development' });
    expect([e.DEPLOY_ENV, e.ADMIN_API_ENABLED, e.ADMIN_MFA_DEV_BYPASS, e.SELLER_APPLICATIONS_ENABLED, e.SELLER_REG_NUMBER_REQUIRED])
      .toEqual(['development', 'false', 'false', 'false', 'false']);
  });
});

describe('adminMfaPolicy (6.6a table)', () => {
  it('ADMIN_MFA_IMPLEMENTED is false in this stage', () => {
    expect(ADMIN_MFA_IMPLEMENTED).toBe(false);
  });

  type Row = [PolicyConfig['NODE_ENV'], PolicyConfig['DEPLOY_ENV'], 'true' | 'false', 'true' | 'false', boolean, boolean];
  // NODE_ENV, DEPLOY_ENV, ADMIN_API_ENABLED, ADMIN_MFA_DEV_BYPASS, startup refused, admin can pass
  const rows: Row[] = [
    ['development', 'development', 'false', 'false', false, false],
    ['development', 'development', 'true', 'false', false, false],
    ['development', 'development', 'true', 'true', false, true],
    ['development', 'development', 'false', 'true', false, true],
    ['test', 'test', 'true', 'false', false, false],
    ['test', 'test', 'true', 'true', false, true],
    ['production', 'staging', 'false', 'false', false, false],
    ['production', 'staging', 'true', 'false', true, false],
    ['production', 'staging', 'false', 'true', true, false],
    ['production', 'staging', 'true', 'true', true, false],
    ['production', 'production', 'false', 'false', false, false],
    ['production', 'production', 'true', 'false', true, false],
    ['production', 'production', 'false', 'true', true, false],
    ['production', 'production', 'true', 'true', true, false],
    // NODE_ENV=production never takes the bypass, whatever DEPLOY_ENV says (parseEnv also refuses these pairs)
    ['production', 'development', 'true', 'true', true, false],
    ['production', 'test', 'false', 'true', true, false],
  ];
  it.each(rows)('NODE_ENV=%s DEPLOY_ENV=%s API=%s BYPASS=%s', (nodeEnv, deployEnv, api, bypass, refused, canPass) => {
    const c = { ...base, NODE_ENV: nodeEnv, DEPLOY_ENV: deployEnv, ADMIN_API_ENABLED: api, ADMIN_MFA_DEV_BYPASS: bypass };
    const p = adminMfaPolicy(c);
    expect(p.startupError !== null).toBe(refused);
    expect(p.adminCanPass).toBe(canPass);
    expect(p.bypass).toBe(canPass); // in this stage the bypass is the only way through
    // startup uses the same function: refused here means createApp throws
    if (refused) expect(() => createApp({ config: c })).toThrow(/Refusing to start/);
    else expect(() => createApp({ config: c })).not.toThrow();
  });

  it('after the admin MFA stage, staging and production may enable the API, never the bypass', () => {
    const staging = { ...base, NODE_ENV: 'production' as const, DEPLOY_ENV: 'staging' as const, ADMIN_API_ENABLED: 'true' as const };
    expect(adminMfaPolicy(staging, true)).toEqual({ startupError: null, bypass: false, adminCanPass: true });
    expect(adminMfaPolicy({ ...staging, ADMIN_MFA_DEV_BYPASS: 'true' }, true).startupError).toMatch(/BYPASS/);
  });
});

describe('sellerLifecycleOperational and applications (6.1a)', () => {
  const dev = { ...base, ADMIN_API_ENABLED: 'true' as const, ADMIN_MFA_DEV_BYPASS: 'true' as const };

  it('needs BOTH seller and product review on one usable path', () => {
    expect(sellerLifecycleOperational(dev, both)).toBe(true);
    expect(sellerLifecycleOperational(dev, sellerOnly)).toBe(false);
    expect(sellerLifecycleOperational(dev, { admin: { sellerReview: false, productReview: true }, operator: null })).toBe(false);
    expect(sellerLifecycleOperational(dev, { admin: { sellerReview: false, productReview: false }, operator: null })).toBe(false);
  });

  it('the admin path is usable only with the API enabled and an admin able to pass MFA', () => {
    expect(sellerLifecycleOperational({ ...dev, ADMIN_API_ENABLED: 'false' }, both)).toBe(false);
    expect(sellerLifecycleOperational({ ...dev, ADMIN_MFA_DEV_BYPASS: 'false' }, both)).toBe(false); // bypass off: nobody passes
    const staging = { ...base, NODE_ENV: 'production' as const, DEPLOY_ENV: 'staging' as const, ADMIN_API_ENABLED: 'true' as const };
    expect(sellerLifecycleOperational(staging, both)).toBe(false);
    expect(sellerLifecycleOperational(staging, both, true)).toBe(true); // once real MFA exists
  });

  it('an operator path counts only with both groups (D13: not built, so real capabilities have none)', () => {
    expect(sellerLifecycleOperational(base, { admin: { sellerReview: false, productReview: false }, operator: { sellerReview: true, productReview: true } })).toBe(true);
    expect(sellerLifecycleOperational(base, { admin: { sellerReview: false, productReview: false }, operator: { sellerReview: true, productReview: false } })).toBe(false);
  });

  it('applications need SELLER_APPLICATIONS_ENABLED and an operational lifecycle; neither alone opens them', () => {
    expect(applicationsOpen({ ...dev, SELLER_APPLICATIONS_ENABLED: 'true' }, both)).toBe(true);
    expect(applicationsOpen(dev, both)).toBe(false);
    expect(applicationsOpen({ ...base, SELLER_APPLICATIONS_ENABLED: 'true', ADMIN_MFA_DEV_BYPASS: 'true' }, both)).toBe(false); // bypass alone
    expect(applicationsOpen({ ...base, SELLER_APPLICATIONS_ENABLED: 'true', ADMIN_API_ENABLED: 'true' }, both)).toBe(false); // API alone
  });

  it('startup refuses SELLER_APPLICATIONS_ENABLED=true exactly when requests would answer closed', () => {
    const configs: PolicyConfig[] = [];
    for (const api of ['true', 'false'] as const) for (const bypass of ['true', 'false'] as const) {
      configs.push({ ...base, ADMIN_API_ENABLED: api, ADMIN_MFA_DEV_BYPASS: bypass, SELLER_APPLICATIONS_ENABLED: 'true' });
    }
    for (const c of configs) for (const caps of [both, sellerOnly]) {
      const refused = startupPolicyErrors(c, caps).some((e) => e.includes('SELLER_APPLICATIONS_ENABLED'));
      expect(refused).toBe(!applicationsOpen(c, caps));
    }
  });

  it('real capabilities from step 3: both review groups are mounted, so applications can open in development and test only', () => {
    const real: ReviewCapabilities = { admin: reviewCapabilitiesOf(createAdminRouter(dev, { regNumberRequired: false })), operator: null };
    expect(real.admin).toEqual({ sellerReview: true, productReview: true });
    expect(sellerLifecycleOperational(dev, real)).toBe(true);
    expect(() => createApp({ config: { ...dev, SELLER_APPLICATIONS_ENABLED: 'true' } })).not.toThrow();
    // Staging and production still refuse, with or without the admin API (6.6a: no admin can pass until MFA exists)
    for (const DEPLOY_ENV of ['staging', 'production'] as const) for (const ADMIN_API_ENABLED of ['true', 'false'] as const) {
      const live = { ...base, NODE_ENV: 'production' as const, DEPLOY_ENV, ADMIN_API_ENABLED, SELLER_APPLICATIONS_ENABLED: 'true' as const };
      expect(sellerLifecycleOperational(live, real), `${DEPLOY_ENV} ${ADMIN_API_ENABLED}`).toBe(false);
      expect(() => createApp({ config: live })).toThrow(/Refusing to start/);
    }
  });
});
