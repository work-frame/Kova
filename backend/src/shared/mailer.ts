import nodemailer from 'nodemailer';
import { env, isTest } from '../config/env.js';
import { logger } from './logger.js';

export type Mail = { to: string; subject: string; text: string };

/** In tests, emails are captured here instead of being sent. */
export const testOutbox: Mail[] = [];

const transport = isTest
  ? null
  : nodemailer.createTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT, secure: false });

/**
 * Send a plain-text email. Failures are logged, never thrown: a mail outage must not
 * break sign-up or password reset (the user can request another email).
 */
export async function sendMail(mail: Mail) {
  if (isTest) {
    testOutbox.push(mail);
    return;
  }
  try {
    await transport!.sendMail({ from: env.MAIL_FROM, ...mail });
  } catch (err) {
    logger.error({ err, to: mail.to, subject: mail.subject }, 'email send failed');
  }
}
