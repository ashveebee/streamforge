import { Agent, fetch as undiciFetch } from 'undici';
import { config } from '../config.js';

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly service?: string,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Sent as-is instead of JSON-encoding `body`. */
  rawBody?: string;
  timeoutMs?: number;
  service?: string;
  /**
   * How many times to retry a 429 (Too Many Requests) reply, waiting for its
   * Retry-After delay first. Only for idempotent requests. Default 0.
   */
  retryOn429?: number;
  /**
   * Accept any TLS certificate (self-signed, expired, wrong host). Only for
   * services an admin has explicitly marked as such.
   */
  insecureTls?: boolean;
}

/* One shared connection pool for services whose certificates aren't checked. */
let insecureAgent: Agent | undefined;
const insecureDispatcher = () => (insecureAgent ??= new Agent({ connect: { rejectUnauthorized: false } }));

/** The longest Retry-After we wait out before giving up and passing the 429 on. */
const MAX_RETRY_WAIT_MS = 15_000;

/** A Retry-After header (delta-seconds or an HTTP date) in ms, or undefined when unusable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const value = header.trim();
  if (/^\d+(\.\d+)?$/.test(value)) return Math.ceil(Number(value) * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

export function buildUrl(base: string, path: string, query?: RequestOptions['query']) {
  const u = new URL(base + (path.startsWith('/') ? path : `/${path}`));
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined) u.searchParams.set(k, String(v));
  }
  return u.toString();
}

/** Turns low-level fetch failures into something a human can act on. */
function describeNetworkError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'Request timed out';
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === 'ECONNREFUSED') return 'Connection refused';
    if (cause?.code === 'ENOTFOUND') return 'Host not found';
    if (cause?.code === 'EHOSTUNREACH') return 'Host unreachable';
    if (cause?.code?.startsWith('ERR_TLS') || cause?.code?.includes('CERT'))
      return `TLS error: ${cause.message ?? cause.code}`;
    if (cause?.message) return cause.message;
    return err.message;
  }
  return String(err);
}

const MAX_REDIRECTS = 5;

/**
 * Fetch without certificate checks. Redirects are followed only within the
 * same origin, so an unverified server can't send the request, and its
 * headers, somewhere the admin never chose to trust.
 */
async function insecureFetch(url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }): Promise<Response> {
  let current = url;
  let { method, body } = init;
  for (let hop = 0; ; hop++) {
    // undici's own fetch with its own Agent: the fetch built into Node may bundle a different undici, and mixing the two isn't supported.
    const res = (await undiciFetch(current, { ...init, method, body, redirect: 'manual', dispatcher: insecureDispatcher() })) as unknown as Response;
    const location = res.headers.get('location');
    if (res.status < 300 || res.status > 399 || !location || hop >= MAX_REDIRECTS) return res;
    const next = new URL(location, current);
    if (next.origin !== new URL(current).origin) return res;
    await res.body?.cancel().catch(() => undefined);
    // As fetch does: 303, and 301/302 after a POST, become a GET without a body.
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
    }
    current = next.toString();
  }
}

export async function requestRaw(url: string, opts: RequestOptions = {}): Promise<Response> {
  let res: Response;
  try {
    const init = {
      method: opts.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...opts.headers,
      },
      body: opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: AbortSignal.timeout(opts.timeoutMs ?? config.requestTimeoutMs),
    };
    res = opts.insecureTls ? await insecureFetch(url, init) : await fetch(url, init);
  } catch (err) {
    throw new UpstreamError(describeNetworkError(err), undefined, opts.service);
  }
  return res;
}

export async function requestJson<T>(url: string, opts: RequestOptions = {}): Promise<T> {
  let res = await requestRaw(url, opts);
  for (let attempt = 0; res.status === 429 && attempt < (opts.retryOn429 ?? 0); attempt++) {
    // Without a usable Retry-After, back off 1s, 2s, 4s…
    const wait = retryAfterMs(res.headers.get('retry-after')) ?? 1000 * 2 ** attempt;
    if (wait > MAX_RETRY_WAIT_MS) break;
    await res.body?.cancel().catch(() => undefined);
    await new Promise((r) => setTimeout(r, wait));
    res = await requestRaw(url, opts);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const detail = text.length && text.length < 300 ? `: ${text}` : '';
    const reason =
      res.status === 401 || res.status === 403 ? 'Unauthorised — check API key' : res.statusText;
    throw new UpstreamError(`HTTP ${res.status} ${reason}${detail}`.trim(), res.status, opts.service);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new UpstreamError('Upstream returned a non-JSON response', res.status, opts.service);
  }
}

/** A small typed client bound to a base URL and a fixed set of auth headers. */
export function createClient(service: string, baseUrl: string, headers: Record<string, string>) {
  return {
    baseUrl,
    get: <T>(path: string, query?: RequestOptions['query'], opts?: Pick<RequestOptions, 'timeoutMs'>) =>
      requestJson<T>(buildUrl(baseUrl, path, query), { headers, service, ...opts }),
    post: <T>(path: string, body: unknown, query?: RequestOptions['query']) =>
      requestJson<T>(buildUrl(baseUrl, path, query), { method: 'POST', body, headers, service }),
    put: <T>(path: string, body: unknown, query?: RequestOptions['query']) =>
      requestJson<T>(buildUrl(baseUrl, path, query), { method: 'PUT', body, headers, service }),
    patch: <T>(path: string, body: unknown, query?: RequestOptions['query']) =>
      requestJson<T>(buildUrl(baseUrl, path, query), { method: 'PATCH', body, headers, service }),
    del: <T>(path: string, query?: RequestOptions['query']) =>
      requestJson<T>(buildUrl(baseUrl, path, query), { method: 'DELETE', headers, service }),
    raw: (path: string, query?: RequestOptions['query'], extraHeaders?: Record<string, string>) =>
      requestRaw(buildUrl(baseUrl, path, query), {
        headers: { ...headers, Accept: '*/*', ...extraHeaders },
        service,
      }),
  };
}
export type ServiceClient = ReturnType<typeof createClient>;
