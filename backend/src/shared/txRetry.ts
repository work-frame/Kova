import { randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { pgCode } from '../db/errors.js';
import { AppError } from './errors.js';
import { logger } from './logger.js';

/** Deadlock, serialization failure, lock timeout. Nothing else is safe or useful to repeat. */
const RETRYABLE = new Set(['40P01', '40001', '55P03']);
export const TX_ATTEMPTS = 3;

export const busy = () =>
  new AppError(503, 'BUSY', 'KOVA is busy right now. Please try again in a moment.').with({ retryAfterSeconds: 2 });

export type TxRetryOptions = {
  /** What was running, for the log line (no request data) */
  label: string;
  /** Tests only: fewer attempts, so that a retry cannot hide a wrong lock */
  attempts?: number;
};

/**
 * Run fn in a transaction, and run it again from the start in a NEW transaction if PostgreSQL ended it for a deadlock,
 * a serialization failure or a lock timeout: at most 3 attempts, then 503 BUSY with Retry-After. Everything fn writes,
 * audit rows and outbox events included, belongs to that transaction, so a failed attempt leaves nothing. fn must do
 * nothing outside the database. Any other error is thrown at once: application errors, unique and check violations,
 * a statement timeout, and a lost connection (the commit may have happened).
 */
export async function withTxRetry<T>(fn: (tx: Tx) => Promise<T>, opts: TxRetryOptions): Promise<T> {
  const attempts = opts.attempts ?? TX_ATTEMPTS;
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
        await tx.execute(sql`SET LOCAL statement_timeout = '15s'`);
        return fn(tx);
      });
    } catch (e) {
      const code = e instanceof AppError ? undefined : pgCode(e)?.code;
      if (!code || !RETRYABLE.has(code)) throw e;
      if (attempt >= attempts) {
        logger.warn({ code, label: opts.label, attempts }, 'transaction gave up after retries');
        throw busy();
      }
      await new Promise((r) => setTimeout(r, 50 + randomInt(150)));
    }
  }
}
