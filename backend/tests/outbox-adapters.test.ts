/**
 * Gate G3: the email adapters really stop a request at the send timeout and close the connection.
 * Real nodemailer SMTP and real fetch, against real local servers; nothing is mocked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { httpAdapter, SendAbortedError, smtpAdapter } from '../src/modules/outbox/adapters.js';
import { startHttp, startSilentTcp, startSmtp, waitFor } from './mailServers.js';

const mail = { to: 'ada@test.ng', subject: 'KOVA order KV-T-1 received', text: 'Hello' };
const opts = (signal: AbortSignal) => ({ signal, idempotencyKey: '0b4c3f7e-1111-4222-8333-944455556666', messageId: '<outbox.0b4c3f7e-1111-4222-8333-944455556666@kova.ng>' });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
const timeout = (ms: number) => AbortSignal.timeout(ms);

describe('SMTP adapter (nodemailer over a real TCP connection)', () => {
  it('delivers with the event-derived Message-ID', async () => {
    const smtp = await startSmtp(); cleanups.push(smtp.close);
    const a = smtpAdapter({ host: '127.0.0.1', port: smtp.port, from: 'KOVA <no-reply@kova.ng>', sendTimeoutMs: 2000 });
    await a.send(mail, opts(timeout(2000)));
    expect(smtp.messages).toHaveLength(1);
    expect(smtp.messages[0]).toMatchObject({ to: 'ada@test.ng', messageId: '<outbox.0b4c3f7e-1111-4222-8333-944455556666@kova.ng>', subject: mail.subject });
  });

  it('aborts at the timeout when the server never greets, and closes the socket', async () => {
    const tcp = await startSilentTcp(); cleanups.push(tcp.close);
    const a = smtpAdapter({ host: '127.0.0.1', port: tcp.port, from: 'KOVA <no-reply@kova.ng>', sendTimeoutMs: 10_000 }); // backup timeouts 8 s: the abort must win
    const started = Date.now();
    await expect(a.send(mail, opts(timeout(300)))).rejects.toBeInstanceOf(SendAbortedError);
    expect(Date.now() - started).toBeLessThan(1000);
    await waitFor(() => tcp.closes.length === 1, 1000); // the server saw the connection close
  });

  it('aborts at the timeout when the server stalls after receiving the message, and closes the socket', async () => {
    const smtp = await startSmtp(() => 'hang'); cleanups.push(smtp.close);
    const a = smtpAdapter({ host: '127.0.0.1', port: smtp.port, from: 'KOVA <no-reply@kova.ng>', sendTimeoutMs: 10_000 });
    const started = Date.now();
    await expect(a.send(mail, opts(timeout(300)))).rejects.toBeInstanceOf(SendAbortedError);
    expect(Date.now() - started).toBeLessThan(1000);
    await waitFor(() => smtp.closes.length === 1 && smtp.open === 0, 1000);
  });

  it('reports a provider refusal as an error (not a timeout)', async () => {
    const smtp = await startSmtp(() => 'reject'); cleanups.push(smtp.close);
    const a = smtpAdapter({ host: '127.0.0.1', port: smtp.port, from: 'KOVA <no-reply@kova.ng>', sendTimeoutMs: 2000 });
    const err = await a.send(mail, opts(timeout(2000))).catch((e) => e);
    expect(err).not.toBeInstanceOf(SendAbortedError);
    expect(String(err.message)).toMatch(/550|mailbox unavailable/);
  });

  it('fails fast when nothing listens', async () => {
    const a = smtpAdapter({ host: '127.0.0.1', port: 1, from: 'KOVA <no-reply@kova.ng>', sendTimeoutMs: 2000 });
    await expect(a.send(mail, opts(timeout(2000)))).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe('HTTP adapter (fetch against a real HTTP server)', () => {
  it('sends the event id as Idempotency-Key and Message-ID, with the API key', async () => {
    const api = await startHttp(); cleanups.push(api.close);
    await httpAdapter({ url: api.url, apiKey: 'k-123', from: 'KOVA <no-reply@kova.ng>' }).send(mail, opts(timeout(2000)));
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0].headers['idempotency-key']).toBe('0b4c3f7e-1111-4222-8333-944455556666');
    expect(api.requests[0].headers.authorization).toBe('Bearer k-123');
    expect(api.requests[0].body).toMatchObject({ to: 'ada@test.ng', headers: { 'Message-ID': '<outbox.0b4c3f7e-1111-4222-8333-944455556666@kova.ng>' } });
  });

  it('aborts at the timeout when the provider never answers, and the connection is closed', async () => {
    const api = await startHttp(() => 'hang'); cleanups.push(api.close);
    const started = Date.now();
    await expect(httpAdapter({ url: api.url, apiKey: 'k', from: 'x@kova.ng' }).send(mail, opts(timeout(300)))).rejects.toBeInstanceOf(SendAbortedError);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(api.requests).toHaveLength(1); // the request reached the provider: outcome unknown, so retries reuse the key
    await waitFor(() => api.closes.length === 1, 1000);
  });

  it('treats a non-2xx answer as a failure', async () => {
    const api = await startHttp(() => 503); cleanups.push(api.close);
    await expect(httpAdapter({ url: api.url, apiKey: 'k', from: 'x@kova.ng' }).send(mail, opts(timeout(2000)))).rejects.toThrow(/503/);
  });
});
