/**
 * HUB_POSTS_ICODE — Hardened API Client
 * - HttpOnly Cookie Session (credentials: 'include')
 * - In-memory CSRF token injection (never stored in localStorage)
 * - Idempotency-Key for safe publish/schedule retries
 * - AbortController timeout + Exponential Backoff
 * - Redacted Security Audit Telemetry
 */

import { SECURITY_POLICY } from '../config/security.js';
import { redactHeaders } from '../utils/sanitize.js';
import { validateApiBaseUrl } from '../utils/validators.js';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

class HardenedApiClient {
  constructor() {
    const isLocal =
      typeof window !== 'undefined' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
    this._baseUrl = isLocal
      ? 'http://localhost:8081/v1'
      : `${window.location.origin}/v1`;
    this._csrfToken = null; // Held strictly in memory
    this._auditListeners = new Set();
  }

  setBaseUrl(url) {
    const check = validateApiBaseUrl(url);
    if (!check.valid) {
      throw new Error(check.reason);
    }
    this._baseUrl = check.normalized;
  }

  getBaseUrl() {
    return this._baseUrl;
  }

  setCsrfToken(token) {
    this._csrfToken = token ? String(token) : null;
  }

  hasCsrfToken() {
    return Boolean(this._csrfToken);
  }

  onAudit(listener) {
    this._auditListeners.add(listener);
    return () => this._auditListeners.delete(listener);
  }

  _emitAudit(entry) {
    for (const listener of this._auditListeners) {
      try {
        listener(entry);
      } catch {
        // Ignore audit listener errors
      }
    }
  }

  async request(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const url = `${this._baseUrl}${path.startsWith('/') ? path : `/${path}`}`;

    const isBinaryBody = options.body instanceof FormData || options.body instanceof Blob;
    const headers = {
      Accept: 'application/json',
      ...(options.body && !isBinaryBody
        ? { 'Content-Type': 'application/json' }
        : options.rawContentType
          ? { 'Content-Type': options.rawContentType }
          : {}),
      ...options.headers,
    };

    if (isMutation && this._csrfToken) {
      headers[SECURITY_POLICY.CSRF_HEADER] = this._csrfToken;
    }

    if (isMutation && !headers[SECURITY_POLICY.IDEMPOTENCY_HEADER]) {
      headers[SECURITY_POLICY.IDEMPOTENCY_HEADER] = crypto.randomUUID();
    }

    let attempt = 0;
    const maxAttempts = options.retry === false ? 1 : SECURITY_POLICY.MAX_RETRIES + 1;

    while (attempt < maxAttempts) {
      attempt += 1;
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        options.timeoutMs || SECURITY_POLICY.REQUEST_TIMEOUT_MS
      );

      const startedAt = performance.now();
      try {
        const response = await fetch(url, {
          method,
          headers,
          credentials: 'include', // HttpOnly + SameSite=Strict session cookies
          mode: 'cors',
          cache: 'no-store',
          referrerPolicy: 'strict-origin-when-cross-origin',
          signal: controller.signal,
          body:
            options.body && !(options.body instanceof FormData) && !(options.body instanceof Blob) && typeof options.body !== 'string'
              ? JSON.stringify(options.body)
              : options.body,
        });

        clearTimeout(timeoutId);
        const durationMs = Math.round(performance.now() - startedAt);

        // Refresh CSRF token if backend rotated it
        const rotatedCsrf = response.headers.get('X-CSRF-Token');
        if (rotatedCsrf) {
          this._csrfToken = rotatedCsrf;
        }

        this._emitAudit({
          id: crypto.randomUUID().slice(0, 8),
          timestamp: new Date().toISOString(),
          method,
          path,
          status: response.status,
          durationMs,
          idempotencyKey: headers[SECURITY_POLICY.IDEMPOTENCY_HEADER] || null,
          headers: redactHeaders(headers),
          mode: 'LIVE',
        });

        if (response.ok) {
          if (response.status === 204) return null;
          const contentType = response.headers.get('content-type') || '';
          return contentType.includes('application/json')
            ? await response.json()
            : await response.text();
        }

        const retryable = response.status === 429 || response.status >= 500;
        if (retryable && attempt < maxAttempts) {
          const retryAfter = Number(response.headers.get('Retry-After')) || 0;
          const backoffMs = Math.max(retryAfter * 1000, 350 * 2 ** (attempt - 1));
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }

        let errBody = null;
        try {
          errBody = await response.json();
        } catch {
          errBody = null;
        }

        // Auto-recover expired/restarted server CSRF session once
        if (
          response.status === 403 &&
          errBody?.code === 'CSRF_INVALID' &&
          !options._csrfRetried &&
          path !== '/health'
        ) {
          await this.request('/health', { method: 'GET', retry: false });
          return this.request(path, { ...options, _csrfRetried: true });
        }

        throw new ApiError(
          errBody?.message || `Falha na requisição HTTP ${response.status}`,
          {
            status: response.status,
            code: errBody?.code || `HTTP_${response.status}`,
            details: errBody,
          }
        );
      } catch (err) {
        clearTimeout(timeoutId);
        if (err.name === 'AbortError') {
          if (attempt < maxAttempts) continue;
          throw new ApiError('Tempo limite da requisição excedido (Timeout).', {
            code: 'TIMEOUT',
          });
        }
        if (err instanceof ApiError) throw err;

        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 350 * 2 ** (attempt - 1)));
          continue;
        }
        throw new ApiError('Não foi possível conectar ao Back-End (verifique CORS/HTTPS).', {
          code: 'NETWORK_ERROR',
        });
      }
    }
  }
}

export const apiClient = new HardenedApiClient();
