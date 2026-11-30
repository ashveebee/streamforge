import { cache } from '../lib/cache.js';
import { db, readPref, writePref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { coverUrl } from './arr.js';
import { arrInstance, arrInstances, type ArrInstance } from './instances.js';
import { jf, remote, serverToken, type JfCtx } from './jellyfin.js';
import { allLibraryItems, idKeys, mainEmby, mainExtra, mainPlex, mainSilo } from './mainServer.js';
import type { MediaServer } from './mediaServers.js';
import * as plex from './plex.js';
import * as silo from './silo.js';

/*
 * Cleanup suggestions: big movies and series that nobody has watched in a
 * long time, ranked by how much space removing them would free.
 *
 * "Watched" means any Jellyfin user has played (or started) it, according to
 * Jellyfin's per-user play data plus StreamForge's own play recorder. Items
 * added recently are never suggested, and admins can mark items to keep.
 */

export const UNWATCHED_DAYS = [90, 180, 365, 730] as const;

interface Image {
  coverType: string;
  url?: string;
  remoteUrl?: string;
}
interface Movie {
  id: number;
  title: string;
  year?: number;
  tmdbId?: number;
  imdbId?: string;
  hasFile: boolean;
  sizeOnDisk?: number;
  added?: string;
  monitored: boolean;
  images?: Image[];
}
interface Series {
  id: number;
  title: string;
  tmdbId?: number;
  year?: number;
  tvdbId?: number;
  imdbId?: string;
  added?: string;
  status: string;
  monitored: boolean;
  images?: Image[];
  statistics?: { sizeOnDisk?: number; episodeFileCount?: number };
}

interface JfPlayed {
  Id: string;
  Type: string;
  SeriesId?: string;
  UserData?: { LastPlayedDate?: string; Played?: boolean };
}

/** Jellyfin item id (movie or series) → last time anyone played it. */
async function lastPlayed(ctx: JfCtx) {
  // Plex: the owner's library listing carries when each title was last watched.
  const p = mainPlex();
  if (p) {
    const items = await plex.libraryItems(p);
    return new Map(items.filter((i) => i.lastPlayed).map((i) => [i.id, i.lastPlayed!] as const));
  }
  // Silo: its playback history says when each title was last watched.
  const si = mainSilo();
  if (si) {
    const items = await silo.libraryItems(si);
    return new Map(items.filter((i) => i.lastPlayed).map((i) => [i.id, i.lastPlayed!] as const));
  }
  // Emby: per-user watch data needs each user's token, so StreamForge's own play records stand in.
  if (mainEmby()) return new Map<string, number>();
  return cache.get('jf:lastplayed', 30 * 60_000, async () => {
    const token = serverToken(ctx);
    const users = await jf<{ Id: string; Policy?: { IsDisabled?: boolean } }[]>('/Users', token, ctx.deviceId);
    const last = new Map<string, number>();
    const bump = (id: string | undefined, at: string | number | undefined) => {
      if (!id || !at) return;
      const t = typeof at === 'number' ? at : Date.parse(at);
      if (t > (last.get(id) ?? 0)) last.set(id, t);
    };
    for (const u of users.filter((x) => !x.Policy?.IsDisabled)) {
      for (const filter of ['IsPlayed', 'IsResumable']) {
        const res = await jf<{ Items: JfPlayed[] }>('/Items', token, ctx.deviceId, {
          userId: u.Id,
          Recursive: true,
          IncludeItemTypes: 'Movie,Episode',
          Filters: filter,
          Fields: 'UserData',
          EnableImages: false,
          EnableTotalRecordCount: false,
        }).catch(() => ({ Items: [] as JfPlayed[] }));
        for (const i of res.Items) {
          const at = i.UserData?.LastPlayedDate;
          bump(i.Type === 'Episode' ? i.SeriesId : i.Id, at);
        }
      }
    }
    return last;
  });
}

/** Plays recorded by StreamForge, by title (movies) and series name. */
function recordedPlays() {
  const rows = db.prepare('SELECT title, series, MAX(last_seen) AS t FROM plays GROUP BY title, series').all() as { title: string; series: string | null; t: number }[];
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = (r.series ?? r.title).toLowerCase();
    if (r.t > (m.get(k) ?? 0)) m.set(k, r.t);
  }
  return m;
}

const KEEP = 'reclaimKeep';
const keepList = () => new Set(readPref<string[]>(KEEP, []));

export function keepItem(key: string, keep: boolean) {
  const s = keepList();
  if (keep) s.add(key);
  else s.delete(key);
  writePref(KEEP, [...s]);
  cache.delete('reclaim:');
}

export interface Suggestion {
  key: string;
  kind: 'movie' | 'series';
  instance: string;
  instanceName?: string;
  arrId: number;
  title: string;
  year?: number;
  size: number;
  added?: string;
  lastWatched?: string;
  poster?: string;
  ended?: boolean;
  tmdbId?: number;
}

export async function reclaimSuggestions(ctx: JfCtx, days: number) {
  return cache.get(`reclaim:${days}`, 10 * 60_000, async () => {
    const cutoff = Date.now() - days * 86_400_000;
    // Every server counts: a title watched on any of them isn't "unwatched".
    const [lib, played] = await Promise.all([allLibraryItems(ctx), lastPlayed(ctx)]);
    const recorded = recordedPlays();
    const watchedByKey = new Map<string, number>();
    for (const i of lib.items) {
      // The main server's own play data is keyed by its item id; Plex servers report it per item.
      const t = Math.max(i.server.main ? (played.get(i.id) ?? 0) : 0, i.lastPlayed ?? 0);
      if (!t) continue;
      for (const k of idKeys(i)) if (t > (watchedByKey.get(k) ?? 0)) watchedByKey.set(k, t);
    }
    const keep = keepList();
    const watchedAt = (ids: { tmdb?: number; tvdb?: number; imdb?: string }, title: string) =>
      Math.max(...idKeys(ids).map((k) => watchedByKey.get(k) ?? 0), recorded.get(title.toLowerCase()) ?? 0) || undefined;

    const out: Suggestion[] = [];
    let kept = 0;
    const consider = (s: Suggestion, addedAt?: string) => {
      if (!s.size) return;
      if (addedAt && Date.parse(addedAt) > cutoff) return;
      if (s.lastWatched && Date.parse(s.lastWatched) > cutoff) return;
      if (keep.has(s.key)) {
        kept++;
        return;
      }
      out.push(s);
    };

    await Promise.all(
      arrInstances().map(async (inst: ArrInstance) => {
        if (inst.kind === 'radarr') {
          const movies = await cache.get(`${inst.id}:movies`, 60_000, () => inst.client.get<Movie[]>('/api/v3/movie')).catch(() => [] as Movie[]);
          for (const m of movies) {
            if (!m.hasFile) continue;
            const t = watchedAt({ tmdb: m.tmdbId, imdb: m.imdbId }, m.title);
            consider(
              {
                key: `${inst.id}:movie:${m.id}`,
                kind: 'movie',
                instance: inst.id,
                instanceName: inst.primary ? undefined : inst.name,
                arrId: m.id,
                title: m.title,
                year: m.year,
                size: m.sizeOnDisk ?? 0,
                added: m.added,
                lastWatched: t ? new Date(t).toISOString() : undefined,
                poster: coverUrl(inst, m.images),
                tmdbId: m.tmdbId,
              },
              m.added,
            );
          }
        } else {
          const series = await cache.get(`${inst.id}:series`, 60_000, () => inst.client.get<Series[]>('/api/v3/series')).catch(() => [] as Series[]);
          for (const s of series) {
            const t = watchedAt({ tvdb: s.tvdbId, imdb: s.imdbId }, s.title);
            consider(
              {
                key: `${inst.id}:series:${s.id}`,
                kind: 'series',
                instance: inst.id,
                instanceName: inst.primary ? undefined : inst.name,
                arrId: s.id,
                title: s.title,
                year: s.year,
                size: s.statistics?.sizeOnDisk ?? 0,
                added: s.added,
                lastWatched: t ? new Date(t).toISOString() : undefined,
                poster: coverUrl(inst, s.images),
                ended: s.status === 'ended',
                tmdbId: s.tmdbId,
              },
              s.added,
            );
          }
        }
      }),
    );
    out.sort((a, b) => b.size - a.size);
    return {
      days,
      total: out.length,
      reclaimable: out.reduce((n, s) => n + s.size, 0),
      kept,
      items: out.slice(0, 100),
      checkedAt: new Date().toISOString(),
    };
  });
}

/** Removes a movie or series from its app; `deleteFiles` also deletes it from disk. */
export async function reclaim(kind: 'movie' | 'series', instanceId: string, id: number, action: 'delete' | 'unmonitor') {
  const inst = arrInstance(kind === 'movie' ? 'radarr' : 'sonarr', instanceId);
  if (!inst) throw new HttpError(404, 'Unknown instance', 'not_configured');
  const path = `/api/v3/${kind === 'movie' ? 'movie' : 'series'}/${id}`;
  const item = await inst.client.get<Record<string, unknown> & { title: string }>(path);
  if (action === 'delete') {
    await inst.client.del(path, { deleteFiles: true, addImportExclusion: false });
  } else {
    await inst.client.put(path, { ...item, monitored: false });
  }
  cache.delete(`${inst.id}:`);
  cache.delete('reclaim:');
  return { title: item.title, instance: inst.name };
}

/*
 * Watched by everyone: movies and series that every chosen user has
 * finished, so removing them frees space without taking away something
 * someone still means to watch. A series counts once every episode is
 * watched. Admins can leave out accounts that never watch anything, such as
 * an admin or test account.
 *
 * Jellyfin and Emby keep a watched state for each user. Plex only shares
 * the owner's, so for everyone else it reads Plex's watch history: an item
 * counts as watched by an account once its history has a finished play.
 */

const EXCLUDED = 'watchedByAllExcluded';

interface JfWatched {
  Id: string;
  Type: string;
  ProviderIds?: Record<string, string>;
}

interface WatchedUser {
  id: string;
  name: string;
  admin: boolean;
  /** `movie:tmdb:123`, `series:tvdb:456`, … for each title they've finished. */
  keys: Set<string>;
  count: number;
}

function providerKeys(type: string, p: Record<string, string> = {}) {
  const ids = { tmdb: Number(p.Tmdb) || undefined, tvdb: Number(p.Tvdb) || undefined, imdb: p.Imdb || undefined };
  return idKeys(ids).map((k) => `${type === 'Series' ? 'series' : 'movie'}:${k}`);
}

type JfUserRow = { Id: string; Name: string; Policy?: { IsDisabled?: boolean; IsAdministrator?: boolean } };

/** Each enabled Jellyfin or Emby user and the movies and series they've finished. */
async function jfUsersWatched(get: <T>(path: string, query?: Record<string, string | number | boolean | undefined>) => Promise<T>, userPath: (id: string) => string, userParam: boolean): Promise<WatchedUser[]> {
  const users = await get<JfUserRow[]>('/Users');
  return Promise.all(
    users
      .filter((u) => !u.Policy?.IsDisabled)
      .map(async (u) => {
        const res = await get<{ Items: JfWatched[] }>(userPath(u.Id), {
          ...(userParam ? { userId: u.Id } : {}),
          Recursive: true,
          IncludeItemTypes: 'Movie,Series',
          Filters: 'IsPlayed',
          Fields: 'ProviderIds',
          EnableImages: false,
          EnableUserData: false,
          EnableTotalRecordCount: false,
        });
        const keys = new Set(res.Items.flatMap((i) => providerKeys(i.Type, i.ProviderIds)));
        return { id: u.Id, name: u.Name, admin: !!u.Policy?.IsAdministrator, keys, count: res.Items.length };
      }),
  );
}

interface PlexItem {
  ratingKey: string;
  viewCount?: number;
  grandparentRatingKey?: string;
  Guid?: { id: string }[];
}
interface PlexHistoryRow {
  ratingKey?: string;
  accountID?: number;
}
type PlexContainer<T> = { MediaContainer: T & { totalSize?: number } };

async function plexAll<T>(srv: MediaServer, path: string, query: Record<string, string | number> = {}, max = 200_000) {
  const out: T[] = [];
  const PAGE = 5000;
  for (let start = 0; start < max; start += PAGE) {
    const res = await plex.plexGet<PlexContainer<{ Metadata?: T[] }>>(srv, path, { ...query, 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': PAGE });
    const page = res.MediaContainer.Metadata ?? [];
    out.push(...page);
    if (page.length < PAGE || (res.MediaContainer.totalSize !== undefined && start + PAGE >= res.MediaContainer.totalSize)) break;
  }
  return out;
}

const guidKeys = (kind: 'movie' | 'series', i: PlexItem) => {
  const id = (scheme: string) => i.Guid?.find((g) => g.id.startsWith(`${scheme}://`))?.id.slice(scheme.length + 3);
  return idKeys({ tmdb: id('tmdb'), tvdb: id('tvdb'), imdb: id('imdb') }).map((k) => `${kind}:${k}`);
};

/**
 * Each Plex account and the movies and series it has finished. Other
 * accounts come from the watch history; the owner (account 1, whose token
 * StreamForge holds) also from their own watched marks.
 */
async function plexUsersWatched(srv: MediaServer): Promise<WatchedUser[]> {
  const res = await plex.plexGet<PlexContainer<{ Directory?: { key: string; type: string }[] }>>(srv, '/library/sections');
  const sections = (res.MediaContainer.Directory ?? []).filter((d) => d.type === 'movie' || d.type === 'show');
  const movies: PlexItem[] = [];
  const shows: PlexItem[] = [];
  const episodes: PlexItem[] = [];
  for (const d of sections) {
    if (d.type === 'movie') movies.push(...(await plexAll<PlexItem>(srv, `/library/sections/${d.key}/all`, { type: 1, includeGuids: 1 })));
    else {
      shows.push(...(await plexAll<PlexItem>(srv, `/library/sections/${d.key}/all`, { type: 2, includeGuids: 1 })));
      episodes.push(...(await plexAll<PlexItem>(srv, `/library/sections/${d.key}/all`, { type: 4 })));
    }
  }
  const [history, accounts] = await Promise.all([plexAll<PlexHistoryRow>(srv, '/status/sessions/history/all', { sort: 'viewedAt:desc' }), plex.accountList(srv)]);

  // Finished items per account.
  const seen = new Map<string, Set<string>>();
  const mark = (account: string, key?: string) => {
    if (!key) return;
    const set = seen.get(account) ?? new Set<string>();
    set.add(key);
    seen.set(account, set);
  };
  for (const h of history) if (h.accountID) mark(String(h.accountID), h.ratingKey);
  for (const i of [...movies, ...episodes]) if (i.viewCount) mark('1', i.ratingKey);

  const episodesOf = new Map<string, string[]>();
  for (const e of episodes) {
    if (!e.grandparentRatingKey) continue;
    const list = episodesOf.get(e.grandparentRatingKey) ?? [];
    list.push(e.ratingKey);
    episodesOf.set(e.grandparentRatingKey, list);
  }

  return accounts.map((a) => {
    const done = seen.get(a.id) ?? new Set<string>();
    const keys = new Set<string>();
    let count = 0;
    for (const m of movies) {
      if (!done.has(m.ratingKey)) continue;
      count++;
      for (const k of guidKeys('movie', m)) keys.add(k);
    }
    for (const s of shows) {
      const eps = episodesOf.get(s.ratingKey);
      if (!eps?.length || !eps.every((e) => done.has(e))) continue;
      count++;
      for (const k of guidKeys('series', s)) keys.add(k);
    }
    return { id: a.id, name: a.name, admin: a.id === '1', keys, count };
  });
}

/** Each user of the media server and the movies and series they've finished. */
async function usersWatched(ctx: JfCtx) {
  const m = mainExtra();
  return cache.get(`reclaim:watchedbyuser:${m?.id ?? 'jellyfin'}`, 30 * 60_000, () => {
    if (m?.type === 'plex') return plexUsersWatched(m);
    if (m?.type === 'emby') {
      const srv = m;
      // Emby reads each user's items under the user.
      return jfUsersWatched((path, query) => remote(srv, path, query), (id) => `/Users/${id}/Items`, false);
    }
    const token = serverToken(ctx);
    return jfUsersWatched((path, query) => jf(path, token, ctx.deviceId, query), () => '/Items', true);
  });
}

/** True when the media server shares each user's watched state (Jellyfin, Emby, Plex). */
export const watchedStateSupported = () => mainExtra()?.type !== 'silo';

export function excludedUsers() {
  return new Set(readPref<string[]>(EXCLUDED, []));
}

export function setExcludedUsers(ids: string[]) {
  writePref(EXCLUDED, [...new Set(ids)].slice(0, 500));
  cache.delete('reclaim:everyone');
}

export async function watchedByEveryone(ctx: JfCtx) {
  if (!watchedStateSupported()) return { supported: false as const, users: [], total: 0, reclaimable: 0, kept: 0, items: [] as Suggestion[], checkedAt: new Date().toISOString() };
  return cache.get('reclaim:everyone', 10 * 60_000, async () => {
    const all = await usersWatched(ctx);
    const excluded = excludedUsers();
    const counted = all.filter((u) => !excluded.has(u.id));
    const users = all.map((u) => ({ id: u.id, name: u.name, admin: u.admin, watched: u.count, counted: !excluded.has(u.id) }));
    const byAll = (kind: 'movie' | 'series', ids: { tmdb?: number; tvdb?: number; imdb?: string }) => {
      const keys = idKeys(ids).map((k) => `${kind}:${k}`);
      return counted.length > 0 && keys.length > 0 && counted.every((u) => keys.some((k) => u.keys.has(k)));
    };
    const keep = keepList();
    const out: Suggestion[] = [];
    let kept = 0;
    const push = (s: Suggestion) => {
      if (!s.size) return;
      if (keep.has(s.key)) {
        kept++;
        return;
      }
      out.push(s);
    };
    await Promise.all(
      arrInstances().map(async (inst: ArrInstance) => {
        if (inst.kind === 'radarr') {
          const movies = await cache.get(`${inst.id}:movies`, 60_000, () => inst.client.get<Movie[]>('/api/v3/movie')).catch(() => [] as Movie[]);
          for (const m of movies) {
            if (!m.hasFile || !byAll('movie', { tmdb: m.tmdbId, imdb: m.imdbId })) continue;
            push({ key: `${inst.id}:movie:${m.id}`, kind: 'movie', instance: inst.id, instanceName: inst.primary ? undefined : inst.name, arrId: m.id, title: m.title, year: m.year, size: m.sizeOnDisk ?? 0, added: m.added, poster: coverUrl(inst, m.images), tmdbId: m.tmdbId });
          }
        } else if (inst.kind === 'sonarr') {
          const series = await cache.get(`${inst.id}:series`, 60_000, () => inst.client.get<Series[]>('/api/v3/series')).catch(() => [] as Series[]);
          for (const s of series) {
            if (!byAll('series', { tvdb: s.tvdbId, tmdb: s.tmdbId, imdb: s.imdbId })) continue;
            push({ key: `${inst.id}:series:${s.id}`, kind: 'series', instance: inst.id, instanceName: inst.primary ? undefined : inst.name, arrId: s.id, title: s.title, year: s.year, size: s.statistics?.sizeOnDisk ?? 0, added: s.added, poster: coverUrl(inst, s.images), ended: s.status === 'ended', tmdbId: s.tmdbId });
          }
        }
      }),
    );
    out.sort((a, b) => b.size - a.size);
    return { supported: true as const, users, total: out.length, reclaimable: out.reduce((n, s) => n + s.size, 0), kept, items: out.slice(0, 200), checkedAt: new Date().toISOString() };
  });
}
