/**
 * npm run outbox:retry -- <eventId> [<eventId> ...]
 * npm run outbox:retry -- --all-failed            (shows what would be retried)
 * npm run outbox:retry -- --all-failed --yes      (does it)
 * Resets FAILED events to PENDING with attempts 0, due now. Never touches PENDING, SENDING, SENT or SKIPPED events.
 * Every reset is written to audit_events.
 */
import { pool } from '../db/client.js';
import { redis } from '../shared/redis.js';
import { listEvents, retryEvents } from '../modules/outbox/ops.js';

const args = process.argv.slice(2);
try {
  if (args.includes('--all-failed')) {
    if (!args.includes('--yes')) {
      const failed = await listEvents({ status: 'FAILED', limit: 500 });
      console.log(`${failed.length} FAILED event(s) would be retried. Each sends its email again. Re-run with --yes to retry them.`);
      if (failed.length) console.table(failed.map((r) => ({ id: r.id, type: r.type, orderNumber: r.orderNumber, lastError: String(r.lastError ?? '').slice(0, 60) })));
    } else {
      const r = await retryEvents({ allFailed: true });
      console.log(`Reset ${r.reset.length} FAILED event(s) to PENDING.`);
    }
  } else {
    const ids = args.filter((a) => !a.startsWith('--'));
    if (!ids.length) throw new Error('Give one or more event ids, or --all-failed.');
    const r = await retryEvents({ ids });
    for (const e of r.reset) console.log(`reset   ${e.id} (${e.type})`);
    for (const e of r.skipped) console.log(`skipped ${e.id}: status is ${e.status}, only FAILED events can be retried`);
    for (const id of r.notFound) console.log(`missing ${id}: no such event`);
    if (r.skipped.length || r.notFound.length) process.exitCode = 1;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
  redis.disconnect();
}
