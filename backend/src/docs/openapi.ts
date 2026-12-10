/**
 * OpenAPI document served at /api/docs. Each module adds its paths here as it is built.
 */
export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'KOVA Marketplace API',
    version: '0.1.0',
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
  },
  components: {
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
