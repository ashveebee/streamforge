import { Router } from 'express';
import { z } from 'zod';
import { audit, auditEntries } from '../lib/audit.js';
import { cache } from '../lib/cache.js';
import { db, readPref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { buildUrl, requestJson } from '../lib/http.js';
import { accountSettings, updateAccountSettings } from '../services/accounts.js';
import { customRows, saveCustomRows, type CustomRow } from '../services/discover.js';
import { addInstance, arrInstances, getStoredInstance, instanceAddress, removeInstance, updateInstance, type ArrKind } from '../services/instances.js';
import * as jellyfin from '../services/jellyfin.js';
import { mainEmby, mainPlex, mainType } from '../services/mainServer.js';
import { channelById, removeChannel, saveChannel, setPublicUrl, testConfig, type ChannelConfig, type ChannelType, type EventType } from '../services/notify.js';
import { describeShared, updateShared } from '../services/personal.js';
import * as plex from '../services/plex.js';
import * as plexAuth from '../services/plexAuth.js';
import { requestOptions, requestSettings, track, updateRequestSettings, type Who } from '../services/requests.js';
import { tmdbReady, tmdbSettings, updateTmdb } from '../services/tmdb.js';
import { syncAllPlexWatchlists } from '../services/watchlist.js';
import { publicUrl, saveSettings, serviceSettings } from '../settings.js';
import { VERSION } from '../version.js';
import { extra, h, int, need, newApiKey, P, paging, seerrApiSettings, setExtra, updateSeerrApi, type SeerrReq } from './core.js';
import { instanceForServerId, serverIdOf } from './media.js';

/*
 * Seerr's /settings: each part maps to the StreamForge setting it means
 * (request approval and quotas, sign-in, Sonarr/Radarr instances, the
 * media server, notifications, Discover rows, jobs, caches, logs). Settings
 * Seerr has that StreamForge doesn't use are kept as saved, so they read
 * back the same.
 */

export const settingsRoutes = Router();
const r = settingsRoutes;

const actor = (req: SeerrReq) => ({ userId: req.su!.row.sf_id, userName: req.su!.row.display_name, ip: req.ip });
const appUrl = () => readPref<string | null>('publicUrl', null) ?? '';
export const mediaServerType = () => (mainType() === 'plex' ? 1 : mainType() === 'jellyfin' ? 2 : mainType() === 'emby' ? 3 : 4);

/* ---------------------------------- main ---------------------------------- */

const whoBits = (who: Who | 'none', bit: number) => (who === 'everyone' ? bit : 0);

/** What everyone can do by default, as Seerr's defaultPermissions. */
function defaultPermissions() {
  const s = requestSettings();
  const series = s.autoApproveSeries ?? s.autoApprove;
  let p = P.REQUEST | P.REQUEST_MOVIE | P.REQUEST_TV | P.CREATE_ISSUES | P.RECENT_VIEW;
  p |= whoBits(s.autoApprove, P.AUTO_APPROVE_MOVIE) | whoBits(series, P.AUTO_APPROVE_TV);
  if (s.autoApprove === 'everyone' && series === 'everyone') p |= P.AUTO_APPROVE;
  p |= whoBits(s.allow4k, P.REQUEST_4K | P.REQUEST_4K_MOVIE | P.REQUEST_4K_TV);
  p |= whoBits(s.chooseOptions, P.REQUEST_ADVANCED);
  return p;
}

export function publicSettings() {
  const m = extra<Record<string, unknown>>('main', {});
  const routing = requestSettings().routing;
  return {
    initialized: true,
    applicationTitle: (m.applicationTitle as string) ?? 'StreamForge',
    applicationUrl: appUrl(),
    hideAvailable: !!m.hideAvailable,
    hideBlocklisted: !!m.hideBlocklisted,
    hideRequested: !!m.hideRequested,
    localLogin: accountSettings().signIn,
    mediaServerLogin: true,
    jellyfinExternalHost: publicUrl('jellyfin') ?? '',
    jellyfinForgotPasswordUrl: (m.jellyfinForgotPasswordUrl as string) ?? '',
    movie4kEnabled: !!routing.radarr4k,
    series4kEnabled: !!routing.sonarr4k,
    discoverRegion: tmdbSettings().region ?? '',
    streamingRegion: (m.streamingRegion as string) ?? tmdbSettings().region ?? '',
    originalLanguage: (m.originalLanguage as string) ?? '',
    mediaServerType: mediaServerType(),
    partialRequestsEnabled: true,
    enableSpecialEpisodes: !!m.enableSpecialEpisodes,
    cacheImages: false,
    vapidPublic: '',
    enablePushRegistration: true,
    locale: (m.locale as string) ?? 'en',
    emailEnabled: !!describeShared().smtp,
    userEmailRequired: false,
    newPlexLogin: true,
    youtubeUrl: (m.youtubeUrl as string) ?? '',
    versionCheck: false,
    plexClientIdentifier: plexAuth.clientId(),
    // StreamForge extras.
    streamforge: { version: VERSION, tmdb: tmdbReady() },
  };
}

function mainSettings() {
  const m = extra<Record<string, unknown>>('main', {});
  const q = requestSettings().quota;
  return {
    apiKey: seerrApiSettings().apiKey,
    appLanguage: (m.locale as string) ?? 'en',
    locale: (m.locale as string) ?? 'en',
    applicationTitle: (m.applicationTitle as string) ?? 'StreamForge',
    applicationUrl: appUrl(),
    cacheImages: false,
    defaultPermissions: defaultPermissions(),
    defaultQuotas: { movie: { quotaLimit: q.movies || undefined, quotaDays: q.days }, tv: { quotaLimit: q.seasons || undefined, quotaDays: q.days } },
    hideAvailable: !!m.hideAvailable,
    hideRequested: !!m.hideRequested,
    hideBlocklisted: !!m.hideBlocklisted,
    localLogin: accountSettings().signIn,
    mediaServerLogin: true,
    newPlexLogin: true,
    discoverRegion: tmdbSettings().region ?? '',
    streamingRegion: (m.streamingRegion as string) ?? '',
    originalLanguage: (m.originalLanguage as string) ?? '',
    blocklistRegion: (m.blocklistRegion as string) ?? '',
    blocklistLanguage: (m.blocklistLanguage as string) ?? '',
    blocklistedTags: (m.blocklistedTags as string) ?? '',
    blocklistedTagsLimit: (m.blocklistedTagsLimit as number) ?? 50,
    mediaServerType: mediaServerType(),
    partialRequestsEnabled: true,
    enableSpecialEpisodes: !!m.enableSpecialEpisodes,
    youtubeUrl: (m.youtubeUrl as string) ?? '',
    versionCheck: false,
  };
}

r.get('/main', h(() => mainSettings()));
r.post('/main', h((req) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const keep = ['applicationTitle', 'hideAvailable', 'hideRequested', 'hideBlocklisted', 'locale', 'appLanguage', 'streamingRegion', 'originalLanguage', 'blocklistRegion', 'blocklistLanguage', 'blocklistedTags', 'blocklistedTagsLimit', 'enableSpecialEpisodes', 'youtubeUrl', 'jellyfinForgotPasswordUrl'];
  const cur = extra<Record<string, unknown>>('main', {});
  setExtra('main', { ...cur, ...Object.fromEntries(Object.entries(b).filter(([k]) => keep.includes(k))), ...(typeof b.appLanguage === 'string' ? { locale: b.appLanguage } : {}) });
  if (typeof b.applicationUrl === 'string') {
    if (b.applicationUrl && !/^https?:\/\/[^\s]+$/.test(b.applicationUrl)) throw new HttpError(400, 'Application URL must be an address like https://streamforge.example.com');
    setPublicUrl(b.applicationUrl.replace(/\/+$/, ''));
  }
  if (typeof b.localLogin === 'boolean') updateAccountSettings({ signIn: b.localLogin });
  if (typeof b.discoverRegion === 'string') updateTmdb({ region: b.discoverRegion || null });
  // Default permissions: "everyone" for what's set, admins and trusted people otherwise.
  if (typeof b.defaultPermissions === 'number') {
    const p = b.defaultPermissions;
    const has = (bit: number) => (p & bit) === bit;
    const s = requestSettings();
    const keepWho = (w: Who) => (w === 'everyone' ? 'trusted' : w);
    updateRequestSettings({
      autoApprove: has(P.AUTO_APPROVE) || has(P.AUTO_APPROVE_MOVIE) ? 'everyone' : keepWho(s.autoApprove),
      autoApproveSeries: has(P.AUTO_APPROVE) || has(P.AUTO_APPROVE_TV) ? 'everyone' : keepWho(s.autoApproveSeries ?? s.autoApprove),
      allow4k: has(P.REQUEST_4K) || has(P.REQUEST_4K_MOVIE) || has(P.REQUEST_4K_TV) ? 'everyone' : s.allow4k === 'everyone' ? 'trusted' : s.allow4k,
      chooseOptions: has(P.REQUEST_ADVANCED) ? 'everyone' : keepWho(s.chooseOptions),
    });
  }
  const dq = b.defaultQuotas as { movie?: { quotaLimit?: number; quotaDays?: number }; tv?: { quotaLimit?: number; quotaDays?: number } } | undefined;
  if (dq) {
    const q = requestSettings().quota;
    updateRequestSettings({ quota: { movies: dq.movie?.quotaLimit ?? 0, seasons: dq.tv?.quotaLimit ?? 0, days: dq.movie?.quotaDays ?? dq.tv?.quotaDays ?? q.days } });
  }
  audit(actor(req), '[requests] settings changed through the Seerr API');
  return mainSettings();
}));
r.post('/main/regenerate', h((req) => {
  updateSeerrApi({ apiKey: newApiKey() });
  audit(actor(req), '[settings] Seerr API key regenerated');
  return mainSettings();
}));

r.get('/network', h(() => extra('network', { csrfProtection: false, forceIpv4First: false, trustProxy: true, proxy: { enabled: false, hostname: '', port: 8080, useSsl: false, user: '', password: '', bypassFilter: '', bypassLocalAddresses: true }, dnsCache: { enabled: false, forceMinTtl: 0, forceMaxTtl: -1 } })));
r.post('/network', h((req) => {
  setExtra('network', { ...extra<Record<string, unknown>>('network', {}), ...(req.body ?? {}) });
  return extra('network', {});
}));

r.get('/about', h(() => ({
  version: VERSION,
  totalMediaItems: (db.prepare('SELECT COUNT(*) AS n FROM seerr_media').get() as { n: number }).n,
  totalRequests: (db.prepare('SELECT COUNT(*) AS n FROM requests').get() as { n: number }).n,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  appDataPath: process.env.DATA_DIR ?? '/data',
  streamforge: true,
})));

r.post('/initialize', h(() => publicSettings()));

/* ------------------------------ media servers ------------------------------ */

const urlParts = (u?: string) => {
  try {
    const x = new URL(u ?? '');
    return { ip: x.hostname, port: Number(x.port) || (x.protocol === 'https:' ? 443 : 80), useSsl: x.protocol === 'https:', urlBase: x.pathname.replace(/\/+$/, '') };
  } catch {
    return { ip: '', port: 0, useSsl: false, urlBase: '' };
  }
};
const libEnabled = (kind: string) => extra<Record<string, boolean>>(`libraries:${kind}`, {});

async function jellyfinLibraries() {
  const srv = mainEmby();
  type Folder = { ItemId: string; Name: string; CollectionType?: string };
  const folders = srv
    ? await jellyfin.remote<Folder[]>({ id: srv.id, name: srv.name, url: srv.url, apiKey: srv.apiKey, type: 'emby' } as never, '/Library/VirtualFolders')
    : await requestJson<Folder[]>(buildUrl(jellyfin.base(), '/Library/VirtualFolders'), { headers: jellyfin.authHeader(jellyfin.serverApiKey() ?? ''), service: 'jellyfin' });
  const on = libEnabled('jellyfin');
  return folders.filter((f) => f.CollectionType === 'movies' || f.CollectionType === 'tvshows').map((f) => ({ id: f.ItemId, name: f.Name, enabled: on[f.ItemId] ?? true, type: f.CollectionType === 'movies' ? 'movie' : 'show' }));
}

r.get('/jellyfin', h(async () => {
  const srv = mainEmby();
  const url = srv?.url ?? serviceSettings('jellyfin')?.url;
  const parts = urlParts(url);
  const info = srv ? undefined : await jellyfin.publicInfo().catch(() => undefined);
  return {
    name: srv?.name ?? info?.ServerName ?? 'Jellyfin',
    ...parts,
    hostname: url ?? '',
    externalHostname: srv?.publicUrl ?? publicUrl('jellyfin') ?? '',
    jellyfinForgotPasswordUrl: extra<Record<string, unknown>>('main', {}).jellyfinForgotPasswordUrl ?? '',
    libraries: await jellyfinLibraries().catch(() => []),
    serverId: srv?.serverId ?? info?.Id ?? '',
    apiKey: '',
  };
}));
r.post('/jellyfin', h(async (req) => {
  const b = (req.body ?? {}) as { externalHostname?: string; jellyfinForgotPasswordUrl?: string };
  if (typeof b.externalHostname === 'string' && mainType() === 'jellyfin') {
    const cur = serviceSettings('jellyfin');
    if (cur) saveSettings('jellyfin', { ...cur, publicUrl: b.externalHostname || undefined }, req.su!.row.display_name);
  }
  if (typeof b.jellyfinForgotPasswordUrl === 'string') setExtra('main', { ...extra<Record<string, unknown>>('main', {}), jellyfinForgotPasswordUrl: b.jellyfinForgotPasswordUrl });
  return { ok: true, externalHostname: publicUrl('jellyfin') ?? '' };
}));
r.get('/jellyfin/library', h(async (req) => {
  if (typeof req.query.enable === 'string') {
    const ids = req.query.enable.split(',').filter(Boolean);
    const all = await jellyfinLibraries();
    setExtra('libraries:jellyfin', Object.fromEntries(all.map((l) => [l.id, ids.includes(l.id)])));
  }
  return jellyfinLibraries();
}));
r.put('/jellyfin/library/:libraryId', h(async (req) => {
  setExtra('libraries:jellyfin', { ...libEnabled('jellyfin'), [String(req.params.libraryId)]: req.body?.enabled !== false });
  const lib = (await jellyfinLibraries()).find((l) => l.id === String(req.params.libraryId));
  if (!lib) throw new HttpError(404, 'Library not found.');
  return lib;
}));
r.post('/jellyfin/library/sync', h(async () => {
  cache.delete('jf');
  return jellyfinLibraries();
}));
r.get('/jellyfin/users', h(async () => (await jellyfin.serverUsers().catch(() => [])).map((u) => ({ username: u.Name, id: u.Id, thumb: u.PrimaryImageTag ? `/api/jellyfin/image/users/${u.Id}` : '', email: u.Name }))));

/** Seerr scans the library into its own database; StreamForge reads it live, so a "scan" refreshes what it knows. */
async function refreshLibrary() {
  cache.delete('discover:');
  cache.delete('seerr:');
  for (const i of arrInstances()) cache.delete(`${i.id}:`);
  await track().catch(() => undefined);
}
const syncStatus = () => ({ running: false, progress: 0, total: 0, libraries: [] as unknown[] });
for (const kind of ['jellyfin', 'plex'] as const) {
  r.get(`/${kind}/sync`, h(() => syncStatus()));
  r.post(`/${kind}/sync`, h(async (req) => {
    if (req.body?.start) void refreshLibrary();
    return syncStatus();
  }));
}

async function plexLibraries() {
  const srv = mainPlex();
  if (!srv) return [];
  const libs = await plex.movieAndShowLibraries(srv as never).catch(() => [] as { id: string; name: string; type: string }[]);
  const on = libEnabled('plex');
  return (libs as { id: string; name: string; type?: string }[]).map((l) => ({ id: String(l.id), name: l.name, enabled: on[String(l.id)] ?? true, type: l.type === 'show' ? 'show' : 'movie' }));
}
r.get('/plex', h(async () => {
  const srv = mainPlex();
  const parts = urlParts(srv?.url);
  return { name: srv?.name ?? '', machineId: srv?.serverId ?? '', ip: parts.ip, port: parts.port, useSsl: parts.useSsl, libraries: await plexLibraries(), webAppUrl: srv?.publicUrl ?? '' };
}));
r.post('/plex', h(() => {
  throw new HttpError(400, 'Change the Plex server in StreamForge (Settings → Services).');
}));
r.get('/plex/library', h(async (req) => {
  if (typeof req.query.enable === 'string') {
    const ids = req.query.enable.split(',').filter(Boolean);
    setExtra('libraries:plex', Object.fromEntries((await plexLibraries()).map((l) => [l.id, ids.includes(l.id)])));
  }
  return plexLibraries();
}));
r.put('/plex/library/:libraryId', h(async (req) => {
  setExtra('libraries:plex', { ...libEnabled('plex'), [String(req.params.libraryId)]: req.body?.enabled !== false });
  const lib = (await plexLibraries()).find((l) => l.id === String(req.params.libraryId));
  if (!lib) throw new HttpError(404, 'Library not found.');
  return lib;
}));
r.post('/plex/library/sync', h(async () => plexLibraries()));
r.get('/plex/devices/servers', h(async (req) => {
  const token = req.su!.session.method === 'plex' ? req.su!.session.token : undefined;
  if (!token) return [];
  const list = await plexAuth.servers(token).catch(() => []);
  return list.map((s) => ({
    name: s.name,
    product: 'Plex Media Server',
    productVersion: s.productVersion ?? '',
    platform: '',
    platformVersion: '',
    device: '',
    clientIdentifier: s.clientIdentifier,
    createdAt: '',
    lastSeenAt: '',
    provides: s.provides.split(','),
    owned: s.owned,
    connection: (s.connections ?? []).map((c) => ({ protocol: c.protocol ?? 'https', address: new URL(c.uri).hostname, port: Number(new URL(c.uri).port) || 32400, uri: c.uri, local: c.local, status: 200, message: 'OK' })),
  }));
}));
r.get('/plex/users', h(async () => {
  const srv = mainPlex();
  const list = srv ? await plex.accountList(srv as never).catch(() => []) : [];
  return list.filter((a) => a.id !== '1' && a.name).map((a) => ({ id: a.id, title: a.name, username: a.name, email: '', thumb: '' }));
}));

r.get('/metadatas', h(() => extra('metadatas', { tv: 'tmdb', anime: 'tmdb' })));
r.put('/metadatas', h((req) => {
  setExtra('metadatas', { ...extra<Record<string, unknown>>('metadatas', {}), ...(req.body ?? {}) });
  return extra('metadatas', {});
}));
r.post('/metadatas/test', h(() => ({ tmdb: tmdbReady(), tvdb: false })));
r.get('/tautulli', h(() => extra('tautulli', { hostname: '', port: 8181, useSsl: false, apiKey: '', externalUrl: '', urlBase: '' })));
r.post('/tautulli', h((req) => {
  setExtra('tautulli', { ...extra<Record<string, unknown>>('tautulli', {}), ...(req.body ?? {}) });
  return extra('tautulli', {});
}));

/* ------------------------------ Sonarr / Radarr ------------------------------ */

async function serverJson(kind: ArrKind, id: string, name: string) {
  const where = instanceAddress(id);
  const parts = urlParts(where?.url);
  const routing = requestSettings().routing;
  const type = kind === 'radarr' ? 'movie' : 'tv';
  const o = await requestOptions(type, false, id).catch(() => undefined);
  const profile = o?.profiles.find((p) => p.id === o.defaults.profileId);
  const is4k = id === (kind === 'radarr' ? routing.radarr4k : routing.sonarr4k);
  const isDefault = id === ((kind === 'radarr' ? routing.radarr : routing.sonarr) || arrInstances(kind)[0]?.id) || is4k;
  return {
    id: instanceNumber(kind, id),
    name,
    hostname: parts.ip,
    port: parts.port,
    apiKey: where?.apiKey ?? '',
    useSsl: parts.useSsl,
    baseUrl: parts.urlBase,
    activeProfileId: o?.defaults.profileId ?? 0,
    activeProfileName: profile?.name ?? '',
    activeDirectory: o?.defaults.rootFolder ?? '',
    activeLanguageProfileId: null,
    activeAnimeProfileId: null,
    activeAnimeLanguageProfileId: null,
    activeAnimeProfileName: null,
    activeAnimeDirectory: null,
    tags: [],
    animeTags: [],
    is4k,
    minimumAvailability: 'released',
    isDefault,
    externalUrl: where?.publicUrl ?? '',
    syncEnabled: true,
    preventSearch: false,
    tagRequests: false,
    enableSeasonFolders: true,
    seriesType: 'standard',
    animeSeriesType: 'anime',
    streamforgeId: id,
  };
}
const instanceNumber = (kind: ArrKind, id: string) => serverIdOf(kind, id) ?? 0;

const arrBody = z
  .object({
    name: z.string().min(1).max(64),
    hostname: z.string().min(1).max(255),
    port: z.coerce.number().int().min(1).max(65535),
    apiKey: z.string().min(1).max(200),
    useSsl: z.boolean().optional(),
    baseUrl: z.string().max(200).optional().nullable(),
    is4k: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    externalUrl: z.string().max(300).optional().nullable(),
  })
  .passthrough();
const arrUrl = (b: z.infer<typeof arrBody>) => `${b.useSsl ? 'https' : 'http'}://${b.hostname.replace(/^https?:\/\//, '').replace(/\/+$/, '')}:${b.port}${b.baseUrl ? `/${b.baseUrl.replace(/^\/+|\/+$/g, '')}` : ''}`;

async function arrProbe(url: string, apiKey: string) {
  const get = <T>(p: string) => requestJson<T>(buildUrl(url, p), { headers: { 'X-Api-Key': apiKey }, service: 'sonarr', timeoutMs: 8000 });
  const [status, profiles, rootFolders, tags] = await Promise.all([get<{ urlBase?: string; version?: string }>('/api/v3/system/status'), get<{ id: number; name: string }[]>('/api/v3/qualityprofile'), get<{ id: number; path: string; freeSpace?: number; totalSpace?: number }[]>('/api/v3/rootfolder'), get<{ id: number; label: string }[]>('/api/v3/tag')]);
  return { profiles: profiles.map((p) => ({ id: p.id, name: p.name })), rootFolders: rootFolders.map((f) => ({ id: f.id, path: f.path, freeSpace: f.freeSpace ?? 0, totalSpace: f.totalSpace ?? 0 })), tags, urlBase: status.urlBase ?? '' };
}

function routeFlags(kind: ArrKind, id: string, b: { is4k?: boolean; isDefault?: boolean }) {
  const routing = { ...requestSettings().routing };
  const normal = kind as 'radarr' | 'sonarr';
  const four = `${kind}4k` as 'radarr4k' | 'sonarr4k';
  if (b.is4k) {
    routing[four] = id;
    if (routing[normal] === id) routing[normal] = undefined;
  } else {
    if (routing[four] === id) routing[four] = undefined;
    if (b.isDefault) routing[normal] = id;
  }
  updateRequestSettings({ routing });
}

for (const kind of ['radarr', 'sonarr'] as const) {
  r.get(`/${kind}`, h(async () => Promise.all(arrInstances(kind).map((i) => serverJson(kind, i.id, i.name)))));
  r.post(`/${kind}`, h(async (req) => {
    const b = arrBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid server');
    const url = arrUrl(b.data);
    await arrProbe(url, b.data.apiKey).catch((err: Error) => {
      throw new HttpError(500, `Failed to connect: ${err.message}`);
    });
    // The first one becomes StreamForge's main instance of that kind; others are extra instances.
    let id: string;
    if (!serviceSettings(kind)) {
      saveSettings(kind, { url, apiKey: b.data.apiKey, publicUrl: b.data.externalUrl || undefined }, req.su!.row.display_name);
      id = kind;
    } else id = addInstance({ kind, name: b.data.name, url, apiKey: b.data.apiKey }).id;
    routeFlags(kind, id, b.data);
    audit(actor(req), `[settings] ${kind === 'radarr' ? 'Radarr' : 'Sonarr'} “${b.data.name}” added through the Seerr API`);
    return serverJson(kind, id, b.data.name);
  }, 201));
  r.post(`/${kind}/test`, h(async (req) => {
    const b = arrBody.partial({ name: true }).safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid server');
    return arrProbe(arrUrl(b.data as z.infer<typeof arrBody>), b.data.apiKey!).catch((err: Error) => {
      throw new HttpError(500, `Failed to connect to ${kind === 'radarr' ? 'Radarr' : 'Sonarr'}: ${err.message}`);
    });
  }));
  r.put(`/${kind}/:id`, h(async (req) => {
    const inst = instanceForServerId(kind, Number(req.params.id));
    if (!inst) throw new HttpError(404, 'Settings not found');
    const b = arrBody.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? 'Invalid server');
    const url = arrUrl(b.data);
    if (inst.id === kind) {
      const cur = serviceSettings(kind) ?? {};
      saveSettings(kind, { ...cur, url, apiKey: b.data.apiKey, publicUrl: b.data.externalUrl || undefined }, req.su!.row.display_name);
    } else updateInstance(inst.id, { name: b.data.name, url, apiKey: b.data.apiKey });
    routeFlags(kind, inst.id, b.data);
    return serverJson(kind, inst.id, getStoredInstance(inst.id)?.name ?? inst.name);
  }));
  r.delete(`/${kind}/:id`, h(async (req) => {
    const inst = instanceForServerId(kind, Number(req.params.id));
    if (!inst) throw new HttpError(404, 'Settings not found');
    if (inst.id === kind) throw new HttpError(400, `The main ${kind === 'radarr' ? 'Radarr' : 'Sonarr'} is removed in StreamForge (Settings → Services).`);
    const out = await serverJson(kind, inst.id, inst.name);
    removeInstance(inst.id);
    routeFlags(kind, inst.id, { is4k: false, isDefault: false });
    return out;
  }));
  if (kind === 'radarr')
    r.get('/radarr/:id/profiles', h(async (req) => {
      const inst = instanceForServerId('radarr', Number(req.params.id));
      if (!inst) throw new HttpError(404, 'Settings not found');
      return (await requestOptions('movie', false, inst.id)).profiles.map((p) => ({ id: p.id, name: p.name }));
    }));
}

/* ----------------------------------- jobs ----------------------------------- */

const JOBS = [
  { id: 'availability-sync', name: 'Media Availability Sync', interval: 'long', every: 5 * 60_000, run: () => track() },
  { id: 'download-sync', name: 'Download Sync', interval: 'short', every: 60_000, run: () => track() },
  { id: 'plex-watchlist-sync', name: 'Plex Watchlist Sync', interval: 'long', every: 30 * 60_000, run: () => syncAllPlexWatchlists() },
  { id: 'radarr-scan', name: 'Radarr Scan', interval: 'long', every: 60_000, run: async () => arrInstances('radarr').forEach((i) => cache.delete(`${i.id}:`)) },
  { id: 'sonarr-scan', name: 'Sonarr Scan', interval: 'long', every: 60_000, run: async () => arrInstances('sonarr').forEach((i) => cache.delete(`${i.id}:`)) },
  { id: mainType() === 'plex' ? 'plex-recently-added-scan' : 'jellyfin-recently-added-scan', name: `${mainType() === 'plex' ? 'Plex' : 'Jellyfin'} Recently Added Scan`, interval: 'short', every: 10 * 60_000, run: () => refreshLibrary() },
  { id: mainType() === 'plex' ? 'plex-full-scan' : 'jellyfin-full-scan', name: `${mainType() === 'plex' ? 'Plex' : 'Jellyfin'} Full Library Scan`, interval: 'long', every: 24 * 3600_000, run: () => refreshLibrary() },
  { id: 'image-cache-cleanup', name: 'Image Cache Cleanup', interval: 'long', every: 24 * 3600_000, run: async () => undefined },
] as const;
const running = new Set<string>();

function jobJson(j: (typeof JOBS)[number]) {
  const schedule = extra<Record<string, string>>('jobSchedules', {})[j.id];
  return { id: j.id, name: j.name, type: 'process', interval: j.interval, cronSchedule: schedule ?? '', nextExecutionTime: new Date(Date.now() + j.every).toISOString(), running: running.has(j.id) };
}
const job = (req: SeerrReq) => {
  const j = JOBS.find((x) => x.id === String(req.params.jobId));
  if (!j) throw new HttpError(404, 'Job not found.');
  return j;
};
r.get('/jobs', h(() => JOBS.map(jobJson)));
r.post('/jobs/:jobId/run', h((req) => {
  const j = job(req);
  running.add(j.id);
  void Promise.resolve(j.run()).finally(() => running.delete(j.id));
  return jobJson(j);
}));
r.post('/jobs/:jobId/cancel', h((req) => {
  const j = job(req);
  running.delete(j.id);
  return jobJson(j);
}));
r.post('/jobs/:jobId/schedule', h((req) => {
  const j = job(req);
  const schedule = typeof req.body?.schedule === 'string' ? req.body.schedule.slice(0, 100) : '';
  setExtra('jobSchedules', { ...extra<Record<string, string>>('jobSchedules', {}), [j.id]: schedule });
  return jobJson(j);
}));

/* ---------------------------------- caches ---------------------------------- */

const CACHES: Record<string, { name: string; prefixes: string[] }> = {
  tmdb: { name: 'TMDB API', prefixes: ['seerr', 'tmdb'] },
  radarr: { name: 'Radarr API', prefixes: ['radarr'] },
  sonarr: { name: 'Sonarr API', prefixes: ['sonarr'] },
  discover: { name: 'Discover', prefixes: ['discover'] },
  requests: { name: 'Requests', prefixes: ['requests'] },
  jellyfin: { name: 'Media server', prefixes: ['jf', 'plex', 'library'] },
};
r.get('/cache', h(() => {
  const stats = cache.stats();
  return {
    apiCaches: Object.entries(CACHES).map(([id, c]) => {
      const keys = c.prefixes.reduce((n, p) => n + [...stats.entries()].filter(([k]) => k.startsWith(p)).reduce((a, [, v]) => a + v, 0), 0);
      return { id, name: c.name, stats: { hits: 0, misses: 0, keys, ksize: 0, vsize: 0 } };
    }),
    imageCache: { tmdb: { size: 0, imageCount: 0 }, avatar: { size: 0, imageCount: 0 } },
    dnsCache: { stats: { size: 0, maxSize: 0, hits: 0, misses: 0, failures: 0, ipv4Fallbacks: 0, hitRate: 0 }, entries: {} },
  };
}));
r.post('/cache/:cacheId/flush', h((req) => {
  const c = CACHES[String(req.params.cacheId)];
  if (!c) throw new HttpError(404, 'Cache not found.');
  for (const p of c.prefixes) cache.delete(p);
  return undefined;
}));
r.post('/cache/dns/:dnsEntry/flush', h(() => undefined));

/* ----------------------------------- logs ----------------------------------- */

r.get('/logs', h((req) => {
  const { take, skip, page } = paging(req, 25);
  const level = String(req.query.filter ?? 'debug');
  const all = auditEntries({ q: typeof req.query.search === 'string' ? req.query.search : undefined, limit: 500 }).entries;
  const items = all.filter((e) => (level === 'error' ? !e.ok : level === 'warn' ? !e.ok : true));
  return {
    pageInfo: page(items.length),
    results: items.slice(skip, skip + take).map((e) => ({ label: e.category, level: e.ok ? 'info' : 'warn', message: e.message, timestamp: e.at, data: { user: e.userName, ip: e.ip } })),
  };
}));

/* ------------------------------- notifications ------------------------------- */

/*
 * Each Seerr agent is one StreamForge notification channel ("Seerr API:
 * Discord", …). Email and the shared Telegram/Pushover parts also set up
 * people's own notifications (the mail server, the bot, the app token).
 */

const AGENTS = ['email', 'discord', 'pushbullet', 'pushover', 'gotify', 'ntfy', 'slack', 'telegram', 'webpush', 'webhook'] as const;
type Agent = (typeof AGENTS)[number];

// Seerr's notification types (bits) ↔ StreamForge events.
const N = { MEDIA_PENDING: 2, MEDIA_APPROVED: 4, MEDIA_AVAILABLE: 8, MEDIA_FAILED: 16, MEDIA_DECLINED: 64, MEDIA_AUTO_APPROVED: 128, ISSUE_CREATED: 256, ISSUE_COMMENT: 512, ISSUE_RESOLVED: 1024, ISSUE_REOPENED: 2048, MEDIA_AUTO_REQUESTED: 4096 };
function eventsFrom(types: number): EventType[] {
  const ev = new Set<EventType>();
  if (types & (N.MEDIA_PENDING | N.MEDIA_AUTO_APPROVED | N.MEDIA_AUTO_REQUESTED | N.MEDIA_APPROVED)) ev.add('request_pending');
  if (types & N.MEDIA_AVAILABLE) ev.add('request_available');
  if (types & N.MEDIA_FAILED) ev.add('import_failed');
  if (types & (N.ISSUE_CREATED | N.ISSUE_COMMENT | N.ISSUE_RESOLVED | N.ISSUE_REOPENED)) ev.add('issue_reported');
  return [...ev];
}
function typesFrom(events: EventType[]) {
  let t = 0;
  if (events.includes('request_pending')) t |= N.MEDIA_PENDING | N.MEDIA_AUTO_APPROVED | N.MEDIA_AUTO_REQUESTED | N.MEDIA_APPROVED;
  if (events.includes('request_available')) t |= N.MEDIA_AVAILABLE;
  if (events.includes('import_failed')) t |= N.MEDIA_FAILED;
  if (events.includes('issue_reported')) t |= N.ISSUE_CREATED | N.ISSUE_COMMENT | N.ISSUE_RESOLVED | N.ISSUE_REOPENED;
  return t;
}

const channelOf = (agent: Agent) => {
  const id = extra<Record<string, string>>('agentChannels', {})[agent];
  return id ? channelById(id) : undefined;
};

/** Seerr options → a StreamForge channel type and config (undefined when the agent has no channel). */
function toChannel(agent: Agent, o: Record<string, unknown>): { type: ChannelType; config: ChannelConfig } | undefined {
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : typeof o[k] === 'number' ? String(o[k]) : '');
  switch (agent) {
    case 'discord':
      return { type: 'discord', config: { webhookUrl: s('webhookUrl') } };
    case 'slack':
      return { type: 'slack', config: { webhookUrl: s('webhookUrl') } };
    case 'pushbullet':
      return { type: 'pushbullet', config: { accessToken: s('accessToken'), channelTag: s('channelTag') } };
    case 'pushover':
      return { type: 'pushover', config: { appToken: s('accessToken'), userKey: s('userToken') } };
    case 'gotify':
      return { type: 'gotify', config: { server: s('url'), token: s('token') } };
    case 'ntfy':
      return { type: 'ntfy', config: { server: s('url'), topic: s('topic'), token: o.authMethodToken ? s('token') : '' } };
    case 'telegram':
      return { type: 'telegram', config: { botToken: s('botAPI'), chatId: s('chatId'), threadId: s('messageThreadId') } };
    case 'webhook':
      return { type: 'webhook', config: { url: s('webhookUrl') } };
    case 'webpush':
      return { type: 'webpush', config: {} };
    case 'email':
      return undefined;
  }
}

function fromChannel(agent: Agent) {
  const c = channelOf(agent);
  const cfg = c?.config ?? {};
  const kept = extra<Record<string, Record<string, unknown>>>('agentOptions', {})[agent] ?? {};
  const base = { enabled: !!c?.enabled, types: c ? typesFrom(c.events) : 0, embedPoster: true };
  switch (agent) {
    case 'discord':
      return { ...base, options: { ...kept, webhookUrl: cfg.webhookUrl ?? '' } };
    case 'slack':
      return { ...base, options: { ...kept, webhookUrl: cfg.webhookUrl ?? '' } };
    case 'pushbullet':
      return { ...base, options: { ...kept, accessToken: cfg.accessToken ?? '', channelTag: cfg.channelTag ?? '' } };
    case 'pushover':
      return { ...base, options: { ...kept, accessToken: cfg.appToken ?? '', userToken: cfg.userKey ?? '' } };
    case 'gotify':
      return { ...base, options: { ...kept, url: cfg.server ?? '', token: cfg.token ?? '' } };
    case 'ntfy':
      return { ...base, options: { ...kept, url: cfg.server ?? 'https://ntfy.sh', topic: cfg.topic ?? '', authMethodToken: !!cfg.token, token: cfg.token ?? '' } };
    case 'telegram':
      return { ...base, options: { ...kept, botAPI: cfg.botToken ?? '', chatId: cfg.chatId ?? '', messageThreadId: cfg.threadId ?? '' } };
    case 'webhook':
      return { ...base, options: { ...kept, webhookUrl: cfg.url ?? '', jsonPayload: (kept.jsonPayload as string) ?? '' } };
    case 'webpush':
      return { ...base, options: {} };
    case 'email': {
      const smtp = describeShared().smtp;
      return { enabled: !!smtp, types: (kept.types as number) ?? 0, options: { ...kept, emailFrom: smtp?.from ?? '', smtpHost: smtp?.host ?? '', smtpPort: smtp?.port ?? 587, secure: !!smtp?.secure, authUser: smtp?.user ?? '', authPass: smtp?.passSet ? '••••••••' : '', userEmailRequired: false } };
    }
  }
}

async function saveAgent(req: SeerrReq, agent: Agent, body: Record<string, unknown>) {
  const o = (body.options ?? {}) as Record<string, unknown>;
  const enabled = body.enabled === true;
  const types = typeof body.types === 'number' ? body.types : 0;
  setExtra('agentOptions', { ...extra<Record<string, unknown>>('agentOptions', {}), [agent]: { ...o, types, authPass: undefined, botAPI: undefined, accessToken: undefined, token: undefined, webhookUrl: undefined } });
  if (agent === 'email') {
    if (enabled && o.smtpHost) updateShared({ smtp: { host: String(o.smtpHost), port: Number(o.smtpPort) || 587, secure: !!o.secure, user: o.authUser ? String(o.authUser) : undefined, pass: typeof o.authPass === 'string' && o.authPass && !o.authPass.startsWith('•') ? o.authPass : undefined, from: String(o.emailFrom || o.authUser || 'streamforge@localhost') } });
    else if (!enabled) updateShared({ smtp: null });
    return;
  }
  // The shared parts of people's own notifications.
  if (agent === 'telegram' && typeof o.botAPI === 'string' && o.botAPI) updateShared({ telegramBotToken: o.botAPI });
  if (agent === 'pushover' && typeof o.accessToken === 'string' && o.accessToken) updateShared({ pushoverAppToken: o.accessToken });
  const ch = toChannel(agent, o)!;
  const cur = channelOf(agent);
  const complete = Object.values(ch.config).some(Boolean) || agent === 'webpush';
  if (!complete && !enabled) {
    if (cur) removeChannel(cur.id);
    return;
  }
  const saved = saveChannel({ id: cur?.id, type: ch.type, name: `Seerr API: ${agent}`, enabled, events: eventsFrom(types), config: ch.config });
  setExtra('agentChannels', { ...extra<Record<string, string>>('agentChannels', {}), [agent]: saved.id });
  audit(actor(req), `[notify] ${agent} notifications changed through the Seerr API`);
}

for (const agent of AGENTS) {
  r.get(`/notifications/${agent}`, h(() => fromChannel(agent)));
  r.post(`/notifications/${agent}`, h(async (req) => {
    await saveAgent(req, agent, (req.body ?? {}) as Record<string, unknown>);
    return fromChannel(agent);
  }));
  r.post(`/notifications/${agent}/test`, h(async (req) => {
    const o = ((req.body ?? {}) as { options?: Record<string, unknown> }).options ?? {};
    if (agent === 'email') {
      const to = req.su!.row.email;
      if (!to) throw new HttpError(500, 'Add an email address to your profile first.');
      const { sendMail } = await import('../services/personal.js');
      await sendMail(to, 'StreamForge test notification', 'If you can read this, email notifications are working.');
      return undefined;
    }
    const ch = toChannel(agent, o)!;
    // Blank secrets mean "the saved one".
    const saved = channelOf(agent)?.config ?? {};
    const config = Object.fromEntries(Object.entries(ch.config).map(([k, v]) => [k, v || saved[k] || ''])) as ChannelConfig;
    await testConfig(ch.type, config).catch((err: Error) => {
      throw new HttpError(500, `Failed to send ${agent} notification: ${err.message}`);
    });
    return undefined;
  }));
}

/* ------------------------------ discover sliders ------------------------------ */

export interface Slider {
  id: number;
  type: number;
  order: number;
  isBuiltIn: boolean;
  enabled: boolean;
  title?: string | null;
  data?: string | null;
}
const DEFAULT_SLIDERS: Slider[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((type, n) => ({ id: n + 1, type, order: n, isBuiltIn: true, enabled: true, title: null, data: null }));
export const sliders = () => extra<Slider[]>('sliders', DEFAULT_SLIDERS);

// Custom sliders of these kinds also become StreamForge Discover rows.
const ROW_OF: Record<number, (data: string) => Pick<CustomRow, 'type' | 'filters'> | undefined> = {
  13: (d) => ({ type: 'movie', filters: { keyword: Number(d.split(',')[0]) || undefined } }),
  14: (d) => ({ type: 'movie', filters: { genre: Number(d.split(',')[0]) || undefined } }),
  15: (d) => ({ type: 'tv', filters: { keyword: Number(d.split(',')[0]) || undefined } }),
  16: (d) => ({ type: 'tv', filters: { genre: Number(d.split(',')[0]) || undefined } }),
  18: (d) => ({ type: 'movie', filters: { company: Number(d) || undefined } }),
  19: (d) => ({ type: 'tv', filters: { network: Number(d) || undefined } }),
};
function saveSliders(list: Slider[]) {
  setExtra('sliders', list);
  const rows = customRows().filter((x) => !x.id.startsWith('seerr-slider-'));
  for (const s of list) {
    if (s.isBuiltIn || !s.enabled || !s.data || !s.title) continue;
    const row = ROW_OF[s.type]?.(s.data);
    if (row && Object.values(row.filters).some((v) => v !== undefined)) rows.push({ id: `seerr-slider-${s.id}`, name: s.title.slice(0, 60), ...row });
  }
  saveCustomRows(rows);
  return list;
}

export const slidersRoutes = Router();
slidersRoutes.get('/settings/discover', need(), h(() => [...sliders()].sort((a, b) => a.order - b.order).map((s) => ({ ...s, createdAt: null, updatedAt: null }))));
r.post('/discover', h((req) => {
  const body = Array.isArray(req.body) ? (req.body as Partial<Slider>[]) : [];
  const cur = sliders();
  const next = body.map((b, n) => {
    const hit = cur.find((s) => s.id === b.id);
    return { ...(hit ?? { id: Math.max(0, ...cur.map((x) => x.id)) + n + 1, isBuiltIn: false, type: Number(b.type) || 13 }), enabled: b.enabled !== false, order: n, title: hit?.isBuiltIn ? null : (b.title ?? hit?.title ?? null), data: hit?.isBuiltIn ? null : (b.data ?? hit?.data ?? null) } as Slider;
  });
  return saveSliders(next.length ? next : cur);
}));
r.put('/discover/:sliderId', h((req) => {
  const id = int(req.params.sliderId, 'slider');
  const cur = sliders();
  const s = cur.find((x) => x.id === id);
  if (!s) throw new HttpError(404, 'Slider not found or cannot be edited');
  const b = (req.body ?? {}) as Partial<Slider>;
  const next = { ...s, ...(s.isBuiltIn ? {} : { title: b.title ?? s.title, data: b.data ?? s.data, type: Number(b.type) || s.type }), enabled: b.enabled ?? s.enabled };
  saveSliders(cur.map((x) => (x.id === id ? next : x)));
  return next;
}));
r.delete('/discover/:sliderId', h((req) => {
  const id = int(req.params.sliderId, 'slider');
  const s = sliders().find((x) => x.id === id);
  if (!s || s.isBuiltIn) throw new HttpError(404, 'Slider not found or cannot be deleted');
  saveSliders(sliders().filter((x) => x.id !== id));
  return s;
}));
r.post('/discover/add', h((req) => {
  const b = z.object({ title: z.string().min(1).max(60), type: z.coerce.number().int().min(1).max(30), data: z.string().max(500) }).passthrough().safeParse(req.body ?? {});
  if (!b.success) throw new HttpError(400, 'A slider needs a title, type and data.');
  const cur = sliders();
  const s: Slider = { id: Math.max(0, ...cur.map((x) => x.id)) + 1, type: b.data.type, order: cur.length, isBuiltIn: false, enabled: true, title: b.data.title, data: b.data.data };
  saveSliders([...cur, s]);
  return s;
}));
r.get('/discover/reset', h(() => {
  saveSliders(DEFAULT_SLIDERS);
  return undefined;
}));

/* Pushover sounds: any signed-in person can ask (Seerr allows it for the user settings page). */
slidersRoutes.get('/settings/notifications/pushover/sounds', need(), h(async (req) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!/^[A-Za-z0-9]{20,40}$/.test(token)) throw new HttpError(500, 'Unable to retrieve Pushover sounds.');
  const res = await requestJson<{ sounds: Record<string, string> }>(buildUrl('https://api.pushover.net', '/1/sounds.json', { token }), { service: 'notify' }).catch(() => {
    throw new HttpError(500, 'Unable to retrieve Pushover sounds.');
  });
  return Object.entries(res.sounds).map(([name, description]) => ({ name, description }));
}));

