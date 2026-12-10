import { Router } from 'express';
import { authOf, requireAuth } from '../../middleware/auth.js';
import { limit } from '../../middleware/rateLimit.js';
import { ok, validate } from '../../shared/http.js';
import { AppError } from '../../shared/errors.js';
import { audit } from '../../shared/audit.js';
import { clientOf } from '../auth/auth.routes.js';
import * as auth from '../auth/auth.service.js';
import { listActiveSessions, revokeSession } from '../auth/sessions.service.js';
import { clearRefreshCookie } from '../auth/cookies.js';
import * as account from './account.service.js';
import { changePasswordBody, createAddressBody, idParam, updateAddressBody, updateProfileBody } from './account.schemas.js';

export const accountRouter = Router();
accountRouter.use('/account', requireAuth);

accountRouter.get('/account/profile', async (_req, res) => {
  ok(res, await auth.getUser(authOf(res).userId));
});

accountRouter.patch('/account/profile', limit('ACCOUNT_WRITE'), validate({ body: updateProfileBody }), async (req, res) => {
  ok(res, await account.updateProfile(authOf(res).userId, res.locals.body, clientOf(req)));
});

/** Keeps this device signed in and ends every other session */
accountRouter.post('/account/change-password', limit('ACCOUNT_WRITE'), validate({ body: changePasswordBody }), async (req, res) => {
  const { userId, sessionId } = authOf(res);
  await auth.changePassword(userId, sessionId, res.locals.body.currentPassword, res.locals.body.newPassword, clientOf(req));
  ok(res, { changed: true });
});

// ---- Sessions (signed-in devices)

accountRouter.get('/account/sessions', async (_req, res) => {
  const { userId, sessionId } = authOf(res);
  const rows = await listActiveSessions(userId);
  ok(res, rows.map((s) => ({ ...s, current: s.id === sessionId })));
});

accountRouter.delete('/account/sessions/:id', limit('ACCOUNT_WRITE'), validate({ params: idParam }), async (req, res) => {
  const { userId, sessionId } = authOf(res);
  const id = res.locals.params.id as string;
  // scoped to the user: another user's session id is "not found"
  if (!(await revokeSession(id, 'user_revoked', userId))) throw AppError.notFound('Session');
  void audit('session_revoked', { userId, ...clientOf(req), meta: { sessionId: id } });
  if (id === sessionId) clearRefreshCookie(res);
  res.status(204).end();
});

// ---- Address book

accountRouter.get('/account/addresses', async (_req, res) => {
  ok(res, await account.listAddresses(authOf(res).userId));
});

accountRouter.post('/account/addresses', limit('ACCOUNT_WRITE'), validate({ body: createAddressBody }), async (_req, res) => {
  ok(res, await account.createAddress(authOf(res).userId, res.locals.body), 201);
});

accountRouter.patch('/account/addresses/:id', limit('ACCOUNT_WRITE'), validate({ params: idParam, body: updateAddressBody }), async (_req, res) => {
  ok(res, await account.updateAddress(authOf(res).userId, res.locals.params.id, res.locals.body));
});

accountRouter.post('/account/addresses/:id/default', limit('ACCOUNT_WRITE'), validate({ params: idParam }), async (_req, res) => {
  ok(res, await account.setDefaultAddress(authOf(res).userId, res.locals.params.id));
});

accountRouter.delete('/account/addresses/:id', limit('ACCOUNT_WRITE'), validate({ params: idParam }), async (_req, res) => {
  await account.deleteAddress(authOf(res).userId, res.locals.params.id);
  res.status(204).end();
});
