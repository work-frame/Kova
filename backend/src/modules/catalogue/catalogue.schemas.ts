import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

/** "graphite,sand" or ?colors=graphite&colors=sand */
const codeList = z
  .union([z.string(), z.array(z.string())])
  .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean))
  .pipe(z.array(z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid colour code')).max(20));

const naira = z.coerce.number().min(0).max(100_000_000);

export const SORTS = ['featured', 'newest', 'price-asc', 'price-desc', 'rating-desc'] as const;

/** Query strings are not strict: unknown params (cache busters, tracking) are ignored, not rejected. */
export const listProductsQuery = z
  .object({
    category: z.string().regex(/^[a-z0-9-]{1,60}$/).optional(),
    search: z.string().trim().max(100).optional(),
    minPrice: naira.optional(),
    maxPrice: naira.optional(),
    colors: codeList.optional(),
    inStockOnly: bool.optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    sort: z.enum(SORTS).default('featured'),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(48).default(12),
  })
  .refine((q) => q.minPrice === undefined || q.maxPrice === undefined || q.minPrice <= q.maxPrice, {
    message: 'Minimum price must not be above maximum price',
    path: ['minPrice'],
  });
export type ListProductsQuery = z.infer<typeof listProductsQuery>;

export const slugParam = z.object({ slug: z.string().regex(/^[a-z0-9-]{1,120}$/) });

export const relatedQuery = z.object({ limit: z.coerce.number().int().min(1).max(12).default(4) });

export const reviewsQuery = z.object({
  sort: z.enum(['newest', 'helpful', 'rating-desc', 'rating-asc']).default('newest'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});
