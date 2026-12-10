import { Router } from 'express';
import { limit } from '../../middleware/rateLimit.js';
import { ok, validate } from '../../shared/http.js';
import * as catalogue from './catalogue.service.js';
import { listProductsQuery, relatedQuery, reviewsQuery, slugParam } from './catalogue.schemas.js';

/** Public, read-only. Keyed by account when signed in, by IP otherwise (BROWSE policy). */
export const catalogueRouter = Router();
catalogueRouter.use(['/categories', '/products', '/home'], limit('BROWSE'));

catalogueRouter.get('/categories', async (_req, res) => {
  ok(res, await catalogue.listCategories());
});

catalogueRouter.get('/products', validate({ query: listProductsQuery }), async (_req, res) => {
  ok(res, await catalogue.listProducts(res.locals.query));
});

catalogueRouter.get('/products/filters', async (_req, res) => {
  ok(res, await catalogue.filterOptions());
});

catalogueRouter.get('/products/:slug', validate({ params: slugParam }), async (_req, res) => {
  ok(res, await catalogue.getProduct(res.locals.params.slug));
});

catalogueRouter.get('/products/:slug/related', validate({ params: slugParam, query: relatedQuery }), async (_req, res) => {
  ok(res, await catalogue.relatedProducts(res.locals.params.slug, res.locals.query.limit));
});

catalogueRouter.get('/products/:slug/reviews', validate({ params: slugParam, query: reviewsQuery }), async (_req, res) => {
  ok(res, await catalogue.productReviews(res.locals.params.slug, res.locals.query));
});

catalogueRouter.get('/home', async (_req, res) => {
  ok(res, await catalogue.homeHighlights());
});
