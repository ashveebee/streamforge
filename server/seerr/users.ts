import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { db } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { acceptInvite, changePassword, createInvite, removeAccount, rename } from '../services/accounts.js';
import * as jellyfin from '../services/jellyfin.js';
import { mainPlex, mainType } from '../services/mainServer.js';
import { addUserPushSubscription, removeUserPushSubscription, userPushSubscriptions } from '../services/notify.js';
import { personalChannels, updatePersonal } from '../services/personal.js';
import * as plexAuth from '../services/plexAuth.js';
import * as plex from '../services/plex.js';
import { quotaFor, requestRows, requestSettings, updateRequestSettings, type PersonOverrides } from '../services/requests.js';
import { listWatchlist, updateWatchlistPrefs, watchlistPrefs } from '../services/watchlist.js';
import { allUsers, ensureUser, extra, h, hasPerm, int, iso, mainUserType, need, P, paging, permissionsOf, requesterOf, saveUserSettings, settingsOf, setExtra, userById, userJson, UserType, type SeerrReq, type UserRow } from './core.js';
import { mediaInfo, requestJson } from './media.js';

/*
 * People: listing, importing from the media server, creating StreamForge
 * accounts, permissions (as StreamForge's per-person rules), quotas, their
 * requests and watchlists, notification settings (StreamForge's personal
 * notifications), passwords and push subscriptions.
 */

export const userRoutes = Router();
const r = userRoutes;

const target = (req: SeerrReq) => {
  const u = userById(int(req.params.id, 'user'));
  if (!u) throw new HttpError(404, 'User not found.');
  return u;
};
/** Yourself, or anyone with MANAGE_USERS. */
const selfOr = (req: SeerrReq, u: UserRow) => {
  if (u.id !== req.su!.row.id && !hasPerm(req.su!.perms, P.MANAGE_USERS)) throw new HttpError(403, 'You do not have permission to view this user.');
};
const canSeePrivate = (req: SeerrReq, u: UserRow) => u.id === req.su!.row.id || hasPerm(req.su!.perms, P.MANAGE_USERS);

/* ------------------------------ permissions ------------------------------ */

/** Seerr permission bits → StreamForge's per-person rules (what StreamForge can express). */
function applyPermissions(u: UserRow, perms: number) {
  if (u.is_admin) return; // Media server admins stay admins.
  const has = (p: number) => (perms & p) === p || (perms & P.ADMIN) === P.ADMIN;
  const am = has(P.AUTO_APPROVE) || has(P.AUTO_APPROVE_MOVIE);
  const at = has(P.AUTO_APPROVE) || has(P.AUTO_APPROVE_TV);
  const o: PersonOverrides = {
    ...requestSettings().people[u.sf_id],
    blocked: !(has(P.REQUEST) || has(P.REQUEST_MOVIE) || has(P.REQUEST_TV)) || undefined,
    autoApprove: am && at ? 'both' : am ? 'movies' : at ? 'tv' : 'none',
    allow4k: has(P.REQUEST_4K) || has(P.REQUEST_4K_MOVIE) || has(P.REQUEST_4K_TV),
    choose: has(P.REQUEST_ADVANCED),
  };
  updateRequestSettings({ people: { ...requestSettings().people, [u.sf_id]: o } });
  // Auto-request from the watchlist.
  const auto = has(P.AUTO_REQUEST) || has(P.AUTO_REQUEST_MOVIE) || has(P.AUTO_REQUEST_TV);
  if (auto !== watchlistPrefs(u.sf_id).autoRequest) updateWatchlistPrefs(u.sf_id, { autoRequest: auto });
}

function applyQuota(u: UserRow, b: { movieQuotaLimit?: number | null; tvQuotaLimit?: number | null }) {
  if (b.movieQuotaLimit === undefined && b.tvQuotaLimit === undefined) return;
  const cur = requestSettings().people[u.sf_id] ?? {};
  const both = b.movieQuotaLimit === null && b.tvQuotaLimit === null;
  const quota = both ? undefined : { movies: b.movieQuotaLimit ?? cur.quota?.movies ?? 0, seasons: b.tvQuotaLimit ?? cur.quota?.seasons ?? 0 };
  updateRequestSettings({ people: { ...requestSettings().people, [u.sf_id]: { ...cur, quota } } });
}

/* ---------------------------------- list ---------------------------------- */

r.get('/', need([P.MANAGE_USERS, P.MANAGE_REQUESTS], 'or'), h((req) => {
  const include = String(req.query.includeIds ?? '').split(',').map(Number).filter(Boolean);
  const { take, skip, page } = paging(req, Math.max(10, include.length));
  const q = String(req.query.q ?? '').toLowerCase();
  let list = allUsers().filter((u) => !q || u.display_name.toLowerCase().includes(q) || (u.email ?? '').toLowerCase().includes(q) || (u.username ?? '').toLowerCase().includes(q));
  const dir = req.query.sortDirection === 'asc' ? 1 : req.query.sortDirection === 'desc' ? -1 : req.query.sort === 'displayname' ? 1 : -1;
  const counts = new Map((db.prepare('SELECT user_id, COUNT(*) AS n FROM requests GROUP BY user_id').all() as { user_id: string; n: number }[]).map((x) => [x.user_id, x.n]));
  const key = (u: UserRow): number | string => (req.query.sort === 'displayname' ? u.display_name.toLowerCase() : req.query.sort === 'requests' ? (counts.get(u.sf_id) ?? 0) : req.query.sort === 'updated' ? u.updated_at : u.created_at);
  list = [...list].sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : 0));
  if (include.length) list = [...list.filter((u) => include.includes(u.id)), ...list.filter((u) => !include.includes(u.id))];
  const full = hasPerm(req.su!.perms, P.MANAGE_USERS);
  return { pageInfo: page(list.length), results: list.slice(skip, skip + take).map((u) => userJson(u, { full })) };
}));

/* --------------------------------- create --------------------------------- */

const createBody = z.object({ email: z.string().max(320).optional(), username: z.string().max(64).optional(), password: z.string().max(256).optional(), permissions: z.coerce.number().int().optional() }).passthrough();

r.post('/', need(P.MANAGE_USERS), h(async (req) => {
  const b = createBody.safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Invalid user');
  const username = (b.data.username || b.data.email?.split('@')[0] || '').toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!username) throw new HttpError(400, 'A username or email is required.');
  if (!b.data.password) throw new HttpError(400, 'StreamForge can’t email a generated password: give the new account a password (or send an invite link from Settings → Access).');
  // StreamForge accounts are made from an invite; this makes one and uses it straight away.
  const inv = createInvite({ note: `Made through the Seerr API by ${req.su!.row.display_name}`, days: 1, by: req.su!.row.display_name });
  const acc = await acceptInvite(inv.token, { username, name: b.data.username || username, password: b.data.password });
  const row = ensureUser({ sfId: acc.id, type: UserType.LOCAL, name: acc.name, username: acc.username, email: b.data.email, isAdmin: false });
  if (b.data.permissions !== undefined) applyPermissions(row, b.data.permissions);
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[accounts] StreamForge account ${acc.username} made through the Seerr API`);
  return userJson(userById(row.id)!, { full: true });
}, 201));

r.put('/', need(P.MANAGE_USERS), h((req) => {
  const b = z.object({ ids: z.array(z.coerce.number().int()).max(1000), permissions: z.coerce.number().int() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Invalid users');
  const out: ReturnType<typeof userJson>[] = [];
  for (const id of b.data.ids) {
    const u = userById(id);
    if (!u || u.id === 1) continue;
    applyPermissions(u, b.data.permissions);
    out.push(userJson(userById(id)!, { full: true }));
  }
  return out;
}));

/* --------------------------------- import --------------------------------- */

r.post('/import-from-jellyfin', need(P.MANAGE_USERS), h(async (req) => {
  if (mainType() !== 'jellyfin' && mainType() !== 'emby') throw new HttpError(400, 'The media server isn’t Jellyfin or Emby.');
  const wanted = Array.isArray(req.body?.jellyfinUserIds) ? (req.body.jellyfinUserIds as string[]) : undefined;
  const users = mainType() === 'jellyfin' ? await jellyfin.serverUsers() : [];
  const out = [];
  for (const u of users) {
    if (wanted && !wanted.includes(u.Id)) continue;
    out.push(userJson(ensureUser({ sfId: u.Id, type: mainUserType(), name: u.Name, username: u.Name, isAdmin: !!u.Policy?.IsAdministrator }), { full: true }));
  }
  return out;
}, 201));

r.post('/import-from-plex', need(P.MANAGE_USERS), h(async (req) => {
  if (mainType() !== 'plex') throw new HttpError(400, 'The media server isn’t Plex.');
  const wanted = Array.isArray(req.body?.plexIds) ? (req.body.plexIds as (string | number)[]).map(String) : undefined;
  const srv = mainPlex();
  // The server's own account list (account 1 is the owner, who signs in with their plex.tv id).
  const users = srv ? await plex.accountList(srv).catch(() => [] as { id: string; name: string }[]) : [];
  const out = [];
  for (const u of users) {
    if (u.id === '1' || !u.name) continue;
    if (wanted && !wanted.includes(String(u.id))) continue;
    out.push(userJson(ensureUser({ sfId: String(u.id), type: UserType.PLEX, name: u.name, username: u.name, isAdmin: false }), { full: true }));
  }
  return out;
}, 201));

/* ---------------------------------- push ---------------------------------- */

r.post('/registerPushSubscription', need(), h((req) => {
  const b = z.object({ endpoint: z.string().url().max(1000), auth: z.string().max(100), p256dh: z.string().max(200), userAgent: z.string().max(300).optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success || !/^https:\/\//.test(b.data.endpoint)) throw new HttpError(500, 'Failed to register subscription.');
  addUserPushSubscription({ endpoint: b.data.endpoint, keys: { p256dh: b.data.p256dh, auth: b.data.auth } }, req.su!.row.sf_id, b.data.userAgent?.slice(0, 80));
  return undefined;
}));
const pushJson = (u: UserRow) => userPushSubscriptions(u.sf_id).map((s, n) => ({ id: n + 1, endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, userAgent: s.device ?? '', createdAt: s.createdAt, user: userJson(u) }));
r.get('/:id/pushSubscriptions', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  return pushJson(u);
}));
r.get('/:id/pushSubscription/:endpoint', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  const hit = pushJson(u).find((s) => s.endpoint === String(req.params.endpoint));
  if (!hit) throw new HttpError(404, 'User push subcription not found');
  return hit;
}));
r.delete('/:id/pushSubscription/:endpoint', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  removeUserPushSubscription(String(req.params.endpoint), u.sf_id);
  return undefined;
}));

/* ---------------------------------- one ---------------------------------- */

r.get('/jellyfin/:jellyfinUserId', need(), h((req) => {
  const u = allUsers().find((x) => x.sf_id === String(req.params.jellyfinUserId) && (x.user_type === UserType.JELLYFIN || x.user_type === UserType.EMBY));
  if (!u) throw new HttpError(404, 'User not found.');
  return userJson(u, { full: canSeePrivate(req, u) });
}));

r.get('/:id', need(), h((req) => {
  const u = target(req);
  return userJson(u, { full: canSeePrivate(req, u) });
}));

r.put('/:id', need(P.MANAGE_USERS), h((req) => {
  const u = target(req);
  const b = z.object({ permissions: z.coerce.number().int().optional(), email: z.string().max(320).optional(), username: z.string().max(80).optional(), displayName: z.string().max(80).optional() }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Invalid user');
  if (u.id === 1 && u.id !== req.su!.row.id) throw new HttpError(403, 'You cannot edit the owner.');
  if (b.data.permissions !== undefined) applyPermissions(u, b.data.permissions);
  if (b.data.email !== undefined) db.prepare('UPDATE seerr_users SET email = ?, updated_at = ? WHERE id = ?').run(b.data.email || null, Date.now(), u.id);
  const name = b.data.displayName ?? (u.user_type === UserType.LOCAL ? b.data.username : undefined);
  if (name && u.user_type === UserType.LOCAL) {
    rename(u.sf_id, name);
    db.prepare('UPDATE seerr_users SET display_name = ? WHERE id = ?').run(name, u.id);
  }
  return userJson(userById(u.id)!, { full: true });
}));

r.delete('/:id', need(P.MANAGE_USERS), h((req) => {
  const u = target(req);
  if (u.id === 1) throw new HttpError(405, 'This account cannot be deleted.');
  if (u.is_admin && !req.su!.row.is_admin) throw new HttpError(405, 'You cannot delete users with administrative privileges.');
  // StreamForge accounts are removed; media server people only lose their Seerr id (their account is on the media server).
  if (u.user_type === UserType.LOCAL && u.sf_id.startsWith('sf-')) removeAccount(u.sf_id);
  db.prepare('DELETE FROM seerr_users WHERE id = ?').run(u.id);
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[accounts] ${u.display_name} removed through the Seerr API`);
  return userJson(u, { full: true });
}));

r.get('/:id/requests', need(), h((req) => {
  const u = target(req);
  if (u.id !== req.su!.row.id && !hasPerm(req.su!.perms, [P.MANAGE_REQUESTS, P.REQUEST_VIEW], 'or')) throw new HttpError(403, 'You do not have permission to view this user’s requests.');
  const { take, skip, page } = paging(req);
  const total = (db.prepare('SELECT COUNT(*) AS n FROM requests WHERE user_id = ?').get(u.sf_id) as { n: number }).n;
  return { pageInfo: page(total), results: requestRows('WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', u.sf_id, take, skip).map((x) => requestJson(x)) };
}));

r.get('/:id/quota', need(), h((req) => {
  const u = target(req);
  if (u.id !== req.su!.row.id && !hasPerm(req.su!.perms, [P.MANAGE_USERS, P.MANAGE_REQUESTS], 'and')) throw new HttpError(403, 'You do not have permission to view this user’s request limits.');
  const q = quotaFor(requesterOf(u));
  const part = (p: { used: number; limit: number }) => (p.limit ? { days: q.days, limit: p.limit, used: p.used, remaining: Math.max(0, p.limit - p.used), restricted: p.used >= p.limit } : { used: p.used, restricted: false });
  return { movie: part(q.movies), tv: part(q.seasons) };
}));

r.get('/:id/watchlist', need(), h((req) => {
  const u = target(req);
  if (u.id !== req.su!.row.id && !hasPerm(req.su!.perms, [P.MANAGE_REQUESTS, P.WATCHLIST_VIEW], 'or')) throw new HttpError(403, 'You do not have permission to view this user’s watchlist.');
  const all = listWatchlist(u.sf_id);
  const page = Math.max(1, Number(req.query.page) || 1);
  return { page, totalPages: Math.max(1, Math.ceil(all.length / 20)), totalResults: all.length, results: all.slice((page - 1) * 20, page * 20).map((i) => ({ id: i.tmdbId, ratingKey: `${i.type}:${i.tmdbId}`, title: i.title, mediaType: i.type, tmdbId: i.tmdbId })) };
}));

r.get('/:id/watch_data', need(P.ADMIN), h((req) => {
  const u = target(req);
  const plays = db.prepare('SELECT title, series, type, started_at FROM plays WHERE user_id = ? ORDER BY started_at DESC').all(u.sf_id) as { title: string; series: string | null; type: string | null; started_at: number }[];
  const seen = new Set<string>();
  const recent = [];
  for (const p of plays) {
    const name = p.series ?? p.title;
    if (seen.has(name)) continue;
    seen.add(name);
    const hit = db.prepare('SELECT type, tmdb_id FROM requests WHERE title = ? LIMIT 1').get(name) as { type: 'movie' | 'tv'; tmdb_id: number } | undefined;
    if (hit) recent.push(mediaInfo(hit.type, hit.tmdb_id, { force: true, withRequests: false }));
    if (recent.length >= 20) break;
  }
  return { recentlyWatched: recent, playCount: plays.length };
}));

/* -------------------------------- settings -------------------------------- */

r.get('/:id/settings/main', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  const s = settingsOf(u);
  const own = requestSettings().people[u.sf_id]?.quota;
  const q = requestSettings().quota;
  return {
    username: u.display_name,
    email: u.email ?? '',
    discordId: (s.discordId as string | undefined) ?? '',
    locale: s.locale ?? '',
    discoverRegion: s.discoverRegion ?? '',
    streamingRegion: s.streamingRegion ?? '',
    originalLanguage: s.originalLanguage ?? '',
    movieQuotaLimit: own ? own.movies || undefined : undefined,
    movieQuotaDays: own ? q.days : undefined,
    tvQuotaLimit: own ? own.seasons || undefined : undefined,
    tvQuotaDays: own ? q.days : undefined,
    globalMovieQuotaDays: q.days,
    globalMovieQuotaLimit: q.movies || undefined,
    globalTvQuotaLimit: q.seasons || undefined,
    globalTvQuotaDays: q.days,
    watchlistSyncMovies: !!watchlistPrefs(u.sf_id).plex?.enabled,
    watchlistSyncTv: !!watchlistPrefs(u.sf_id).plex?.enabled,
  };
}));

r.post('/:id/settings/main', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  const b = z
    .object({
      username: z.string().max(80).optional().nullable(),
      email: z.string().max(320).optional().nullable(),
      discordId: z.string().max(40).optional().nullable(),
      locale: z.string().max(20).optional().nullable(),
      discoverRegion: z.string().max(10).optional().nullable(),
      streamingRegion: z.string().max(10).optional().nullable(),
      originalLanguage: z.string().max(100).optional().nullable(),
      movieQuotaLimit: z.coerce.number().int().min(0).optional().nullable(),
      movieQuotaDays: z.coerce.number().int().optional().nullable(),
      tvQuotaLimit: z.coerce.number().int().min(0).optional().nullable(),
      tvQuotaDays: z.coerce.number().int().optional().nullable(),
      watchlistSyncMovies: z.boolean().optional().nullable(),
      watchlistSyncTv: z.boolean().optional().nullable(),
    })
    .passthrough()
    .safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid settings');
  const d = b.data;
  if (d.email !== undefined && d.email !== null) db.prepare('UPDATE seerr_users SET email = ? WHERE id = ?').run(d.email || null, u.id);
  if (d.username && u.user_type === UserType.LOCAL && d.username !== u.display_name) {
    rename(u.sf_id, d.username);
    db.prepare('UPDATE seerr_users SET display_name = ? WHERE id = ?').run(d.username, u.id);
  }
  saveUserSettings(u.id, { discordId: d.discordId ?? undefined, locale: d.locale ?? undefined, discoverRegion: d.discoverRegion ?? undefined, streamingRegion: d.streamingRegion ?? undefined, originalLanguage: d.originalLanguage ?? undefined });
  // Only people managers change quotas.
  if (hasPerm(req.su!.perms, P.MANAGE_USERS) && u.id !== req.su!.row.id) applyQuota(u, { movieQuotaLimit: d.movieQuotaLimit, tvQuotaLimit: d.tvQuotaLimit });
  if ((d.watchlistSyncMovies === false && d.watchlistSyncTv === false) && watchlistPrefs(u.sf_id).plex?.enabled) updateWatchlistPrefs(u.sf_id, { plex: { enabled: false } });
  return { ...userJson(userById(u.id)!, { full: true }), username: userById(u.id)!.display_name };
}));

r.get('/:id/settings/password', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  return { hasPassword: u.user_type === UserType.LOCAL };
}));

r.post('/:id/settings/password', need(), h(async (req) => {
  const u = target(req);
  selfOr(req, u);
  const b = z.object({ currentPassword: z.string().max(256).optional().nullable(), newPassword: z.string().max(256) }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'A new password is required.');
  if (u.user_type !== UserType.LOCAL) throw new HttpError(400, 'Change this password on the media server.');
  if (u.id !== req.su!.row.id) throw new HttpError(403, 'Send them a StreamForge reset link instead (Settings → Access).');
  await changePassword(u.sf_id, b.data.currentPassword ?? '', b.data.newPassword);
  return undefined;
}));

/* Linked accounts: a Plex account brings in that person's Plex watchlist. Jellyfin accounts can't be merged into another. */
r.post('/:id/settings/linked-accounts/plex', need(), h(async (req) => {
  const u = target(req);
  selfOr(req, u);
  const b = z.object({ authToken: z.string().min(4).max(200) }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'Authentication token required.');
  const who = await plexAuth.account(b.data.authToken).catch(() => {
    throw new HttpError(401, 'Unauthorized');
  });
  updateWatchlistPrefs(u.sf_id, { plex: { enabled: true } }, { method: 'plex', token: b.data.authToken, name: who.username || who.title || u.display_name, isAdmin: !!u.is_admin });
  saveUserSettings(u.id, { plexUsername: who.username });
  return undefined;
}));
r.delete('/:id/settings/linked-accounts/plex', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  updateWatchlistPrefs(u.sf_id, { plex: { enabled: false } });
  return undefined;
}));
const noMerge = () => {
  throw new HttpError(422, 'StreamForge can’t link a Jellyfin or Emby account to another account. Sign in with that account instead.');
};
r.post('/:id/settings/linked-accounts/jellyfin', need(), h(noMerge));
r.delete('/:id/settings/linked-accounts/jellyfin', need(), h(noMerge));
r.post('/:id/settings/linked-accounts/jellyfin/quickconnect', need(), h(noMerge));

/* Notifications: StreamForge's personal channels (Pushover, Telegram, email), plus what's kept as saved. */
r.get('/:id/settings/notifications', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  const c = personalChannels(u.sf_id);
  const s = settingsOf(u);
  const agents = extra<Record<string, { enabled?: boolean; options?: Record<string, unknown> }>>('notificationAgents', {});
  return {
    emailEnabled: !!agents.email?.enabled,
    pgpKey: (s.pgpKey as string | undefined) ?? '',
    discordEnabled: !!agents.discord?.enabled,
    discordEnabledTypes: agents.discord?.enabled ? 4062 : 0,
    discordIds: (s.discordIds as string[] | undefined) ?? [],
    pushbulletAccessToken: (s.pushbulletAccessToken as string | undefined) ?? '',
    pushoverApplicationToken: (s.pushoverApplicationToken as string | undefined) ?? '',
    pushoverUserKey: c.pushoverUser ?? '',
    pushoverSound: (s.pushoverSound as string | undefined) ?? '',
    telegramEnabled: !!agents.telegram?.enabled,
    telegramBotUsername: (agents.telegram?.options?.botUsername as string | undefined) ?? '',
    telegramChatId: c.telegramChatId ?? '',
    telegramMessageThreadId: (s.telegramMessageThreadId as string | undefined) ?? '',
    telegramSendSilently: !!s.telegramSendSilently,
    webPushEnabled: true,
    notificationTypes: s.notificationTypes ?? {},
    // StreamForge extras: the rest of its personal channels.
    email: c.email ?? u.email ?? '',
    ntfyTopic: c.ntfyTopic ?? '',
    discordWebhook: c.discordWebhook ?? '',
  };
}));
r.post('/:id/settings/notifications', need(), h((req) => {
  const u = target(req);
  selfOr(req, u);
  const b = (req.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  updatePersonal(u.sf_id, {
    ...(str(b.pushoverUserKey) !== undefined ? { pushoverUser: str(b.pushoverUserKey) } : {}),
    ...(str(b.telegramChatId) !== undefined ? { telegramChatId: str(b.telegramChatId) } : {}),
    ...(str(b.email) !== undefined ? { email: str(b.email) } : {}),
    ...(str(b.ntfyTopic) !== undefined ? { ntfyTopic: str(b.ntfyTopic) } : {}),
    ...(str(b.discordWebhook) !== undefined ? { discordWebhook: str(b.discordWebhook) } : {}),
  });
  saveUserSettings(u.id, {
    pgpKey: str(b.pgpKey),
    discordIds: Array.isArray(b.discordIds) ? (b.discordIds as unknown[]).map(String).slice(0, 10) : undefined,
    pushbulletAccessToken: str(b.pushbulletAccessToken),
    pushoverApplicationToken: str(b.pushoverApplicationToken),
    pushoverSound: str(b.pushoverSound),
    telegramMessageThreadId: str(b.telegramMessageThreadId),
    telegramSendSilently: typeof b.telegramSendSilently === 'boolean' ? b.telegramSendSilently : undefined,
    notificationTypes: b.notificationTypes && typeof b.notificationTypes === 'object' ? (b.notificationTypes as Record<string, number>) : undefined,
  });
  return undefined;
}));

r.get('/:id/settings/permissions', need(P.MANAGE_USERS), h((req) => ({ permissions: permissionsOf(target(req)) })));
r.post('/:id/settings/permissions', need(P.MANAGE_USERS), h((req) => {
  const u = target(req);
  if (u.id === 1) throw new HttpError(403, 'You cannot edit the owner’s permissions.');
  if (u.id === req.su!.row.id) throw new HttpError(403, 'You cannot edit your own permissions.');
  const perms = Number(req.body?.permissions);
  if (!Number.isInteger(perms)) throw new HttpError(400, 'Permissions are a number.');
  applyPermissions(u, perms);
  audit({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip }, `[requests] ${u.display_name}’s request rules changed through the Seerr API`);
  return { permissions: permissionsOf(userById(u.id)!) };
}));

export { iso, setExtra };
