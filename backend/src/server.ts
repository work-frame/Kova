import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './shared/logger.js';
import { pool } from './db/client.js';
import { redis } from './shared/redis.js';
import { startExpiryJob, stopExpiryJob } from './modules/orders/expiry.service.js';
import { startOutbox, stopOutbox } from './modules/outbox/index.js';
import { closeAfterBackgroundWrites, createShutdown, trackRequests } from './shared/shutdown.js';
import { backgroundWork } from './shared/background.js';
import { assertLedgerPrivileges } from './shared/ledgerPrivileges.js';

// Refuses a misconfigured admin or seller application policy (seller portal 6.1a, 6.6a)
const app = createApp();
// Staging and production: refuses a database role that could change the stock ledger (seller portal 4.1)
try {
  await assertLedgerPrivileges(env.DEPLOY_ENV, (text, values) => pool.query(text, values).then((r) => r.rows));
} catch (err) {
  logger.fatal({ err }, (err as Error).message);
  await Promise.allSettled([pool.end(), redis.quit()]);
  process.exit(1);
}
const server = app.listen(env.PORT, () => {
  logger.info(`KOVA API on http://localhost:${env.PORT}/api/v1  (docs: /api/docs)`);
});
// Counts running request handlers so shutdown never closes the database under one
const requests = trackRequests(server);
// Tidies unpaid orders whose 30-minute hold has passed (stock is already available at expiry; this only tidies)
startExpiryJob();
// Sends queued order emails (claim, lease, send, record). Refuses to start if the lease safety rule is broken.
startOutbox();

// Bounded graceful shutdown: stop accepting at once; drain requests (6 s, then 1 s for cut handlers) while background
// work stops (up to 7 s: the expiry sweep finishes its current order, the outbox worker stops); then wait up to 1 s
// for tracked background writes and close database and Redis (up to 2 s in all); forced exit at 10 s.
// See shared/shutdown.ts (behaviour of proposed amendment 7.1 A3).
const shutdown = createShutdown({
  server,
  requests,
  stopBackground: async () => {
    const [sweepEnded] = await Promise.all([stopExpiryJob(5_000), stopOutbox(5_000)]);
    if (!sweepEnded) logger.warn('expiry sweep still running after 5 s; closing anyway');
  },
  closeResources: () => closeAfterBackgroundWrites({
    drain: (ms) => backgroundWork.drain(ms),
    close: () => Promise.allSettled([pool.end(), redis.quit()]),
    drainMs: 1_000,
    warn: (m) => logger.warn(m),
  }),
  exit: (code) => process.exit(code),
  log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m), error: (m) => logger.error(m) },
});
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
