import { Router, type Request, type Response } from 'express';
import type { PolicyConfig, ReviewPath } from '../../config/sellerPolicy.js';
import { authOf, requireAuth, requireRole } from '../../middleware/auth.js';
import { clientIp, limit } from '../../middleware/rateLimit.js';
import type { AuditActor } from '../../shared/audit.js';
import { ok, validate } from '../../shared/http.js';
import { approveBody, listSellersQuery, reasonBody, rejectBody, sellerIdParam } from '../seller/seller.schemas.js';
import { adminProductsQuery, productIdParam } from '../seller/products.schemas.js';
import { requireAdminMfa } from './admin-mfa.js';
import * as products from './products.service.js';
import * as sellers from './sellers.service.js';

export const adminActor = (req: Request, res: Response): AuditActor => ({
  userId: authOf(res).userId, ip: clientIp(req), userAgent: req.get('user-agent') ?? undefined,
});

/** Route paths that make up each review group (6.1a) */
const SELLER_REVIEW_ROUTES = ['approve', 'reject', 'reopen', 'suspend', 'reinstate', 'close'].map((a) => `POST /admin/sellers/:sellerId/${a}`);
const PRODUCT_REVIEW_ROUTES = ['approve', 'reject', 'take-down'].map((a) => `POST /admin/products/:productId/${a}`);

/**
 * Admin routes (6.6). Order on every route: requireAuth, requireRole('ADMIN'), requireAdminMfa, then ADMIN_WRITE for
 * writes. app.ts mounts this router only when ADMIN_API_ENABLED=true; otherwise every /admin path is the normal 404.
 */
export function createAdminRouter(config: PolicyConfig, settings: sellers.ReviewSettings) {
  const r = Router();
  const admin = [requireAuth, requireRole('ADMIN'), requireAdminMfa(config)];
  const write = [...admin, limit('ADMIN_WRITE')];

  r.get('/admin/sellers', ...admin, validate({ query: listSellersQuery }), async (_req, res) => {
    ok(res, await sellers.listSellers(res.locals.query));
  });
  r.get('/admin/sellers/:sellerId', ...admin, validate({ params: sellerIdParam }), async (_req, res) => {
    ok(res, await sellers.getSeller(res.locals.params.sellerId));
  });
  r.post('/admin/sellers/:sellerId/approve', ...write, validate({ params: sellerIdParam, body: approveBody }), async (req, res) => {
    ok(res, await sellers.approveSeller(res.locals.params.sellerId, adminActor(req, res), res.locals.body, settings));
  });
  r.post('/admin/sellers/:sellerId/reject', ...write, validate({ params: sellerIdParam, body: rejectBody }), async (req, res) => {
    ok(res, await sellers.rejectSeller(res.locals.params.sellerId, adminActor(req, res), res.locals.body));
  });
  r.post('/admin/sellers/:sellerId/suspend', ...write, validate({ params: sellerIdParam, body: reasonBody }), async (req, res) => {
    ok(res, await sellers.suspendSeller(res.locals.params.sellerId, adminActor(req, res), res.locals.body));
  });
  r.post('/admin/sellers/:sellerId/reinstate', ...write, validate({ params: sellerIdParam }), async (req, res) => {
    ok(res, await sellers.reinstateSeller(res.locals.params.sellerId, adminActor(req, res)));
  });
  r.post('/admin/sellers/:sellerId/close', ...write, validate({ params: sellerIdParam, body: reasonBody }), async (req, res) => {
    ok(res, await sellers.closeSeller(res.locals.params.sellerId, adminActor(req, res), res.locals.body));
  });
  r.post('/admin/sellers/:sellerId/reopen', ...write, validate({ params: sellerIdParam, body: reasonBody }), async (req, res) => {
    ok(res, await sellers.reopenSeller(res.locals.params.sellerId, adminActor(req, res), res.locals.body));
  });

  r.get('/admin/products', ...admin, validate({ query: adminProductsQuery }), async (_req, res) => {
    ok(res, await products.listProducts(res.locals.query));
  });
  r.get('/admin/products/:productId', ...admin, validate({ params: productIdParam }), async (_req, res) => {
    ok(res, await products.getProduct(res.locals.params.productId));
  });
  r.post('/admin/products/:productId/approve', ...write, validate({ params: productIdParam }), async (req, res) => {
    ok(res, await products.approveProduct(res.locals.params.productId, adminActor(req, res)));
  });
  r.post('/admin/products/:productId/reject', ...write, validate({ params: productIdParam, body: reasonBody }), async (req, res) => {
    ok(res, await products.rejectProduct(res.locals.params.productId, adminActor(req, res), res.locals.body));
  });
  r.post('/admin/products/:productId/take-down', ...write, validate({ params: productIdParam, body: reasonBody }), async (req, res) => {
    ok(res, await products.takeDownProduct(res.locals.params.productId, adminActor(req, res), res.locals.body));
  });
  return r;
}

type Layer = { route?: { path: string; methods: Record<string, boolean> } };

/** "METHOD /path" for every route of a router (one level; admin routes are registered directly on it) */
export function routeKeys(router: Router): string[] {
  return (router.stack as Layer[]).filter((l) => l.route).flatMap((l) =>
    Object.keys(l.route!.methods).map((m) => `${m.toUpperCase()} ${l.route!.path}`));
}

/** What the admin router contains, read from its routes, not from configuration (6.1a) */
export function reviewCapabilitiesOf(router: Router): ReviewPath {
  const keys = new Set(routeKeys(router));
  return {
    sellerReview: SELLER_REVIEW_ROUTES.every((k) => keys.has(k)),
    productReview: PRODUCT_REVIEW_ROUTES.every((k) => keys.has(k)),
  };
}
