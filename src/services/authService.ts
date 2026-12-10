import {
  ApiResponse,
  AuthSession,
  LoginCredentials,
  RegisterPayload,
  UserProfile,
} from '@/types';
import { MOCK_USER } from '@/mocks/orders';
import { simulateNetworkDelay, ServiceError } from './apiClient';

/**
 * Authentication Service
 * Backend endpoints:
 * - POST /auth/login
 * - POST /auth/register
 * - POST /auth/forgot-password
 * - POST /auth/reset-password
 * - POST /auth/logout
 */
/**
 * Mock member registry (browser only) so an account keeps its own name and id
 * between sign-ins until the backend exists. Never stores passwords.
 */
const MEMBERS_KEY = 'kova_members_v1';

function memberIdFor(email: string): string {
  let h = 0;
  for (const ch of email.trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `usr-${h.toString(36)}`;
}

function readMembers(): Record<string, UserProfile> {
  try {
    return JSON.parse(localStorage.getItem(MEMBERS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function saveMember(user: UserProfile) {
  try {
    const all = readMembers();
    all[user.email.trim().toLowerCase()] = user;
    localStorage.setItem(MEMBERS_KEY, JSON.stringify(all));
  } catch {
    // ignore
  }
}

function newMember(email: string, firstName: string, lastName: string): UserProfile {
  return {
    id: memberIdFor(email),
    firstName,
    lastName,
    email: email.trim(),
    avatarInitials: `${firstName[0] ?? 'K'}${lastName[0] ?? ''}`.toUpperCase(),
    memberSince: new Date().toISOString(),
    preferences: {
      orderUpdatesEmail: true,
      orderUpdatesSms: false,
      editorialNewsletter: false,
      preferredCurrency: 'NGN',
    },
  };
}

export const authService = {
  async login(credentials: LoginCredentials): Promise<ApiResponse<AuthSession>> {
    await simulateNetworkDelay(420);

    if (!credentials.email.includes('@') || credentials.password.length < 6) {
      throw new ServiceError({
        code: 'INVALID_CREDENTIALS',
        message: 'Please enter a valid email address and password (min 6 characters).',
        status: 401,
      });
    }

    const email = credentials.email.trim().toLowerCase();
    let user: UserProfile;
    if (email === MOCK_USER.email) {
      user = MOCK_USER;
    } else {
      const known = readMembers()[email];
      if (known) {
        user = known;
      } else {
        const local = email.split('@')[0].replace(/[^a-z]/gi, ' ').trim();
        const first = local.split(/\s+/)[0] || 'Member';
        user = newMember(email, first[0].toUpperCase() + first.slice(1), '');
        saveMember(user);
      }
    }

    return {
      data: { user, accessToken: 'mock-frontend-session-placeholder' },
    };
  },

  async register(payload: RegisterPayload): Promise<ApiResponse<AuthSession>> {
    await simulateNetworkDelay(480);

    if (!payload.acceptTerms) {
      throw new ServiceError({
        code: 'TERMS_REQUIRED',
        message: 'Please accept the Terms of Service to create an account.',
        status: 400,
      });
    }

    const user = newMember(payload.email, payload.firstName.trim(), payload.lastName.trim());
    saveMember(user);
    return {
      data: { user, accessToken: 'mock-frontend-session-placeholder' },
    };
  },

  /** Keep the mock registry in step with profile edits */
  rememberProfile(user: UserProfile) {
    if (user.id !== MOCK_USER.id) saveMember(user);
  },

  async requestPasswordReset(email: string): Promise<ApiResponse<{ sent: boolean }>> {
    await simulateNetworkDelay(360);
    if (!email.includes('@')) {
      throw new ServiceError({
        code: 'INVALID_EMAIL',
        message: 'Enter a valid email address.',
        status: 400,
      });
    }
    return { data: { sent: true } };
  },

  async resetPassword(
    _token: string,
    newPassword: string
  ): Promise<ApiResponse<{ reset: boolean }>> {
    await simulateNetworkDelay(400);
    if (newPassword.length < 8) {
      throw new ServiceError({
        code: 'WEAK_PASSWORD',
        message: 'Password must be at least 8 characters long.',
        status: 400,
      });
    }
    return { data: { reset: true } };
  },
};
