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

/*
 * The requests API for apps: a small, compatible /api/v1 that request apps
 * (Moonfin in particular) can use instead of a separate request manager.
 * It only has what those apps call. Everything maps onto StreamForge's own
 * people, requests, problem reports and watchlists.
 *
 * This file: the on/off switch and app key, who's calling, the numbers apps
 * use for people's abilities, and small helpers.
 */

/* --------------------------------- switch --------------------------------- */

interface AppApiSettings {
  enabled: boolean;
  /** Acts as the owner (or another person) for apps that use a key instead of a sign-in. */
  key: string;
}

const PREF = 'appApi';
export const newKey = () => randomBytes(30).toString('base64url');
export function appApiSettings(): AppApiSettings {
  const s = readPref<Partial<AppApiSettings>>(PREF, {});
  if (!s.key) {
    s.key = newKey();
    writePref(PREF, { enabled: false, ...s });
  }
  return { enabled: false, ...s } as AppApiSettings;
}
export function saveAppApi(patch: Partial<AppApiSettings>) {
  writePref(PREF, { ...appApiSettings(), ...patch });
  return appApiSettings();
}

/* ------------------------------ ability flags ------------------------------ */

/*
 * Apps read what someone may do as one number of flags. These are the
 * flags StreamForge sets; the values are what the apps expect.
 */
export const Flag = {
  owner: 2,
  approves: 16,
  asks: 32,
  autoOk: 128,
  autoOkMovies: 256,
  autoOkSeries: 512,
  uhd: 1024,
  uhdMovies: 2048,
  uhdSeries: 4096,
  picksQuality: 8192,
  autoOkUhd: 32768,
  autoOkUhdMovies: 65536,
  autoOkUhdSeries: 131072,
  asksMovies: 262144,
  asksSeries: 524288,
  reports: 4194304,
  seesRecent: 67108864,
} as const;

/** How the person signs in, as apps number it. */
export const SignIn = { plex: 1, streamforge: 2, jellyfin: 3, emby: 4 } as const;
export const signInKind = () => (mainType() === 'plex' ? SignIn.plex : mainType() === 'emby' ? SignIn.emby : SignIn.jellyfin);

/* --------------------------------- people --------------------------------- */

export interface Person {
  id: number;
  sf_id: string;
  kind: number;
  name: string;
  login: string | null;
  admin: number;
  created_at: number;
  updated_at: number;
}

export const personById = (id: number) => db.prepare('SELECT * FROM appapi_people WHERE id = ?').get(id) as Person | undefined;
export const personBySf = (sfId: string) => db.prepare('SELECT * FROM appapi_people WHERE sf_id = ?').get(sfId) as Person | undefined;
export const everyone = () => db.prepare('SELECT * FROM appapi_people ORDER BY id').all() as unknown as Person[];

/** Gives someone their number for apps (the first person is the owner), keeping name and role current. */
export function rememberPerson(p: { sfId: string; kind: number; name: string; login?: string; admin: boolean }) {
  const now = Date.now();
  const cur = personBySf(p.sfId);
  if (cur) {
    db.prepare('UPDATE appapi_people SET name = ?, login = COALESCE(?, login), admin = ?, kind = ?, updated_at = ? WHERE id = ?').run(p.name, p.login ?? null, p.admin ? 1 : 0, p.kind, now, cur.id);
    return personById(cur.id)!;
  }
  const r = db.prepare('INSERT INTO appapi_people (sf_id, kind, name, login, admin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(p.sfId, p.kind, p.name, p.login ?? null, p.admin ? 1 : 0, now, now);
  return personById(Number(r.lastInsertRowid))!;
}

/** Someone who made a request but hasn't used an app yet still gets a number. */
export const personFor = (sfId: string, name: string) => personBySf(sfId) ?? rememberPerson({ sfId, kind: sfId.startsWith('sf-') ? SignIn.streamforge : signInKind(), name, admin: false });

export const asRequester = (p: Person): Requester => ({ id: p.sf_id, name: p.name, isAdmin: !!p.admin });

/** What StreamForge's request rules let this person do, as flags. */
export function flagsOf(p: Person): number {
  if (p.admin) return Flag.owner;
  const u = asRequester(p);
  const rule = requestSettings().people[u.id] ?? {};
  // Members need the Requests page; StreamForge accounts always have it.
  const may = !rule.blocked && (p.sf_id.startsWith('sf-') || memberAccess().areas.includes('requests'));
  let f: number = Flag.reports | Flag.seesRecent;
  if (!may) return f;
  f |= Flag.asks | Flag.asksMovies | Flag.asksSeries;
  const okM = autoApproves(u, 'movie');
  const okS = autoApproves(u, 'tv');
  const uhdM = can4k(u, 'movie');
  const uhdS = can4k(u, 'tv');
  if (okM) f |= Flag.autoOkMovies;
  if (okS) f |= Flag.autoOkSeries;
  if (okM && okS) f |= Flag.autoOk;
  if (uhdM) f |= Flag.uhdMovies | (okM ? Flag.autoOkUhdMovies : 0);
  if (uhdS) f |= Flag.uhdSeries | (okS ? Flag.autoOkUhdSeries : 0);
  if (uhdM && uhdS) f |= Flag.uhd | (okM && okS ? Flag.autoOkUhd : 0);
  if (canChoose(u)) f |= Flag.picksQuality;
  return f;
}

export const when = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
const askedCount = (sfId: string) => (db.prepare('SELECT COUNT(*) AS n FROM requests WHERE user_id = ?').get(sfId) as { n: number }).n;

/** A person as apps show them. */
export function personOut(p: Person) {
  const viaServer = p.kind !== SignIn.streamforge;
  return {
    id: p.id,
    displayName: p.name,
    username: p.login,
    userType: p.kind,
    permissions: flagsOf(p),
    avatar: '',
    requestCount: askedCount(p.sf_id),
    createdAt: when(p.created_at),
    updatedAt: when(p.updated_at),
    ...(viaServer && p.kind !== SignIn.plex ? { jellyfinUserId: p.sf_id, jellyfinUsername: p.login ?? p.name } : {}),
    ...(p.kind === SignIn.plex ? { plexUsername: p.login ?? p.name } : {}),
  };
}

/* ------------------------------- who's calling ------------------------------ */

/** The cookie apps keep after signing in (the usual Express session cookie name). */
export const COOKIE = 'connect.sid';

export interface AppReq extends Request {
  who?: { person: Person; flags: number; session: Session; requester: Requester; ctx: JfCtx; byKey: boolean };
}

function cookieValue(req: Request) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export const cookieOpts = (req: Request) => ({ httpOnly: true, sameSite: 'lax' as const, secure: req.secure, path: '/' });

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const serverCtx = (sfId: string): JfCtx => ({ token: serverApiKey() ?? '', deviceId: 'streamforge-server', userId: sfId.startsWith('sf-') ? '' : sfId });
export const ctxFor = (s: Session): JfCtx => (s.method === 'local' || !s.token ? serverCtx(s.userId) : { token: s.token, deviceId: s.deviceId, userId: s.userId });

/**
 * Who's calling: the app key (X-Api-Key, as the owner or as X-Api-User), or
 * the cookie from signing in through this API. StreamForge's own sign-in
 * cookie doesn't count here.
 */
export function whoIsCalling(check: (req: Request, res: Response, s: Session) => Promise<boolean>) {
  return async (req: AppReq, res: Response, next: NextFunction) => {
    const key = req.get('x-api-key');
    if (key) {
      if (!same(key, appApiSettings().key)) {
        res.status(403).json({ message: 'Invalid API key.' });
        return;
      }
      const asId = Number(req.get('x-api-user')) || undefined;
      const person = (asId && personById(asId)) || personById(1);
      if (!person) {
        res.status(403).json({ message: 'Sign in through an app once as an admin first.' });
        return;
      }
      const session: Session = { id: 'app-key', userId: person.sf_id, userName: person.name, isAdmin: !!person.admin, token: serverApiKey() ?? '', deviceId: 'streamforge-server', createdAt: 0, expiresAt: 0, lastValidatedAt: 0, method: person.sf_id.startsWith('sf-') ? 'local' : undefined, client: 'app' };
      req.session = session;
      req.who = { person, flags: flagsOf(person), session, requester: asRequester(person), ctx: serverCtx(person.sf_id), byKey: true };
      next();
      return;
    }
    const s = sessions.get(cookieValue(req));
    if (s && s.client === 'app') {
      if (!(await check(req, res, s))) return;
      const known = personBySf(s.userId);
      if (known) {
        const person = !!known.admin !== s.isAdmin || known.name !== s.userName ? rememberPerson({ sfId: known.sf_id, kind: known.kind, name: s.userName, admin: s.isAdmin }) : known;
        req.who = { person, flags: flagsOf(person), session: s, requester: asRequester(person), ctx: ctxFor(s), byKey: false };
      }
    }
    next();
  };
}

/** Signed in (and, with `admin`, an admin). */
export function signedIn(admin = false) {
  return (req: AppReq, res: Response, next: NextFunction) => {
    if (!req.who || (admin && !req.who.person.admin)) {
      res.status(403).json({ message: 'You don’t have access to this.' });
      return;
    }
    next();
  };
}

export const isAdmin = (req: AppReq) => !!req.who?.person.admin;

/** Runs a handler: JSON out, errors as { message }. */
export function run(fn: (req: AppReq, res: Response) => Promise<unknown> | unknown, created = false) {
  return async (req: AppReq, res: Response) => {
    try {
      const out = await fn(req, res);
      if (res.headersSent) return;
      if (out === undefined) res.status(created ? 201 : 204).end();
      else res.status(created ? 201 : 200).json(out);
    } catch (err) {
      if (res.headersSent) return;
      const status = err instanceof HttpError ? err.status : err instanceof UpstreamError ? (err.status && err.status < 500 ? err.status : 502) : 500;
      if (!(err instanceof HttpError) && status === 500) console.error('[app-api]', err);
      res.status(status).json({ message: status === 500 && !(err instanceof HttpError) ? 'Something went wrong.' : (err as Error).message });
    }
  };
}

/** take/skip in, { pageInfo, results } out. */
export function pages(req: Request, size = 10) {
  const take = Math.max(1, Math.min(100, Number(req.query.take) || size));
  const skip = Math.max(0, Number(req.query.skip) || 0);
  return { take, skip, info: (total: number) => ({ pages: Math.ceil(total / take), pageSize: take, results: total, page: Math.floor(skip / take) + 1 }) };
}

export const idParam = (v: unknown, what = 'id') => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `Invalid ${what}`);
  return n;
};

/** Numbers for things StreamForge names with strings (Sonarr/Radarr instances), from 0 per kind. */
export function numberFor(kind: string, key: string) {
  const hit = db.prepare('SELECT n FROM appapi_numbers WHERE kind = ? AND key = ?').get(kind, key) as { n: number } | undefined;
  if (hit) return hit.n;
  const top = (db.prepare('SELECT MAX(n) AS m FROM appapi_numbers WHERE kind = ?').get(kind) as { m: number | null }).m;
  const n = top === null ? 0 : top + 1;
  db.prepare('INSERT INTO appapi_numbers (kind, key, n) VALUES (?, ?, ?)').run(kind, key, n);
  return n;
}

/** The admin who switches the API on gets number 1 (the owner). */
export function claimOwner(s: Session) {
  if (everyone().length) return;
  rememberPerson({ sfId: s.userId, kind: s.method === 'plex' ? SignIn.plex : s.method === 'emby' ? SignIn.emby : s.method === 'local' ? SignIn.streamforge : SignIn.jellyfin, name: s.userName, admin: s.isAdmin });
}
export const peopleCount = () => everyone().length;
