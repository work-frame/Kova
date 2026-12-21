import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { randomUUID } from 'node:crypto';
import swaggerUi from 'swagger-ui-express';
import { corsOrigins, env, isTest, trustProxy } from './config/env.js';
import { assertStartupPolicy, type PolicyConfig, type ReviewCapabilities } from './config/sellerPolicy.js';
import { logger } from './shared/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { healthRouter } from './modules/health/health.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { accountRouter } from './modules/account/account.routes.js';
import { catalogueRouter } from './modules/catalogue/catalogue.routes.js';
import { bagRouter } from './modules/bag/bag.routes.js';
import { ordersRouter } from './modules/orders/orders.routes.js';
import { createSellerRouter } from './modules/seller/seller.routes.js';
import { createAdminRouter, reviewCapabilitiesOf } from './modules/admin/admin.routes.js';
import { limit } from './middleware/rateLimit.js';
import { CLIENT_HEADER } from './middleware/csrf.js';
import { openApiDocument } from './docs/openapi.js';

const policyConfigOf = (e: typeof env): PolicyConfig => ({
  NODE_ENV: e.NODE_ENV, DEPLOY_ENV: e.DEPLOY_ENV, ADMIN_API_ENABLED: e.ADMIN_API_ENABLED, ADMIN_MFA_DEV_BYPASS: e.ADMIN_MFA_DEV_BYPASS,
  SELLER_APPLICATIONS_ENABLED: e.SELLER_APPLICATIONS_ENABLED, SELLER_REG_NUMBER_REQUIRED: e.SELLER_REG_NUMBER_REQUIRED,
});

export type AppOptions = {
  /** Tests only: seller and admin policy settings instead of the validated environment */
  config?: Partial<PolicyConfig>;
  /**
   * Tests only (seller portal 6.1a): review capabilities instead of what the code contains. Not an env setting and
   * not reachable in a running server (server.ts calls createApp() with no options).
   */
  capabilities?: ReviewCapabilities;
};

export function createApp(opts: AppOptions = {}) {
  const config: PolicyConfig = { ...policyConfigOf(env), ...opts.config };
  const adminRouter = createAdminRouter(config, { regNumberRequired: config.SELLER_REG_NUMBER_REQUIRED === 'true' });
  // What the code contains: the admin router's review routes; no operator command (D13)
  const capabilities: ReviewCapabilities = opts.capabilities ?? { admin: reviewCapabilitiesOf(adminRouter), operator: null };
  // Same policy functions as the requests use: a misconfigured server does not start (6.1a, 6.6a)
  assertStartupPolicy(config, capabilities);

  const app = express();

  app.disable('x-powered-by');
  // Only explicitly configured proxies may set the client IP (see TRUST_PROXY)
  app.set('trust proxy', trustProxy);

  app.use(helmet());
  app.use(
    cors({
      origin: corsOrigins,
      credentials: true, // refresh-token cookie
      allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', CLIENT_HEADER],
      exposedHeaders: ['Retry-After', 'RateLimit', 'RateLimit-Policy', 'x-request-id'],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = (req.headers['x-request-id'] as string) || randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: !isTest,
    }),
  );

  const api = express.Router();
  api.use(limit('GLOBAL'));
  api.use(healthRouter);
  api.use(authRouter);
  api.use(accountRouter);
  api.use(catalogueRouter);
  api.use(bagRouter);
  api.use(ordersRouter);
  api.use(createSellerRouter(config, capabilities));
  // Not mounted unless ADMIN_API_ENABLED=true: every /admin path is then the normal 404 (6.6a control 1)
  if (config.ADMIN_API_ENABLED === 'true') api.use(adminRouter);
  app.use('/api/v1', api);

  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
