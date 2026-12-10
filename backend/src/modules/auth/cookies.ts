import type { CookieOptions, Request, Response } from 'express';
import { cookieConfig } from '../../config/env.js';

export const REFRESH_COOKIE = 'kova_rt';
/** Scoped to the auth routes: the rest of the API never receives the refresh token */
const PATH = '/api/v1/auth';

const base = (): CookieOptions => ({
  httpOnly: true,
  secure: cookieConfig.secure,
  sameSite: cookieConfig.sameSite,
  domain: cookieConfig.domain,
  path: PATH,
});

/** Persistent ("remember me") cookies live until the session expires; otherwise a browser-session cookie. */
export function setRefreshCookie(res: Response, token: string, persistent: boolean, expiresAt: Date) {
  res.cookie(REFRESH_COOKIE, token, persistent ? { ...base(), expires: expiresAt } : base());
}

export function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE, base());
}

export const readRefreshCookie = (req: Request): string | undefined => {
  const v = req.cookies?.[REFRESH_COOKIE];
  return typeof v === 'string' && v.length > 0 && v.length < 200 ? v : undefined;
};
