export interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  data: T;
  errors?: string[];
}

export interface PagedResult<T = any> {
  items: T[];
  totalCount: number;
  pageNumber: number;
  pageSize: number;
  totalPages: number;
}

import { getAuthToken } from '../utils/authHeaders';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

/** Event dispatched when the backend rejects the session (HTTP 401). AuthContext listens for it. */
export const UNAUTHORIZED_EVENT = 'nexus_auth_unauthorized';
export const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Please sign in again.';

/**
 * Thrown for HTTP 401 responses on authenticated requests. The app is redirected to login
 * via UNAUTHORIZED_EVENT; callers should not show an error toast for it (the toast layer ignores it).
 */
export class UnauthorizedError extends Error {
  readonly status = 401;
  constructor(message: string = SESSION_EXPIRED_MESSAGE) {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export function isUnauthorizedError(err: unknown): err is UnauthorizedError {
  return err instanceof UnauthorizedError || (err as any)?.name === 'UnauthorizedError';
}

const DEFAULT_TIMEOUT_MS = 25000;
const UPLOAD_TIMEOUT_MS = 120000;
// Sign-in can be the first request after a hosting cold start (a sleeping free instance needs 30-60s to wake).
const COLD_START_TIMEOUT_MS = 75000;

class ApiClient {
  getBaseUrl(): string {
    return API_BASE_URL;
  }

  private getHeaders(): HeadersInit {
    const token = getAuthToken();
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  private static isLoggingOut = false;

  public resetLogoutState(): void {
    ApiClient.isLoggingOut = false;
  }

  /** Clears the stored session and notifies the app once; returns the error to throw. */
  private handleUnauthorized(): UnauthorizedError {
    if (!ApiClient.isLoggingOut) {
      ApiClient.isLoggingOut = true;
      sessionStorage.removeItem('nexus_auth_token');
      sessionStorage.removeItem('nexus_current_user');
      localStorage.removeItem('nexus_auth_token');
      localStorage.removeItem('nexus_current_user');
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    return new UnauthorizedError();
  }

  private isLoginRequest(res: Response): boolean {
    return res.url.includes('/auth/login');
  }

  /** Builds an Error from a non-OK response body (ProblemDetails / ApiResponse / validation errors). */
  private async buildHttpError(res: Response): Promise<Error> {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    let errorMsg = err?.message || err?.title;
    if (err?.errors && typeof err.errors === 'object' && !Array.isArray(err.errors)) {
      const validationMsgs = Object.values(err.errors).flat().join('; ');
      if (validationMsgs) errorMsg = validationMsgs;
    } else if (Array.isArray(err?.errors) && err.errors.length > 0) {
      // The server appends "traceId: ..." for its logs: never show that as the error text.
      const specificMsg = err.errors.slice().reverse().find((m: any) =>
        typeof m === 'string' && !m.includes('See the inner exception for details') && !/^\s*traceId\s*:/i.test(m));
      if (specificMsg) errorMsg = specificMsg;
    }
    const error: any = new Error(errorMsg || `HTTP Error ${res.status}`);
    error.status = res.status;
    error.errors = err?.errors;
    error.data = err?.data;
    error.response = err;
    return error;
  }

  private async handleResponse<T>(res: Response): Promise<T> {
    if (res.status === 401) {
      if (!this.isLoginRequest(res)) {
        // Reject (instead of hanging forever) so callers' finally-blocks run and spinners stop.
        throw this.handleUnauthorized();
      }
      const err = await res.json().catch(() => ({ message: 'Invalid credentials.' }));
      throw new Error(err.message || 'Invalid email or password.');
    }
    if (res.status === 403) {
      const accountAction = res.headers.get('X-Account-Action');
      if (accountAction === 'change_password' || accountAction === 'enroll_mfa') {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('nexus_account_action_required', { detail: { action: accountAction } }));
        }
      }
    }
    if (!res.ok) {
      throw await this.buildHttpError(res);
    }
    if (res.status === 204) return undefined as T;
    return res.json();
  }

  private async safeFetch(url: string, options: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
    if (typeof window !== 'undefined' && typeof window.navigator !== 'undefined' && !window.navigator.onLine) {
      throw new Error('Network unavailable: Your browser is currently offline. Please check your internet connection.');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    // Respect a caller-provided abort signal as well.
    const callerSignal = options.signal;
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      return res;
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        if (callerSignal?.aborted) throw err;
        throw new Error('Network timeout: The server took too long to respond. Please try again.');
      }
      if (
        typeof window !== 'undefined' &&
        (!window.navigator.onLine ||
          err.message?.includes('Failed to fetch') ||
          err.message?.includes('NetworkError') ||
          err.message?.includes('Load failed'))
      ) {
        throw new Error('Network unavailable: Unable to reach the server. Please verify your connection.');
      }
      throw err;
    }
  }

  private withQuery(endpoint: string, params?: Record<string, any>): string {
    let url = endpoint;
    if (params) {
      const query = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          query.append(k, String(v));
        }
      });
      const qs = query.toString();
      if (qs) {
        url += (url.includes('?') ? '&' : '?') + qs;
      }
    }
    return url;
  }

  async get<T>(endpoint: string, params?: Record<string, any>): Promise<T> {
    const res = await this.safeFetch(`${API_BASE_URL}${this.withQuery(endpoint, params)}`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    return this.handleResponse<T>(res);
  }

  async post<T>(endpoint: string, body?: any): Promise<T> {
    const timeoutMs = endpoint.startsWith('/auth/') ? COLD_START_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
    const res = await this.safeFetch(`${API_BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    }, timeoutMs);
    return this.handleResponse<T>(res);
  }

  /** Multipart upload (the browser sets the boundary Content-Type). Uses a longer timeout for large files. */
  async postFormData<T>(endpoint: string, formData: FormData, method: 'POST' | 'PUT' | 'PATCH' = 'POST'): Promise<T> {
    const token = getAuthToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const res = await this.safeFetch(`${API_BASE_URL}${endpoint}`, {
      method,
      headers,
      body: formData,
    }, UPLOAD_TIMEOUT_MS);
    return this.handleResponse<T>(res);
  }

  /** Authenticated binary download (file export, backup, attachment). Throws on non-OK responses. */
  async getBlob(endpoint: string, params?: Record<string, any>, timeoutMs = UPLOAD_TIMEOUT_MS): Promise<Blob> {
    const res = await this.fetchRaw(this.withQuery(endpoint, params), { method: 'GET' }, timeoutMs);
    if (!res.ok) throw await this.buildHttpError(res);
    return res.blob();
  }

  /**
   * Low-level authenticated request for callers that need the raw Response (custom status handling).
   * `endpoint` is relative to the API base (e.g. '/irm/kyc/all'). Adds the bearer token, applies the
   * network timeout and the shared 401 handling (throws UnauthorizedError); other non-OK statuses are
   * returned for the caller to inspect.
   */
  async fetchRaw(endpoint: string, init: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
    const token = getAuthToken();
    const headers = new Headers(init.headers || {});
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    const res = await this.safeFetch(`${API_BASE_URL}${endpoint}`, { ...init, headers }, timeoutMs);
    if (res.status === 401 && !this.isLoginRequest(res)) {
      throw this.handleUnauthorized();
    }
    return res;
  }

  async put<T>(endpoint: string, body: any): Promise<T> {
    const res = await this.safeFetch(`${API_BASE_URL}${endpoint}`, {
      method: 'PUT',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
    });
    return this.handleResponse<T>(res);
  }

  async delete<T>(endpoint: string): Promise<T> {
    const res = await this.safeFetch(`${API_BASE_URL}${endpoint}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
    });
    return this.handleResponse<T>(res);
  }

  async patch<T>(endpoint: string, body?: any): Promise<T> {
    const res = await this.safeFetch(`${API_BASE_URL}${endpoint}`, {
      method: 'PATCH',
      headers: this.getHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    });
    return this.handleResponse<T>(res);
  }
}

export const apiClient = new ApiClient();

/** Triggers a browser download for a Blob (used with apiClient.getBlob). */
export function saveBlobAs(blob: Blob, filename: string): void {
  const downloadUrl = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(downloadUrl);
}
