import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { redis } from '../../shared/redis.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';
import { opsStatus } from '../outbox/ops.js';

export const healthRouter = Router();

/** Liveness: the process is up. */
healthRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
});

/** Readiness: dependencies reachable. Load balancers should route traffic only when this is 200. */
healthRouter.get('/health/ready', async (_req, res) => {
  const checks = { database: false, redis: false };
  try {
    await db.execute(sql`SELECT 1`);
    checks.database = true;
  } catch { /* reported below */ }
  try {
    if (redis.status === 'wait') await redis.connect();
    checks.redis = (await redis.ping()) === 'PONG';
  } catch { /* reported below */ }
  const ok = checks.database && checks.redis;
  res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'degraded', checks });
});

const digest = (v: string) => createHash('sha256').update(v).digest();

/**
 * Operations status for the external uptime monitor (design section 17). Needs X-Monitor-Token.
 * 503 when outbox events FAILED, an event is overdue past OPS_OUTBOX_STALE_MINUTES, or unpaid orders sit past their
 * hold longer than OPS_EXPIRY_GRACE_MINUTES (cleanup stalled). Separate from /health/ready on purpose: email trouble
 * must not take instances out of the load balancer.
 */
healthRouter.get('/health/ops', async (req, res) => {
  const given = req.get('x-monitor-token');
  if (!env.MONITOR_TOKEN || !given || !timingSafeEqual(digest(given), digest(env.MONITOR_TOKEN))) {
    res.status(401).json({ code: 'MONITOR_TOKEN_REQUIRED', message: 'Monitor token missing or wrong.', status: 401 });
    return;
  }
  const st = await opsStatus();
  res.status(st.ok ? 200 : 503).json({ status: st.ok ? 'ok' : 'alert', ...st });
});
