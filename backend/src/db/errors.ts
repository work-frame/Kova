/** Postgres error helpers (codes: https://www.postgresql.org/docs/current/errcodes-appendix.html) */
type PgError = { code?: string; constraint?: string; cause?: unknown };

export function pgCode(err: unknown): PgError | undefined {
  // drizzle wraps driver errors; the pg error sits on .cause
  const e = err as PgError | undefined;
  if (e?.code) return e;
  const cause = e?.cause as PgError | undefined;
  return cause?.code ? cause : undefined;
}

export const isUniqueViolation = (err: unknown) => pgCode(err)?.code === '23505';
export const isForeignKeyViolation = (err: unknown) => pgCode(err)?.code === '23503';
export const isCheckViolation = (err: unknown) => pgCode(err)?.code === '23514';
export const violatedConstraint = (err: unknown) => pgCode(err)?.constraint;
