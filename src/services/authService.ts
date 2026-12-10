import {
  ApiResponse,
  AuthSession,
  LoginCredentials,
  RegisterPayload,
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

    return {
      data: {
        user: {
          ...MOCK_USER,
          email: credentials.email,
        },
        accessToken: 'mock-frontend-session-placeholder',
      },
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

    const initials = `${payload.firstName[0] ?? 'K'}${payload.lastName[0] ?? 'V'}`.toUpperCase();
    return {
      data: {
        user: {
          ...MOCK_USER,
          id: `usr-${Date.now()}`,
          firstName: payload.firstName,
          lastName: payload.lastName,
          email: payload.email,
          avatarInitials: initials,
          memberSince: new Date().toISOString(),
        },
        accessToken: 'mock-frontend-session-placeholder',
      },
    };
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
