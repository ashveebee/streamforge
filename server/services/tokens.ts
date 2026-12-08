import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readPref, writePref } from '../lib/db.js';
import type { Session } from '../lib/sessions.js';
import { serverApiKey } from './jellyfin.js';

/*
 * Personal tokens, made by a signed-in person on their own page:
 *
 *  - API tokens (`sf_…`) let scripts and home automation call StreamForge's
 *    API as that person, with `Authorization: Bearer sf_…`. They can be read
 *    only (GET requests) or allowed to make changes. A token can never make
 *    another token, sign in or out, or restore a backup.
 *  - Calendar tokens (`sfc_…`) only open that person's calendar feed (.ics),
 *    whose address is given to a calendar app.
 *
 * Only a SHA-256 of each token is kept; it is shown once when made. A token
 * acts with its owner's rights as they are when it is used: a person who
 * loses access, or a removed StreamForge account, takes their tokens with them.
 */

export type TokenKind = 'api' | 'calendar';

export interface PersonalToken {
  id: string;
  kind: TokenKind;
  name: string;
  userId: string;
  userName: string;
  /** Recorded when made; an API token's session is re-validated as it is used. */
  isAdmin: boolean;
  method?: Session['method'];
  /** API tokens only: refuses anything but GET and HEAD. */
  readOnly: boolean;
  hash: string;
  /** The last four characters, to tell tokens apart. */
  hint: string;
  createdAt: string;
  lastUsedAt?: string;
  lastUsedIp?: string;
  /** Plex sign-ins: the tokens the person's session used, so calls act as them. */
  plex?: { token: string; serverToken?: string };
  deviceId: string;
  serverId?: string;
}

const PREF = 'personalTokens';
let tokens: PersonalToken[] = readPref<PersonalToken[]>(PREF, []);
const save = () => writePref(PREF, tokens);

const PREFIX: Record<TokenKind, string> = { api: 'sf_', calendar: 'sfc_' };
const MAX_PER_USER = 20;
export const hashToken = (secret: string) => createHash('sha256').update(secret).digest('hex');

export class TokenError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Why this session can't make API tokens, or undefined when it can. */
export function apiTokenBlocker(s: Session): string | undefined {
  if (s.method === 'emby' || s.method === 'silo') return 'API tokens aren’t available with Emby or Silo sign-in yet.';
  // Jellyfin sign-ins act through the server's API key, because signing out revokes the person's own Jellyfin token.
  if ((s.method === 'password' || s.method === 'oidc' || !s.method) && !serverApiKey()) return 'API tokens need the Jellyfin API key (Settings → Media server).';
  return undefined;
}

export function createToken(s: Session, input: { kind: TokenKind; name: string; readOnly?: boolean }) {
  if (s.client) throw new TokenError('Tokens can only be made from a browser sign-in', 403);
  if (input.kind === 'api') {
    const why = apiTokenBlocker(s);
    if (why) throw new TokenError(why);
  }
  if (tokens.filter((t) => t.userId === s.userId).length >= MAX_PER_USER) throw new TokenError(`You can have up to ${MAX_PER_USER} tokens; remove one first`);
  const secret = PREFIX[input.kind] + randomBytes(32).toString('base64url');
  const t: PersonalToken = {
    id: randomBytes(6).toString('hex'),
    kind: input.kind,
    name: input.name.trim().slice(0, 60) || (input.kind === 'calendar' ? 'Calendar' : 'API token'),
    userId: s.userId,
    userName: s.userName,
    isAdmin: s.isAdmin,
    method: s.method,
    readOnly: input.kind === 'calendar' ? true : input.readOnly !== false,
    hash: hashToken(secret),
    hint: secret.slice(-4),
    createdAt: new Date().toISOString(),
    plex: s.method === 'plex' && input.kind === 'api' ? { token: s.token, serverToken: s.serverToken } : undefined,
    deviceId: s.deviceId,
    serverId: s.serverId,
  };
  tokens = [...tokens, t];
  save();
  return { token: describe(t), secret };
}

const describe = (t: PersonalToken) => ({
  id: t.id,
  kind: t.kind,
  name: t.name,
  userId: t.userId,
  userName: t.userName,
  readOnly: t.readOnly,
  hint: t.hint,
  createdAt: t.createdAt,
  lastUsedAt: t.lastUsedAt,
});
export type TokenView = ReturnType<typeof describe>;

export const tokensOf = (userId: string) => tokens.filter((t) => t.userId === userId).map(describe);
export const allTokens = () => tokens.map(describe);

export function removeToken(id: string, userId?: string) {
  const t = tokens.find((x) => x.id === id && (!userId || x.userId === userId));
  if (!t) return undefined;
  tokens = tokens.filter((x) => x !== t);
  live.delete(t.id);
  save();
  return describe(t);
}

/** Removes every token a person has, for when their account goes. */
export function removeTokensOf(userId: string) {
  const before = tokens.length;
  tokens = tokens.filter((t) => t.userId !== userId);
  for (const [id, s] of live) if (s.userId === userId) live.delete(id);
  if (tokens.length !== before) save();
}

/** Finds the token for a secret, in constant time per token. */
export function findToken(secret: string, kind: TokenKind): PersonalToken | undefined {
  if (!secret.startsWith(PREFIX[kind]) || secret.length > 200) return undefined;
  const h = Buffer.from(hashToken(secret), 'hex');
  let hit: PersonalToken | undefined;
  for (const t of tokens) if (t.kind === kind && timingSafeEqual(Buffer.from(t.hash, 'hex'), h)) hit = t;
  return hit;
}

let dirty = false;
/** Records a use, saving at most once a minute. */
export function touchToken(t: PersonalToken, ip: string | undefined) {
  const now = Date.now();
  const last = t.lastUsedAt ? Date.parse(t.lastUsedAt) : 0;
  t.lastUsedIp = ip;
  if (now - last < 60_000) return;
  t.lastUsedAt = new Date(now).toISOString();
  if (!dirty) {
    dirty = true;
    setTimeout(() => {
      dirty = false;
      save();
    }, 1000).unref();
  }
}

/**
 * A session that acts as the token's owner. Jellyfin identities go through
 * the server API key (like single sign-on), Plex ones keep their own tokens.
 * `lastValidatedAt: 0` makes requireAuth check the person's access again.
 */
const live = new Map<string, Session>();
export function sessionFor(t: PersonalToken): Session {
  const hit = live.get(t.id);
  if (hit) return hit;
  const s = build(t);
  live.set(t.id, s);
  return s;
}
function build(t: PersonalToken): Session {
  const base = { id: `token:${t.id}`, userId: t.userId, userName: t.userName, isAdmin: t.isAdmin, deviceId: t.deviceId, serverId: t.serverId, createdAt: Date.parse(t.createdAt), expiresAt: Number.MAX_SAFE_INTEGER, lastValidatedAt: 0, client: 'token' as const };
  if (t.method === 'local') return { ...base, method: 'local', token: '' };
  if (t.method === 'plex') return { ...base, method: 'plex', token: t.plex?.token ?? '', serverToken: t.plex?.serverToken };
  return { ...base, method: 'oidc', token: serverApiKey() ?? '' };
}

/** An `Authorization` header carrying a personal API token; the token is the first group. */
export const BEARER_TOKEN = /^Bearer\s+(sf_[\w-]{20,})$/;

/** Paths an API token may never call (below /api). */
const TOKEN_BLOCKED = [/^\/auth(\/|$)/, /^\/me\/tokens(\/|$)/, /^\/settings\/tokens(\/|$)/, /^\/settings\/backup(\/|$)/];

/**
 * The path below /api a request is for, as routing sees it: from the full
 * URL (a router's own `req.path` is relative to where it's mounted), decoded,
 * lowercased (routing ignores case) and with repeated slashes collapsed.
 */
export function apiPath(originalUrl: string) {
  let p = originalUrl.split('?')[0] ?? '';
  try {
    p = decodeURIComponent(p);
  } catch {
    // Malformed escapes: check it as written.
  }
  p = p.toLowerCase().replace(/\/{2,}/g, '/');
  return p.startsWith('/api/') || p === '/api' ? p.slice(4) || '/' : p;
}

export function tokenMayCall(t: PersonalToken, method: string, path: string) {
  const p = apiPath(path);
  if (TOKEN_BLOCKED.some((re) => re.test(p))) return false;
  return !t.readOnly || method === 'GET' || method === 'HEAD';
}
