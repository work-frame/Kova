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

/** A NUL character, or half of a surrogate pair: PostgreSQL refuses the first in text and both in JSON columns */
const cannotBeStored = (s: string) => s.includes('\0') || /\p{Surrogate}/u.test(s);

const UNSTORABLE = 'This text has a character that cannot be saved. Remove it and try again.';

/**
 * Add an error for every string in a parsed value that the database cannot store, object keys included, under the same
 * key as a Zod issue. A bad object key is reported on the object that holds it, so the key itself is never sent back.
 */
function collectUnstorableText(value: unknown, path: string, out: Record<string, string>): void {
  if (typeof value === 'string') {
    if (cannotBeStored(value)) out[path || '_'] = UNSTORABLE;
  } else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (cannotBeStored(key)) out[path || '_'] = UNSTORABLE;
      else collectUnstorableText(v, path ? `${path}.${key}` : key, out);
    }
  }
}

type Parts = { body?: ZodType; query?: ZodType; params?: ZodType };

/**
 * Validate request parts against Zod schemas. Parsed (cleaned, coerced) values are
 * placed on res.locals.{body,query,params}; handlers read those, never raw req input.
 * Text the database cannot store is refused here for every route, so it is a 422 and never a 500.
 */
export function validate(parts: Parts): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    for (const key of ['params', 'query', 'body'] as const) {
      const schema = parts[key];
      if (!schema) continue;
      const result = schema.safeParse(req[key]);
      if (!result.success) return next(AppError.validation(fieldErrorsFrom(result.error)));
      const unstorable: Record<string, string> = {};
      collectUnstorableText(result.data, '', unstorable);
      if (Object.keys(unstorable).length) return next(AppError.validation(unstorable));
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
