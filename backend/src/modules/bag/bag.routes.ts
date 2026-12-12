import { Router } from 'express';
import { authOf, requireAuth } from '../../middleware/auth.js';
import { limit } from '../../middleware/rateLimit.js';
import { ok, validate } from '../../shared/http.js';
import * as bag from './bag.service.js';
import * as wishlist from './wishlist.service.js';
import { acknowledgeBody, addItemBody, couponBody, deliveryBody, lineParam, productParam, setQuantityBody, wishlistBody } from './bag.schemas.js';

/** Buying needs an account: every bag and wishlist route requires sign-in and is scoped to the signed-in user. */
export const bagRouter = Router();
bagRouter.use(['/bag', '/wishlist'], requireAuth);
const write = limit('CART');
const me = (res: Parameters<typeof authOf>[0]) => authOf(res).userId;

bagRouter.get('/bag', async (_req, res) => ok(res, await bag.getBag(me(res))));

bagRouter.post('/bag/items', write, validate({ body: addItemBody }), async (_req, res) => {
  ok(res, await bag.addItem(me(res), res.locals.body.variantId, res.locals.body.quantity), 201);
});

bagRouter.patch('/bag/items/:id', write, validate({ params: lineParam, body: setQuantityBody }), async (_req, res) => {
  ok(res, await bag.setQuantity(me(res), res.locals.params.id, res.locals.body.quantity));
});

bagRouter.delete('/bag/items/:id', write, validate({ params: lineParam }), async (_req, res) => {
  ok(res, await bag.removeItem(me(res), res.locals.params.id));
});

bagRouter.delete('/bag', write, async (_req, res) => ok(res, await bag.clearBag(me(res))));

bagRouter.put('/bag/delivery', write, validate({ body: deliveryBody }), async (_req, res) => {
  ok(res, await bag.setDelivery(me(res), res.locals.body));
});

bagRouter.put('/bag/coupon', write, limit('COUPON_APPLY'), validate({ body: couponBody }), async (_req, res) => {
  ok(res, await bag.applyCoupon(me(res), res.locals.body.code));
});

bagRouter.delete('/bag/coupon', write, async (_req, res) => ok(res, await bag.removeCoupon(me(res))));

bagRouter.post('/bag/acknowledge-prices', write, validate({ body: acknowledgeBody }), async (_req, res) => {
  ok(res, await bag.acknowledgePrices(me(res), res.locals.body.items));
});

bagRouter.get('/wishlist', async (_req, res) => ok(res, await wishlist.listWishlist(me(res))));

bagRouter.post('/wishlist', write, validate({ body: wishlistBody }), async (_req, res) => {
  const result = await wishlist.addToWishlist(me(res), res.locals.body.productId);
  ok(res, result, result.added ? 201 : 200);
});

bagRouter.delete('/wishlist/:productId', write, validate({ params: productParam }), async (_req, res) => {
  ok(res, await wishlist.removeFromWishlist(me(res), res.locals.params.productId));
});
