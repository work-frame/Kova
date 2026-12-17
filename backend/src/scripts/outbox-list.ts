/**
 * npm run outbox:list -- [--status FAILED] [--limit 50]
 * Prints outbox events newest first: id, type, order number, status, attempts, last error, created time.
 */
import { pool } from '../db/client.js';
import { redis } from '../shared/redis.js';
import { listEvents } from '../modules/outbox/ops.js';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };
try {
  const rows = await listEvents({ status: arg('status'), limit: arg('limit') ? Number(arg('limit')) : undefined });
  if (!rows.length) console.log('No events.');
  else console.table(rows.map((r) => ({ ...r, lastError: r.lastError ? String(r.lastError).slice(0, 60) : '' })));
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
  redis.disconnect();
}
