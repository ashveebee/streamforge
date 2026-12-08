import { db, readPref, writePref } from '../lib/db.js';
import { cache } from '../lib/cache.js';
import { HttpError } from '../lib/handle.js';
import { audit } from '../lib/audit.js';
import { isConfigured, serviceSettings, setEnabled } from '../settings.js';
import { arrInstance, arrInstances, type ArrInstance, type ArrKind } from './instances.js';
import { addOptions } from './arrAdd.js';
import { arrQueue } from './arr.js';
import { forgetMainLibraryItems, idKeys, mainLibraryItems, mediaReady } from './mainServer.js';
import { serverApiKey } from './jellyfin.js';
import { emit } from './notify.js';
import { notifyUser } from './personal.js';
import { seerr, seerrClient } from './seerr.js';
import { tmdb, tmdbReady } from './tmdb.js';

/*
 * StreamForge's own requests: people ask for a movie or series, an admin
 * approves (or a rule does), and StreamForge adds it to Sonarr or Radarr and
 * follows it until it's ready to watch, then tells the person who asked.
 *
 * Statuses: pending → approved → available, or declined / failed. While an
 * approved request downloads, its progress comes from Sonarr/Radarr's queue.
 *
 * Policy (Settings → Requests): who is approved straight away, quotas, which
 * instance requests go to (and 4K ones), and who may ask for 4K.
 */

export type RequestType = 'movie' | 'tv';
export type RequestStatus = 'pending' | 'approved' | 'declined' | 'failed' | 'available';

interface Row {
  id: number;
  type: RequestType;
  tmdb_id: number;
  tvdb_id: number | null;
  title: string;
  year: number | null;
  poster: string | null;
  backdrop: string | null;
  seasons: string;
  is4k: number;
  status: RequestStatus;
  user_id: string;
  user_name: string;
  created_at: number;
  decided_at: number | null;
  decided_by: string | null;
  reason: string | null;
  instance: string | null;
  arr_id: number | null;
  error: string | null;
  available_at: number | null;
  imported_from: string | null;
  /** Chosen when requesting or approving; otherwise the instance's remembered default is used. */
  profile_id: number | null;
  profile_name: string | null;
  root_folder: string | null;
  /** Tags added in Sonarr/Radarr (from a routing rule), as a JSON list of labels. */
  tags: string | null;
  /** The routing rule that sent it where it went. */
  route: string | null;
}

export interface Requester {
  id: string;
  name: string;
  isAdmin: boolean;
}

/* -------------------------------- settings -------------------------------- */

export type Who = 'admins' | 'trusted' | 'everyone';

export interface RequestSettings {
  /** auto: on when Seerr isn't connected (and Sonarr or Radarr is). */
  mode: 'auto' | 'on' | 'off';
  /** Who is approved straight away. Admins always are. */
  autoApprove: Who;
  /** Who may ask for 4K (when a 4K instance is chosen). */
  allow4k: Who | 'none';
  /** People (media server user ids) who skip quotas and count as trusted. */
  trusted: string[];
  /** Per person, over `days`: movies, and seasons of series. 0 = no limit. */
  quota: { movies: number; seasons: number; days: number };
  /** Instance ids requests go to; empty = the primary one. */
  routing: { radarr?: string; sonarr?: string; radarr4k?: string; sonarr4k?: string };
  /** Who may choose the instance, quality profile and root folder when requesting. Admins always can when approving. */
  chooseOptions: Who;
  /** Series can be approved straight away for different people than movies; unset = same as `autoApprove`. */
  autoApproveSeries?: Who;
  /** Rules that send matching requests somewhere else (anime to the anime Sonarr, kids' films to /kids, …). First match wins. */
  rules: RouteRule[];
  /** Per-person overrides of the settings above. */
  people: Record<string, PersonOverrides>;
  /** Titles that can't be requested (and are hidden from Discover). */
  blocklist: { type: RequestType; tmdbId: number; title: string; at?: number; by?: string }[];
  /** When a request counts as available: once Sonarr/Radarr have the files, or once the media server shows it. */
  availableWhen: 'files' | 'library';
}

export interface RouteRule {
  id: string;
  name: string;
  type: RequestType | 'any';
  /** Any of these genres (as Sonarr/Radarr name them). */
  genres: string[];
  /** Any of these TMDB keywords (needs a TMDB key). */
  keywords: string[];
  /** Any of these original languages (e.g. Japanese). */
  languages: string[];
  /** Only 4K requests, only normal ones, or both. */
  is4k?: boolean;
  target: { instance?: string; profileId?: number; rootFolder?: string; tags?: string[] };
  /** Only for these people (StreamForge user ids); everyone when empty. */
  users?: string[];
}

export interface PersonOverrides {
  /** Can't make requests at all. */
  blocked?: boolean;
  /** What's approved straight away for them. */
  autoApprove?: 'none' | 'movies' | 'tv' | 'both';
  allow4k?: boolean;
  choose?: boolean;
  /** Their own quota (0 = no limit), instead of everyone's. */
  quota?: { movies: number; seasons: number };
}

const PREF = 'requestSettings';
const DEFAULTS: RequestSettings = {
  mode: 'auto',
  autoApprove: 'admins',
  allow4k: 'none',
  trusted: [],
  quota: { movies: 0, seasons: 0, days: 7 },
  routing: {},
  chooseOptions: 'everyone',
  rules: [],
  people: {},
  blocklist: [],
  availableWhen: 'library',
};

export function requestSettings(): RequestSettings {
  const s = readPref<Partial<RequestSettings>>(PREF, {});
  return { ...DEFAULTS, ...s, quota: { ...DEFAULTS.quota, ...s.quota }, routing: { ...DEFAULTS.routing, ...s.routing }, trusted: s.trusted ?? [], rules: s.rules ?? [], people: s.people ?? {}, blocklist: s.blocklist ?? [] };
}

export function updateRequestSettings(patch: Partial<RequestSettings>) {
  const next = { ...requestSettings(), ...patch };
  writePref(PREF, next);
  return next;
}

/**
 * Only one request system is on at a time. StreamForge's own: "Always" mode,
 * with Seerr switched off. Seerr: switched on, with StreamForge's own off.
 * Silo's own (on Silo) or none: both off.
 */
export type RequestSystem = 'streamforge' | 'seerr' | 'silo' | 'none';
export function setRequestSystem(system: RequestSystem) {
  if (system === 'seerr') {
    if (!serviceSettings('seerr')) throw new HttpError(400, 'Connect Seerr first: add its address and API key under Settings → Requests → Seerr.');
    setEnabled('seerr', true);
  } else setEnabled('seerr', false);
  updateRequestSettings({ mode: system === 'streamforge' ? 'on' : 'off' });
}

/** Seerr was switched on (or its details saved): it becomes the request system. */
export function seerrTurnedOn() {
  if (requestSettings().mode !== 'off') updateRequestSettings({ mode: 'off' });
}

/** Whether StreamForge's own requests are in use (the request source decides between this, Silo and Seerr). */
export function ownRequestsOn() {
  const s = requestSettings();
  if (s.mode === 'off') return false;
  if (s.mode === 'on') return arrInstances().length > 0;
  return !isConfigured('seerr') && arrInstances().length > 0;
}

const allowed = (who: Who | 'none', u: Requester, trusted: string[]) =>
  who === 'none' ? u.isAdmin : u.isAdmin || who === 'everyone' || (who === 'trusted' && trusted.includes(u.id));

function instanceFor(kind: ArrKind, is4k: boolean): ArrInstance | undefined {
  const r = requestSettings().routing;
  const id = is4k ? (kind === 'radarr' ? r.radarr4k : r.sonarr4k) : kind === 'radarr' ? r.radarr : r.sonarr;
  if (is4k && !id) return undefined;
  return arrInstance(kind, id || undefined) ?? (is4k ? undefined : arrInstance(kind));
}

const override = (u: Requester) => requestSettings().people[u.id] ?? {};

export const canChoose = (u: Requester) => {
  const s = requestSettings();
  const o = override(u);
  return u.isAdmin || (o.choose ?? allowed(s.chooseOptions, u, s.trusted));
};

/** Whether a request of this kind from this person is approved straight away. */
export function autoApproves(u: Requester, type: RequestType) {
  if (u.isAdmin) return true;
  const s = requestSettings();
  const o = override(u).autoApprove;
  if (o) return o === 'both' || o === type || (o === 'movies' && type === 'movie');
  return allowed(type === 'tv' ? (s.autoApproveSeries ?? s.autoApprove) : s.autoApprove, u, s.trusted);
}

export const isBlocked = (type: RequestType, tmdbId: number) => requestSettings().blocklist.some((b) => b.type === type && b.tmdbId === tmdbId);
export const blockedKeys = () => new Set(requestSettings().blocklist.map((b) => `${b.type}:${b.tmdbId}`));

export function setBlocked(item: { type: RequestType; tmdbId: number; title: string; by?: string }, blocked: boolean) {
  const s = requestSettings();
  const rest = s.blocklist.filter((b) => !(b.type === item.type && b.tmdbId === item.tmdbId));
  return updateRequestSettings({ blocklist: blocked ? [...rest, { type: item.type, tmdbId: item.tmdbId, title: item.title.slice(0, 200), at: Date.now(), by: item.by }] : rest }).blocklist;
}

export interface Choices {
  instance?: string;
  profileId?: number;
  rootFolder?: string;
}

/** What can be chosen for a request: instances of the right kind, and each one's profiles and root folders. */
export async function requestOptions(type: RequestType, is4k: boolean, instanceId?: string) {
  const kind: ArrKind = type === 'movie' ? 'radarr' : 'sonarr';
  const routed = instanceFor(kind, is4k);
  const inst = (instanceId && arrInstance(kind, instanceId)) || routed;
  if (!inst) throw new HttpError(404, `${kind === 'radarr' ? 'Radarr' : 'Sonarr'} isn’t connected`, 'not_configured');
  const o = await addOptions(kind, inst.id);
  return {
    instances: arrInstances(kind).map((i) => ({ id: i.id, name: i.name })),
    instance: inst.id,
    profiles: o.profiles,
    roots: o.roots,
    defaults: { profileId: o.defaults.qualityProfileId, rootFolder: o.defaults.rootFolderPath },
  };
}

/** Checks chosen options against the instance, so a request can't point at a profile or folder that isn't there. */
async function resolveChoices(type: RequestType, is4k: boolean, c: Choices) {
  const kind: ArrKind = type === 'movie' ? 'radarr' : 'sonarr';
  const inst = c.instance ? arrInstance(kind, c.instance) : instanceFor(kind, is4k);
  if (!inst) throw new HttpError(400, 'Pick a Sonarr or Radarr instance of the right kind.');
  const o = await addOptions(kind, inst.id);
  const profile = c.profileId !== undefined ? o.profiles.find((p) => p.id === c.profileId) : undefined;
  if (c.profileId !== undefined && !profile) throw new HttpError(400, `${inst.name} has no such quality profile.`);
  if (c.rootFolder !== undefined && !o.roots.some((r) => r.path === c.rootFolder)) throw new HttpError(400, `${inst.name} has no such root folder.`);
  return { inst, profileId: profile?.id ?? null, profileName: profile?.name ?? null, rootFolder: c.rootFolder ?? null };
}

export const can4k = (u: Requester, type: RequestType) => {
  const s = requestSettings();
  const o = override(u).allow4k;
  return (u.isAdmin || (o ?? allowed(s.allow4k, u, s.trusted))) && !!instanceFor(type === 'movie' ? 'radarr' : 'sonarr', true);
};

/* ---------------------------------- rows ---------------------------------- */

const select = (where = '', ...args: (string | number)[]) => db.prepare(`SELECT * FROM requests ${where}`).all(...args) as unknown as Row[];
const one = (id: number) => db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Row | undefined;
/** Raw rows, for the requests API for apps. */
export type RequestRow = Row;
export const requestRow = one;
export const requestRows = select;
export const seasonsOfRow = (r: Row) => seasonsOf(r);
/** How an approved request's download is going (from the tracker). */
export const requestProgress = (id: number) => progress.get(id);
const seasonsOf = (r: Row) => JSON.parse(r.seasons) as number[];

function update(id: number, patch: Partial<Row>) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  db.prepare(`UPDATE requests SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => (patch as Record<string, string | number | null>)[k] ?? null), id);
  cache.delete('requests:');
}

/* --------------------------------- metadata -------------------------------- */

interface Lookup {
  title: string;
  year?: number;
  tvdbId?: number;
  tmdbId?: number;
  images?: { coverType: string; remoteUrl?: string }[];
  remotePoster?: string;
  seasons?: { seasonNumber: number; monitored?: boolean }[];
  genres?: string[];
  originalLanguage?: { name?: string };
}

/** TMDB keywords for a title (for routing rules), when a TMDB key is set. */
async function keywordsOf(type: RequestType, tmdbId: number): Promise<string[]> {
  if (!tmdbReady()) return [];
  return cache
    .get(`requests:keywords:${type}:${tmdbId}`, 24 * 3600_000, async () => {
      const r = await tmdb<{ keywords?: { name: string }[]; results?: { name: string }[] }>(`/${type}/${tmdbId}/keywords`);
      return (r.keywords ?? r.results ?? []).map((k) => k.name.toLowerCase());
    })
    .catch(() => []);
}

/** The first routing rule a title matches. */
export async function matchRule(type: RequestType, tmdbId: number, meta: Lookup, is4k: boolean, userId?: string) {
  const rules = requestSettings().rules.filter((r) => (r.type === 'any' || r.type === type) && (r.is4k === undefined || r.is4k === is4k) && (!r.users?.length || (!!userId && r.users.includes(userId))));
  if (!rules.length) return undefined;
  const genres = new Set((meta.genres ?? []).map((g) => g.toLowerCase()));
  const lang = meta.originalLanguage?.name?.toLowerCase();
  const kw = rules.some((r) => r.keywords.length) ? new Set(await keywordsOf(type, tmdbId)) : new Set<string>();
  return rules.find((r) => {
    const g = !r.genres.length || r.genres.some((x) => genres.has(x.toLowerCase()));
    const l = !r.languages.length || (!!lang && r.languages.some((x) => x.toLowerCase() === lang));
    const k = !r.keywords.length || r.keywords.some((x) => kw.has(x.toLowerCase()));
    return g && l && k && (r.genres.length || r.languages.length || r.keywords.length || r.users?.length);
  });
}

/** Title, artwork and seasons from Sonarr/Radarr's own lookup (no TMDB key needed). */
async function lookup(type: RequestType, tmdbId: number, tvdbId?: number): Promise<Lookup> {
  const inst = arrInstance(type === 'movie' ? 'radarr' : 'sonarr');
  if (!inst) throw new HttpError(404, type === 'movie' ? 'Radarr isn’t connected' : 'Sonarr isn’t connected', 'not_configured');
  return cache.get(`requests:lookup:${type}:${tmdbId}:${tvdbId ?? ''}`, 6 * 3600_000, async () => {
    if (type === 'movie') return inst.client.get<Lookup>('/api/v3/movie/lookup/tmdb', { tmdbId });
    const found = await inst.client.get<Lookup[]>('/api/v3/series/lookup', { term: tvdbId ? `tvdb:${tvdbId}` : `tmdb:${tmdbId}` });
    const hit = found.find((s) => (tvdbId ? s.tvdbId === tvdbId : s.tmdbId === tmdbId)) ?? found[0];
    if (!hit) throw new HttpError(404, 'Sonarr couldn’t find this series');
    return hit;
  });
}

const image = (l: Lookup, type: string) => l.images?.find((i) => i.coverType === type)?.remoteUrl ?? (type === 'poster' ? l.remotePoster : undefined);

/* ------------------------------ what's wanted ------------------------------ */

interface ArrMovie {
  id: number;
  tmdbId: number;
  imdbId?: string;
  hasFile?: boolean;
  monitored?: boolean;
}
interface ArrSeries {
  id: number;
  tvdbId?: number;
  imdbId?: string;
  tmdbId?: number;
  monitored?: boolean;
  seasons: { seasonNumber: number; monitored: boolean; statistics?: { episodeFileCount: number; episodeCount: number; totalEpisodeCount: number } }[];
}

async function findMovie(inst: ArrInstance, tmdbId: number) {
  return (await inst.client.get<ArrMovie[]>('/api/v3/movie', { tmdbId }).catch(() => [] as ArrMovie[])).find((m) => m.tmdbId === tmdbId);
}
async function findSeries(inst: ArrInstance, tmdbId: number, tvdbId?: number) {
  const all = await cache.get(`${inst.id}:series`, 60_000, () => inst.client.get<ArrSeries[]>('/api/v3/series'));
  return all.find((s) => (tvdbId && s.tvdbId === tvdbId) || s.tmdbId === tmdbId);
}

/** Open requests (not declined/failed) for a title. */
function openFor(type: RequestType, tmdbId: number, is4k: boolean) {
  return select("WHERE type = ? AND tmdb_id = ? AND is4k = ? AND status IN ('pending', 'approved')", type, tmdbId, is4k ? 1 : 0);
}

/* --------------------------------- quotas --------------------------------- */

export function quotaFor(u: Requester) {
  const s = requestSettings();
  const since = Date.now() - s.quota.days * 86_400_000;
  const mine = select("WHERE user_id = ? AND created_at >= ? AND status NOT IN ('declined', 'failed')", u.id, since);
  const movies = mine.filter((r) => r.type === 'movie').length;
  const seasons = mine.filter((r) => r.type === 'tv').reduce((a, r) => a + Math.max(1, seasonsOf(r).length), 0);
  const own = override(u).quota;
  // Someone's own quota wins; otherwise admins and trusted people have none.
  const exempt = !own && (u.isAdmin || s.trusted.includes(u.id));
  return {
    exempt,
    days: s.quota.days,
    movies: { used: movies, limit: own ? own.movies : exempt ? 0 : s.quota.movies },
    seasons: { used: seasons, limit: own ? own.seasons : exempt ? 0 : s.quota.seasons },
  };
}

/* --------------------------------- create --------------------------------- */

export async function createRequest(u: Requester, input: { type: RequestType; tmdbId: number; tvdbId?: number; seasons?: number[]; is4k?: boolean; choices?: Choices }) {
  const kind: ArrKind = input.type === 'movie' ? 'radarr' : 'sonarr';
  const is4k = !!input.is4k;
  if (is4k && !can4k(u, input.type)) throw new HttpError(403, 'You can’t request 4K here.', 'forbidden');
  if (override(u).blocked) throw new HttpError(403, 'Your account can’t make requests right now.', 'forbidden');
  if (isBlocked(input.type, input.tmdbId)) throw new HttpError(403, 'This title can’t be requested.', 'blocked');
  const chosen = input.choices && (input.choices.instance || input.choices.profileId !== undefined || input.choices.rootFolder) ? input.choices : undefined;
  if (chosen && !canChoose(u)) throw new HttpError(403, 'You can’t choose the quality profile here.', 'forbidden');
  const meta = await lookup(input.type, input.tmdbId, input.tvdbId);
  // A routing rule applies when nothing was chosen by hand.
  const rule = chosen ? undefined : await matchRule(input.type, input.tmdbId, meta, is4k, u.id);
  const choice = chosen ? await resolveChoices(input.type, is4k, chosen) : rule ? await resolveChoices(input.type, is4k, rule.target).catch(() => undefined) : undefined;
  const inst = choice?.inst ?? instanceFor(kind, is4k);
  if (!inst) throw new HttpError(404, `${kind === 'radarr' ? 'Radarr' : 'Sonarr'} isn’t connected`, 'not_configured');
  const tvdbId = input.tvdbId ?? meta.tvdbId;

  let seasons: number[] = [];
  if (input.type === 'movie') {
    const m = await findMovie(inst, input.tmdbId);
    if (m?.hasFile) throw new HttpError(409, `${meta.title} is already available.`);
    if (m?.monitored) throw new HttpError(409, `${meta.title} is already wanted in ${inst.name}.`);
    if (openFor('movie', input.tmdbId, is4k).length) throw new HttpError(409, `${meta.title} has already been requested.`);
  } else {
    const all = (meta.seasons ?? []).map((x) => x.seasonNumber).filter((n) => n > 0);
    const series = await findSeries(inst, input.tmdbId, tvdbId);
    const taken = new Set<number>();
    for (const x of series?.seasons ?? []) if (x.monitored || (x.statistics && x.statistics.episodeCount > 0 && x.statistics.episodeFileCount >= x.statistics.episodeCount)) taken.add(x.seasonNumber);
    for (const r of openFor('tv', input.tmdbId, is4k)) for (const n of seasonsOf(r)) taken.add(n);
    const wanted = input.seasons?.length ? input.seasons.filter((n) => all.includes(n)) : all;
    seasons = wanted.filter((n) => !taken.has(n)).sort((a, b) => a - b);
    if (!seasons.length) throw new HttpError(409, input.seasons?.length ? 'Those seasons are already available or requested.' : 'Every season is already available or requested.');
  }

  // Quotas: movies per period, and seasons of series per period.
  const q = quotaFor(u);
  if (input.type === 'movie' && q.movies.limit && q.movies.used >= q.movies.limit)
    throw new HttpError(429, `You’ve used your ${q.movies.limit} movie request${q.movies.limit === 1 ? '' : 's'} for the last ${q.days} days.`, 'quota');
  if (input.type === 'tv' && q.seasons.limit && q.seasons.used + seasons.length > q.seasons.limit)
    throw new HttpError(429, `That’s more than your ${q.seasons.limit} season${q.seasons.limit === 1 ? '' : 's'} for the last ${q.days} days (${q.seasons.used} used).`, 'quota');

  const r = db
    .prepare('INSERT INTO requests (type, tmdb_id, tvdb_id, title, year, poster, backdrop, seasons, is4k, status, user_id, user_name, created_at, instance, profile_id, profile_name, root_folder, tags, route) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      input.type,
      input.tmdbId,
      tvdbId ?? null,
      meta.title,
      meta.year ?? null,
      image(meta, 'poster') ?? null,
      image(meta, 'fanart') ?? null,
      JSON.stringify(seasons),
      is4k ? 1 : 0,
      'pending',
      u.id,
      u.name,
      Date.now(),
      inst.id,
      choice?.profileId ?? null,
      choice?.profileName ?? null,
      choice?.rootFolder ?? null,
      rule?.target.tags?.length ? JSON.stringify(rule.target.tags) : null,
      rule?.name ?? null,
    );
  const id = Number(r.lastInsertRowid);
  cache.delete('requests:');

  if (autoApproves(u, input.type)) {
    await approve(id, { name: u.name, auto: true });
  } else {
    emit('request_pending', {
      title: `New request: ${meta.title}${meta.year ? ` (${meta.year})` : ''}`,
      message: `${u.name} requested this ${input.type === 'tv' ? `series (season ${seasons.join(', ')})` : 'movie'}${is4k ? ' in 4K' : ''}.`,
      url: '/requests',
      request: { id: String(id) },
    });
  }
  const row = one(id)!;
  return { ok: true, requestId: id, status: row.status === 'pending' ? 1 : 2, asSelf: true, request: await present(row) };
}

/* ---------------------------- approve / decline ---------------------------- */

/** Sonarr/Radarr tag ids for labels, creating any that don't exist yet. */
async function tagIds(inst: ArrInstance, labels: string[]) {
  const have = await inst.client.get<{ id: number; label: string }[]>('/api/v3/tag');
  const out: number[] = [];
  for (const label of labels.map((l) => l.trim().toLowerCase()).filter(Boolean)) {
    const hit = have.find((t) => t.label.toLowerCase() === label);
    out.push(hit ? hit.id : (await inst.client.post<{ id: number }>('/api/v3/tag', { label })).id);
  }
  return out;
}

/** Sends a request to Sonarr or Radarr: adds the title (or monitors it, if it's there) and searches. */
async function send(r: Row): Promise<{ instance: string; arrId: number }> {
  const kind: ArrKind = r.type === 'movie' ? 'radarr' : 'sonarr';
  const inst = arrInstance(kind, r.instance ?? undefined) ?? instanceFor(kind, !!r.is4k);
  if (!inst) throw new Error(`${kind === 'radarr' ? 'Radarr' : 'Sonarr'} isn’t connected`);
  const c = inst.client;
  const opts = await addOptions(kind, inst.id);
  // The profile and folder chosen for this request, else the ones last used for this instance.
  const d = { ...opts.defaults, qualityProfileId: r.profile_id ?? opts.defaults.qualityProfileId, rootFolderPath: r.root_folder ?? opts.defaults.rootFolderPath };
  if (!d.qualityProfileId || !d.rootFolderPath) throw new Error(`Set up a quality profile and root folder in ${inst.name} first`);
  const tags = r.tags ? await tagIds(inst, JSON.parse(r.tags) as string[]) : [];

  if (r.type === 'movie') {
    const existing = await findMovie(inst, r.tmdb_id);
    if (existing) {
      const full = await c.get<Record<string, unknown>>(`/api/v3/movie/${existing.id}`);
      await c.put(`/api/v3/movie/${existing.id}`, { ...full, monitored: true });
      await c.post('/api/v3/command', { name: 'MoviesSearch', movieIds: [existing.id] });
      return { instance: inst.id, arrId: existing.id };
    }
    const movie = await c.get<Record<string, unknown>>('/api/v3/movie/lookup/tmdb', { tmdbId: r.tmdb_id });
    const res = await c.post<{ id: number }>('/api/v3/movie', {
      ...movie,
      qualityProfileId: d.qualityProfileId,
      rootFolderPath: d.rootFolderPath,
      monitored: true,
      minimumAvailability: d.minimumAvailability ?? 'released',
      tags,
      addOptions: { searchForMovie: true },
    });
    cache.delete(`${inst.id}:`);
    return { instance: inst.id, arrId: res.id };
  }

  const seasons = seasonsOf(r);
  const existing = await findSeries(inst, r.tmdb_id, r.tvdb_id ?? undefined);
  if (existing) {
    const full = await c.get<ArrSeries & Record<string, unknown>>(`/api/v3/series/${existing.id}`);
    await c.put(`/api/v3/series/${existing.id}`, { ...full, monitored: true, seasons: full.seasons.map((x) => ({ ...x, monitored: x.monitored || seasons.includes(x.seasonNumber) })) });
    for (const n of seasons) await c.post('/api/v3/command', { name: 'SeasonSearch', seriesId: existing.id, seasonNumber: n });
    cache.delete(`${inst.id}:`);
    return { instance: inst.id, arrId: existing.id };
  }
  const meta = await lookup('tv', r.tmdb_id, r.tvdb_id ?? undefined);
  const res = await c.post<{ id: number }>('/api/v3/series', {
    ...meta,
    qualityProfileId: d.qualityProfileId,
    rootFolderPath: d.rootFolderPath,
    monitored: true,
    seasonFolder: true,
    tags,
    // Only the requested seasons are monitored; Sonarr then searches for those.
    seasons: (meta.seasons ?? []).map((x) => ({ seasonNumber: x.seasonNumber, monitored: seasons.includes(x.seasonNumber) })),
    addOptions: { ignoreEpisodesWithFiles: true, searchForMissingEpisodes: true },
  });
  cache.delete(`${inst.id}:`);
  return { instance: inst.id, arrId: res.id };
}

/** Approves a request; an admin can change the instance, quality profile and root folder while doing so. */
export async function approve(id: number, by: { name: string; auto?: boolean }, choices?: Choices) {
  const first = one(id);
  if (!first) throw new HttpError(404, 'That request no longer exists', 'not_found');
  if (first.status !== 'pending' && first.status !== 'failed') throw new HttpError(409, `That request is already ${first.status}.`);
  if (choices && (choices.instance || choices.profileId !== undefined || choices.rootFolder)) {
    const c = await resolveChoices(first.type, !!first.is4k, { instance: choices.instance ?? first.instance ?? undefined, ...choices });
    update(id, { instance: c.inst.id, profile_id: c.profileId ?? first.profile_id, profile_name: c.profileName ?? first.profile_name, root_folder: c.rootFolder ?? first.root_folder });
  }
  const r = one(id)!;
  update(id, { status: 'approved', decided_at: Date.now(), decided_by: by.auto ? `${by.name} (auto)` : by.name, error: null });
  try {
    const sent = await send(r);
    update(id, { instance: sent.instance, arr_id: sent.arrId });
  } catch (err) {
    const msg = (err as Error).message.replace(/^HTTP \d+ /, '').slice(0, 300);
    update(id, { status: 'failed', error: msg });
    if (!by.auto) throw new HttpError(502, `Approved, but sending it failed: ${msg}`);
  }
  void track().catch(() => undefined);
}

export async function decline(id: number, by: string, reason?: string) {
  const r = one(id);
  if (!r) throw new HttpError(404, 'That request no longer exists', 'not_found');
  if (r.status !== 'pending' && r.status !== 'failed') throw new HttpError(409, `That request is already ${r.status}.`);
  update(id, { status: 'declined', decided_at: Date.now(), decided_by: by, reason: reason?.slice(0, 300) ?? null });
  void notifyUser(r.user_id, 'declined', { title: `Request declined: ${r.title}`, message: reason ? `Reason: ${reason}` : 'An admin declined your request.', url: `/media/${r.type}/${r.tmdb_id}` });
}

/** Changing the seasons of a waiting series request (its requester or an admin). */
export async function editRequest(id: number, u: Requester, input: { seasons: number[] }) {
  const r = one(id);
  if (!r) throw new HttpError(404, 'That request no longer exists', 'not_found');
  if (r.user_id !== u.id && !u.isAdmin) throw new HttpError(403, 'That isn’t your request', 'forbidden');
  if (r.status !== 'pending') throw new HttpError(409, 'Only waiting requests can be changed.');
  if (r.type !== 'tv') throw new HttpError(400, 'Only series requests have seasons to change.');
  const kind: ArrKind = 'sonarr';
  const inst = arrInstance(kind, r.instance ?? undefined) ?? instanceFor(kind, !!r.is4k);
  if (!inst) throw new HttpError(404, 'Sonarr isn’t connected', 'not_configured');
  const meta = await lookup('tv', r.tmdb_id, r.tvdb_id ?? undefined);
  const all = (meta.seasons ?? []).map((x) => x.seasonNumber).filter((n) => n > 0);
  const series = await findSeries(inst, r.tmdb_id, r.tvdb_id ?? undefined);
  const taken = new Set<number>();
  for (const x of series?.seasons ?? []) if (x.monitored) taken.add(x.seasonNumber);
  for (const o of openFor('tv', r.tmdb_id, !!r.is4k)) if (o.id !== id) for (const n of seasonsOf(o)) taken.add(n);
  const seasons = [...new Set(input.seasons)].filter((n) => all.includes(n) && !taken.has(n)).sort((a, b) => a - b);
  if (!seasons.length) throw new HttpError(400, 'Pick at least one season that isn’t already available or requested.');
  const q = quotaFor({ id: r.user_id, name: r.user_name, isAdmin: false });
  const before = Math.max(1, seasonsOf(r).length);
  if (!u.isAdmin && q.seasons.limit && q.seasons.used - before + seasons.length > q.seasons.limit) throw new HttpError(429, `That’s more than your ${q.seasons.limit} seasons for the last ${q.days} days.`, 'quota');
  update(id, { seasons: JSON.stringify(seasons) });
  return present(one(id)!);
}

/** Several titles at once (a whole collection). Each one is checked and requested on its own. */
export async function requestMany(u: Requester, items: { type: RequestType; tmdbId: number; title?: string }[]) {
  const results: { tmdbId: number; title?: string; ok: boolean; message?: string }[] = [];
  for (const i of items.slice(0, 50)) {
    try {
      const r = await createRequest(u, { type: i.type, tmdbId: i.tmdbId });
      results.push({ tmdbId: i.tmdbId, title: r.request.title, ok: true });
    } catch (err) {
      results.push({ tmdbId: i.tmdbId, title: i.title, ok: false, message: (err as Error).message });
      // Out of quota: the rest would fail the same way.
      if (err instanceof HttpError && err.code === 'quota') break;
    }
  }
  return { results, requested: results.filter((r) => r.ok).length };
}

/** People can cancel their own requests while they're still waiting. */
export function cancel(id: number, u: Requester) {
  const r = one(id);
  if (!r) throw new HttpError(404, 'That request no longer exists', 'not_found');
  if (r.user_id !== u.id && !u.isAdmin) throw new HttpError(403, 'That isn’t your request', 'forbidden');
  if (r.status !== 'pending') throw new HttpError(409, 'Only waiting requests can be cancelled.');
  db.prepare('DELETE FROM requests WHERE id = ?').run(id);
  cache.delete('requests:');
}

/* --------------------------------- tracking -------------------------------- */

interface Progress {
  phase: string;
  percent?: number;
  eta?: string;
  message?: string;
}
let progress = new Map<number, Progress>();

/**
 * Follows approved requests: whether the files are there yet (available),
 * and how the download is going. Tells the requester when it's ready.
 */
/**
 * What's on the media server, by `movie:tmdb:123` / `tv:tvdb:456` / `movie:imdb:tt…`,
 * for "available once it's in the library". Read fresh (not from the
 * 10-minute library cache) so a title shows as ready soon after the server adds it.
 * Undefined when it can't be read.
 */
async function libraryKeys(): Promise<Set<string> | undefined> {
  try {
    forgetMainLibraryItems();
    const items = await mainLibraryItems({ token: serverApiKey() ?? '', deviceId: 'streamforge-server', userId: '' });
    const keys = new Set<string>();
    for (const i of items) for (const k of idKeys(i)) keys.add(`${i.type === 'Movie' ? 'movie' : 'tv'}:${k}`);
    return keys;
  } catch {
    return undefined;
  }
}

/** Whether a request's title is in the library, by any id the media server and the *arr app share. */
const inLibrary = (library: Set<string>, type: RequestType, ids: { tmdb?: number; tvdb?: number | null; imdb?: string }) =>
  idKeys({ tmdb: ids.tmdb, tvdb: ids.tvdb ?? undefined, imdb: ids.imdb }).some((k) => library.has(`${type}:${k}`));

export async function track() {
  const open = select("WHERE status = 'approved'");
  if (!open.length) {
    progress = new Map();
    return;
  }
  // Only read when a request is waiting on it, and at most once a pass.
  const waitForLibrary = requestSettings().availableWhen === 'library' && mediaReady();
  let library: Promise<Set<string> | undefined> | undefined;
  const next = new Map<number, Progress>();
  const byInst = new Map<string, Row[]>();
  for (const r of open) if (r.instance) byInst.set(r.instance, [...(byInst.get(r.instance) ?? []), r]);
  for (const [instId, rows] of byInst) {
    const kind: ArrKind = rows[0]!.type === 'movie' ? 'radarr' : 'sonarr';
    const inst = arrInstance(kind, instId);
    if (!inst) continue;
    const queue = await arrQueue(inst).catch(() => ({ total: 0, items: [] }));
    for (const r of rows) {
      let done = false;
      let imdb: string | undefined;
      let tvdb: number | undefined = r.tvdb_id ?? undefined;
      if (r.type === 'movie') {
        const m = r.arr_id ? await inst.client.get<ArrMovie>(`/api/v3/movie/${r.arr_id}`).catch(() => undefined) : await findMovie(inst, r.tmdb_id);
        done = !!m?.hasFile;
        imdb = m?.imdbId || undefined;
      } else {
        const sr = r.arr_id ? await inst.client.get<ArrSeries>(`/api/v3/series/${r.arr_id}`).catch(() => undefined) : await findSeries(inst, r.tmdb_id, r.tvdb_id ?? undefined);
        imdb = sr?.imdbId || undefined;
        tvdb = tvdb ?? sr?.tvdbId;
        const wanted = seasonsOf(r);
        const st = (sr?.seasons ?? []).filter((x) => wanted.includes(x.seasonNumber));
        // Every requested season has all its aired episodes.
        done = st.length > 0 && st.every((x) => (x.statistics?.episodeCount ?? 0) > 0 && (x.statistics?.episodeFileCount ?? 0) >= (x.statistics?.episodeCount ?? 0));
        const have = st.reduce((a, x) => a + (x.statistics?.episodeFileCount ?? 0), 0);
        const of = st.reduce((a, x) => a + (x.statistics?.episodeCount ?? 0), 0);
        if (!done && have > 0) next.set(r.id, { phase: 'partial', percent: of ? Math.round((have / of) * 100) : undefined, message: `${have} of ${of} episodes` });
      }
      // Files are there; with "once it's in the library", wait for the media server to show it.
      const lib = done && waitForLibrary ? await (library ??= libraryKeys()) : undefined;
      if (lib && !inLibrary(lib, r.type, { tmdb: r.tmdb_id, tvdb, imdb })) {
        next.set(r.id, { phase: 'importing', percent: 100, message: 'Waiting for the media server to add it' });
        continue;
      }
      if (done) {
        update(r.id, { status: 'available', available_at: Date.now() });
        const what = r.type === 'tv' ? `${r.title} (season ${seasonsOf(r).join(', ')})` : `${r.title}${r.year ? ` (${r.year})` : ''}`;
        void notifyUser(r.user_id, 'ready', { title: `Ready to watch: ${what}`, message: 'Your request has been added to the library.', url: `/media/${r.type}/${r.tmdb_id}` });
        emit('request_available', { title: `Ready: ${what}`, message: `Requested by ${r.user_name}.`, url: `/media/${r.type}/${r.tmdb_id}` });
        continue;
      }
      const items = queue.items.filter((q) => q.tmdbId === r.tmdb_id);
      if (items.length) {
        const size = items.reduce((a, q) => a + q.size, 0);
        const left = items.reduce((a, q) => a + q.sizeLeft, 0);
        const bad = items.find((q) => q.trackedStatus === 'warning' || q.trackedStatus === 'error');
        const importing = items.some((q) => q.trackedState === 'importPending' || q.trackedState === 'importing');
        const etas = items.map((q) => q.estimatedCompletion).filter((x): x is string => !!x).sort();
        next.set(r.id, {
          phase: bad ? (bad.trackedState === 'importBlocked' ? 'import_blocked' : 'stalled') : importing ? 'importing' : items.some((q) => q.status === 'paused') ? 'paused' : 'downloading',
          percent: size ? Math.round(((size - left) / size) * 100) : undefined,
          eta: etas.at(-1),
          message: bad ? (bad.errorMessage ?? bad.warnings[0]) : undefined,
        });
      } else if (!next.has(r.id)) next.set(r.id, { phase: 'queued' });
    }
  }
  progress = next;
}

let timer: NodeJS.Timeout | undefined;
export function startRequestTracker() {
  if (timer) return;
  const tick = () => void track().catch((err) => console.warn(`[requests] tracking: ${(err as Error).message}`));
  tick();
  timer = setInterval(tick, 2 * 60_000);
  timer.unref();
}

/* ------------------------------- presenting -------------------------------- */

const SEERR_STATUS: Record<RequestStatus, 'pending' | 'approved' | 'declined' | 'failed' | 'completed'> = {
  pending: 'pending',
  approved: 'approved',
  declined: 'declined',
  failed: 'failed',
  available: 'completed',
};

/** A request in the shape the Requests page, widgets and your page use (shared with Seerr and Silo). */
export async function present(r: Row) {
  const p = progress.get(r.id);
  const inst = r.instance ? arrInstances().find((i) => i.id === r.instance) : undefined;
  return {
    id: r.id,
    type: r.type,
    tmdbId: r.tmdb_id,
    title: r.title,
    year: r.year ?? undefined,
    poster: r.poster ?? undefined,
    backdrop: r.backdrop ?? undefined,
    status: SEERR_STATUS[r.status],
    mediaStatus: r.status === 'available' ? 'available' : p?.phase === 'partial' ? 'partially available' : r.status === 'approved' ? 'processing' : r.status === 'pending' ? 'pending' : 'unknown',
    is4k: !!r.is4k,
    seasons: seasonsOf(r),
    requestedBy: r.user_name,
    requestedById: r.user_id,
    /** Quality profile chosen for it (none: the instance's default). */
    profile: r.profile_name ?? undefined,
    profileId: r.profile_id ?? undefined,
    route: r.route ?? undefined,
    instance: r.instance ?? undefined,
    modifiedBy: r.decided_by ?? undefined,
    createdAt: new Date(r.created_at).toISOString(),
    reason: r.reason ?? undefined,
    delivery:
      r.status === 'failed'
        ? { phase: 'failed', server: inst?.name, message: r.error ?? undefined }
        : r.status === 'approved'
          ? { phase: p?.phase === 'partial' ? 'downloading' : (p?.phase ?? 'queued'), server: inst?.name, percent: p?.percent, eta: p?.eta, message: p?.message }
          : undefined,
  };
}

const presentAll = (rows: Row[]) => Promise.all(rows.map(present));

export async function requestsOverview() {
  const all = select('ORDER BY id DESC LIMIT 1000');
  const by = (f: (r: Row) => boolean) => all.filter(f).length;
  return {
    counts: {
      total: all.length,
      movie: by((r) => r.type === 'movie'),
      tv: by((r) => r.type === 'tv'),
      pending: by((r) => r.status === 'pending'),
      approved: by((r) => r.status === 'approved'),
      declined: by((r) => r.status === 'declined'),
      processing: by((r) => r.status === 'approved' && !!progress.get(r.id) && progress.get(r.id)!.phase !== 'queued'),
      available: by((r) => r.status === 'available'),
      failed: by((r) => r.status === 'failed'),
    },
    recent: await presentAll(all.slice(0, 16)),
    pending: await presentAll(all.filter((r) => r.status === 'pending' || r.status === 'failed').slice(0, 24)),
  };
}

export async function requestsOf(userId: string, take = 30) {
  return { linked: true, requests: await presentAll(select('WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, take)) };
}

export async function pendingOwn() {
  return presentAll(select("WHERE status = 'pending' ORDER BY id DESC LIMIT 20"));
}

/** Requests for one title, for its page. */
export async function titleRequests(type: RequestType, tmdbId: number) {
  return presentAll(select('WHERE type = ? AND tmdb_id = ? ORDER BY id DESC LIMIT 20', type, tmdbId));
}

/** One person's latest requests, newest first (raw, for recommendations). */
export function recentRequestsOf(userId: string, take = 5) {
  return select('WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, take).map((r) => ({ type: r.type, tmdbId: r.tmdb_id, title: r.title, status: r.status }));
}

/** Whether a title has an open (pending or approved) request. */
export const hasOpenRequest = (type: RequestType, tmdbId: number, is4k = false) => openFor(type, tmdbId, is4k).length > 0;

/** Seasons with an open request, for a series page. */
export function requestedSeasons(tmdbId: number) {
  const out = new Set<number>();
  for (const r of select("WHERE type = 'tv' AND tmdb_id = ? AND status IN ('pending', 'approved')", tmdbId)) for (const n of seasonsOf(r)) out.add(n);
  return out;
}

/** Open requests by TMDB id, for marking search results as requested. */
export function openRequestKeys() {
  return new Set(select("WHERE status IN ('pending', 'approved')").map((r) => `${r.type}:${r.tmdb_id}`));
}

/** Everyone who has asked for something, plus everyone who has watched something, for the trusted list. */
export function knownPeople() {
  const rows = db
    .prepare(
      `SELECT user_id AS id, user_name AS name FROM requests
       UNION SELECT user_id AS id, user_name AS name FROM plays WHERE user_id IS NOT NULL AND user_name IS NOT NULL
       UNION SELECT id, display_name AS name FROM accounts WHERE disabled = 0`,
    )
    .all() as { id: string; name: string }[];
  const seen = new Map<string, string>();
  for (const r of rows) if (!seen.has(r.id)) seen.set(r.id, r.name);
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------ Seerr import ------------------------------ */

interface SeerrReq {
  id: number;
  status: number;
  type: 'movie' | 'tv';
  is4k?: boolean;
  createdAt: string;
  updatedAt?: string;
  seasons?: { seasonNumber: number }[];
  media: { tmdbId: number; tvdbId?: number; status: number };
  requestedBy?: { id: number; displayName?: string; jellyfinUserId?: string; plexId?: number; email?: string };
  modifiedBy?: { displayName?: string };
}

/**
 * Copies Seerr's requests into StreamForge, with who asked and where each
 * one got to. Safe to run again: requests already imported are skipped.
 * Seerr itself isn't changed.
 */
export async function importFromSeerr(actor: Parameters<typeof audit>[0]) {
  // Seerr is usually switched off by now (only one request system is on), but its details are kept.
  const saved = serviceSettings('seerr');
  const c = seerr() ?? (saved?.url && saved.apiKey ? seerrClient(saved.url, saved.apiKey) : undefined);
  if (!c) throw new HttpError(404, 'Seerr isn’t connected', 'not_configured');
  const all: SeerrReq[] = [];
  for (let skip = 0; skip < 5000; skip += 100) {
    const page = await c.get<{ results: SeerrReq[]; pageInfo: { results: number } }>('/api/v1/request', { take: 100, skip, sort: 'added', filter: 'all' });
    all.push(...page.results);
    if (page.results.length < 100) break;
  }
  const have = new Set(select('WHERE imported_from IS NOT NULL').map((r) => r.imported_from));
  const insert = db.prepare(
    'INSERT INTO requests (type, tmdb_id, tvdb_id, title, year, poster, backdrop, seasons, is4k, status, user_id, user_name, created_at, decided_at, decided_by, imported_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  let added = 0;
  let skipped = 0;
  for (const r of all) {
    const key = `seerr:${r.id}`;
    if (have.has(key)) {
      skipped++;
      continue;
    }
    const d = await cache
      .get(`seerr:tmdb:${r.type}:${r.media.tmdbId}`, 6 * 3600_000, () => c.get<{ title?: string; name?: string; posterPath?: string; backdropPath?: string; releaseDate?: string; firstAirDate?: string }>(`/api/v1/${r.type}/${r.media.tmdbId}`))
      .catch(() => ({}) as { title?: string; name?: string; posterPath?: string; backdropPath?: string; releaseDate?: string; firstAirDate?: string });
    const date = d.releaseDate ?? d.firstAirDate;
    // Seerr stores the Jellyfin user id, or the Plex account id for Plex sign-ins.
    const user = r.requestedBy;
    const userId = user?.jellyfinUserId?.replace(/-/g, '').toLowerCase() ?? (user?.plexId ? String(user.plexId) : `seerr:${user?.id ?? 0}`);
    const status: RequestStatus = r.media.status === 5 ? 'available' : r.status === 1 ? 'pending' : r.status === 3 ? 'declined' : r.status === 4 ? 'failed' : r.status === 5 ? 'available' : 'approved';
    insert.run(
      r.type,
      r.media.tmdbId,
      r.media.tvdbId ?? null,
      d.title ?? d.name ?? `TMDB #${r.media.tmdbId}`,
      date ? Number(date.slice(0, 4)) || null : null,
      d.posterPath ? `https://image.tmdb.org/t/p/w342${d.posterPath}` : null,
      d.backdropPath ? `https://image.tmdb.org/t/p/w780${d.backdropPath}` : null,
      JSON.stringify((r.seasons ?? []).map((x) => x.seasonNumber)),
      r.is4k ? 1 : 0,
      status,
      userId,
      user?.displayName ?? user?.email ?? 'Someone',
      Date.parse(r.createdAt) || Date.now(),
      status === 'pending' ? null : Date.parse(r.updatedAt ?? r.createdAt) || null,
      r.modifiedBy?.displayName ?? null,
      key,
    );
    added++;
  }
  cache.delete('requests:');
  audit(actor, `[requests] imported ${added} request${added === 1 ? '' : 's'} from Seerr${skipped ? ` (${skipped} already imported)` : ''}`);
  void track().catch(() => undefined);
  return { added, skipped, total: all.length };
}

/** For tests and the demo: how many requests there are. */
export const requestCount = () => (db.prepare('SELECT COUNT(*) AS n FROM requests').get() as { n: number }).n;

/* ------------------------- for the requests API for apps ------------------------- */

/** An admin changing where a waiting (or failed) request goes and in what quality. */
export async function changeRequestChoices(id: number, choices: Choices) {
  const r = one(id);
  if (!r) throw new HttpError(404, 'Request not found.', 'not_found');
  if (r.status !== 'pending' && r.status !== 'failed') throw new HttpError(409, 'Only waiting requests can be changed.');
  const c = await resolveChoices(r.type, !!r.is4k, { instance: choices.instance ?? r.instance ?? undefined, ...choices });
  update(id, { instance: c.inst.id, profile_id: c.profileId ?? r.profile_id, profile_name: c.profileName ?? r.profile_name, root_folder: c.rootFolder ?? r.root_folder });
  return one(id)!;
}

/** Admins removing a request entirely (it stays in Sonarr/Radarr if it was sent). */
export function deleteRequest(id: number) {
  if (!one(id)) throw new HttpError(404, 'Request not found.', 'not_found');
  db.prepare('DELETE FROM requests WHERE id = ?').run(id);
  cache.delete('requests:');
}

/** A title's own name and artwork without TMDB (Sonarr/Radarr lookup). */
export async function lookupTitle(type: RequestType, tmdbId: number) {
  const m = await lookup(type, tmdbId);
  return { title: m.title, year: m.year, tvdbId: m.tvdbId, poster: m.images?.find((i) => i.coverType === 'poster')?.remoteUrl };
}
