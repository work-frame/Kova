import type { IncomingMessage, Server, ServerResponse } from 'node:http';

/**
 * Graceful shutdown with fixed upper bounds. This implements the shutdown behaviour described in design amendment
 * 7.1 A3, which is PROPOSED (not approved); see docs/checkout-and-orders.md.
 *
 * On the first signal:
 *  1. the HTTP server stops accepting connections at once, and idle keep-alive connections close;
 *  2. in parallel: running requests drain (up to drainMs), and background work stops (expiry job, outbox worker and
 *     owner alert; they bound themselves at 7 s);
 *  3. connections still open after drainMs are cut; then up to afterCutMs more for their handlers to finish, because
 *     cutting a socket does not stop an async handler that is still using the database;
 *  4. database and Redis close only after steps 2 and 3 (up to closeMs), then exit 0. server.ts closes them with
 *     closeAfterBackgroundWrites: first it waits (bounded) for tracked background writes (audit rows, session
 *     touches) started by the last requests, so pool.end() does not cut them off.
 * A forced exit (code 1) fires forceMs after the signal whatever happens. Later signals are ignored.
 * Defaults: 6 s + 1 s for HTTP, in parallel with up to 7 s of background stop, then 2 s: about 9 s, under the 10 s force.
 */

/**
 * Counts request handlers that have not finished. A request is active from arrival until the app calls res.end (every
 * Express response path does, including the error handler); a cut connection does not end it. Must be attached with
 * prependListener so it sees each request before the app handles it.
 */
export function trackRequests(server: Server) {
  let active = 0;
  let waiters: (() => void)[] = [];
  const done = () => {
    active -= 1;
    if (active === 0) { const w = waiters; waiters = []; w.forEach((f) => f()); }
  };
  server.prependListener('request', (_req: IncomingMessage, res: ServerResponse) => {
    active += 1;
    let finished = false;
    const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
    (res as unknown as { end: (...a: unknown[]) => ServerResponse }).end = (...args: unknown[]) => {
      if (!finished) { finished = true; done(); }
      return end(...args);
    };
  });
  return {
    get active() { return active; },
    /** Resolves when no handler is running (at once if none) */
    idle: () => (active === 0 ? Promise.resolve() : new Promise<void>((r) => waiters.push(r))),
  };
}

export type ShutdownDeps = {
  server: Server;
  requests: ReturnType<typeof trackRequests>;
  stopBackground: () => Promise<unknown>;
  closeResources: () => Promise<unknown>;
  exit: (code: number) => void;
  log: { info: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void };
  drainMs?: number;
  afterCutMs?: number;
  closeMs?: number;
  forceMs?: number;
};

/**
 * Wait at most drainMs for tracked background writes (shared/background.ts), then close database and Redis. If the
 * writes do not finish in time, log how many were still running and close anyway: shutdown stays bounded.
 */
export async function closeAfterBackgroundWrites(d: {
  drain: (limitMs: number) => Promise<void>;
  close: () => Promise<unknown>;
  drainMs: number;
  warn: (msg: string) => void;
}) {
  try {
    await d.drain(d.drainMs);
  } catch (err) {
    d.warn(`closing database and Redis with background writes still running: ${(err as Error).message}`);
  }
  return d.close();
}

const within = (p: Promise<unknown>, ms: number) => Promise.race([
  p.then(() => true, () => true),
  new Promise<boolean>((r) => setTimeout(() => r(false), ms).unref()),
]);

export function createShutdown(d: ShutdownDeps) {
  const drainMs = d.drainMs ?? 6_000;
  const afterCutMs = d.afterCutMs ?? 1_000;
  const closeMs = d.closeMs ?? 2_000;
  const forceMs = d.forceMs ?? 10_000;
  let started = false;
  return async function shutdown(signal: string) {
    if (started) return;
    started = true;
    d.log.info(`${signal} received, shutting down`);
    const force = setTimeout(() => { d.log.error(`shutdown took over ${forceMs / 1000} s, forcing exit`); d.exit(1); }, forceMs);
    force.unref();

    const httpClosed = new Promise<void>((r) => d.server.close(() => r())); // no new connections from here
    d.server.closeIdleConnections();
    const httpDone = Promise.all([httpClosed, d.requests.idle()]);

    const drainHttp = async () => {
      if (await within(httpDone, drainMs)) return;
      d.log.warn(`${d.requests.active} request(s) still running after ${drainMs / 1000} s; closing their connections`);
      d.server.closeAllConnections();
      if (!(await within(httpDone, afterCutMs))) {
        d.log.warn(`${d.requests.active} request handler(s) still running ${afterCutMs / 1000} s after their connections were closed; closing database and Redis anyway`);
      }
    };
    await Promise.all([drainHttp(), d.stopBackground().catch(() => undefined)]);

    if (!(await within(d.closeResources(), closeMs))) d.log.warn(`database or Redis did not close within ${closeMs / 1000} s; exiting anyway`);
    clearTimeout(force);
    d.exit(0);
  };
}
