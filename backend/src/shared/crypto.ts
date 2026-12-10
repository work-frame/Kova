import { createHash, randomBytes } from 'node:crypto';

/** URL-safe random token (256 bits) for refresh, reset and verification links. */
export const randomToken = () => randomBytes(32).toString('base64url');

/** Tokens are stored only as SHA-256 hashes: a database leak does not reveal usable tokens. */
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
