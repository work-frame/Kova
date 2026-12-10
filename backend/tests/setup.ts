import { existsSync } from 'node:fs';

// Point everything at test resources before any app module loads
if (existsSync('.env')) process.loadEnvFile('.env');
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
// isolated Redis database for tests (flushed between tests)
process.env.REDIS_URL = (process.env.REDIS_URL ?? 'redis://localhost:6379').replace(/\/\d+$/, '') + '/15';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.TRUST_PROXY = 'loopback';
process.env.RATE_LIMITS_DISABLED = 'false';
