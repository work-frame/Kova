/**
 * OpenAPI document served at /api/docs. Each module adds its paths here as it is built.
 */
export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'KOVA Marketplace API',
    version: '0.4.0',
    description: 'Buyers, sellers and admin for the KOVA marketplace. Amounts are in naira (NGN).',
  },
  servers: [{ url: '/api/v1' }],
  paths: {
    '/health': {
      get: { tags: ['System'], summary: 'Liveness check', responses: { 200: { description: 'Process is up' } } },
    },
    '/health/ready': {
      get: {
        tags: ['System'],
        summary: 'Readiness check (database + Redis)',
        responses: { 200: { description: 'Ready' }, 503: { description: 'A dependency is down' } },
      },
    },
    '/auth/register': {
      post: { tags: ['Auth'], summary: 'Create an account and sign in (sets refresh cookie)', responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/login': {
      post: { tags: ['Auth'], summary: 'Sign in (rate limited; generic errors)', responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/refresh': {
      post: { tags: ['Auth'], summary: 'Rotate refresh cookie, get a new access token (needs X-KOVA-Client + allowed Origin)', responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/logout': {
      post: { tags: ['Auth'], summary: 'End this session (needs X-KOVA-Client + allowed Origin)', responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/logout-all': {
      post: { tags: ['Auth'], summary: 'End every session', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/me': {
      get: { tags: ['Auth'], summary: 'Current user', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/forgot-password': {
      post: { tags: ['Auth'], summary: 'Email a reset link (always 200)', responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/reset-password': {
      post: { tags: ['Auth'], summary: 'Set a new password with the emailed token; ends all sessions', responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/verify-email': {
      post: { tags: ['Auth'], summary: 'Confirm email with the emailed token', responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/auth/resend-verification': {
      post: { tags: ['Auth'], summary: 'Send another verification email', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/account/profile': {
      get: { tags: ['Account'], summary: 'Read or update the profile (strict fields)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
      patch: { tags: ['Account'], summary: 'Read or update the profile (strict fields)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/account/change-password': {
      post: { tags: ['Account'], summary: 'Change password; other devices signed out', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/account/sessions': {
      get: { tags: ['Account'], summary: 'Signed-in devices', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/account/sessions/{id}': {
      delete: { tags: ['Account'], summary: 'End one of your sessions', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/account/addresses': {
      get: { tags: ['Account'], summary: 'Address book', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
      post: { tags: ['Account'], summary: 'Address book', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/account/addresses/{id}': {
      patch: { tags: ['Account'], summary: 'Update or delete one of your addresses', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
      delete: { tags: ['Account'], summary: 'Update or delete one of your addresses', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/account/addresses/{id}/default': {
      post: { tags: ['Account'], summary: 'Make an address the default', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/categories': {
      get: { tags: ['Catalogue'], summary: 'Categories with visible product counts', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' }, 422: { description: 'Invalid filters' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/products': {
      get: { tags: ['Catalogue'], summary: 'Product list: category, search, minPrice, maxPrice (naira), colors, inStockOnly, minRating, sort, page, pageSize (max 48)', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' }, 422: { description: 'Invalid filters' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/products/filters': {
      get: { tags: ['Catalogue'], summary: 'Filter options: colours on sale with counts, price range', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' }, 422: { description: 'Invalid filters' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/products/{slug}': {
      get: { tags: ['Catalogue'], summary: 'Product detail (404 PRODUCT_NOT_FOUND if not public)', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' }, 422: { description: 'Invalid filters' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/products/{slug}/related': {
      get: { tags: ['Catalogue'], summary: 'Related products, same category first (limit max 12)', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' }, 422: { description: 'Invalid filters' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/products/{slug}/reviews': {
      get: { tags: ['Catalogue'], summary: 'Visible reviews, paginated (sort: newest, helpful, rating-desc, rating-asc)', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' }, 422: { description: 'Invalid filters' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/home': {
      get: { tags: ['Catalogue'], summary: 'Home highlights: featured, trending, best sellers', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' }, 422: { description: 'Invalid filters' }, 429: { description: 'Rate limited (see Retry-After)' } } },
    },
    '/bag': {
      get: { tags: ['Bag'], summary: 'Your bag: items with status, store groups, delivery, coupon preview, totals', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
      delete: { tags: ['Bag'], summary: 'Empty the bag', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/bag/items': {
      post: { tags: ['Bag'], summary: 'Add a variant { variantId, quantity } (no stock reserved)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/bag/items/{id}': {
      patch: { tags: ['Bag'], summary: 'Set quantity { quantity } (1 to 10, within stock)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
      delete: { tags: ['Bag'], summary: 'Remove a line', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/bag/delivery': {
      put: { tags: ['Bag'], summary: 'Set { country?, method? }', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/bag/coupon': {
      put: { tags: ['Bag'], summary: 'Preview a coupon { code } (nothing is redeemed)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
      delete: { tags: ['Bag'], summary: 'Remove the coupon', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/bag/acknowledge-prices': {
      post: { tags: ['Bag'], summary: 'Accept changed prices { items: [{ itemId, unitPrice }] } where they still match', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/wishlist': {
      get: { tags: ['Wishlist'], summary: 'Your wishlist', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
      post: { tags: ['Wishlist'], summary: 'Add { productId } (201 new, 200 already there)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/wishlist/{productId}': {
      delete: { tags: ['Wishlist'], summary: 'Remove a product', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Stock conflict' }, 422: { description: 'Validation or coupon error' }, 429: { description: 'Rate limited' } } },
    },
    '/health/ops': {
      get: { tags: ['System'], summary: 'Operations status for the external uptime monitor. Header X-Monitor-Token required. 503 when outbox events are FAILED, an event is overdue more than OPS_OUTBOX_STALE_MINUTES, or unpaid orders sit past their hold more than OPS_EXPIRY_GRACE_MINUTES (cleanup stalled). Separate from /health/ready.', responses: { 200: { description: 'All clear' }, 401: { description: 'Monitor token missing or wrong' }, 429: { description: 'Rate limited' }, 503: { description: 'Alert: see problems[]' } } },
    },
    '/checkout': {
      post: { tags: ['Orders'], summary: 'Place an order from the bag. Header Idempotency-Key (UUID) required. Body { addressId | address + saveAddress, expectedTotal }. 201 new order, 200 same key repeated, 409 TOTAL_CHANGED / OUT_OF_STOCK / BAG_NEEDS_ATTENTION / DESTINATION_CHANGED / COUPON_* with the fresh bag, 422 BAG_EMPTY / DELIVERY_METHOD_UNAVAILABLE / IDEMPOTENCY_KEY_REQUIRED / IDEMPOTENCY_KEY_REUSED, 503 CHECKOUT_BUSY with Retry-After. Stock is held 30 minutes; no payment is taken yet.', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Order already created with this key' }, 201: { description: 'Order created, awaiting payment' }, 401: { description: 'Not signed in' }, 404: { description: 'Address not found' }, 409: { description: 'Bag changed; body includes the fresh bag' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited' }, 503: { description: 'Busy, retry after Retry-After seconds' } } },
    },
    '/orders': {
      get: { tags: ['Orders'], summary: 'Your orders, newest first (page, pageSize max 50)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Conflict (body includes the fresh bag where relevant)' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited' } } },
    },
    '/orders/{orderNumber}': {
      get: { tags: ['Orders'], summary: 'One of your orders (404 ORDER_NOT_FOUND otherwise)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Conflict (body includes the fresh bag where relevant)' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited' } } },
    },
    '/orders/{orderNumber}/cancel': {
      post: { tags: ['Orders'], summary: 'Cancel an unpaid order; releases stock and coupon use. Repeating is harmless. 409 ORDER_ALREADY_PAID once paid.', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Conflict (body includes the fresh bag where relevant)' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited' } } },
    },
    '/orders/{orderNumber}/reorder': {
      post: { tags: ['Orders'], summary: 'Add the order items to your bag at current prices; returns { bag, notAdded[] }', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in' }, 404: { description: 'Not found' }, 409: { description: 'Conflict (body includes the fresh bag where relevant)' }, 422: { description: 'Validation failed' }, 429: { description: 'Rate limited' } } },
    },
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      ApiError: {
        type: 'object',
        required: ['code', 'message', 'status'],
        properties: {
          code: { type: 'string', example: 'VALIDATION_FAILED' },
          message: { type: 'string' },
          status: { type: 'integer' },
          fieldErrors: { type: 'object', additionalProperties: { type: 'string' } },
        },
      },
    },
  },
} as const;
