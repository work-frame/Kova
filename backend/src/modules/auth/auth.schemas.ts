import { z } from 'zod';

const email = z.string().trim().toLowerCase().email('Enter a valid email address.').max(254);
export const password = z
  .string()
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password must be at most 128 characters.');
const name = (label: string) => z.string().trim().min(1, `${label} is required.`).max(60);
const token = z.string().min(20).max(200);

// .strict(): unknown fields are rejected, so extra properties (e.g. "role") can never slip through
export const registerBody = z
  .object({
    firstName: name('First name'),
    lastName: name('Last name'),
    email,
    password,
    acceptTerms: z.literal(true, { error: 'Please accept the Terms of Service.' }),
    marketingOptIn: z.boolean().optional(),
  })
  .strict();

export const loginBody = z
  .object({ email, password: z.string().min(1, 'Enter your password.').max(128), rememberMe: z.boolean().optional() })
  .strict();

export const forgotBody = z.object({ email }).strict();
export const resetBody = z.object({ token, newPassword: password }).strict();
export const verifyEmailBody = z.object({ token }).strict();
