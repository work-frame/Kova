import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { verifyAccessToken, type Role } from '../modules/auth/jwt.js';
import { loadActiveSession, touchSession } from '../modules/auth/sessions.service.js';
import { AppError } from '../shared/errors.js';

export type AuthContext = { userId: string; sessionId: string; role: Role; emailVerified: boolean };

/** res.locals.auth after requireAuth */
export const authOf = (res: Response) => res.locals.auth as AuthContext;

/**
 * Bearer access token -> verified claims -> session still active -> user still active.
 * The session check makes logout, "end this session" and theft detection take effect immediately,
 * not when the 15-minute access token expires.
 */
export const requireAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const claims = token ? verifyAccessToken(token) : null;
    if (!claims) return next(AppError.unauthorized());
    const row = await loadActiveSession(claims.sid, claims.sub);
    if (!row) return next(new AppError(401, 'SESSION_ENDED', 'Your session has ended. Please sign in again.'));
    res.locals.auth = {
      userId: row.user.id,
      sessionId: row.session.id,
      role: row.user.role, // from the database, not the token: role changes apply at once
      emailVerified: Boolean(row.user.emailVerifiedAt),
    } satisfies AuthContext;
    void touchSession(row.session.id, row.session.lastUsedAt);
    next();
  } catch (err) {
    next(err);
  }
};

/** Role from the database (requireAuth). Named, and tagged with its role, so the route-table tests can find it. */
export const requireRole = (role: Role): RequestHandler & { role: Role } => {
  const guard: RequestHandler = (_req, res, next) => {
    if (authOf(res)?.role !== role) return next(AppError.forbidden());
    next();
  };
  Object.defineProperty(guard, 'name', { value: 'requireRole' });
  return Object.assign(guard, { role });
};

/** For sensitive features only (e.g. opening a seller store). Ordering does not require it. */
export const requireVerifiedEmail: RequestHandler = (_req, res, next) => {
  if (!authOf(res)?.emailVerified) {
    return next(new AppError(403, 'EMAIL_NOT_VERIFIED', 'Please verify your email address first.'));
  }
  next();
};
