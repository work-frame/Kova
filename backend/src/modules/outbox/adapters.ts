import net from 'node:net';
import nodemailer from 'nodemailer';

/**
 * Email delivery adapters for the outbox worker (design section 2a, gate G3).
 *
 * Every send receives:
 *   signal          aborted by the worker when OUTBOX_SEND_TIMEOUT_MS passes; the adapter must stop the request
 *                   and close its connection
 *   idempotencyKey  the outbox event id; identical on every retry of one event
 *   messageId       derived from the event id; identical on every retry. Not a deduplication guarantee: mail servers
 *                   and clients may still deliver and show both copies
 * Delivery is at least once. Only a provider that honours idempotencyKey can drop a repeated send; SMTP cannot.
 * An adapter resolves only when the provider accepted the message, and rejects otherwise.
 */
export type OutgoingMail = { to: string; subject: string; text: string };
export type SendOptions = { signal: AbortSignal; idempotencyKey: string; messageId: string };
export interface EmailAdapter {
  readonly name: string;
  send(mail: OutgoingMail, opts: SendOptions): Promise<void>;
}

export class SendAbortedError extends Error {
  constructor() { super('timeout'); this.name = 'SendAbortedError'; }
}

/**
 * SMTP (development: Mailpit). Each send opens its own connection through getSocket, so the worker holds the socket
 * and destroys it on abort. Connection, greeting and socket timeouts are all set below the send timeout as a second
 * line of defence.
 */
export function smtpAdapter(cfg: { host: string; port: number; from: string; sendTimeoutMs: number }): EmailAdapter {
  const inner = Math.max(100, Math.floor(cfg.sendTimeoutMs * 0.8));
  return {
    name: 'smtp',
    async send(mail, { signal, messageId }) {
      if (signal.aborted) throw new SendAbortedError();
      let socket: net.Socket | undefined;
      const onAbort = () => socket?.destroy(new SendAbortedError());
      signal.addEventListener('abort', onAbort, { once: true });
      const transport = nodemailer.createTransport({
        host: cfg.host, port: cfg.port, secure: false,
        connectionTimeout: inner, greetingTimeout: inner, socketTimeout: inner,
        getSocket: (_o: unknown, cb: (err: Error | null, s?: { connection: net.Socket }) => void) => {
          const s = net.connect({ host: cfg.host, port: cfg.port });
          socket = s;
          let settled = false;
          s.once('connect', () => { if (!settled) { settled = true; cb(null, { connection: s }); } });
          s.once('error', (err) => { if (!settled) { settled = true; cb(err); } });
          s.once('close', () => { if (!settled) { settled = true; cb(signal.aborted ? new SendAbortedError() : new Error('connection closed')); } });
        },
      } as nodemailer.TransportOptions);
      try {
        await transport.sendMail({ from: cfg.from, to: mail.to, subject: mail.subject, text: mail.text, messageId });
      } catch (err) {
        if (signal.aborted) throw new SendAbortedError();
        throw err;
      } finally {
        signal.removeEventListener('abort', onAbort);
        socket?.destroy();
        transport.close();
      }
    },
  };
}

/**
 * HTTP provider API. Generic JSON adapter; the chosen provider (owner decision, still open) gets its own adapter with
 * the same contract and must pass the same G3 tests. The signal is passed to fetch, which closes the connection on abort.
 */
export function httpAdapter(cfg: { url: string; apiKey: string; from: string }): EmailAdapter {
  return {
    name: 'http',
    async send(mail, { signal, idempotencyKey, messageId }) {
      let res: Response;
      try {
        res = await fetch(cfg.url, {
          method: 'POST',
          signal,
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${cfg.apiKey}`,
            'idempotency-key': idempotencyKey,
          },
          body: JSON.stringify({ from: cfg.from, to: mail.to, subject: mail.subject, text: mail.text, headers: { 'Message-ID': messageId } }),
        });
      } catch (err) {
        if (signal.aborted) throw new SendAbortedError();
        throw err;
      }
      const body = await res.text().catch(() => '');
      if (!res.ok) throw new Error(`provider answered ${res.status}: ${body.slice(0, 200)}`);
    },
  };
}
