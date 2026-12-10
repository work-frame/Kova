import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { SESSION_POLICY } from '../../config/rateLimits.js';

const ISSUER = 'kova-api';
const AUDIENCE = 'kova-web';

export type Role = 'CUSTOMER' | 'ADMIN';
/** sub = user id, sid = session id (checked on every request, so revocation is immediate) */
export type AccessClaims = { sub: string; sid: string; role: Role };

export function signAccessToken(c: AccessClaims) {
  return jwt.sign({ sid: c.sid, role: c.role }, env.JWT_ACCESS_SECRET, {
    subject: c.sub,
    expiresIn: SESSION_POLICY.accessTokenSeconds,
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithm: 'HS256',
  });
}

export function verifyAccessToken(token: string): AccessClaims | null {
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'],
    }) as jwt.JwtPayload;
    if (typeof p.sub !== 'string' || typeof p.sid !== 'string') return null;
    return { sub: p.sub, sid: p.sid, role: p.role === 'ADMIN' ? 'ADMIN' : 'CUSTOMER' };
  } catch {
    return null;
  }
}
