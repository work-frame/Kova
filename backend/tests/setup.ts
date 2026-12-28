import { existsSync } from 'node:fs';

// Point everything at test resources before any app module loads
if (existsSync('.env')) process.loadEnvFile('.env');
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
if (process.env.TEST_DATABASE_URL) {
  // Keep the application database URL for the test-database safety tests (tests/test-db-safety.test.ts)
  process.env.KOVA_APP_DATABASE_URL ??= process.env.DATABASE_URL ?? '';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
// isolated Redis database for tests (flushed between tests)
process.env.REDIS_URL = (process.env.REDIS_URL ?? 'redis://localhost:6379').replace(/\/\d+$/, '') + '/15';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.TRUST_PROXY = 'loopback';
process.env.RATE_LIMITS_DISABLED = 'false';
// Outbox and monitoring (step 4): fixed values so tests never depend on a developer's .env
process.env.EMAIL_TRANSPORT = 'smtp';
process.env.MONITOR_TOKEN = 'test-monitor-token-0123456789abcdef';
process.env.OWNER_ALERT_EMAIL = 'owner@test.ng';
process.env.OPS_OUTBOX_STALE_MINUTES = '15';
process.env.OPS_EXPIRY_GRACE_MINUTES = '10';
// Seller portal step 2: admin API off, no bypass, applications closed, unless a test builds its own app (createApp options)
process.env.DEPLOY_ENV = 'test';
process.env.ADMIN_API_ENABLED = 'false';
process.env.ADMIN_MFA_DEV_BYPASS = 'false';
process.env.SELLER_APPLICATIONS_ENABLED = 'false';
process.env.SELLER_REG_NUMBER_REQUIRED = 'false';
// Seller portal step 3: image hosts that exist only in tests (images are never loaded)
process.env.IMAGE_HOST_ORIGINS = 'https://img.kova.test,https://media.kova.test:8443';
