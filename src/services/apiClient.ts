import { ApiError } from '@/types';

/**
 * Base API client configuration.
 * When connecting the real backend, set VITE_API_BASE_URL and replace mock handlers
 * in individual service files with `apiRequest(...)` calls.
 */
export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || '/api/v1';

export const USE_MOCK_DATA =
  import.meta.env.VITE_USE_MOCKS !== 'false';

export function simulateNetworkDelay(ms = 240): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ServiceError extends Error {
  public readonly code: string;
  public readonly status?: number;
  public readonly fieldErrors?: Record<string, string>;

  constructor(err: ApiError) {
    super(err.message);
    this.name = 'ServiceError';
    this.code = err.code;
    this.status = err.status;
    this.fieldErrors = err.fieldErrors;
  }
}

export async function apiRequest<T>(
  endpoint: string,
  options?: RequestInit
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
    ...options,
  });

  if (!response.ok) {
    let errorBody: ApiError = {
      code: 'REQUEST_FAILED',
      message: `Request failed with status ${response.status}`,
      status: response.status,
    };
    try {
      errorBody = await response.json();
    } catch {
      // keep default errorBody
    }
    throw new ServiceError(errorBody);
  }

  return response.json() as Promise<T>;
}
