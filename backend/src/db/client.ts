import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env.js';
import * as schema from './schema.js';

export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 });
export const db = drizzle(pool, { schema, casing: 'snake_case' });
export type Db = typeof db;
/** Transaction handle type, for services that must run inside a caller's transaction */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export { schema };
