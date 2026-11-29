import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { membersCanSignIn } from '../access.js';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/handle.js';
import { buildUrl, requestJson, UpstreamError } from '../lib/http.js';
import { newDeviceId, sessions, type Session } from '../lib/sessions.js';
import { account as localAccount, accountSettings, resetPassword, signIn as localSignIn } from '../services/accounts.js';
import * as jellyfin from '../services/jellyfin.js';
import { mainEmby, mainPlex, mainSilo, mainType } from '../services/mainServer.js';
import { getStoredServer } from '../services/mediaServers.js';
import { mfaEnabled } from '../services/mfa.js';
import * as plex from '../services/plex.js';
import * as plexAuth from '../services/plexAuth.js';
import * as silo from '../services/silo.js';
import { allUsers, COOKIE, cookieOptions, ensureUser, h, need, settingsOf, UserType, userJson, type SeerrReq } from './core.js';

/*
 * Signing in, Seerr-style: POST /auth/jellyfin (Jellyfin and Emby), /auth/plex
 * (a Plex token), /auth/local (a StreamForge account), Quick Connect, and
 * logout. Each checks the person against StreamForge's own rules (member
 * access, disabled accounts) and starts a session that only works here.
 */

type Identity = Omit<Session, 'id' | 'createdAt' | 'expiresAt' | 'lastValidatedAt'> & { userType: number; email?: string; avatar?: string; username?: string };

const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, message: { status: 429, message: 'Too many attempts. Try again in a few minutes.' } });

/** Two-factor can't be asked for through Seerr's API, so those accounts are kept out of it. */
function refuseMfa(userId: string) {
  if (mfaEnabled(userId)) throw new HttpError(403, 'Two-factor sign-in is on for this account, and apps using the Seerr API can’t ask for a code. Sign in to StreamForge in a browser instead, or turn two-factor off.');
}

const membersOnly = (isAdmin: boolean) => {
  if (!isAdmin && !membersCanSignIn()) throw new HttpError(403, 'StreamForge is restricted to administrators.');
};

function start(req: Request, res: Response, id: Identity) {
  refuseMfa(id.userId);
  const { userType, email, avatar, username, ...data } = id;
  const s = sessions.create({ ...data, client: 'seerr', userAgent: (req.get('user-agent') ?? 'Seerr API').slice(0, 300) });
  res.cookie(COOKIE, s.id, { ...cookieOptions(req), maxAge: config.sessionTtlMs });
  const row = ensureUser({ sfId: id.userId, type: userType, name: id.userName, username, email, avatar, isAdmin: id.isAdmin });
  audit({ userId: id.userId, userName: id.userName, ip: req.ip }, `[auth] signed in to the Seerr-compatible API (${req.get('user-agent')?.slice(0, 60) ?? 'unknown app'})`);
  return userJson(row, { full: true });
}

async function jellyfinIdentity(username: string, password: string): Promise<Identity> {
  const srv = mainEmby();
  const silosrv = mainSilo();
  const deviceId = newDeviceId();
  if (silosrv) {
    const { user, accessToken, refreshToken } = await silo.login(silosrv.url, username, password);
    const isAdmin = user.role === 'admin';
    membersOnly(isAdmin);
    return { userId: user.id, userName: user.username, isAdmin, token: accessToken, serverToken: refreshToken, deviceId, serverId: silosrv.serverId, method: 'silo', userType: UserType.JELLYFIN, username: user.username };
  }
  if (srv) {
    const r = await jellyfin.embyAuthenticate(srv.url, username, password, deviceId);
    const isAdmin = !!r.User.Policy?.IsAdministrator;
    if (r.User.Policy?.IsDisabled) throw new HttpError(403, 'This account is disabled.');
    membersOnly(isAdmin);
    return { userId: r.User.Id, userName: r.User.Name, isAdmin, primaryImageTag: r.User.PrimaryImageTag, token: r.AccessToken, deviceId, serverId: r.ServerId, method: 'emby', userType: UserType.EMBY, username: r.User.Name };
  }
  if (mainType() !== 'jellyfin') throw new HttpError(500, 'Jellyfin login is disabled');
  const r = await jellyfin.authenticate(username, password, deviceId);
  const isAdmin = !!r.User.Policy?.IsAdministrator;
  if (r.User.Policy?.IsDisabled) throw new HttpError(403, 'This account is disabled.');
  if (!isAdmin && !membersCanSignIn()) {
    await jellyfin.logout(r.AccessToken, deviceId);
    membersOnly(false);
  }
  return { userId: r.User.Id, userName: r.User.Name, isAdmin, primaryImageTag: r.User.PrimaryImageTag, token: r.AccessToken, deviceId, serverId: r.ServerId, method: 'password', userType: UserType.JELLYFIN, username: r.User.Name };
}

async function plexIdentity(token: string): Promise<Identity> {
  const srv = mainPlex();
  if (!srv) throw new HttpError(500, 'Plex login is disabled');
  if (!srv.serverId) {
    const id = await plex.identity(srv.url);
    if (!id) throw new HttpError(502, 'Couldn’t identify the Plex server.');
  }
  const serverId = getStoredServer(srv.id)?.serverId;
  const [who, access] = await Promise.all([plexAuth.account(token), serverId ? plexAuth.accessTo(token, serverId) : undefined]);
  const name = who.username || who.title || who.email || 'Plex user';
  if (!access) throw new HttpError(403, 'Access denied.');
  membersOnly(access.isAdmin);
  if (who.thumb) plex.rememberAvatar(String(who.id), who.thumb);
  return {
    userId: String(who.id),
    userName: name,
    isAdmin: access.isAdmin,
    primaryImageTag: who.thumb ? 'plex' : undefined,
    avatarUrl: who.thumb,
    token,
    serverToken: access.serverToken,
    deviceId: newDeviceId(),
    serverId,
    method: 'plex',
    userType: UserType.PLEX,
    email: who.email,
    avatar: who.thumb,
    username: who.username,
  };
}

const upstream = (err: unknown): never => {
  if (err instanceof HttpError) throw err;
  if (err instanceof UpstreamError && (err.status === 401 || err.status === 403)) throw new HttpError(401, 'Unauthorized');
  throw new HttpError(502, `Couldn’t reach the media server: ${(err as Error).message}`);
};

/* ------------------------------- Quick Connect ------------------------------- */

const qcHeaders = () => jellyfin.authHeader(undefined, 'streamforge-seerr-quickconnect');
const quickConnect = () => {
  if (mainType() !== 'jellyfin') throw new HttpError(403, 'Quick Connect is only supported by Jellyfin.');
};

export const authRoutes = Router();

authRoutes.get(
  '/me',
  need(),
  h((req: SeerrReq) => {
    const row = req.su!.row;
    const s = settingsOf(row);
    return {
      ...userJson(row, { full: true }),
      settings: { locale: s.locale ?? 'en', discoverRegion: s.discoverRegion ?? '', streamingRegion: s.streamingRegion ?? '', originalLanguage: s.originalLanguage ?? '', notificationTypes: s.notificationTypes ?? {}, watchlistSyncMovies: s.watchlistSyncMovies ?? false, watchlistSyncTv: s.watchlistSyncTv ?? false },
    };
  }),
);

authRoutes.post(
  '/jellyfin',
  limiter,
  h(async (req, res) => {
    const b = z.object({ username: z.string().max(256).optional(), password: z.string().max(1024).optional(), hostname: z.string().optional() }).passthrough().safeParse(req.body ?? {});
    if (!b.success || !b.data.username) throw new HttpError(500, 'You must provide an username');
    if (b.data.hostname) throw new HttpError(500, 'Jellyfin hostname already configured');
    const id = await jellyfinIdentity(b.data.username, b.data.password ?? '').catch(upstream);
    return start(req, res, id);
  }),
);

authRoutes.post(
  '/plex',
  limiter,
  h(async (req, res) => {
    const b = z.object({ authToken: z.string().min(4).max(200) }).passthrough().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(500, 'Authentication token required.');
    const id = await plexIdentity(b.data.authToken).catch(upstream);
    return start(req, res, id);
  }),
);

authRoutes.post(
  '/local',
  limiter,
  h(async (req, res) => {
    const b = z.object({ email: z.string().max(320), password: z.string().max(1024) }).passthrough().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(500, 'You must provide an email and a password');
    if (!accountSettings().signIn) throw new HttpError(500, 'Login is not allowed');
    // StreamForge accounts sign in with a username; Seerr apps call it "email". An email saved
    // on the person's Seerr profile works too.
    const given = b.data.email.trim();
    const byEmail = allUsers().find((u) => u.user_type === UserType.LOCAL && u.email && u.email.toLowerCase() === given.toLowerCase());
    let exact = await localSignIn(given, b.data.password);
    if (!exact.ok && byEmail) {
      const acc = localAccount(byEmail.sf_id);
      if (acc) exact = await localSignIn(acc.username, b.data.password);
    }
    if (!exact.ok) {
      audit({ userName: given.slice(0, 64), ip: req.ip }, '[auth] Seerr API sign-in failed: wrong username or password', false);
      throw new HttpError(403, 'Access denied.');
    }
    const acc = localAccount(exact.account.id)!;
    return start(req, res, { userId: acc.id, userName: acc.name, isAdmin: false, token: 'local', deviceId: newDeviceId(), method: 'local', userType: UserType.LOCAL, username: acc.username });
  }),
);

authRoutes.post(
  '/jellyfin/quickconnect/initiate',
  limiter,
  h(async () => {
    quickConnect();
    const r = await requestJson<{ Code: string; Secret: string }>(buildUrl(jellyfin.base(), '/QuickConnect/Initiate'), { method: 'POST', headers: qcHeaders(), service: 'jellyfin' }).catch(() => {
      throw new HttpError(500, 'Failed to initiate quick connect.');
    });
    return { code: r.Code, secret: r.Secret };
  }),
);

const secret = z.object({ secret: z.string().regex(/^[A-Za-z0-9]{1,128}$/) });

authRoutes.get(
  '/jellyfin/quickconnect/check',
  h(async (req) => {
    quickConnect();
    const b = secret.safeParse(req.query);
    if (!b.success) throw new HttpError(400, 'Invalid secret format');
    const r = await requestJson<{ Authenticated: boolean }>(buildUrl(jellyfin.base(), '/QuickConnect/Connect', { secret: b.data.secret }), { headers: qcHeaders(), service: 'jellyfin' }).catch(() => {
      throw new HttpError(500, 'Failed to check Quick Connect status');
    });
    return { authenticated: r.Authenticated };
  }),
);

authRoutes.post(
  '/jellyfin/quickconnect/authenticate',
  limiter,
  h(async (req, res) => {
    quickConnect();
    const b = secret.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Secret required');
    const deviceId = newDeviceId();
    const r = await requestJson<{ User: { Id: string; Name: string; PrimaryImageTag?: string; Policy?: { IsAdministrator?: boolean; IsDisabled?: boolean } }; AccessToken: string; ServerId: string }>(
      buildUrl(jellyfin.base(), '/Users/AuthenticateWithQuickConnect'),
      { method: 'POST', headers: jellyfin.authHeader(undefined, deviceId), body: { Secret: b.data.secret }, service: 'jellyfin' },
    ).catch(upstream);
    const isAdmin = !!r.User.Policy?.IsAdministrator;
    if (r.User.Policy?.IsDisabled) throw new HttpError(403, 'This account is disabled.');
    membersOnly(isAdmin);
    return start(req, res, { userId: r.User.Id, userName: r.User.Name, isAdmin, primaryImageTag: r.User.PrimaryImageTag, token: r.AccessToken, deviceId, serverId: r.ServerId, method: 'password', userType: UserType.JELLYFIN, username: r.User.Name });
  }),
);

authRoutes.post(
  '/logout',
  h((req: SeerrReq, res) => {
    const s = req.su?.session;
    if (s && !req.su?.viaKey) {
      sessions.destroy(s.id);
      if (s.method === 'password') void jellyfin.logout(s.token, s.deviceId);
    }
    res.clearCookie(COOKIE, cookieOptions(req));
    return { status: 'ok' };
  }),
);

/*
 * Password resets: StreamForge accounts get a reset link from an admin
 * (Settings → Access); media server accounts change their password on the
 * media server. Seerr answers the request the same way either way, so it
 * doesn't reveal who has an account.
 */
authRoutes.post(
  '/reset-password',
  limiter,
  h((req) => {
    const b = z.object({ email: z.string().max(320) }).passthrough().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(500, 'Email address required.');
    audit({ userName: b.data.email.slice(0, 64), ip: req.ip }, '[auth] password reset asked for through the Seerr API (ask an admin for a reset link)');
    return { status: 'ok' };
  }),
);

// A StreamForge reset link's token works here too.
authRoutes.post(
  '/reset-password/:guid',
  limiter,
  h(async (req) => {
    const b = z.object({ password: z.string().min(8).max(256) }).passthrough().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(500, 'Password must be at least 8 characters long.');
    try {
      await resetPassword(String(req.params.guid), b.data.password);
    } catch (err) {
      throw new HttpError(500, (err as Error).message || 'Invalid password reset link.');
    }
    return { status: 'ok' };
  }),
);
