import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './shared/logger.js';
import { pool } from './db/client.js';
import { redis } from './shared/redis.js';
import { startExpiryJob, stopExpiryJob } from './modules/orders/expiry.service.js';

const app = createApp();
const server = app.listen(env.PORT, () => {
  logger.info(`KOVA API on http://localhost:${env.PORT}/api/v1  (docs: /api/docs)`);
});
// Tidies unpaid orders whose 30-minute hold has passed (stock is already available at expiry; this only tidies)
startExpiryJob();

/** Finish in-flight requests, then close connections. */
async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  stopExpiryJob();
  server.close(async () => {
    await Promise.allSettled([pool.end(), redis.quit()]);
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
