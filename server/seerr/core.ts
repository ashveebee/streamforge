import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { memberAccess } from '../access.js';
import { db, readPref, writePref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { UpstreamError } from '../lib/http.js';
import { sessions, type Session } from '../lib/sessions.js';
import type { JfCtx } from '../services/jellyfin.js';
import { serverApiKey } from '../services/jellyfin.js';
import { mainType } from '../services/mainServer.js';
import { autoApproves, can4k, canChoose, requestSettings, type Requester } from '../services/requests.js';
import { watchlistPrefs } from '../services/watchlist.js';

/*
 * The Seerr-compatible API: StreamForge answering Seerr's /api/v1 so apps
 * made for Seerr (Moonfin, request bots, dashboard widgets) work against
 * StreamForge's own requests. Everything maps onto StreamForge: its people,
 * requests, problem reports, watchlists, routing rules and settings. Seerr's
 * numeric ids for people and titles are kept in their own tables.
 *
 * This file holds what every part shares: the switch and API key, signing
 * in (Seerr's connect.sid cookie, or X-Api-Key), people and permissions,
 * and the response helpers.
 */

/* --------------------------------- settings -------------------------------- */

export interface SeerrApiSettings {
  enabled: boolean;
  /** Seerr's admin API key (X-Api-Key). */
  apiKey: string;
}

const PREF = 'seerrApi';
export function seerrApiSettings(): SeerrApiSettings {
  const s = readPref<Partial<SeerrApiSettings>>(PREF, {});
  if (!s.apiKey) {
    s.apiKey = newApiKey();
    writePref(PREF, { enabled: false, ...s });
  }
  return { enabled: false, ...s } as SeerrApiSettings;
}
export function updateSeerrApi(patch: Partial<SeerrApiSettings>) {
  const next = { ...seerrApiSettings(), ...patch };
  writePref(PREF, next);
  return next;
}
export const newApiKey = () => Buffer.from(`${Date.now()}${randomBytes(24).toString('hex')}`).toString('base64');

/** Settings Seerr has that StreamForge doesn't use, kept so they read back as saved (pref "seerrApiExtra"). */
export function extra<T>(key: string, fallback: T): T {
  return (readPref<Record<string, unknown>>('seerrApiExtra', {})[key] as T | undefined) ?? fallback;
}
export function setExtra(key: string, value: unknown) {
  writePref('seerrApiExtra', { ...readPref<Record<string, unknown>>('seerrApiExtra', {}), [key]: value });
}

/* -------------------------------- permissions ------------------------------- */

export const P = {
  NONE: 0,
  ADMIN: 2,
  MANAGE_SETTINGS: 4,
  MANAGE_USERS: 8,
  MANAGE_REQUESTS: 16,
  REQUEST: 32,
  VOTE: 64,
  AUTO_APPROVE: 128,
  AUTO_APPROVE_MOVIE: 256,
  AUTO_APPROVE_TV: 512,
  REQUEST_4K: 1024,
  REQUEST_4K_MOVIE: 2048,
  REQUEST_4K_TV: 4096,
  REQUEST_ADVANCED: 8192,
  REQUEST_VIEW: 16384,
  AUTO_APPROVE_4K: 32768,
  AUTO_APPROVE_4K_MOVIE: 65536,
  AUTO_APPROVE_4K_TV: 131072,
  REQUEST_MOVIE: 262144,
  REQUEST_TV: 524288,
  MANAGE_ISSUES: 1048576,
  VIEW_ISSUES: 2097152,
  CREATE_ISSUES: 4194304,
  AUTO_REQUEST: 8388608,
  AUTO_REQUEST_MOVIE: 16777216,
  AUTO_REQUEST_TV: 33554432,
  RECENT_VIEW: 67108864,
  WATCHLIST_VIEW: 134217728,
  MANAGE_BLOCKLIST: 268435456,
  VIEW_BLOCKLIST: 1073741824,
} as const;

/** Seerr's rule: ADMIN has everything; otherwise any (or all) of the bits. */
export function hasPerm(perms: number, need: number | number[], type: 'and' | 'or' = 'and') {
  if (perms & P.ADMIN) return true;
  const list = Array.isArray(need) ? need : [need];
  return type === 'and' ? list.every((p) => (perms & p) === p) : list.some((p) => (perms & p) === p);
}

export const UserType = { PLEX: 1, LOCAL: 2, JELLYFIN: 3, EMBY: 4 } as const;

/* ---------------------------------- people --------------------------------- */

export interface UserRow {
  id: number;
  sf_id: string;
  user_type: number;
  username: string | null;
  display_name: string;
  email: string | null;
  avatar: string | null;
  is_admin: number;
  settings: string | null;
  created_at: number;
  updated_at: number;
}

export const userById = (id: number) => db.prepare('SELECT * FROM seerr_users WHERE id = ?').get(id) as UserRow | undefined;
export const userBySf = (sfId: string) => db.prepare('SELECT * FROM seerr_users WHERE sf_id = ?').get(sfId) as UserRow | undefined;
export const allUsers = () => db.prepare('SELECT * FROM seerr_users ORDER BY id').all() as unknown as UserRow[];

/** Signing in (or importing someone) makes sure they have a Seerr id, and keeps their name and role current. */
export function ensureUser(u: { sfId: string; type: number; name: string; username?: string; email?: string; avatar?: string; isAdmin: boolean }) {
  const now = Date.now();
  const cur = userBySf(u.sfId);
  if (cur) {
    db.prepare('UPDATE seerr_users SET display_name = ?, username = COALESCE(?, username), email = COALESCE(email, ?), avatar = COALESCE(?, avatar), is_admin = ?, user_type = ?, updated_at = ? WHERE id = ?').run(
      u.name,
      u.username ?? null,
      u.email ?? null,
      u.avatar ?? null,
      u.isAdmin ? 1 : 0,
      u.type,
      now,
      cur.id,
    );
    return userById(cur.id)!;
  }
  const r = db
    .prepare('INSERT INTO seerr_users (sf_id, user_type, username, display_name, email, avatar, is_admin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(u.sfId, u.type, u.username ?? null, u.name, u.email ?? null, u.avatar ?? null, u.isAdmin ? 1 : 0, now, now);
  return userById(Number(r.lastInsertRowid))!;
}

export const requesterOf = (row: UserRow): Requester => ({ id: row.sf_id, name: row.display_name, isAdmin: !!row.is_admin });

/** The user type for people signing in with the main media server. */
export const mainUserType = () => (mainType() === 'plex' ? UserType.PLEX : mainType() === 'emby' ? UserType.EMBY : mainType() === 'jellyfin' ? UserType.JELLYFIN : UserType.LOCAL);

/** What StreamForge lets this person do, as Seerr permission bits. */
export function permissionsOf(row: UserRow): number {
  if (row.is_admin) return P.ADMIN;
  const u = requesterOf(row);
  const o = requestSettings().people[u.id] ?? {};
  // Members (not StreamForge accounts) need the Requests page to make requests.
  const mayRequest = !o.blocked && (row.sf_id.startsWith('sf-') || memberAccess().areas.includes('requests'));
  let p: number = P.CREATE_ISSUES | P.RECENT_VIEW;
  if (mayRequest) {
    p |= P.REQUEST | P.REQUEST_MOVIE | P.REQUEST_TV;
    const am = autoApproves(u, 'movie');
    const at = autoApproves(u, 'tv');
    if (am) p |= P.AUTO_APPROVE_MOVIE;
    if (at) p |= P.AUTO_APPROVE_TV;
    if (am && at) p |= P.AUTO_APPROVE;
    const fm = can4k(u, 'movie');
    const ft = can4k(u, 'tv');
    if (fm) p |= P.REQUEST_4K_MOVIE | (am ? P.AUTO_APPROVE_4K_MOVIE : 0);
    if (ft) p |= P.REQUEST_4K_TV | (at ? P.AUTO_APPROVE_4K_TV : 0);
    if (fm && ft) p |= P.REQUEST_4K | (am && at ? P.AUTO_APPROVE_4K : 0);
    if (canChoose(u)) p |= P.REQUEST_ADVANCED;
    if (watchlistPrefs(u.id).autoRequest) p |= P.AUTO_REQUEST | P.AUTO_REQUEST_MOVIE | P.AUTO_REQUEST_TV;
  }
  return p;
}

export interface UserSettingsJson {
  locale?: string;
  discoverRegion?: string;
  streamingRegion?: string;
  originalLanguage?: string;
  watchlistSyncMovies?: boolean;
  watchlistSyncTv?: boolean;
  notificationTypes?: Record<string, number>;
  [k: string]: unknown;
}
export const settingsOf = (row: UserRow): UserSettingsJson => {
  try {
    return row.settings ? (JSON.parse(row.settings) as UserSettingsJson) : {};
  } catch {
    return {};
  }
};
export function saveUserSettings(id: number, patch: UserSettingsJson) {
  const row = userById(id)!;
  db.prepare('UPDATE seerr_users SET settings = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...settingsOf(row), ...patch }), Date.now(), id);
}

const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
export { iso };

const requestCountOf = (sfId: string) => (db.prepare('SELECT COUNT(*) AS n FROM requests WHERE user_id = ?').get(sfId) as { n: number }).n;

/** A person as Seerr shows them. Private fields only for themselves and people managers. */
export function userJson(row: UserRow, opts: { full?: boolean } = {}) {
  const own = requestSettings().people[row.sf_id]?.quota;
  const q = requestSettings().quota;
  const plex = row.user_type === UserType.PLEX;
  const jf = row.user_type === UserType.JELLYFIN || row.user_type === UserType.EMBY;
  return {
    permissions: permissionsOf(row),
    warnings: [] as string[],
    id: row.id,
    ...(opts.full ? { email: row.email ?? '' } : {}),
    plexUsername: plex ? (row.username ?? row.display_name) : null,
    jellyfinUsername: jf ? (row.username ?? row.display_name) : null,
    username: row.user_type === UserType.LOCAL ? (row.username ?? null) : null,
    recoveryLinkExpirationDate: null,
    userType: row.user_type,
    ...(opts.full && plex ? { plexId: Number(row.sf_id) || null } : {}),
    jellyfinUserId: jf ? row.sf_id : null,
    avatar: row.avatar ?? '',
    avatarETag: null,
    avatarVersion: null,
    movieQuotaLimit: own ? own.movies || null : null,
    movieQuotaDays: own ? q.days : null,
    tvQuotaLimit: own ? own.seasons || null : null,
    tvQuotaDays: own ? q.days : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    requestCount: requestCountOf(row.sf_id),
    displayName: row.display_name,
    streamforgeId: row.sf_id,
  };
}

/** A small stand-in for people who requested something but have no Seerr id yet. */
export function userForSf(sfId: string, name: string) {
  return userBySf(sfId) ?? ensureUser({ sfId, type: sfId.startsWith('sf-') ? UserType.LOCAL : mainUserType(), name, isAdmin: false });
}

/* --------------------------------- signing in -------------------------------- */

export const COOKIE = 'connect.sid';

export interface SeerrReq extends Request {
  su?: { row: UserRow; perms: number; session: Session; requester: Requester; ctx: JfCtx; viaKey: boolean };
}

function readCookie(req: Request, name: string) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export const cookieOptions = (req: Request) => ({ httpOnly: true, sameSite: 'lax' as const, secure: req.secure, path: '/' });

const keyMatches = (given: string, want: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const ctxFor = (s: Session): JfCtx => ({ token: s.token === 'local' || !s.token ? (serverApiKey() ?? '') : s.token, deviceId: s.deviceId, userId: s.method === 'local' ? '' : s.userId });

/**
 * Works out who's calling: X-Api-Key (Seerr's admin key, acting as user 1 or
 * as X-Api-User) or the connect.sid cookie from a Seerr sign-in. StreamForge's
 * own sign-in cookie doesn't count here.
 */
export function identify(validate: (req: Request, res: Response, s: Session) => Promise<boolean>) {
  return async (req: SeerrReq, res: Response, next: NextFunction) => {
    const key = req.get('x-api-key');
    if (key) {
      if (!keyMatches(key, seerrApiSettings().apiKey)) {
        res.status(403).json({ status: 403, message: 'Invalid API key.' });
        return;
      }
      const asId = Number(req.get('x-api-user')) || undefined;
      const row = (asId && userById(asId)) || userById(1) || allUsers().find((u) => u.is_admin);
      if (!row) {
        res.status(403).json({ status: 403, message: 'Nobody has signed in yet: sign in to the Seerr-compatible API once as an admin.' });
        return;
      }
      const session: Session = { id: 'api-key', userId: row.sf_id, userName: row.display_name, isAdmin: !!row.is_admin, token: serverApiKey() ?? '', deviceId: 'streamforge-server', createdAt: 0, expiresAt: 0, lastValidatedAt: 0, method: row.sf_id.startsWith('sf-') ? 'local' : undefined, client: 'seerr' };
      req.session = session;
      req.su = { row, perms: permissionsOf(row), session, requester: requesterOf(row), ctx: { token: serverApiKey() ?? '', deviceId: 'streamforge-server', userId: row.sf_id.startsWith('sf-') ? '' : row.sf_id }, viaKey: true };
      next();
      return;
    }
    const s = sessions.get(readCookie(req, COOKIE));
    if (s && s.client === 'seerr') {
      if (!(await validate(req, res, s))) return;
      const row = userBySf(s.userId);
      if (row) {
        if (!!row.is_admin !== s.isAdmin || row.display_name !== s.userName) ensureUser({ sfId: row.sf_id, type: row.user_type, name: s.userName, isAdmin: s.isAdmin });
        const fresh = userBySf(s.userId)!;
        req.su = { row: fresh, perms: permissionsOf(fresh), session: s, requester: requesterOf(fresh), ctx: ctxFor(s), viaKey: false };
      }
    }
    next();
  };
}

/** Seerr answers 403 for anything that needs a sign-in, and for missing permissions. */
export function need(perm?: number | number[], type: 'and' | 'or' = 'and') {
  return (req: SeerrReq, res: Response, next: NextFunction) => {
    if (!req.su) {
      res.status(403).json({ status: 403, error: 'You do not have permission to access this endpoint' });
      return;
    }
    if (perm !== undefined && !hasPerm(req.su.perms, perm, type)) {
      res.status(403).json({ status: 403, error: 'You do not have permission to access this endpoint' });
      return;
    }
    next();
  };
}

/** Wraps a handler: JSON out, errors as Seerr's { status, message }. */
export function h(fn: (req: SeerrReq, res: Response) => Promise<unknown> | unknown, code = 200) {
  return async (req: SeerrReq, res: Response) => {
    try {
      const out = await fn(req, res);
      if (res.headersSent) return;
      if (out === undefined) res.status(code === 201 ? 201 : 204).end();
      else res.status(code).json(out);
    } catch (err) {
      if (res.headersSent) return;
      const status = err instanceof HttpError ? err.status : err instanceof UpstreamError ? (err.status && err.status < 500 ? err.status : 502) : 500;
      if (!(err instanceof HttpError) && status === 500) console.error('[seerr-api]', err);
      res.status(status).json({ status, message: status === 500 && !(err instanceof HttpError) ? 'Something went wrong.' : (err as Error).message });
    }
  };
}

/** Seerr's paging: take/skip in, { pageInfo, results } out. */
export function paging(req: Request, defTake = 10) {
  const take = Math.max(1, Math.min(100, Number(req.query.take) || defTake));
  const skip = Math.max(0, Number(req.query.skip) || 0);
  return { take, skip, page: (results: number) => ({ pages: Math.ceil(results / take), pageSize: take, results, page: Math.floor(skip / take) + 1 }) };
}

export const int = (v: unknown, what = 'id') => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `Invalid ${what}`);
  return n;
};

/** Seerr's numeric ids for things StreamForge names with strings (rules, instances, …). */
export function numericId(kind: string, key: string) {
  const hit = db.prepare('SELECT id FROM seerr_ids WHERE kind = ? AND key = ?').get(kind, key) as { id: number } | undefined;
  if (hit) return hit.id;
  const max = (db.prepare('SELECT MAX(id) AS m FROM seerr_ids WHERE kind = ?').get(kind) as { m: number | null }).m;
  const id = (max ?? (kind === 'radarr' || kind === 'sonarr' ? -1 : 0)) + 1;
  db.prepare('INSERT INTO seerr_ids (kind, key, id) VALUES (?, ?, ?)').run(kind, key, id);
  return id;
}
export const keyForId = (kind: string, id: number) => (db.prepare('SELECT key FROM seerr_ids WHERE kind = ? AND id = ?').get(kind, id) as { key: string } | undefined)?.key;

/** People who have signed in through the Seerr API. */
export const seerrApiPeople = () => (db.prepare('SELECT COUNT(*) AS n FROM seerr_users').get() as { n: number }).n;

/** The admin switching the API on becomes user 1 when nobody has a Seerr id yet. */
export function ensureSeerrOwner(s: Session) {
  if (allUsers().length) return;
  ensureUser({ sfId: s.userId, type: s.method === 'plex' ? UserType.PLEX : s.method === 'emby' ? UserType.EMBY : s.method === 'local' ? UserType.LOCAL : UserType.JELLYFIN, name: s.userName, isAdmin: s.isAdmin });
}
