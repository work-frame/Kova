import { and, asc, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import { authTokens, sessions, users } from '../../db/schema.js';
import { SESSION_POLICY } from '../../config/rateLimits.js';
import { randomToken, sha256 } from '../../shared/crypto.js';
import { redis } from '../../shared/redis.js';
import { audit } from '../../shared/audit.js';
import type { Role } from './jwt.js';
import { trackBackground } from '../../shared/background.js';

export type Client = { ip?: string; userAgent?: string };
type DbOrTx = typeof db | Tx;

const policyFor = (role: Role) => (role === 'ADMIN' ? SESSION_POLICY.admin : SESSION_POLICY.customer);
const graceKey = (hash: string) => `rt:grace:${hash}`;

async function redisReady() {
  if (redis.status === 'wait') await redis.connect();
}

/**
 * Start a session (a sign-in on one device) and return its first refresh token.
 * Enforces the concurrent-session limit by ending the least recently used sessions.
 */
export async function createSession(userId: string, role: Role, remember: boolean, client: Client) {
  const policy = policyFor(role);
  return db.transaction(async (tx) => {
    // serialise concurrent sign-ins for the same user so the limit can't be exceeded by racing
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');

    const active = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .orderBy(asc(sessions.lastUsedAt));
    const excess = active.length - policy.maxConcurrent + 1;
    for (const s of active.slice(0, Math.max(0, excess))) {
      await tx.update(sessions).set({ revokedAt: new Date(), revokedReason: 'session_limit' }).where(eq(sessions.id, s.id));
      void audit('session_limit_evicted', { userId, ...client, meta: { sessionId: s.id } });
    }

    const expiresAt = new Date(Date.now() + (remember ? policy.rememberMs : policy.sessionMs));
    const [session] = await tx
      .insert(sessions)
      .values({ userId, persistent: remember, userAgent: client.userAgent?.slice(0, 300), ip: client.ip, expiresAt })
      .returning();
    const refreshToken = await insertRefreshToken(tx, userId, session.id, expiresAt);
    return { session, refreshToken };
  });
}

async function insertRefreshToken(tx: DbOrTx, userId: string, sessionId: string, expiresAt: Date) {
  const raw = randomToken();
  await tx.insert(authTokens).values({ userId, sessionId, type: 'REFRESH', tokenHash: sha256(raw), expiresAt });
  return raw;
}

export type RefreshResult =
  | { ok: true; userId: string; role: Role; sessionId: string; refreshToken: string; persistent: boolean; expiresAt: Date }
  | { ok: false; reason: 'invalid' | 'expired' | 'revoked' | 'reused' };

/**
 * Rotate a refresh token atomically.
 *
 * - The token row is locked (SELECT ... FOR UPDATE), so two refreshes of the same token run one
 *   after the other, never in parallel.
 * - The first request marks it used, issues a successor and remembers "old -> new" in Redis for
 *   SESSION_POLICY.refreshGraceSeconds.
 * - A second request with the same token inside that grace window (e.g. two browser tabs) receives
 *   the same successor. That is legitimate concurrency, not theft.
 * - The same token presented after the grace window means it was copied: the session is ended.
 */
export async function rotateRefreshToken(raw: string, client: Client): Promise<RefreshResult> {
  await redisReady();
  const hash = sha256(raw);
  const result = await db.transaction(async (tx): Promise<RefreshResult> => {
    const [row] = await tx
      .select({ token: authTokens, session: sessions, role: users.role, status: users.status })
      .from(authTokens)
      .innerJoin(sessions, eq(authTokens.sessionId, sessions.id))
      .innerJoin(users, eq(authTokens.userId, users.id))
      .where(and(eq(authTokens.tokenHash, hash), eq(authTokens.type, 'REFRESH')))
      .for('update', { of: authTokens });
    if (!row) return { ok: false, reason: 'invalid' };
    const { token, session } = row;
    if (session.revokedAt || row.status !== 'ACTIVE') return { ok: false, reason: 'revoked' };
    if (session.expiresAt.getTime() <= Date.now()) return { ok: false, reason: 'expired' };

    if (token.usedAt) {
      const successor = await redis.get(graceKey(hash));
      if (successor) {
        return {
          ok: true, userId: session.userId, role: row.role, sessionId: session.id,
          refreshToken: successor, persistent: session.persistent, expiresAt: session.expiresAt,
        };
      }
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revokedReason: 'refresh_reuse' })
        .where(eq(sessions.id, session.id));
      return { ok: false, reason: 'reused' };
    }

    await tx.update(authTokens).set({ usedAt: new Date() }).where(eq(authTokens.id, token.id));
    // rotation never extends the session beyond its original expiry
    const next = await insertRefreshToken(tx, session.userId, session.id, session.expiresAt);
    await tx.update(sessions).set({ lastUsedAt: new Date() }).where(eq(sessions.id, session.id));
    // written before commit: a waiting concurrent request reads it after our lock is released
    await redis.set(graceKey(hash), next, 'EX', SESSION_POLICY.refreshGraceSeconds);
    return {
      ok: true, userId: session.userId, role: row.role, sessionId: session.id,
      refreshToken: next, persistent: session.persistent, expiresAt: session.expiresAt,
    };
  });

  if (!result.ok && result.reason === 'reused') {
    const [tok] = await db.select({ userId: authTokens.userId, sessionId: authTokens.sessionId })
      .from(authTokens).where(eq(authTokens.tokenHash, hash));
    void audit('refresh_reuse_detected', { userId: tok?.userId, ...client, meta: { sessionId: tok?.sessionId } });
  }
  return result;
}

/** Find the session a refresh token belongs to (for logout via cookie). */
export async function sessionIdForRefreshToken(raw: string) {
  const [row] = await db.select({ sessionId: authTokens.sessionId, userId: authTokens.userId })
    .from(authTokens).where(eq(authTokens.tokenHash, sha256(raw)));
  return row ?? null;
}

export async function revokeSession(sessionId: string, reason: string, userId?: string) {
  const where = userId
    ? and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt))
    : and(eq(sessions.id, sessionId), isNull(sessions.revokedAt));
  const rows = await db.update(sessions).set({ revokedAt: new Date(), revokedReason: reason }).where(where).returning({ id: sessions.id });
  return rows.length > 0;
}

/** End every session of a user, optionally keeping one (the device making the request). */
export async function revokeAllSessions(userId: string, reason: string, exceptSessionId?: string, tx: DbOrTx = db) {
  const conds = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
  if (exceptSessionId) conds.push(ne(sessions.id, exceptSessionId));
  const rows = await tx.update(sessions).set({ revokedAt: new Date(), revokedReason: reason }).where(and(...conds)).returning({ id: sessions.id });
  return rows.length;
}

export async function listActiveSessions(userId: string) {
  return db
    .select({
      id: sessions.id, userAgent: sessions.userAgent, ip: sessions.ip, persistent: sessions.persistent,
      createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt, expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.lastUsedAt));
}

/** Used by the auth middleware on every request. */
export async function loadActiveSession(sessionId: string, userId: string) {
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
  if (!row) return null;
  if (row.session.revokedAt || row.session.expiresAt.getTime() <= Date.now() || row.user.status !== 'ACTIVE') return null;
  return row;
}

/** Called without waiting (`void touchSession(...)`); tracked as background work (shared/background.ts) */
export function touchSession(sessionId: string, lastUsedAt: Date): Promise<void> {
  if (Date.now() - lastUsedAt.getTime() < SESSION_POLICY.touchIntervalSeconds * 1000) return Promise.resolve();
  return trackBackground(async () => {
    await db.update(sessions).set({ lastUsedAt: new Date() }).where(eq(sessions.id, sessionId));
  });
}

/** One-time tokens for password reset and email verification (not tied to a session). */
export async function issueOneTimeToken(userId: string, type: 'PASSWORD_RESET' | 'EMAIL_VERIFY', ttlMs: number) {
  const raw = randomToken();
  await db.transaction(async (tx) => {
    // a new link invalidates earlier unused links of the same type
    await tx.update(authTokens).set({ revokedAt: new Date() }).where(
      and(eq(authTokens.userId, userId), eq(authTokens.type, type), isNull(authTokens.usedAt), isNull(authTokens.revokedAt)),
    );
    await tx.insert(authTokens).values({ userId, type, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + ttlMs) });
  });
  return raw;
}

/** Consume a one-time token inside a transaction. Returns the user id, or null if invalid, expired or used. */
export async function consumeOneTimeToken(tx: Tx, raw: string, type: 'PASSWORD_RESET' | 'EMAIL_VERIFY') {
  const [row] = await tx.select().from(authTokens)
    .where(and(eq(authTokens.tokenHash, sha256(raw)), eq(authTokens.type, type)))
    .for('update');
  if (!row || row.usedAt || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return null;
  await tx.update(authTokens).set({ usedAt: new Date() }).where(eq(authTokens.id, row.id));
  return row.userId;
}
