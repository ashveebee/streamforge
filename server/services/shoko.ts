import { createHash } from 'node:crypto';
import { cache } from '../lib/cache.js';
import { buildUrl, requestJson, requestRaw, UpstreamError, type RequestOptions } from '../lib/http.js';
import { derived, type ServiceSettings } from '../settings.js';
import type { HealthIssue, HealthProbe } from './types.js';

/*
 * Shoko Server: the anime library manager that matches files to AniDB.
 * StreamForge shows what was added, which series are missing episodes and
 * which files Shoko couldn't recognise, and lets an admin ask Shoko to look
 * a file up again or link it to an episode by hand.
 *
 * Shoko signs in with a Shoko user (the default one, "Default", often has no
 * password) and hands out an API key for a named device. StreamForge signs in
 * as the device "StreamForge", so Shoko keeps one key for it, and signs in
 * again when the key is refused. The password is saved where an API key would
 * be, so it is masked like every other secret. Shoko 5.x and 6.x answer the
 * same way for everything used here.
 */

const DEVICE = 'StreamForge';
/** How long a refused sign-in is not retried: Shoko 6 slows sign-ins down after failures. */
export const SHOKO_RETRY_MS = 5 * 60_000;

type Query = RequestOptions['query'];

export interface ShokoClient {
  baseUrl: string;
  get: <T>(path: string, query?: Query) => Promise<T>;
  post: <T>(path: string, body?: unknown, query?: Query) => Promise<T>;
  /** For a person pressing Test: allows one more sign-in after a refusal. */
  allowRetry: () => void;
}

/** Turns Shoko's refusals of a signed-in call into something a person can act on. */
function callError(e: unknown): unknown {
  if (!(e instanceof UpstreamError)) return e;
  if (e.status === 403) return new UpstreamError('This Shoko user isn’t allowed to do that. Sign in with a Shoko admin in Settings.', 403, 'shoko');
  if (e.status === 401) return new UpstreamError('Shoko refused StreamForge’s API key, even after signing in again.', 401, 'shoko');
  return e;
}

export function shokoClient(s: Pick<ServiceSettings, 'url' | 'username' | 'apiKey'>, now: () => number = Date.now): ShokoClient {
  const baseUrl = s.url ?? '';
  let key: string | undefined;
  let signingIn: Promise<string> | undefined;
  let refused: { error: UpstreamError; until: number } | undefined;

  async function request(): Promise<string> {
    const res = await requestRaw(buildUrl(baseUrl, '/api/auth'), { method: 'POST', body: { user: s.username ?? '', pass: s.apiKey ?? '', device: DEVICE }, service: 'shoko' });
    if (res.status === 401 || res.status === 403)
      throw new UpstreamError('Sign-in failed. Check the Shoko username and password. StreamForge will try again in 5 minutes, or when the settings change.', res.status, 'shoko');
    if (res.status === 429) throw new UpstreamError('Shoko is refusing sign-ins after too many failed tries. StreamForge will try again in 5 minutes.', 429, 'shoko');
    if (!res.ok) throw new UpstreamError(`HTTP ${res.status} ${res.statusText}`.trim(), res.status, 'shoko');
    const body = (await res.json().catch(() => undefined)) as { apikey?: string } | undefined;
    if (!body?.apikey) throw new UpstreamError('Shoko signed in but sent no API key. Is this address really Shoko Server?', res.status, 'shoko');
    return body.apikey;
  }

  async function login(): Promise<string> {
    if (refused && now() < refused.until) throw refused.error;
    refused = undefined;
    try {
      return await request();
    } catch (e) {
      if (e instanceof UpstreamError && (e.status === 401 || e.status === 403 || e.status === 429)) refused = { error: e, until: now() + SHOKO_RETRY_MS };
      throw e;
    }
  }

  async function signIn(fresh: boolean) {
    if (fresh) key = undefined;
    if (key) return key;
    signingIn ??= login().finally(() => (signingIn = undefined));
    key = await signingIn;
    return key;
  }

  async function call<T>(method: string, path: string, query?: Query, body?: unknown): Promise<T> {
    const send = (k: string) => requestJson<T>(buildUrl(baseUrl, path, query), { method, body, headers: { apikey: k }, service: 'shoko' });
    const k = await signIn(false);
    try {
      return await send(k);
    } catch (e) {
      // The key was removed in Shoko, or the password changed: sign in again once.
      if (!(e instanceof UpstreamError) || e.status !== 401) throw callError(e);
      const again = await signIn(key === k);
      return send(again).catch((err: unknown) => Promise.reject(callError(err)));
    }
  }

  return {
    baseUrl,
    get: (path, query) => call('GET', path, query),
    post: (path, body, query) => call('POST', path, query, body),
    allowRetry: () => (refused = undefined),
  };
}

/*
 * One client per account, so changing another app's settings doesn't sign in
 * again. A connection test with other details gets its own client.
 */
const accountKey = (s: Pick<ServiceSettings, 'url' | 'username' | 'apiKey'>) => createHash('sha256').update(JSON.stringify([s.url ?? '', s.username ?? '', s.apiKey ?? ''])).digest('hex');
let saved: { key: string; client: ShokoClient } | undefined;

function savedClient(s: ServiceSettings): ShokoClient {
  const key = accountKey(s);
  if (saved?.key !== key) saved = { key, client: shokoClient(s) };
  return saved.client;
}

export const shoko = derived('shoko', (s) => savedClient(s));

function need(): ShokoClient {
  const c = shoko();
  if (!c) throw new UpstreamError('Not configured', 404, 'shoko');
  return c;
}

/* ---------------------------------- shapes --------------------------------- */

interface ListResult<T> {
  Total: number;
  List: T[];
}
interface Version {
  Server?: { Version?: string };
}
interface Status {
  State?: 'Starting' | 'Started' | 'Failed' | 'Waiting' | number;
  StartupMessage?: string | null;
}
interface User {
  Username?: string;
  IsAdmin?: boolean;
}
export interface ShokoStats {
  FileCount?: number;
  SeriesCount?: number;
  GroupCount?: number;
  FileSize?: number;
  WatchedHours?: number;
  MissingEpisodes?: number;
  MissingEpisodesCollecting?: number;
  UnrecognizedFiles?: number;
  SeriesWithMissingLinks?: number;
  EpisodesWithMultipleFiles?: number;
  FilesWithDuplicateLocations?: number;
}
interface Queue {
  WaitingCount?: number;
  BlockedCount?: number;
  TotalCount?: number;
  CurrentlyExecuting?: { Title?: string; Type?: string }[];
}
export interface ShokoFile {
  ID: number;
  Size?: number;
  Created?: string;
  Imported?: string | null;
  Locations?: { RelativePath?: string; IsAccessible?: boolean }[];
}
export interface ShokoDashboardEpisode {
  IDs?: { ID?: number; ShokoSeries?: number; ShokoEpisode?: number };
  Title?: string;
  Number?: number;
  Type?: string;
  AirDate?: string | null;
  SeriesTitle?: string;
}
interface Counts {
  Episodes?: number;
  Specials?: number;
}
export interface ShokoSeries {
  IDs?: { ID?: number; AniDB?: number };
  Name?: string;
  Sizes?: { Local?: Counts; Missing?: Counts; Total?: Counts };
  EpisodeCount?: number;
}
export interface ShokoEpisode {
  IDs?: { ID?: number };
  Name?: string;
  AniDB?: { Type?: string; EpisodeNumber?: number; Title?: string } | null;
  Size?: number;
}

const started = (s: Status) => s.State === 'Started' || s.State === 2;
const fileName = (path?: string) => path?.split(/[\\/]/).pop() || path || '';

/* ---------------------------------- health --------------------------------- */

export async function shokoProbe(c: ShokoClient = need()): Promise<HealthProbe> {
  const [version, status] = await Promise.all([
    requestJson<Version>(buildUrl(c.baseUrl, '/api/v3/Init/Version'), { service: 'shoko' }).catch(() => ({}) as Version),
    requestJson<Status>(buildUrl(c.baseUrl, '/api/v3/Init/Status'), { service: 'shoko' }),
  ]);
  const issues: HealthIssue[] = [];
  if (!started(status)) {
    const failed = status.State === 'Failed' || status.State === 3;
    const waiting = status.State === 'Waiting' || status.State === 4;
    issues.push({
      level: failed ? 'error' : 'warning',
      message: failed ? `Shoko failed to start${status.StartupMessage ? `: ${status.StartupMessage}` : ''}` : waiting ? 'Shoko hasn’t been set up yet' : `Shoko is starting${status.StartupMessage ? `: ${status.StartupMessage}` : ''}`,
    });
    return { version: version.Server?.Version, issues };
  }
  // Signing in proves the account works; the statistics say what needs attention.
  const [user, stats] = await Promise.all([c.get<User>('/api/v3/User/Current'), c.get<ShokoStats>('/api/v3/Dashboard/Stats')]);
  if (user.IsAdmin === false) issues.push({ level: 'warning', message: 'This Shoko user isn’t an admin, so StreamForge can’t rescan or link files. Use an admin in Settings.' });
  const unrecognised = stats.UnrecognizedFiles ?? 0;
  if (unrecognised) issues.push({ level: 'info', message: unrecognised === 1 ? 'Shoko couldn’t recognise 1 file' : `Shoko couldn’t recognise ${unrecognised} files` });
  return { version: version.Server?.Version, issues, meta: { series: stats.SeriesCount, files: stats.FileCount } };
}

/* --------------------------------- overview -------------------------------- */

export function summariseShoko(d: {
  admin: boolean;
  stats: ShokoStats;
  queue?: Queue;
  recent: ShokoDashboardEpisode[];
  missing: ListResult<ShokoSeries>;
  unrecognised: ListResult<ShokoFile>;
}) {
  return {
    canManage: d.admin,
    stats: {
      series: d.stats.SeriesCount ?? 0,
      groups: d.stats.GroupCount ?? 0,
      files: d.stats.FileCount ?? 0,
      size: d.stats.FileSize ?? 0,
      watchedHours: Math.round(Number(d.stats.WatchedHours ?? 0)),
      missingEpisodes: d.stats.MissingEpisodes ?? 0,
      missingCollecting: d.stats.MissingEpisodesCollecting ?? 0,
      unrecognised: d.stats.UnrecognizedFiles ?? d.unrecognised.Total,
      missingLinks: d.stats.SeriesWithMissingLinks ?? 0,
      multipleFiles: d.stats.EpisodesWithMultipleFiles ?? 0,
      duplicates: d.stats.FilesWithDuplicateLocations ?? 0,
    },
    queue: d.queue
      ? {
          waiting: d.queue.WaitingCount ?? 0,
          blocked: d.queue.BlockedCount ?? 0,
          total: d.queue.TotalCount ?? 0,
          running: (d.queue.CurrentlyExecuting ?? []).map((q) => q.Title || q.Type || '').filter(Boolean),
        }
      : undefined,
    recent: d.recent.map((e, i) => ({
      key: `${e.IDs?.ShokoEpisode ?? e.IDs?.ID ?? 'e'}-${i}`,
      seriesId: e.IDs?.ShokoSeries,
      series: e.SeriesTitle ?? '',
      title: e.Title ?? '',
      number: e.Number,
      type: e.Type,
      airDate: e.AirDate ?? undefined,
    })),
    missing: {
      total: d.missing.Total,
      items: d.missing.List.map((s) => ({ id: s.IDs?.ID ?? 0, anidbId: s.IDs?.AniDB, title: s.Name ?? '', count: s.EpisodeCount ?? s.Sizes?.Missing?.Episodes ?? 0 })).sort((a, b) => b.count - a.count),
    },
    unrecognised: {
      total: d.unrecognised.Total,
      items: d.unrecognised.List.map((f) => {
        const loc = f.Locations?.find((l) => l.IsAccessible !== false) ?? f.Locations?.[0];
        return { id: f.ID, name: fileName(loc?.RelativePath), path: loc?.RelativePath ?? '', size: f.Size ?? 0, at: f.Created };
      }),
    },
  };
}
export type ShokoOverview = ReturnType<typeof summariseShoko>;

/** Shoko 6 moved the missing-episodes list; 5.x keeps it under ReleaseManagement. */
async function missingSeries(c: ShokoClient) {
  const query = { pageSize: 50, page: 1 };
  try {
    return await c.get<ListResult<ShokoSeries>>('/api/v3/MissingEpisodes/Series', query);
  } catch (e) {
    if (!(e instanceof UpstreamError) || e.status !== 404) throw e;
    return c.get<ListResult<ShokoSeries>>('/api/v3/ReleaseManagement/MissingEpisodes/Series', query);
  }
}

const EMPTY: ListResult<never> = { Total: 0, List: [] };

export async function shokoOverview() {
  const c = need();
  return cache.get('shoko:overview', 20_000, async () => {
    const [user, stats, queue, recent, missing, unrecognised] = await Promise.all([
      c.get<User>('/api/v3/User/Current').catch(() => ({}) as User),
      c.get<ShokoStats>('/api/v3/Dashboard/Stats'),
      c.get<Queue>('/api/v3/Queue').catch(() => undefined),
      c.get<ListResult<ShokoDashboardEpisode>>('/api/v3/Dashboard/RecentlyAddedEpisodes', { pageSize: 20, page: 1 }).catch(() => EMPTY),
      missingSeries(c).catch(() => EMPTY),
      c.get<ListResult<ShokoFile>>('/api/v3/File', { include_only: 'Unrecognized', pageSize: 50, page: 1, sortOrder: '-CreatedAt' }).catch(() => EMPTY),
    ]);
    return summariseShoko({ admin: user.IsAdmin === true, stats, queue, recent: recent.List ?? [], missing, unrecognised });
  });
}

/* ---------------------------------- actions -------------------------------- */

/** Asks Shoko to look an unrecognised file up on AniDB again. */
export async function shokoRescanFile(fileId: number) {
  await need().post(`/api/v3/File/${fileId}/Rescan`, undefined, { priority: true });
  cache.delete('shoko:');
  return { ok: true };
}

/** Links a file to one or more Shoko episodes by hand. */
export async function shokoLinkFile(fileId: number, episodeIds: number[]) {
  await need().post(`/api/v3/File/${fileId}/Link`, { EpisodeIDs: episodeIds });
  cache.delete('shoko:');
  return { ok: true };
}

/** Runs Shoko's import: new files in its folders, hashing, and anything still to fetch. */
export async function shokoRunImport() {
  await need().get('/api/v3/Action/RunImport');
  cache.delete('shoko:');
  return { ok: true };
}

/** Series to link a file to, by title. */
export async function shokoSearchSeries(query: string) {
  const list = await need().get<ShokoSeries[]>('/api/v3/Series/Search', { query, limit: 15, fuzzy: true });
  return (list ?? []).map((s) => ({ id: s.IDs?.ID ?? 0, anidbId: s.IDs?.AniDB, title: s.Name ?? '', local: s.Sizes?.Local?.Episodes ?? 0, total: s.Sizes?.Total?.Episodes ?? 0 })).filter((s) => s.id > 0);
}

/** A series' episodes, the missing ones included, to pick the one a file belongs to. */
export async function shokoSeriesEpisodes(seriesId: number) {
  const r = await need().get<ListResult<ShokoEpisode>>(`/api/v3/Series/${seriesId}/Episode`, { pageSize: 0, includeMissing: 'True', includeDataFrom: 'AniDB' });
  return (r.List ?? [])
    .map((e) => ({ id: e.IDs?.ID ?? 0, type: e.AniDB?.Type ?? 'Episode', number: e.AniDB?.EpisodeNumber, title: e.Name || e.AniDB?.Title || '', hasFile: (e.Size ?? 0) > 0 }))
    .filter((e) => e.id > 0);
}
