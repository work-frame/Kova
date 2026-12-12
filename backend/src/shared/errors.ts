/**
 * Errors thrown on purpose by our code. Anything else is treated as a 500 and never leaked to clients.
 * Response shape matches the frontend's ApiError type: { code, message, status, fieldErrors? }.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
  }

  /** Extra response fields (e.g. the fresh bag when checkout refuses). Added to the error body as-is. */
  extra?: Record<string, unknown>;
  with(extra: Record<string, unknown>) {
    this.extra = { ...(this.extra ?? {}), ...extra };
    return this;
  }

  static badRequest(message: string, fieldErrors?: Record<string, string>) {
    return new AppError(400, 'BAD_REQUEST', message, fieldErrors);
  }
  static validation(fieldErrors: Record<string, string>) {
    return new AppError(422, 'VALIDATION_FAILED', 'Some fields need attention.', fieldErrors);
  }
  static unauthorized(message = 'Please sign in to continue.') {
    return new AppError(401, 'UNAUTHORIZED', message);
  }
  static forbidden(message = 'You do not have access to this.') {
    return new AppError(403, 'FORBIDDEN', message);
  }
  static notFound(what = 'Resource') {
    return new AppError(404, 'NOT_FOUND', `${what} not found.`);
  }
  static conflict(code: string, message: string) {
    return new AppError(409, code, message);
  }
  static tooManyRequests(message = 'Too many attempts. Please wait and try again.') {
    return new AppError(429, 'RATE_LIMITED', message);
  }
}
