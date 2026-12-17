import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './shared/logger.js';
import { pool } from './db/client.js';
import { redis } from './shared/redis.js';
import { startExpiryJob, stopExpiryJob } from './modules/orders/expiry.service.js';
import { startOutbox, stopOutbox } from './modules/outbox/index.js';
import { createShutdown, trackRequests } from './shared/shutdown.js';

const app = createApp();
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
// work stops (up to 7 s); close database and Redis only after both (up to 2 s); forced exit at 10 s.
// See shared/shutdown.ts (behaviour of proposed amendment 7.1 A3).
const shutdown = createShutdown({
  server,
  requests,
  stopBackground: async () => { stopExpiryJob(); await stopOutbox(5_000); },
  closeResources: () => Promise.allSettled([pool.end(), redis.quit()]),
  exit: (code) => process.exit(code),
  log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m), error: (m) => logger.error(m) },
});
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
