import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { membersCanSignIn } from '../access.js';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/handle.js';
import { UpstreamError } from '../lib/http.js';
import { newDeviceId, sessions, type Session } from '../lib/sessions.js';
import { account as streamforgeAccount, accountSettings, signIn as accountSignIn } from '../services/accounts.js';
import * as jellyfin from '../services/jellyfin.js';
import { mainEmby, mainPlex, mainSilo, mainType } from '../services/mainServer.js';
import { getStoredServer } from '../services/mediaServers.js';
import { mfaEnabled } from '../services/mfa.js';
import * as plex from '../services/plex.js';
import * as plexAuth from '../services/plexAuth.js';
import * as silo from '../services/silo.js';
import { COOKIE, cookieOpts, personOut, rememberPerson, run, signedIn, SignIn, type AppReq } from './base.js';

/*
 * Signing in from an app: with the media server account (Jellyfin, Emby or
 * Silo username and password, or a Plex token) or a StreamForge account.
 * StreamForge's own rules apply (member access, disabled accounts), and the
 * session only works in this API.
 */

type Who = Omit<Session, 'id' | 'createdAt' | 'expiresAt' | 'lastValidatedAt'> & { kind: number; login?: string };

const slow = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, message: { message: 'Too many attempts. Try again in a few minutes.' } });

const membersAllowed = (admin: boolean) => {
  if (!admin && !membersCanSignIn()) throw new HttpError(403, 'StreamForge is restricted to administrators.');
};

function begin(req: Request, res: Response, who: Who) {
  // Apps can't ask for a two-factor code, so those accounts sign in in a browser only.
  if (mfaEnabled(who.userId)) throw new HttpError(403, 'Two-factor sign-in is on for this account, and apps can’t ask for a code. Use StreamForge in a browser, or turn two-factor off.');
  const { kind, login, ...data } = who;
  const s = sessions.create({ ...data, client: 'app', userAgent: (req.get('user-agent') ?? 'App').slice(0, 300) });
  res.cookie(COOKIE, s.id, { ...cookieOpts(req), maxAge: config.sessionTtlMs });
  const person = rememberPerson({ sfId: who.userId, kind, name: who.userName, login, admin: who.isAdmin });
  audit({ userId: who.userId, userName: who.userName, ip: req.ip }, `[auth] signed in from an app (${req.get('user-agent')?.slice(0, 60) ?? 'unknown'})`);
  return personOut(person);
}

/** Media server username and password: Jellyfin, Emby or Silo, whichever is the sign-in server. */
async function withPassword(username: string, password: string): Promise<Who> {
  const deviceId = newDeviceId();
  const si = mainSilo();
  if (si) {
    const { user, accessToken, refreshToken } = await silo.login(si.url, username, password);
    const admin = user.role === 'admin';
    membersAllowed(admin);
    return { userId: user.id, userName: user.username, isAdmin: admin, token: accessToken, serverToken: refreshToken, deviceId, serverId: si.serverId, method: 'silo', kind: SignIn.jellyfin, login: user.username };
  }
  const em = mainEmby();
  if (em) {
    const r = await jellyfin.embyAuthenticate(em.url, username, password, deviceId);
    const admin = !!r.User.Policy?.IsAdministrator;
    if (r.User.Policy?.IsDisabled) throw new HttpError(403, 'This account is disabled.');
    membersAllowed(admin);
    return { userId: r.User.Id, userName: r.User.Name, isAdmin: admin, primaryImageTag: r.User.PrimaryImageTag, token: r.AccessToken, deviceId, serverId: r.ServerId, method: 'emby', kind: SignIn.emby, login: r.User.Name };
  }
  if (mainType() !== 'jellyfin') throw new HttpError(400, 'Sign in with your Plex account.');
  const r = await jellyfin.authenticate(username, password, deviceId);
  const admin = !!r.User.Policy?.IsAdministrator;
  if (r.User.Policy?.IsDisabled) throw new HttpError(403, 'This account is disabled.');
  if (!admin && !membersCanSignIn()) {
    await jellyfin.logout(r.AccessToken, deviceId);
    membersAllowed(false);
  }
  return { userId: r.User.Id, userName: r.User.Name, isAdmin: admin, primaryImageTag: r.User.PrimaryImageTag, token: r.AccessToken, deviceId, serverId: r.ServerId, method: 'password', kind: SignIn.jellyfin, login: r.User.Name };
}

async function withPlexToken(token: string): Promise<Who> {
  const srv = mainPlex();
  if (!srv) throw new HttpError(400, 'Plex isn’t the sign-in server.');
  if (!srv.serverId) await plex.identity(srv.url);
  const serverId = getStoredServer(srv.id)?.serverId;
  const [me, access] = await Promise.all([plexAuth.account(token), serverId ? plexAuth.accessTo(token, serverId) : undefined]);
  if (!access) throw new HttpError(403, 'This Plex account has no access to the server.');
  membersAllowed(access.isAdmin);
  if (me.thumb) plex.rememberAvatar(String(me.id), me.thumb);
  const name = me.username || me.title || me.email || 'Plex user';
  return { userId: String(me.id), userName: name, isAdmin: access.isAdmin, primaryImageTag: me.thumb ? 'plex' : undefined, avatarUrl: me.thumb, token, serverToken: access.serverToken, deviceId: newDeviceId(), serverId, method: 'plex', kind: SignIn.plex, login: me.username };
}

const failed = (err: unknown): never => {
  if (err instanceof HttpError) throw err;
  if (err instanceof UpstreamError && (err.status === 401 || err.status === 403)) throw new HttpError(401, 'Wrong username or password.');
  throw new HttpError(502, `Couldn’t reach the media server: ${(err as Error).message}`);
};

export const signinRoutes = Router();
const r = signinRoutes;

r.get('/auth/me', signedIn(), run((req: AppReq) => ({ ...personOut(req.who!.person), settings: {} })));

r.post(
  '/auth/jellyfin',
  slow,
  run(async (req, res) => {
    const b = z.object({ username: z.string().min(1).max(256), password: z.string().max(1024).default('') }).passthrough().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Enter a username.');
    return begin(req, res, await withPassword(b.data.username, b.data.password).catch(failed));
  }),
);

r.post(
  '/auth/plex',
  slow,
  run(async (req, res) => {
    const b = z.object({ authToken: z.string().min(4).max(200) }).passthrough().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'A Plex token is needed.');
    return begin(req, res, await withPlexToken(b.data.authToken).catch(failed));
  }),
);

/** StreamForge accounts: apps send the username in the "email" field. */
r.post(
  '/auth/local',
  slow,
  run(async (req, res) => {
    const b = z.object({ email: z.string().min(1).max(320), password: z.string().max(1024) }).passthrough().safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, 'Enter your username and password.');
    if (!accountSettings().signIn) throw new HttpError(403, 'StreamForge accounts can’t sign in right now.');
    const out = await accountSignIn(b.data.email.trim(), b.data.password);
    if (!out.ok) {
      audit({ userName: b.data.email.slice(0, 64), ip: req.ip }, '[auth] app sign-in failed: wrong username or password', false);
      throw new HttpError(403, 'Wrong username or password.');
    }
    const acc = streamforgeAccount(out.account.id)!;
    return begin(req, res, { userId: acc.id, userName: acc.name, isAdmin: false, token: 'local', deviceId: newDeviceId(), method: 'local', kind: SignIn.streamforge, login: acc.username });
  }),
);

r.post(
  '/auth/logout',
  run((req: AppReq, res) => {
    const s = req.who?.session;
    if (s && !req.who?.byKey) {
      sessions.destroy(s.id);
      if (s.method === 'password') void jellyfin.logout(s.token, s.deviceId);
    }
    res.clearCookie(COOKIE, cookieOpts(req));
    return { status: 'ok' };
  }),
);
