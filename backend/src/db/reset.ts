/** Development only: drop everything so migrations + seed can rebuild from zero. */
import { env } from '../config/env.js';
import { pool } from './client.js';

if (env.NODE_ENV === 'production') throw new Error('db:reset is disabled in production');
await pool.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;');
console.log('Database reset');
await pool.end();
