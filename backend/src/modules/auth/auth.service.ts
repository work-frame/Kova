import argon2 from 'argon2';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { env } from '../../config/env.js';
import { AppError } from '../../shared/errors.js';
import { audit } from '../../shared/audit.js';
import { sendMail } from '../../shared/mailer.js';
import { sha256 } from '../../shared/crypto.js';
import { hit } from '../../shared/rateLimit.js';
import { humanize } from '../../middleware/rateLimit.js';
import { isUniqueViolation } from '../../db/errors.js';
import { signAccessToken } from './jwt.js';
import * as loginGuard from './loginGuard.js';
import {
  consumeOneTimeToken, createSession, issueOneTimeToken, revokeAllSessions, type Client,
} from './sessions.service.js';
import { toUserProfile } from './user.presenter.js';

const RESET_TTL_MS = 60 * 60 * 1000;
const VERIFY_TTL_MS = 48 * 60 * 60 * 1000;
const INVALID_LOGIN = 'Email or password is incorrect.';

const hashPassword = (pw: string) => argon2.hash(pw, { type: argon2.argon2id });

// Verified against when the email doesn't exist, so response time doesn't reveal which emails are registered
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hashPassword('kova-timing-equaliser-not-a-real-password'));

async function issueSession(user: typeof users.$inferSelect, remember: boolean, client: Client) {
  const { session, refreshToken } = await createSession(user.id, user.role, remember, client);
  const accessToken = signAccessToken({ sub: user.id, sid: session.id, role: user.role });
  return { user: toUserProfile(user), accessToken, refreshToken, session };
}

async function sendVerificationEmail(user: { id: string; email: string; firstName: string }) {
  const token = await issueOneTimeToken(user.id, 'EMAIL_VERIFY', VERIFY_TTL_MS);
  await sendMail({
    to: user.email,
    subject: 'Confirm your KOVA email address',
    text: `Hi ${user.firstName},\n\nConfirm your email address:\n${env.WEB_APP_URL}/verify-email?token=${token}\n\nThis link expires in 48 hours.\n\nKOVA`,
  });
}

export async function register(
  input: { firstName: string; lastName: string; email: string; password: string; marketingOptIn?: boolean },
  client: Client,
) {
  let user: typeof users.$inferSelect;
  try {
    [user] = await db
      .insert(users)
      .values({
        email: input.email,
        passwordHash: await hashPassword(input.password),
        firstName: input.firstName,
        lastName: input.lastName,
        marketingOptIn: input.marketingOptIn ?? false,
      })
      .returning();
  } catch (err) {
    // Trade-off: sign-up reveals that an email is registered (needed for a usable form).
    // Mitigated by the REGISTER rate limit; login and password reset never reveal it.
    if (isUniqueViolation(err)) throw AppError.conflict('EMAIL_TAKEN', 'An account with this email already exists. Try signing in.');
    throw err;
  }
  void audit('register', { userId: user.id, ...client });
  await sendVerificationEmail(user);
  return issueSession(user, true, client);
}

export async function login(input: { email: string; password: string; rememberMe?: boolean }, client: Client) {
  const ip = client.ip ?? 'unknown';
  const wait = await loginGuard.cooldownRemaining(input.email, ip);
  if (wait > 0) {
    throw new AppError(429, 'LOGIN_COOLDOWN', `Too many failed attempts. Try again in ${humanize(wait)}.`);
  }

  const [user] = await db.select().from(users).where(eq(users.email, input.email));
  const valid = user
    ? await argon2.verify(user.passwordHash, input.password)
    : (await argon2.verify(await getDummyHash(), input.password), false);

  if (!valid) {
    const { cooldownSeconds, attackSuspected } = await loginGuard.recordFailure(input.email, ip);
    void audit('login_failed', { userId: user?.id, ...client, meta: { emailHash: sha256(input.email).slice(0, 16) } });
    if (cooldownSeconds) void audit('login_cooldown', { userId: user?.id, ...client, meta: { cooldownSeconds } });
    if (attackSuspected && user) {
      void audit('login_attack_suspected', { userId: user.id, ...client });
      void sendMail({
        to: user.email,
        subject: 'Unusual sign-in attempts on your KOVA account',
        text: `Hi ${user.firstName},\n\nWe noticed many failed sign-in attempts on your account from different locations. Your account is still safe and you can sign in as usual.\n\nIf this wasn't you, consider changing your password: ${env.WEB_APP_URL}/forgot-password\n\nKOVA`,
      });
    }
    throw new AppError(401, 'INVALID_CREDENTIALS', INVALID_LOGIN);
  }

  if (user.status !== 'ACTIVE') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Please contact support.');
  }
  await loginGuard.recordSuccess(input.email, ip);
  // keep hashes current if argon2 parameters change
  if (argon2.needsRehash(user.passwordHash)) {
    await db.update(users).set({ passwordHash: await hashPassword(input.password) }).where(eq(users.id, user.id));
  }
  void audit('login_success', { userId: user.id, ...client });
  return issueSession(user, input.rememberMe ?? false, client);
}

/** Always succeeds from the caller's view, so it cannot be used to discover registered emails. */
export async function forgotPassword(email: string, client: Client) {
  const perEmail = await hit(`pwreset:email:${sha256(email).slice(0, 32)}`, 3, 3600);
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user || !perEmail.allowed) return;
  const token = await issueOneTimeToken(user.id, 'PASSWORD_RESET', RESET_TTL_MS);
  void audit('password_reset_requested', { userId: user.id, ...client });
  await sendMail({
    to: user.email,
    subject: 'Reset your KOVA password',
    text: `Hi ${user.firstName},\n\nReset your password here (valid for 1 hour):\n${env.WEB_APP_URL}/reset-password?token=${token}\n\nIf you didn't ask for this, ignore this email; your password stays the same.\n\nKOVA`,
  });
}

/** Sets the new password and signs out every device. */
export async function resetPassword(token: string, newPassword: string, client: Client) {
  const passwordHash = await hashPassword(newPassword);
  const userId = await db.transaction(async (tx) => {
    const uid = await consumeOneTimeToken(tx, token, 'PASSWORD_RESET');
    if (!uid) return null;
    await tx.update(users).set({ passwordHash }).where(eq(users.id, uid));
    await revokeAllSessions(uid, 'password_reset', undefined, tx);
    return uid;
  });
  if (!userId) throw new AppError(400, 'INVALID_TOKEN', 'This reset link is invalid or has expired. Please request a new one.');
  void audit('password_reset', { userId, ...client });
}

export async function verifyEmail(token: string, client: Client) {
  const userId = await db.transaction(async (tx) => {
    const uid = await consumeOneTimeToken(tx, token, 'EMAIL_VERIFY');
    if (uid) await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, uid));
    return uid;
  });
  if (!userId) throw new AppError(400, 'INVALID_TOKEN', 'This verification link is invalid or has expired.');
  void audit('email_verified', { userId, ...client });
}

export async function resendVerification(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw AppError.notFound('Account');
  if (user.emailVerifiedAt) return { alreadyVerified: true };
  await sendVerificationEmail(user);
  return { alreadyVerified: false };
}

export async function changePassword(
  userId: string, sessionId: string, currentPassword: string, newPassword: string, client: Client,
) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user || !(await argon2.verify(user.passwordHash, currentPassword))) {
    throw AppError.validation({ currentPassword: 'Current password is incorrect.' });
  }
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash: await hashPassword(newPassword) }).where(eq(users.id, userId));
    // keep this device signed in, end every other session
    await revokeAllSessions(userId, 'password_changed', sessionId, tx);
  });
  void audit('password_changed', { userId, ...client });
  void sendMail({
    to: user.email,
    subject: 'Your KOVA password was changed',
    text: `Hi ${user.firstName},\n\nYour password was just changed and other devices were signed out. If this wasn't you, reset your password now: ${env.WEB_APP_URL}/forgot-password\n\nKOVA`,
  });
}

export async function getUser(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw AppError.notFound('Account');
  return toUserProfile(user);
}

export { signAccessToken };
