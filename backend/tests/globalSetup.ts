import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Apply migrations to the test database once before the suite. */
export default function setup() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');
  execSync('npx tsx src/db/migrate.ts', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url, NODE_ENV: 'test' } });
}
