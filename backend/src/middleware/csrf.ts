import type { RequestHandler } from 'express';
import { corsOrigins } from '../config/env.js';
import { AppError } from '../shared/errors.js';

export const CLIENT_HEADER = 'x-kova-client';

/**
 * CSRF guard for the only endpoints that use the refresh cookie (refresh, logout).
 * Every other endpoint authenticates with an Authorization header, which a foreign site cannot set.
 *
 * Layers (cookie is also SameSite=Strict and scoped to /api/v1/auth):
 * 1. Custom header X-KOVA-Client must be present. Browsers can't send it cross-origin without a
 *    CORS preflight, and the preflight only succeeds for allowlisted origins.
 * 2. Origin (or Referer when Origin is absent) must be an allowlisted origin.
 */
export const requireSameOrigin: RequestHandler = (req, _res, next) => {
  if (!req.get(CLIENT_HEADER)) return next(AppError.forbidden('Missing client header.'));
  const origin = req.get('origin') ?? originOf(req.get('referer'));
  if (!origin || !corsOrigins.includes(origin)) return next(AppError.forbidden('Request origin not allowed.'));
  next();
};

function originOf(url?: string) {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}
