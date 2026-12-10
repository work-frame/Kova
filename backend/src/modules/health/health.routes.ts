import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { redis } from '../../shared/redis.js';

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
