import { storageService } from './storageService.ts';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RequestOptions extends RequestInit {
  requireAuth?: boolean;
  retry?: boolean;
  idempotencyKey?: string;
  verifiedIdempotent?: boolean;
  retryDelayMs?: number;
}

const SAFE_IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Server-side durable Idempotency-Key deduplication is scheduled in P01-B / P06.
// Keep this allowlist empty until endpoints implement server-verified idempotent replay.
export const VERIFIED_IDEMPOTENT_POST_ENDPOINTS = new Set<string>();
const inFlightGetRequests = new Map<string, Promise<any>>();

export function isRetryableRequest(method: string, options: RequestOptions = {}, endpoint = ''): boolean {
  const normalizedMethod = method.toUpperCase();
  if (SAFE_IDEMPOTENT_METHODS.has(normalizedMethod)) {
    return options.retry !== false;
  }
  const normalizedEndpoint = endpoint.split('?')[0];
  return (
    normalizedMethod === 'POST' &&
    options.retry === true &&
    options.verifiedIdempotent === true &&
    VERIFIED_IDEMPOTENT_POST_ENDPOINTS.has(normalizedEndpoint) &&
    typeof options.idempotencyKey === 'string' &&
    options.idempotencyKey.trim().length > 0
  );
}

function isTransientFetchError(err: unknown): boolean {
  if (!(err instanceof TypeError)) return false;
  const msg = err.message || '';
  return msg.includes('fetch') || msg.includes('Network') || msg.includes('network');
}

export const apiClient = {
  async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const {
      requireAuth = true,
      retry: _retry,
      idempotencyKey,
      verifiedIdempotent: _verifiedIdempotent,
      retryDelayMs = 600,
      ...customConfig
    } = options;
    const headers = new Headers(customConfig.headers || {});
    const method = (customConfig.method || 'GET').toUpperCase();

    if (requireAuth) {
      const token = storageService.getSessionToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    if (idempotencyKey && idempotencyKey.trim() && !headers.has('Idempotency-Key')) {
      headers.set('Idempotency-Key', idempotencyKey.trim());
    }

    if (!headers.has('Content-Type') && !(customConfig.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }

    const config: RequestInit = {
      ...customConfig,
      method,
      headers,
    };

    let response: Response;
    try {
      response = await fetch(endpoint, config);
    } catch (networkErr: unknown) {
      // Only auto-retry safe HTTP methods or server-verified idempotent endpoints
      if (isRetryableRequest(method, options, endpoint) && isTransientFetchError(networkErr)) {
        if (retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
        response = await fetch(endpoint, config);
      } else {
        throw networkErr;
      }
    }

    // Read the response stream exactly ONCE
    const text = await response.text();

    if (!response.ok) {
      let errorMessage = 'An error occurred while fetching data';
      let errorCode: string | undefined;
      try {
        if (text) {
          const errorData = JSON.parse(text);
          errorMessage = errorData.error || errorData.message || errorMessage;
          errorCode = typeof errorData.code === 'string' ? errorData.code : undefined;
        } else {
          errorMessage = response.statusText || errorMessage;
        }
      } catch {
        errorMessage = text || response.statusText || errorMessage;
      }
      throw new ApiError(response.status, errorMessage, errorCode);
    }

    if (response.status === 204 || !text || text.trim() === '') {
      return {} as T;
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  },

  get<T>(endpoint: string, options?: RequestOptions): Promise<T> {
    const cacheKey = `GET:${endpoint}`;
    if (inFlightGetRequests.has(cacheKey)) {
      return inFlightGetRequests.get(cacheKey) as Promise<T>;
    }
    const promise = apiClient.request<T>(endpoint, { ...options, method: 'GET' })
      .finally(() => {
        inFlightGetRequests.delete(cacheKey);
      });
    inFlightGetRequests.set(cacheKey, promise);
    return promise;
  },

  post<T>(endpoint: string, body?: any, options?: RequestOptions): Promise<T> {
    return apiClient.request<T>(endpoint, {
      ...options,
      method: 'POST',
      body: body ? JSON.stringify(body) : undefined,
    });
  },

  put<T>(endpoint: string, body?: any, options?: RequestOptions): Promise<T> {
    return apiClient.request<T>(endpoint, {
      ...options,
      method: 'PUT',
      body: body ? JSON.stringify(body) : undefined,
    });
  },

  delete<T>(endpoint: string, options?: RequestOptions): Promise<T> {
    return apiClient.request<T>(endpoint, { ...options, method: 'DELETE' });
  },

  // Specialized method for streaming responses (SSE / chunked)
  async stream(endpoint: string, body?: any, options?: RequestOptions): Promise<Response> {
    const {
      requireAuth = true,
      retry: _retry,
      idempotencyKey: _idempotencyKey,
      retryDelayMs: _retryDelayMs,
      ...customConfig
    } = options || {};
    const headers = new Headers(customConfig.headers || {});

    if (requireAuth) {
      const token = storageService.getSessionToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const config: RequestInit = {
      ...customConfig,
      method: customConfig.method || (body ? 'POST' : 'GET'),
      headers,
      body: body ? JSON.stringify(body) : undefined,
    };

    const response = await fetch(endpoint, config);
    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }
    return response;
  }
};
