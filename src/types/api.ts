/**
 * Standard API contract wrappers.
 * Designed so real REST/GraphQL backend endpoints can replace mock services seamlessly.
 */

export interface ApiResponse<T> {
  data: T;
  meta?: {
    requestId?: string;
    timestamp: string;
  };
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ApiError {
  code: string;
  message: string;
  fieldErrors?: Record<string, string>;
  status?: number;
}
