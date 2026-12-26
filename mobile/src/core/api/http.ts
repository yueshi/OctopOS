import { fetch as expoFetch } from 'expo/fetch';

import { OctopApiError, parseApiError } from './errors';
import { logConnection } from '../connection-log';
import { decodeUtf8 } from './utf8';

export interface HttpClientOptions {
  baseUrl: string;
  /** Returns the current access token (injected from secure storage). */
  getToken: () => Promise<string | null>;
  /** Called when the server slides a fresh token via X-Octop-Access-Token. */
  onTokenRenewed: (token: string) => Promise<void>;
  /** Called on 401/TOKEN_EXPIRED — the app clears session state and shows login. */
  onUnauthorized: () => void;
  /** App version sent as `X-Client-Version` so server logs can spot stale clients. */
  clientVersion?: string;
  timeoutMs?: number;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Auth-exempt calls (health check, login) skip the Authorization header. */
  anonymous?: boolean;
  /**
   * When true, 401/TOKEN_EXPIRED still throw but do not call `onUnauthorized`
   * (e.g. wrong current password on change-password must not sign the user out).
   */
  suppressUnauthorized?: boolean;
  signal?: AbortSignal;
  /** Override the client default for slow calls (e.g. LLM generation). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const TIMEOUT_MESSAGE = 'request timed out';
/** Pause before the single retry an idempotent read gets after a dropped connection. */
const GET_RETRY_DELAY_MS = 400;

/**
 * JSON client for the Octop API. Pure TS on fetch — the platform layer owns
 * the transport (React Native provides fetch and AbortController).
 */
export class HttpClient {
  private readonly options: Required<Pick<HttpClientOptions, 'timeoutMs'>> & HttpClientOptions;

  constructor(options: HttpClientOptions) {
    // "https://host/octop/" + "/api/…" would request "//api/…", which some
    // proxies and redirects reject — one canonical base for every caller.
    this.options = {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      ...options,
      baseUrl: options.baseUrl.replace(/\/+$/, ''),
    };
  }

  /**
   * Idempotent read with one quiet retry: a refused or reset connection is
   * often just the radio waking up or a network switch. Timeouts already
   * waited their turn and anonymous calls (the sign-in health check) must
   * fail fast on a mistyped address, so neither is retried.
   */
  async get<T>(
    path: string,
    options: { anonymous?: boolean; signal?: AbortSignal } = {},
  ): Promise<T> {
    try {
      return await this.request<T>(path, { method: 'GET', ...options });
    } catch (error) {
      const retryable =
        !options.anonymous &&
        !options.signal?.aborted &&
        error instanceof OctopApiError &&
        error.code === 'NETWORK_ERROR' &&
        error.message !== TIMEOUT_MESSAGE;
      if (!retryable) {
        throw error;
      }
      logConnection({
        socket: 'http',
        status: 'retry',
        detail: `${path.split('?')[0]} · ${error.message}`,
      });
      await new Promise(resolve => setTimeout(resolve, GET_RETRY_DELAY_MS));
      return this.request<T>(path, { method: 'GET', ...options });
    }
  }

  post<T>(
    path: string,
    body?: unknown,
    options: {
      anonymous?: boolean;
      suppressUnauthorized?: boolean;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    return this.request<T>(path, { method: 'POST', body, ...options });
  }

  patch<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PATCH', body });
  }

  put<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PUT', body });
  }

  delete<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'DELETE' });
  }

  /**
   * Authenticated request whose response body can be streamed (SSE).
   *
   * Uses `expo/fetch` because React Native's global fetch does not expose
   * `response.body`. Callers own body consumption and there is no timeout —
   * long-lived streams (HITL resume) must not be cut by the JSON default.
   */
  async streamRequest(
    path: string,
    options: {
      method?: 'GET' | 'POST';
      body?: unknown;
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: 'text/event-stream, application/json',
    };
    if (this.options.clientVersion) {
      headers['X-Client-Version'] = this.options.clientVersion;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const token = await this.options.getToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    let response: Response;
    try {
      response = (await expoFetch(`${this.options.baseUrl}${path}`, {
        method: options.method ?? 'POST',
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      })) as unknown as Response;
    } catch (cause) {
      if (options.signal?.aborted) {
        throw new OctopApiError(0, 'ABORTED', 'request aborted');
      }
      throw new OctopApiError(0, 'NETWORK_ERROR', describeNetworkError(cause));
    }
    const renewed = response.headers.get('X-Octop-Access-Token');
    if (renewed) {
      await this.options.onTokenRenewed(renewed);
    }
    if (!response.ok) {
      const text = decodeUtf8(new Uint8Array(await response.arrayBuffer()));
      const parsed: unknown = text ? safeJsonParse(text) : null;
      const error = parseApiError(response.status, parsed);
      if (error.isAuthFailure) {
        this.options.onUnauthorized();
      }
      throw error;
    }
    return response;
  }

  /**
   * Multipart upload. Do not set Content-Type — fetch supplies the boundary.
   * File parts must be Blob / expo-file-system `File` (not RN `{ uri, name, type }`).
   * Default timeout is longer than JSON calls (audio STT can exceed 15s).
   */
  postForm<T>(
    path: string,
    body: FormData,
    options: { anonymous?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    return this.requestForm<T>(path, {
      method: 'POST',
      body,
      anonymous: options.anonymous,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 60_000,
    });
  }

  /**
   * Authenticated fetch that returns the raw Response (for SSE / streaming).
   * Callers own body consumption; auth failure still clears the session.
   * No default timeout — SSE resumes can run longer than JSON calls.
   */
  async requestRaw(
    path: string,
    options: {
      method?: 'GET' | 'POST';
      body?: unknown;
      anonymous?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> {
    const { method = 'GET', body, anonymous = false, signal } = options;
    const headers: Record<string, string> = { Accept: 'text/event-stream, application/json' };
    if (this.options.clientVersion) {
      headers['X-Client-Version'] = this.options.clientVersion;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (!anonymous) {
      const token = await this.options.getToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch (cause) {
      if (signal?.aborted) {
        throw new OctopApiError(0, 'ABORTED', 'request aborted');
      }
      throw new OctopApiError(0, 'NETWORK_ERROR', describeNetworkError(cause));
    }
    const renewed = response.headers.get('X-Octop-Access-Token');
    if (renewed && !anonymous) {
      await this.options.onTokenRenewed(renewed);
    }
    if (!response.ok) {
      const text = decodeUtf8(new Uint8Array(await response.arrayBuffer()));
      const parsed: unknown = text ? safeJsonParse(text) : null;
      const error = parseApiError(response.status, parsed);
      if (error.isAuthFailure) {
        this.options.onUnauthorized();
      }
      throw error;
    }
    return response;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const {
      method = 'GET',
      body,
      anonymous = false,
      suppressUnauthorized = false,
      signal,
      timeoutMs,
    } = options;
    return this.sendJson<T>(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      contentType: body === undefined ? undefined : 'application/json',
      anonymous,
      suppressUnauthorized,
      signal,
      timeoutMs,
    });
  }

  private async requestForm<T>(
    path: string,
    options: {
      method: 'POST';
      body: FormData;
      anonymous?: boolean;
      signal?: AbortSignal;
      timeoutMs?: number;
    },
  ): Promise<T> {
    return this.sendJson<T>(path, {
      method: options.method,
      body: options.body,
      anonymous: options.anonymous ?? false,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
  }

  private async sendJson<T>(
    path: string,
    options: {
      method: string;
      body?: string | FormData;
      contentType?: string;
      anonymous: boolean;
      suppressUnauthorized?: boolean;
      signal?: AbortSignal;
      timeoutMs?: number;
    },
  ): Promise<T> {
    const { method, body, contentType, anonymous, suppressUnauthorized, signal, timeoutMs } =
      options;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.options.clientVersion) {
      headers['X-Client-Version'] = this.options.clientVersion;
    }
    if (contentType) {
      headers['Content-Type'] = contentType;
    }
    if (!anonymous) {
      const token = await this.options.getToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    const timeoutController = new AbortController();
    const timeout = setTimeout(
      () => timeoutController.abort(),
      timeoutMs ?? this.options.timeoutMs,
    );
    const onExternalAbort = () => timeoutController.abort();
    signal?.addEventListener('abort', onExternalAbort);

    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}${path}`, {
        method,
        headers,
        body,
        signal: timeoutController.signal,
      });
    } catch (cause) {
      if (signal?.aborted) {
        throw new OctopApiError(0, 'ABORTED', 'request aborted');
      }
      const message = describeNetworkError(cause);
      logConnection({
        socket: 'http',
        status: 'error',
        detail: `${method} ${path.split('?')[0]} · ${message}`,
      });
      throw new OctopApiError(0, 'NETWORK_ERROR', message);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onExternalAbort);
    }

    // Sliding renewal: any authenticated response may carry a fresh token.
    const renewed = response.headers.get('X-Octop-Access-Token');
    if (renewed && !anonymous) {
      await this.options.onTokenRenewed(renewed);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    // Decode raw bytes as UTF-8: response.text() can lossily decode a
    // charset-less JSON body on Android, turning CJK into '?'.
    const text = decodeUtf8(new Uint8Array(await response.arrayBuffer()));
    const parsed: unknown = text ? safeJsonParse(text) : null;

    if (!response.ok) {
      const error = parseApiError(response.status, parsed);
      // Wrong-password AUTH_FAILED on change-password must not sign out;
      // a genuinely expired token still clears the session.
      if (error.isAuthFailure && !(suppressUnauthorized && error.code === 'AUTH_FAILED')) {
        this.options.onUnauthorized();
      }
      throw error;
    }
    return parsed as T;
  }
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function describeNetworkError(cause: unknown): string {
  if (cause instanceof DOMException && cause.name === 'AbortError') {
    return TIMEOUT_MESSAGE;
  }
  if (cause instanceof Error) {
    return cause.message;
  }
  return 'network request failed';
}
