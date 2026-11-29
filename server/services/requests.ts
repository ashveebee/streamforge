import { db, readPref, writePref } from '../lib/db.js';
import { cache } from '../lib/cache.js';
import { HttpError } from '../lib/handle.js';
import { audit } from '../lib/audit.js';
import { isConfigured } from '../settings.js';
import { arrInstance, arrInstances, type ArrInstance, type ArrKind } from './instances.js';
import { addOptions } from './arrAdd.js';
import { arrQueue } from './arr.js';
import { emit, pushToUser } from './notify.js';
import { seerr } from './seerr.js';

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
}

const PREF = 'requestSettings';
const DEFAULTS: RequestSettings = {
  mode: 'auto',
  autoApprove: 'admins',
  allow4k: 'none',
  trusted: [],
  quota: { movies: 0, seasons: 0, days: 7 },
  routing: {},
  chooseOptions: 'admins',
};

export function requestSettings(): RequestSettings {
  const s = readPref<Partial<RequestSettings>>(PREF, {});
  return { ...DEFAULTS, ...s, quota: { ...DEFAULTS.quota, ...s.quota }, routing: { ...DEFAULTS.routing, ...s.routing }, trusted: s.trusted ?? [] };
}

export function updateRequestSettings(patch: Partial<RequestSettings>) {
  const next = { ...requestSettings(), ...patch };
  writePref(PREF, next);
  return next;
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

export const canChoose = (u: Requester) => {
  const s = requestSettings();
  return allowed(s.chooseOptions, u, s.trusted);
};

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
  return allowed(s.allow4k, u, s.trusted) && !!instanceFor(type === 'movie' ? 'radarr' : 'sonarr', true);
};

/* ---------------------------------- rows ---------------------------------- */

const select = (where = '', ...args: (string | number)[]) => db.prepare(`SELECT * FROM requests ${where}`).all(...args) as unknown as Row[];
const one = (id: number) => db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Row | undefined;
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
  hasFile?: boolean;
  monitored?: boolean;
}
interface ArrSeries {
  id: number;
  tvdbId?: number;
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
  const exempt = u.isAdmin || s.trusted.includes(u.id);
  return {
    exempt,
    days: s.quota.days,
    movies: { used: movies, limit: exempt ? 0 : s.quota.movies },
    seasons: { used: seasons, limit: exempt ? 0 : s.quota.seasons },
  };
}

/* --------------------------------- create --------------------------------- */

export async function createRequest(u: Requester, input: { type: RequestType; tmdbId: number; tvdbId?: number; seasons?: number[]; is4k?: boolean; choices?: Choices }) {
  const s = requestSettings();
  const kind: ArrKind = input.type === 'movie' ? 'radarr' : 'sonarr';
  const is4k = !!input.is4k;
  if (is4k && !can4k(u, input.type)) throw new HttpError(403, 'You can’t request 4K here.', 'forbidden');
  const chosen = input.choices && (input.choices.instance || input.choices.profileId !== undefined || input.choices.rootFolder) ? input.choices : undefined;
  if (chosen && !canChoose(u)) throw new HttpError(403, 'You can’t choose the quality profile here.', 'forbidden');
  const choice = chosen ? await resolveChoices(input.type, is4k, chosen) : undefined;
  const inst = choice?.inst ?? instanceFor(kind, is4k);
  if (!inst) throw new HttpError(404, `${kind === 'radarr' ? 'Radarr' : 'Sonarr'} isn’t connected`, 'not_configured');
  const meta = await lookup(input.type, input.tmdbId, input.tvdbId);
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
    .prepare('INSERT INTO requests (type, tmdb_id, tvdb_id, title, year, poster, backdrop, seasons, is4k, status, user_id, user_name, created_at, instance, profile_id, profile_name, root_folder) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(input.type, input.tmdbId, tvdbId ?? null, meta.title, meta.year ?? null, image(meta, 'poster') ?? null, image(meta, 'fanart') ?? null, JSON.stringify(seasons), is4k ? 1 : 0, 'pending', u.id, u.name, Date.now(), inst.id, choice?.profileId ?? null, choice?.profileName ?? null, choice?.rootFolder ?? null);
  const id = Number(r.lastInsertRowid);
  cache.delete('requests:');

  if (allowed(s.autoApprove, u, s.trusted)) {
    await approve(id, { name: u.name, auto: true });
  } else {
    emit('request_pending', {
      title: `New request: ${meta.title}${meta.year ? ` (${meta.year})` : ''}`,
      message: `${u.name} requested this ${input.type === 'tv' ? `series (season ${seasons.join(', ')})` : 'movie'}${is4k ? ' in 4K' : ''}.`,
      url: '/requests',
    });
  }
  const row = one(id)!;
  return { ok: true, requestId: id, status: row.status === 'pending' ? 1 : 2, asSelf: true, request: await present(row) };
}

/* ---------------------------- approve / decline ---------------------------- */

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
      tags: [],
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
    tags: [],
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
  void pushToUser(r.user_id, { title: `Request declined: ${r.title}`, message: reason ? `Reason: ${reason}` : 'An admin declined your request.', url: `/media/${r.type}/${r.tmdb_id}` });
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
export async function track() {
  const open = select("WHERE status = 'approved'");
  if (!open.length) {
    progress = new Map();
    return;
  }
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
      if (r.type === 'movie') {
        const m = r.arr_id ? await inst.client.get<ArrMovie>(`/api/v3/movie/${r.arr_id}`).catch(() => undefined) : await findMovie(inst, r.tmdb_id);
        done = !!m?.hasFile;
      } else {
        const sr = r.arr_id ? await inst.client.get<ArrSeries>(`/api/v3/series/${r.arr_id}`).catch(() => undefined) : await findSeries(inst, r.tmdb_id, r.tvdb_id ?? undefined);
        const wanted = seasonsOf(r);
        const st = (sr?.seasons ?? []).filter((x) => wanted.includes(x.seasonNumber));
        // Every requested season has all its aired episodes.
        done = st.length > 0 && st.every((x) => (x.statistics?.episodeCount ?? 0) > 0 && (x.statistics?.episodeFileCount ?? 0) >= (x.statistics?.episodeCount ?? 0));
        const have = st.reduce((a, x) => a + (x.statistics?.episodeFileCount ?? 0), 0);
        const of = st.reduce((a, x) => a + (x.statistics?.episodeCount ?? 0), 0);
        if (!done && have > 0) next.set(r.id, { phase: 'partial', percent: of ? Math.round((have / of) * 100) : undefined, message: `${have} of ${of} episodes` });
      }
      if (done) {
        update(r.id, { status: 'available', available_at: Date.now() });
        const what = r.type === 'tv' ? `${r.title} (season ${seasonsOf(r).join(', ')})` : `${r.title}${r.year ? ` (${r.year})` : ''}`;
        void pushToUser(r.user_id, { title: `Ready to watch: ${what}`, message: 'Your request has been added to the library.', url: `/media/${r.type}/${r.tmdb_id}` });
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
       UNION SELECT user_id AS id, user_name AS name FROM plays WHERE user_id IS NOT NULL AND user_name IS NOT NULL`,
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
  const c = seerr();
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
