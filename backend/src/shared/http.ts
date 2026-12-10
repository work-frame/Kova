import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z, type ZodType } from 'zod';
import { AppError } from './errors.js';

/** Turn Zod issues into { field: message } for the frontend forms. */
export function fieldErrorsFrom(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_';
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

type Parts = { body?: ZodType; query?: ZodType; params?: ZodType };

/**
 * Validate request parts against Zod schemas. Parsed (cleaned, coerced) values are
 * placed on res.locals.{body,query,params}; handlers read those, never raw req input.
 */
export function validate(parts: Parts): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    for (const key of ['params', 'query', 'body'] as const) {
      const schema = parts[key];
      if (!schema) continue;
      const result = schema.safeParse(req[key]);
      if (!result.success) return next(AppError.validation(fieldErrorsFrom(result.error)));
      res.locals[key] = result.data;
    }
    next();
  };
}

/** Success envelope used by every endpoint: { data, meta } (matches the frontend ApiResponse type). */
export function ok<T>(res: Response, data: T, status = 200) {
  res.status(status).json({
    data,
    meta: { requestId: String(res.req.id ?? ''), timestamp: new Date().toISOString() },
  });
}
