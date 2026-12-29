import { Router, type Request, type Response } from 'express';
import { imageHostOrigins } from '../../config/env.js';
import { applicationsOpen, type PolicyConfig, type ReviewCapabilities } from '../../config/sellerPolicy.js';
import { authOf, requireAuth, requireVerifiedEmail } from '../../middleware/auth.js';
import { clientIp, limit } from '../../middleware/rateLimit.js';
import type { AuditActor } from '../../shared/audit.js';
import { AppError } from '../../shared/errors.js';
import { ok, validate } from '../../shared/http.js';
import { idempotencyKeyHeader } from '../orders/orders.schemas.js';
import { APPLICATION_EDIT_STATUSES } from './permissions.js';
import * as parts from './catalog-parts.service.js';
import { listInventoryQuery, listMovementsQuery, stockAdjustmentBody } from './inventory.schemas.js';
import * as inventory from './inventory.service.js';
import {
  createColorBody, createImageBody, createProductBody, createSizeBody, createVariantBody, listSellerProductsQuery, updateColorBody,
  updateImageBody, updateProductBody, updateSizeBody, updateStoreBody, updateVariantBody,
} from './products.schemas.js';
import * as products from './products.service.js';
import { createApplicationBody, updateApplicationBody } from './seller.schemas.js';
import * as seller from './seller.service.js';
import {
  LIVE_STATUSES, loadStoreContext, loadStoreProduct, loadStoreVariant, productOf, PROFILE_EDIT_STATUSES, requireStorePermission, storeOf,
} from './store-context.js';
import * as variants from './variants.service.js';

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
 * id. Order: requireAuth, loadStoreContext, requireStorePermission (role, then store status), rate limit, handler. Product routes: rate limit, scoped lookup
 * (404) with product status (409), body (422), handler; the service then checks everything again under its locks.
 * `imageOrigins` is a parameter only so tests can check the "no image host" case.
 */
export function createSellerRouter(config: PolicyConfig, capabilities: ReviewCapabilities, imageOrigins: readonly string[] = imageHostOrigins) {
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

  r.patch('/seller/store', requireAuth, loadStoreContext, requireStorePermission('store.profile.write', PROFILE_EDIT_STATUSES),
    limit('SELLER_WRITE'), validate({ body: updateStoreBody }), async (req, res) => {
      ok(res, await seller.updateStore(storeOf(res), actorOf(req, res), res.locals.body, imageOrigins));
    });

  // ---- Products (6.3) ----
  const read = [requireAuth, loadStoreContext, requireStorePermission('store.read'), limit('SELLER_READ')];
  /** Store statuses in which some product of the store can be changed; the product's own status narrows it further */
  const write = [requireAuth, loadStoreContext, requireStorePermission('products.write', PROFILE_EDIT_STATUSES), limit('SELLER_WRITE')];
  const liveWrite = [requireAuth, loadStoreContext, requireStorePermission('products.write', LIVE_STATUSES), limit('SELLER_WRITE')];

  r.get('/seller/products', ...read, validate({ query: listSellerProductsQuery }), async (_req, res) => {
    ok(res, await products.listProducts(storeOf(res).sellerId, res.locals.query));
  });
  r.post('/seller/products', ...write, validate({ body: createProductBody }), async (req, res) => {
    ok(res, await products.createProduct(storeOf(res), actorOf(req, res), res.locals.body), 201);
  });
  r.get('/seller/products/:productId', ...read, loadStoreProduct(null), async (_req, res) => {
    ok(res, await products.getProduct(storeOf(res).sellerId, productOf(res).id));
  });
  r.patch('/seller/products/:productId', ...write, loadStoreProduct('edit'), validate({ body: updateProductBody }), async (req, res) => {
    ok(res, await products.updateProduct(storeOf(res), productOf(res).id, actorOf(req, res), res.locals.body, imageOrigins));
  });
  r.post('/seller/products/:productId/submit', ...liveWrite, loadStoreProduct('submit'), async (req, res) => {
    ok(res, await products.submitProduct(storeOf(res), productOf(res).id, actorOf(req, res)));
  });
  r.post('/seller/products/:productId/withdraw', ...liveWrite, loadStoreProduct('withdraw'), async (req, res) => {
    ok(res, await products.withdrawProduct(storeOf(res), productOf(res).id, actorOf(req, res)));
  });
  r.post('/seller/products/:productId/archive', ...write, loadStoreProduct('archive'), async (req, res) => {
    ok(res, await products.archiveProduct(storeOf(res), productOf(res).id, actorOf(req, res)));
  });
  r.post('/seller/products/:productId/restore', ...liveWrite, loadStoreProduct('restore'), async (req, res) => {
    ok(res, await products.restoreProduct(storeOf(res), productOf(res).id, actorOf(req, res)));
  });

  r.post('/seller/products/:productId/colors', ...write, loadStoreProduct('parts'), validate({ body: createColorBody }), async (req, res) => {
    ok(res, await parts.createColor(storeOf(res), productOf(res).id, actorOf(req, res), res.locals.body), 201);
  });
  r.patch('/seller/products/:productId/colors/:colorId', ...write, loadStoreProduct('parts', 'colorId'), validate({ body: updateColorBody }), async (req, res) => {
    ok(res, await parts.updateColor(storeOf(res), productOf(res).id, req.params.colorId as string, actorOf(req, res), res.locals.body));
  });
  r.delete('/seller/products/:productId/colors/:colorId', ...write, loadStoreProduct('parts', 'colorId'), async (req, res) => {
    ok(res, await parts.deleteColor(storeOf(res), productOf(res).id, req.params.colorId as string, actorOf(req, res)));
  });
  r.post('/seller/products/:productId/sizes', ...write, loadStoreProduct('parts'), validate({ body: createSizeBody }), async (req, res) => {
    ok(res, await parts.createSize(storeOf(res), productOf(res).id, actorOf(req, res), res.locals.body), 201);
  });
  r.patch('/seller/products/:productId/sizes/:sizeId', ...write, loadStoreProduct('parts', 'sizeId'), validate({ body: updateSizeBody }), async (req, res) => {
    ok(res, await parts.updateSize(storeOf(res), productOf(res).id, req.params.sizeId as string, actorOf(req, res), res.locals.body));
  });
  r.delete('/seller/products/:productId/sizes/:sizeId', ...write, loadStoreProduct('parts', 'sizeId'), async (req, res) => {
    ok(res, await parts.deleteSize(storeOf(res), productOf(res).id, req.params.sizeId as string, actorOf(req, res)));
  });
  r.post('/seller/products/:productId/images', ...write, loadStoreProduct('edit'), validate({ body: createImageBody }), async (req, res) => {
    ok(res, await parts.createImage(storeOf(res), productOf(res).id, actorOf(req, res), res.locals.body, imageOrigins), 201);
  });
  r.patch('/seller/products/:productId/images/:imageId', ...write, loadStoreProduct('edit', 'imageId'), validate({ body: updateImageBody }), async (req, res) => {
    ok(res, await parts.updateImage(storeOf(res), productOf(res).id, req.params.imageId as string, actorOf(req, res), res.locals.body, imageOrigins));
  });
  r.delete('/seller/products/:productId/images/:imageId', ...write, loadStoreProduct('edit', 'imageId'), async (req, res) => {
    ok(res, await parts.deleteImage(storeOf(res), productOf(res).id, req.params.imageId as string, actorOf(req, res)));
  });

  r.post('/seller/products/:productId/variants', ...write, loadStoreProduct('parts'), validate({ body: createVariantBody }), async (req, res) => {
    ok(res, await variants.createVariant(storeOf(res), productOf(res).id, actorOf(req, res), res.locals.body), 201);
  });
  // The body decides which permission applies: at least one of them here, then every field sent in the service
  r.patch('/seller/variants/:variantId', requireAuth, loadStoreContext, requireStorePermission(['products.write', 'prices.write'], PROFILE_EDIT_STATUSES),
    limit('SELLER_WRITE'), loadStoreVariant('edit'), validate({ body: updateVariantBody }), async (req, res) => {
      ok(res, await variants.updateVariant(storeOf(res), productOf(res).id, req.params.variantId as string, actorOf(req, res), res.locals.body));
    });

  // ---- Inventory (6.4) ----
  r.get('/seller/inventory', ...read, validate({ query: listInventoryQuery }), async (_req, res) => {
    ok(res, await inventory.listInventory(storeOf(res).sellerId, res.locals.query));
  });
  r.post('/seller/variants/:variantId/stock-adjustments', requireAuth, loadStoreContext, requireStorePermission('inventory.adjust', PROFILE_EDIT_STATUSES),
    limit('SELLER_STOCK'), loadStoreVariant('stock'), validate({ body: stockAdjustmentBody }), async (req, res) => {
      const key = idempotencyKeyHeader.safeParse(req.get('Idempotency-Key'));
      if (!key.success) throw new AppError(422, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with a UUID for each stock change.');
      const result = await inventory.adjustStock(storeOf(res), productOf(res).id, req.params.variantId as string, actorOf(req, res), key.data, res.locals.body);
      ok(res, result, result.repeated ? 200 : 201);
    });
  r.get('/seller/variants/:variantId/stock-movements', ...read, loadStoreVariant(null), validate({ query: listMovementsQuery }), async (req, res) => {
    ok(res, await inventory.listMovements(storeOf(res).sellerId, req.params.variantId as string, res.locals.query));
  });

  return r;
}
