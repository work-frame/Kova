import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { verifyAndPrepareTestDatabase } from './db-identity.js';

/**
 * Before the suite: prove the test database is a dedicated test cluster and prepare the test-reset role
 * (docs/seller-portal.md section 4.1), then apply migrations to it once.
 */
export default async function setup() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');
  // The application database, read before tests/setup.ts points DATABASE_URL at the test database
  const appUrl = process.env.DATABASE_URL;
  await verifyAndPrepareTestDatabase({ testUrl: url, appUrl, env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? 'test' } });
  execSync('npx tsx src/db/migrate.ts', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url, NODE_ENV: 'test' } });
}
