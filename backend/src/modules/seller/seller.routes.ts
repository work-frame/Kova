import { Router, type Request, type Response } from 'express';
import { applicationsOpen, type PolicyConfig, type ReviewCapabilities } from '../../config/sellerPolicy.js';
import { authOf, requireAuth, requireVerifiedEmail } from '../../middleware/auth.js';
import { clientIp, limit } from '../../middleware/rateLimit.js';
import type { AuditActor } from '../../shared/audit.js';
import { ok, validate } from '../../shared/http.js';
import { APPLICATION_EDIT_STATUSES } from './permissions.js';
import { createApplicationBody, updateApplicationBody } from './seller.schemas.js';
import * as seller from './seller.service.js';
import { loadStoreContext, requireStorePermission, storeOf } from './store-context.js';

/**
 * Seller routes that do not pass through loadStoreContext. The route-table test (S1) fails if any other /seller route
 * lacks it. Invitation accept joins this list in build step 6.
 */
export const UNGUARDED_SELLER_ROUTES = ['POST /seller/application'] as const;

const actorOf = (req: Request, res: Response): AuditActor => ({
  userId: authOf(res).userId, ip: clientIp(req), userAgent: req.get('user-agent') ?? undefined,
});

/**
 * /seller routes (seller portal 6.1). Every route acts on "my store", found from the session; no route takes a store
 * id. Order: requireAuth, loadStoreContext, requireStorePermission (role, then store status), rate limit, handler.
 */
export function createSellerRouter(config: PolicyConfig, capabilities: ReviewCapabilities) {
  const r = Router();
  const open = () => applicationsOpen(config, capabilities);

  // Applying works before any store exists: verified email, then the service checks ADMIN (D8), membership, open (5.4)
  r.post('/seller/application', requireAuth, requireVerifiedEmail, limit('SELLER_APPLY'), validate({ body: createApplicationBody }),
    async (req, res) => {
      const auth = authOf(res);
      ok(res, await seller.createApplication({ userId: auth.userId, role: auth.role }, actorOf(req, res), res.locals.body, open()), 201);
    });

  r.get('/seller/application', requireAuth, loadStoreContext, requireStorePermission('store.read'), limit('SELLER_READ'),
    async (_req, res) => {
      ok(res, await seller.getApplication(storeOf(res)));
    });

  r.patch('/seller/application', requireAuth, loadStoreContext, requireStorePermission('application.write', APPLICATION_EDIT_STATUSES),
    limit('SELLER_WRITE'), validate({ body: updateApplicationBody }), async (req, res) => {
      ok(res, await seller.updateApplication(storeOf(res), actorOf(req, res), res.locals.body));
    });

  r.post('/seller/application/resubmit', requireAuth, loadStoreContext, requireStorePermission('application.write', ['REJECTED']),
    limit('SELLER_APPLY'), async (req, res) => {
      ok(res, await seller.resubmitApplication(storeOf(res), actorOf(req, res), open()));
    });

  r.get('/seller/store', requireAuth, loadStoreContext, requireStorePermission('store.read'), limit('SELLER_READ'),
    async (_req, res) => {
      ok(res, await seller.getStore(storeOf(res)));
    });

  return r;
}
