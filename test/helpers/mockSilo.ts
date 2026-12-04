import http from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * A small stand-in for a Silo server's /api/v2, following the parts of its
 * contract that first-run setup uses (Silo's docs/auth-api.md "Profile PINs",
 * docs/api-keys-api.md and contracts/api/v2/openapi.json):
 *
 * - errors are problem+json; the last segment of `type` is the identifier
 * - GET /profiles lists the whole household (not paged)
 * - POST /profiles/{id}/verify-pin answers 200 {valid, profile_token?,
 *   expires_at}; five checks in a row lock the profile, and a locked
 *   profile answers 429 rate_limited with Retry-After, even to the right PIN
 * - POST /admin/api-keys needs an acting admin: X-Profile-Id naming the
 *   primary profile, with X-Profile-Token when it has a PIN (else 403
 *   profile_verification_required); another profile is 403
 *   permission_denied; no X-Profile-Id only while no profile has a PIN
 * - DELETE /admin/api-keys/{id} needs If-Match
 * - an expired access token is 401; POST /auth/refresh renews it
 */

export interface MockProfile {
  id: string;
  name: string;
  is_primary?: boolean;
  pin?: string;
}

export interface MockSiloOptions {
  role?: 'admin' | 'user';
  profiles?: MockProfile[];
  /** Overrides a route's reply: return true when handled. */
  intercept?: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => boolean;
}

export interface MockSilo {
  url: string;
  close(): Promise<void>;
  /** Keys Silo holds, by id. */
  keys: Map<string, { label: string; scopes: string[]; key: string }>;
  /** PIN checks Silo counted, per profile. */
  pinChecks: Map<string, number>;
  /** Every request, as "METHOD path". */
  log: string[];
  /** Every request body Silo received, raw. */
  bodies: string[];
  /** Access tokens whose session was ended with POST /auth/logout. */
  loggedOut: string[];
  /** Makes the current access token expire (the next call answers 401). */
  expireAccessToken(): void;
  /** Makes every profile token issued so far stop being accepted. */
  expireProfileTokens(): void;
  profiles: MockProfile[];
}

const PROBLEM = 'https://siloserver.org/docs/api/v2/problems/';

export async function startMockSilo(opts: MockSiloOptions = {}): Promise<MockSilo> {
  const profiles = opts.profiles ?? [{ id: '1', name: 'Alex', is_primary: true }];
  const keys = new Map<string, { label: string; scopes: string[]; key: string }>();
  const pinChecks = new Map<string, number>();
  const failures = new Map<string, number>();
  const lockedUntil = new Map<string, number>();
  const log: string[] = [];
  const bodies: string[] = [];
  const loggedOut: string[] = [];
  let tokenGen = 1;
  let access = `at_${tokenGen}`;
  let refresh = `rt_${tokenGen}`;
  const profileTokens = new Set<string>();
  let nextKey = 1;

  const problem = (res: http.ServerResponse, status: number, code: string, detail: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/problem+json', ...headers });
    res.end(JSON.stringify({ type: PROBLEM + code, title: code, status, detail, instance: 'urn:silo:request:1' }));
  };
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0];
      log.push(`${req.method} ${path}`);
      bodies.push(body);
      if (opts.intercept?.(req, res, body)) return;

      if (req.method === 'GET' && path === '/api/v2/system/info') return json(res, 200, { api_major: 2, server_version: '0.9.0', server_name: 'Mock Silo' });
      if (req.method === 'GET' && path === '/api/v2/system/identity') return json(res, 200, { server_id: 'silo-1' });

      if (req.method === 'POST' && path === '/api/v2/auth/login') {
        const b = JSON.parse(body || '{}');
        if (b.username !== 'admin' || b.password !== 'secret') return problem(res, 401, 'invalid_credentials', 'Wrong username or password');
        return json(res, 200, { access_token: access, refresh_token: refresh, expires_in: 900, user: { id: '7', username: 'admin', role: opts.role ?? 'admin' } });
      }
      if (req.method === 'POST' && path === '/api/v2/auth/refresh') {
        const b = JSON.parse(body || '{}');
        if (b.refresh_token !== refresh) return problem(res, 401, 'session_expired', 'Session expired');
        tokenGen++;
        access = `at_${tokenGen}`;
        refresh = `rt_${tokenGen}`;
        return json(res, 200, { access_token: access, refresh_token: refresh, expires_in: 900 });
      }

      // Everything below needs a valid access token.
      if (req.headers.authorization !== `Bearer ${access}`) return problem(res, 401, 'invalid_token', 'Invalid token');

      if (req.method === 'POST' && path === '/api/v2/auth/logout') {
        loggedOut.push(access);
        res.writeHead(204).end();
        return;
      }

      if (req.method === 'GET' && path === '/api/v2/profiles') {
        return json(res, 200, { items: profiles.map((p) => ({ id: p.id, name: p.name, has_pin: !!p.pin, is_child: false, is_primary: !!p.is_primary })), avatar_upload_enabled: false });
      }

      const pinMatch = path.match(/^\/api\/v2\/profiles\/([^/]+)\/verify-pin$/);
      if (req.method === 'POST' && pinMatch) {
        const id = decodeURIComponent(pinMatch[1]);
        const profile = profiles.find((p) => p.id === id);
        if (!profile?.pin) return problem(res, 404, 'not_found', 'Profile not found or has no PIN');
        pinChecks.set(id, (pinChecks.get(id) ?? 0) + 1);
        const until = lockedUntil.get(id) ?? 0;
        if (until > Date.now()) return problem(res, 429, 'rate_limited', 'Too many incorrect PINs. Try again later.', { 'Retry-After': String(Math.ceil((until - Date.now()) / 1000)) });
        const { pin } = JSON.parse(body || '{}');
        if (pin !== profile.pin) {
          const n = (failures.get(id) ?? 0) + 1;
          failures.set(id, n);
          if (n >= 5) lockedUntil.set(id, Date.now() + 300_000);
          return json(res, 200, { valid: false, expires_at: null });
        }
        failures.delete(id);
        const token = `pvt_${id}_${profileTokens.size + 1}`;
        profileTokens.add(token);
        return json(res, 200, { valid: true, profile_token: token, expires_at: null });
      }

      if (path === '/api/v2/admin/api-keys' && req.method === 'POST') {
        const declared = req.headers['x-profile-id'] as string | undefined;
        if (declared) {
          const profile = profiles.find((p) => p.id === declared);
          if (!profile) return problem(res, 403, 'permission_denied', 'Unknown profile');
          if (profile.pin && !profileTokens.has(String(req.headers['x-profile-token'] ?? ''))) return problem(res, 403, 'profile_verification_required', 'Profile verification required');
          if (!profile.is_primary) return problem(res, 403, 'permission_denied', 'Only the primary profile manages keys');
        } else if (profiles.some((p) => p.pin)) {
          return problem(res, 403, 'permission_denied', 'A profile is required');
        }
        if ((opts.role ?? 'admin') !== 'admin') return problem(res, 403, 'permission_denied', 'Admin only');
        const b = JSON.parse(body || '{}');
        const id = String(nextKey++);
        const key = `sa_mock_${id}`;
        keys.set(id, { label: b.label, scopes: b.scopes ?? [], key });
        return json(res, 201, { id, user_id: '7', label: b.label, key, rate_tier: 'standard', scopes: b.scopes ?? [], created_at: new Date().toISOString() });
      }

      const keyMatch = path.match(/^\/api\/v2\/admin\/api-keys\/([^/]+)$/);
      if (keyMatch && req.method === 'DELETE') {
        if (!req.headers['if-match']) return problem(res, 428, 'precondition_required', 'If-Match is required');
        if (!keys.delete(keyMatch[1])) return problem(res, 404, 'not_found', 'Not found');
        res.writeHead(204).end();
        return;
      }

      return problem(res, 404, 'not_found', 'Not found');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(() => r())),
    keys,
    pinChecks,
    log,
    bodies,
    loggedOut,
    profiles,
    expireAccessToken() {
      access = `expired_${Math.random()}`;
    },
    expireProfileTokens() {
      profileTokens.clear();
    },
  };
}
