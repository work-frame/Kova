import { Router, type Request } from 'express';
import { limit, clientIp } from '../../middleware/rateLimit.js';
import { requireSameOrigin } from '../../middleware/csrf.js';
import { authOf, requireAuth } from '../../middleware/auth.js';
import { ok, validate } from '../../shared/http.js';
import { AppError } from '../../shared/errors.js';
import * as auth from './auth.service.js';
import { forgotBody, loginBody, registerBody, resetBody, verifyEmailBody } from './auth.schemas.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './cookies.js';
import { revokeAllSessions, revokeSession, rotateRefreshToken, sessionIdForRefreshToken } from './sessions.service.js';
import { signAccessToken } from './jwt.js';
import { audit } from '../../shared/audit.js';

export const authRouter = Router();

export const clientOf = (req: Request) => ({ ip: clientIp(req), userAgent: req.get('user-agent') ?? undefined });

/** POST /auth/register: create an account and sign in */
authRouter.post('/auth/register', limit('REGISTER'), validate({ body: registerBody }), async (req, res) => {
  const session = await auth.register(res.locals.body, clientOf(req));
  setRefreshCookie(res, session.refreshToken, true, session.session.expiresAt);
  ok(res, { user: session.user, accessToken: session.accessToken }, 201);
});

/** POST /auth/login */
authRouter.post('/auth/login', limit('LOGIN_IP'), validate({ body: loginBody }), async (req, res) => {
  const session = await auth.login(res.locals.body, clientOf(req));
  setRefreshCookie(res, session.refreshToken, session.session.persistent, session.session.expiresAt);
  ok(res, { user: session.user, accessToken: session.accessToken });
});

/** POST /auth/refresh: rotate the refresh cookie and get a new access token */
authRouter.post('/auth/refresh', limit('REFRESH'), requireSameOrigin, async (req, res) => {
  const raw = readRefreshCookie(req);
  if (!raw) throw AppError.unauthorized('Please sign in.');
  const result = await rotateRefreshToken(raw, clientOf(req));
  if (!result.ok) {
    clearRefreshCookie(res);
    throw new AppError(401, 'SESSION_ENDED', 'Your session has ended. Please sign in again.');
  }
  setRefreshCookie(res, result.refreshToken, result.persistent, result.expiresAt);
  const user = await auth.getUser(result.userId);
  ok(res, { user, accessToken: signAccessToken({ sub: result.userId, sid: result.sessionId, role: result.role }) });
});

/** POST /auth/logout: end this device's session */
authRouter.post('/auth/logout', requireSameOrigin, async (req, res) => {
  const raw = readRefreshCookie(req);
  if (raw) {
    const found = await sessionIdForRefreshToken(raw);
    if (found?.sessionId) {
      await revokeSession(found.sessionId, 'logout');
      void audit('logout', { userId: found.userId, ...clientOf(req) });
    }
  }
  clearRefreshCookie(res);
  res.status(204).end();
});

/** POST /auth/logout-all: end every session, including this one */
authRouter.post('/auth/logout-all', requireAuth, async (req, res) => {
  const { userId } = authOf(res);
  const count = await revokeAllSessions(userId, 'logout_all');
  void audit('logout_all', { userId, ...clientOf(req), meta: { count } });
  clearRefreshCookie(res);
  ok(res, { sessionsEnded: count });
});

authRouter.get('/auth/me', requireAuth, async (_req, res) => {
  ok(res, await auth.getUser(authOf(res).userId));
});

/** Always 200, whether or not the email exists */
authRouter.post('/auth/forgot-password', limit('PASSWORD_RESET_IP'), validate({ body: forgotBody }), async (req, res) => {
  await auth.forgotPassword(res.locals.body.email, clientOf(req));
  ok(res, { sent: true });
});

authRouter.post('/auth/reset-password', limit('PASSWORD_RESET_IP'), validate({ body: resetBody }), async (req, res) => {
  await auth.resetPassword(res.locals.body.token, res.locals.body.newPassword, clientOf(req));
  clearRefreshCookie(res);
  ok(res, { reset: true });
});

authRouter.post('/auth/verify-email', limit('PASSWORD_RESET_IP'), validate({ body: verifyEmailBody }), async (req, res) => {
  await auth.verifyEmail(res.locals.body.token, clientOf(req));
  ok(res, { verified: true });
});

authRouter.post('/auth/resend-verification', requireAuth, limit('VERIFY_EMAIL_RESEND'), async (_req, res) => {
  ok(res, await auth.resendVerification(authOf(res).userId));
});
