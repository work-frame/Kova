/**
 * Real network servers for outbox tests (gate G3): an SMTP server (smtp-server, the nodemailer project's server),
 * a TCP server that never greets, and an HTTP server. Each records what it received and when connections closed.
 */
import http from 'node:http';
import net from 'node:net';
import { SMTPServer } from 'smtp-server';
import type { AddressInfo } from 'node:net';

export type Received = { to: string; messageId: string; subject: string; raw: string; at: number };
type Behaviour = 'accept' | 'reject' | 'hang' | { delayMs: number };

/**
 * Note: smtp-server always waits 100 ms before its greeting (early-talker check), so one full send costs about
 * 150 ms here before any delay added below. Timing tests size their delays against that.
 */
export async function startSmtp(behave: (n: number, raw: string) => Behaviour | Promise<Behaviour> = () => 'accept') {
  const messages: Received[] = [];
  const closes: number[] = [];
  let seen = 0;
  let open = 0;
  let maxOpen = 0;
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    logger: false,
    disableReverseLookup: true, // no DNS lookups in tests
    onConnect(_s, cb) { open++; maxOpen = Math.max(maxOpen, open); cb(); },
    onClose() { open--; closes.push(Date.now()); },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', async () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const b = await behave(++seen, raw);
        const record = () => messages.push({
          to: session.envelope.rcptTo.map((r) => r.address).join(','),
          messageId: raw.match(/^Message-ID:\s*(.+)$/im)?.[1]?.trim() ?? '',
          subject: raw.match(/^Subject:\s*(.+)$/im)?.[1]?.trim() ?? '',
          raw, at: Date.now(),
        });
        if (b === 'hang') return; // never answers: the client must give up and close
        if (b === 'reject') return cb(Object.assign(new Error('mailbox unavailable'), { responseCode: 550 }));
        if (typeof b === 'object') await new Promise((r) => setTimeout(r, b.delayMs));
        record();
        cb();
      });
    },
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.server.address() as AddressInfo).port;
  return {
    port, messages, closes,
    get maxOpen() { return maxOpen; },
    get open() { return open; },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/**
 * Accepts TCP connections, reads and discards whatever arrives, and never answers (no SMTP greeting, no Redis or
 * PostgreSQL reply). It must read: a socket that never reads cannot notice the other side closing, so it could not
 * report the closes the tests check.
 */
export async function startSilentTcp() {
  const closes: number[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.resume(); // read and discard
    sock.on('close', () => { closes.push(Date.now()); sockets.delete(sock); });
    sock.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    port: (server.address() as AddressInfo).port, closes,
    close: () => { for (const s of sockets) s.destroy(); return new Promise<void>((r) => server.close(() => r())); },
  };
}

export type HttpReq = { headers: http.IncomingHttpHeaders; body: any; at: number };
export async function startHttp(behave: (n: number) => 'ok' | 'hang' | number = () => 'ok') {
  const requests: HttpReq[] = [];
  const closes: number[] = [];
  const sockets = new Set<net.Socket>();
  let n = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      requests.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString() || '{}'), at: Date.now() });
      const b = behave(++n);
      if (b === 'hang') return; // never responds
      res.writeHead(b === 'ok' ? 200 : b, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: `msg-${n}` }));
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => { closes.push(Date.now()); sockets.delete(s); }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/send`, requests, closes,
    close: () => { for (const s of sockets) s.destroy(); return new Promise<void>((r) => server.close(() => r())); },
  };
}

export const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};
