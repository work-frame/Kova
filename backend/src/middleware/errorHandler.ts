import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError } from '../shared/errors.js';
import { logger } from '../shared/logger.js';
import { isUniqueViolation } from '../db/errors.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError(404, 'ROUTE_NOT_FOUND', `No route for ${req.method} ${req.path}`));
};

/** One place that turns every error into the API error shape. */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof AppError) {
    const retryAfter = err.extra?.retryAfterSeconds;
    if (typeof retryAfter === 'number') res.set('Retry-After', String(retryAfter));
    res.status(err.status).json({ code: err.code, message: err.message, status: err.status, fieldErrors: err.fieldErrors, ...(err.extra ?? {}) });
    return;
  }
  // Malformed JSON body
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ code: 'INVALID_JSON', message: 'Request body is not valid JSON.', status: 400 });
    return;
  }
  // Unique constraint race (e.g. same email registered twice at once)
  if (isUniqueViolation(err)) {
    res.status(409).json({ code: 'ALREADY_EXISTS', message: 'That record already exists.', status: 409 });
    return;
  }
  logger.error({ err, reqId: req.id }, 'unhandled error');
  res.status(500).json({ code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again.', status: 500 });
};
