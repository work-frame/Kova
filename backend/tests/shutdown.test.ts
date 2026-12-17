/**
 * Bounded graceful shutdown (shared/shutdown.ts) against a real HTTP server: order of steps and every time limit.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createShutdown, trackRequests } from '../src/shared/shutdown.js';

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

async function slowServer(events: string[] = []) {
  let finishSlow!: () => void;
  const slowGate = new Promise<void>((r) => { finishSlow = r; });
  const server = http.createServer(async (req, res) => {
    if (req.url === '/slow') await slowGate;
    if (req.url === '/forever') return; // never answers
    if (req.url === '/work') {
      // still "using the database" after its connection is cut, then tries to answer
      await new Promise((r) => setTimeout(r, 400));
      events.push('handler:done');
    }
    res.end('done');
  });
  const requests = trackRequests(server);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { server, requests, port: (server.address() as AddressInfo).port, finishSlow, events };
}
const get = (port: number, path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
    let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => resolve({ status: res.statusCode!, body }));
  }).on('error', reject);
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Srv = Awaited<ReturnType<typeof slowServer>>;
function harness(s: Srv, opts: { background?: () => Promise<unknown>; resources?: () => Promise<unknown>; drainMs?: number; afterCutMs?: number; closeMs?: number; forceMs?: number } = {}) {
  const events = s.events;
  const exits: number[] = [];
  const t0 = Date.now();
  const mark = (x: string) => events.push(`${x}@${Math.round((Date.now() - t0) / 50) * 50}`);
  const shutdown = createShutdown({
    server: s.server,
    requests: s.requests,
    stopBackground: async () => { mark('background:start'); await (opts.background?.() ?? Promise.resolve()); mark('background:done'); },
    closeResources: async () => { mark('resources:start'); await (opts.resources?.() ?? Promise.resolve()); mark('resources:done'); },
    exit: (code) => { mark(`exit:${code}`); exits.push(code); },
    log: { info: () => undefined, warn: (m) => mark(`warn:${m}`), error: (m) => mark(`error:${m.split(' ')[0]}`) },
    drainMs: opts.drainMs ?? 1000, afterCutMs: opts.afterCutMs ?? 500, closeMs: opts.closeMs ?? 300, forceMs: opts.forceMs ?? 3000,
  });
  return { shutdown, events, exits, names: () => events.map((e) => e.split('@')[0]) };
}

describe('graceful shutdown', () => {
  it('refuses new connections at once, drains the running request while background work stops, then closes resources', async () => {
    const s = await slowServer();
    const { port, finishSlow } = s;
    const inFlight = get(port, '/slow');               // started before the signal
    await sleep(50);
    const h = harness(s, { background: () => sleep(300) });
    const done = h.shutdown('SIGTERM');
    await expect(get(port, '/')).rejects.toMatchObject({ code: 'ECONNREFUSED' }); // immediately after the signal
    await sleep(100);
    finishSlow();                                       // the running request completes during shutdown
    expect(await inFlight).toEqual({ status: 200, body: 'done' });
    await done;
    expect(h.exits).toEqual([0]);
    const order = h.names();
    expect(order.indexOf('resources:start')).toBeGreaterThan(order.indexOf('background:done'));
    expect(order.at(-1)).toBe('exit:0');
    expect(s.requests.active).toBe(0);
  });

  it('closes database and Redis only after both the HTTP drain and the background stop have finished', async () => {
    const s = await slowServer();
    const inFlight = get(s.port, '/slow');
    await sleep(50);
    const h = harness(s, { background: () => sleep(100) });
    const done = h.shutdown('SIGTERM');
    await sleep(300);                                   // background is done, the request is still running
    expect(h.names()).not.toContain('resources:start');
    s.finishSlow();
    await inFlight;
    await done;
    expect(h.names()).toContain('resources:start');
  });

  it('a request still working when its connection is cut keeps the database open until its handler finishes', async () => {
    const s = await slowServer();
    const req = get(s.port, '/work').catch((e) => e);
    await sleep(50);
    const h = harness(s, { drainMs: 100, afterCutMs: 1000 });
    await h.shutdown('SIGTERM');
    expect(await req).toMatchObject({ code: 'ECONNRESET' });   // its connection was cut at the drain limit
    const order = h.names();
    expect(order.some((e) => e.startsWith('warn:1 request(s) still running'))).toBe(true);
    // the handler kept working after the cut; database and Redis were closed only after it finished
    expect(order.indexOf('handler:done')).toBeGreaterThan(-1);
    expect(order.indexOf('resources:start')).toBeGreaterThan(order.indexOf('handler:done'));
    expect(order.some((e) => e.startsWith('warn:1 request handler(s) still running'))).toBe(false);
    expect(s.requests.active).toBe(0);
    expect(h.exits).toEqual([0]);
  });

  it('a handler that never finishes cannot hold shutdown: resources close after the extra limit, with a warning', async () => {
    const s = await slowServer();
    const stuck = get(s.port, '/forever').catch((e) => e);
    await sleep(50);
    const h = harness(s, { drainMs: 200, afterCutMs: 200 });
    const t0 = Date.now();
    await h.shutdown('SIGTERM');
    expect(Date.now() - t0).toBeLessThan(800);          // 200 + 200 + close, not forever
    expect(await stuck).toMatchObject({ code: 'ECONNRESET' });
    const order = h.names();
    expect(order.some((e) => e.startsWith('warn:1 request handler(s) still running 0.2 s after'))).toBe(true);
    expect(order.indexOf('resources:start')).toBeGreaterThan(-1);
    expect(h.exits).toEqual([0]);
  });

  it('limits closing database and Redis, and still exits 0', async () => {
    const s = await slowServer();
    const h = harness(s, { resources: () => new Promise(() => undefined), closeMs: 200 });
    const t0 = Date.now();
    await h.shutdown('SIGTERM');
    expect(Date.now() - t0).toBeLessThan(500);
    expect(h.names().some((e) => e.startsWith('warn:database or Redis did not close'))).toBe(true);
    expect(h.exits).toEqual([0]);
  });

  it('forces exit 1 at the overall limit if background work never finishes, and ignores a second signal', async () => {
    const s = await slowServer();
    const h = harness(s, { background: () => new Promise(() => undefined), forceMs: 300 });
    void h.shutdown('SIGTERM');
    void h.shutdown('SIGINT');                          // ignored
    await sleep(450);
    expect(h.exits).toEqual([1]);
    expect(h.events.filter((e) => e.startsWith('background:start'))).toHaveLength(1);
  });
});
