import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import { randomUUID } from 'node:crypto';
import swaggerUi from 'swagger-ui-express';
import { corsOrigins, isTest, trustProxy } from './config/env.js';
import { logger } from './shared/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { healthRouter } from './modules/health/health.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { accountRouter } from './modules/account/account.routes.js';
import { catalogueRouter } from './modules/catalogue/catalogue.routes.js';
import { bagRouter } from './modules/bag/bag.routes.js';
import { ordersRouter } from './modules/orders/orders.routes.js';
import { limit } from './middleware/rateLimit.js';
import { CLIENT_HEADER } from './middleware/csrf.js';
import { openApiDocument } from './docs/openapi.js';

export function createApp() {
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
  app.use('/api/v1', api);

  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
