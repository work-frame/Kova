import { env } from '../../config/env.js';
import { logger } from '../../shared/logger.js';
import { httpAdapter, smtpAdapter, type EmailAdapter } from './adapters.js';
import { createOwnerAlertScheduler } from './ops.js';
import { createOutboxWorker, type OutboxSettings, type OutboxWorker } from './worker.js';

export const outboxSettings: OutboxSettings = {
  batchSize: env.OUTBOX_BATCH_SIZE,
  sendTimeoutMs: env.OUTBOX_SEND_TIMEOUT_MS,
  leaseSeconds: env.OUTBOX_LEASE_SECONDS,
  maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
};

export function adapterFromEnv(): EmailAdapter {
  return env.EMAIL_TRANSPORT === 'http'
    ? httpAdapter({ url: env.EMAIL_API_URL!, apiKey: env.EMAIL_API_KEY!, from: env.MAIL_FROM })
    : smtpAdapter({ host: env.SMTP_HOST, port: env.SMTP_PORT, from: env.MAIL_FROM, sendTimeoutMs: env.OUTBOX_SEND_TIMEOUT_MS });
}

let worker: OutboxWorker | null = null;
let alerts: ReturnType<typeof createOwnerAlertScheduler> | null = null;

/** Started by server.ts (never in tests). Refuses to start when the lease safety rule is broken. */
export function startOutbox() {
  if (env.OUTBOX_ENABLED !== 'true') { logger.warn('outbox worker disabled (OUTBOX_ENABLED=false)'); return; }
  const adapter = adapterFromEnv();
  worker = createOutboxWorker(adapter, outboxSettings);
  worker.start(env.OUTBOX_POLL_MS);
  alerts = createOwnerAlertScheduler(adapter, outboxSettings.sendTimeoutMs);
  alerts.start();
  logger.info({ owner: worker.owner, transport: adapter.name, ...outboxSettings }, 'outbox worker started');
}

/**
 * Stops the worker and the owner-alert check in parallel, within graceMs + 2 s whatever happens: worker.stop bounds
 * itself; an alert in progress gets graceMs + 1 s, then is aborted (its own connections destroyed) and given 1 s to
 * finish. The alert never uses the shared pool or Redis client, so they can be closed afterwards without racing it.
 */
export async function stopOutbox(graceMs = 5_000) {
  await Promise.all([worker?.stop(graceMs, 2_000), alerts?.stop(graceMs + 1_000, 1_000)]);
}
