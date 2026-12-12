import { Router } from 'express';
import { authOf, requireAuth } from '../../middleware/auth.js';
import { limit } from '../../middleware/rateLimit.js';
import { ok, validate } from '../../shared/http.js';
import { AppError } from '../../shared/errors.js';
import { placeOrder } from './checkout.service.js';
import * as orders from './orders.service.js';
import { checkoutBody, idempotencyKeyHeader, listOrdersQuery, orderNumberParam } from './orders.schemas.js';

export const ordersRouter = Router();
ordersRouter.use(['/checkout', '/orders'], requireAuth);
const me = (res: Parameters<typeof authOf>[0]) => authOf(res).userId;

ordersRouter.post('/checkout', limit('CHECKOUT'), validate({ body: checkoutBody }), async (req, res) => {
  const key = idempotencyKeyHeader.safeParse(req.get('Idempotency-Key'));
  if (!key.success) throw new AppError(422, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with a UUID for each checkout.');
  const { status, order } = await placeOrder(me(res), key.data, res.locals.body);
  ok(res, order, status);
});

ordersRouter.get('/orders', validate({ query: listOrdersQuery }), async (_req, res) => {
  ok(res, await orders.listOrders(me(res), res.locals.query.page, res.locals.query.pageSize));
});

ordersRouter.get('/orders/:orderNumber', validate({ params: orderNumberParam }), async (_req, res) => {
  ok(res, await orders.getOrder(me(res), res.locals.params.orderNumber));
});

ordersRouter.post('/orders/:orderNumber/cancel', limit('ACCOUNT_WRITE'), validate({ params: orderNumberParam }), async (_req, res) => {
  ok(res, await orders.cancelOrder(me(res), res.locals.params.orderNumber));
});

ordersRouter.post('/orders/:orderNumber/reorder', limit('ACCOUNT_WRITE'), validate({ params: orderNumberParam }), async (_req, res) => {
  ok(res, await orders.reorder(me(res), res.locals.params.orderNumber));
});
