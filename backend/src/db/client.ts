import { drizzle } from 'drizzle-orm/node-postgres';
import pg, { Pool } from 'pg';
import { koboFromDb } from '../shared/money.js';
import { env } from '../config/env.js';
import * as schema from './schema.js';

// BIGINT (int8) arrives from Postgres as text. Parse it through the safe-integer guard: money in kobo and
// bigint counts become exact JS numbers, and anything beyond 2^53 - 1 throws instead of losing precision.
pg.types.setTypeParser(pg.types.builtins.INT8, koboFromDb);

export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 });
export const db = drizzle(pool, { schema, casing: 'snake_case' });
export type Db = typeof db;
/** Transaction handle type, for services that must run inside a caller's transaction */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export { schema };
