import { pool } from '../lib/pool.js';
import { arrInstances, type ArrInstance } from './instances.js';
import { coverUrl } from './arr.js';
import { jf, serverApiKey } from './jellyfin.js';
import { idKeys, mainEmby, mainPlex, mainSilo, mediaReady } from './mainServer.js';
import * as plex from './plex.js';
import { recordedPlays } from './reclaim.js';
import * as silo from './silo.js';

/*
 * When each title was last watched, sure enough to delete by.
 *
 * Cleanup suggestions shrug off a library or a person that couldn't be read,
 * which is fine for a list someone looks over. Removing titles on a schedule
 * needs the opposite: everything is read fresh, any failure throws, and a
 * title only counts as unwatched when the media server has it and its history
 * reaches back far enough to say so.
 */

export class WatchStateError extends Error {}

export interface OwnedTitle {
  key: string;
  kind: 'movie' | 'series';
  instance: string;
  arrId: number;
  tmdbId?: number;
  title: string;
  year?: number;
  size: number;
  /** Newest of: added to the app, and its latest file. */
  added?: number;
  /** Where its files are, as the app sees it. */
  path?: string;
  poster?: string;
  /** Undefined: never watched. */
  lastWatched?: number;
}

interface Known {
  type: 'Series' | 'Movie';
  tmdb?: string;
  tvdb?: string;
  imdb?: string;
  lastPlayed?: number;
}

interface JfItem {
  Id: string;
  Type: string;
  SeriesId?: string;
  ProviderIds?: Record<string, string>;
  UserData?: { LastPlayedDate?: string; Played?: boolean; PlaybackPositionTicks?: number };
}

/** Why the media server can't say for sure what's unwatched, or undefined when it can. */
export function watchStateBlocker(): 'no_server' | 'emby' | 'api_key' | undefined {
  if (!mediaReady()) return 'no_server';
  if (mainEmby()) return 'emby';
  if (!mainPlex() && !mainSilo() && !serverApiKey()) return 'api_key';
  return undefined;
}

async function jellyfinLibrary(): Promise<Known[]> {
  const token = serverApiKey();
  if (!token) throw new WatchStateError('Needs a Jellyfin API key');
  const ask = <T>(path: string, query?: Record<string, string | number | boolean>) => jf<T>(path, token, 'streamforge-server', query);
  const users = await ask<{ Id: string; Policy?: { IsDisabled?: boolean; IsAdministrator?: boolean; EnableAllFolders?: boolean } }[]>('/Users');
  const admin = users.find((u) => u.Policy?.IsAdministrator && u.Policy.EnableAllFolders && !u.Policy.IsDisabled) ?? users.find((u) => u.Policy?.IsAdministrator);
  if (!admin) throw new WatchStateError('Couldn’t read Jellyfin’s users');
  const lib = await ask<{ Items: JfItem[] }>('/Items', { userId: admin.Id, Recursive: true, IncludeItemTypes: 'Movie,Series', Fields: 'ProviderIds', EnableImages: false });
  const last = new Map<string, number>();
  const now = Date.now();
  // Disabled people count too: their account may only be switched off for now.
  for (const u of users) {
    for (const filter of ['IsPlayed', 'IsResumable']) {
      const res = await ask<{ Items: JfItem[] }>('/Items', { userId: u.Id, Recursive: true, IncludeItemTypes: 'Movie,Episode', Filters: filter, EnableImages: false, EnableTotalRecordCount: false });
      for (const i of res.Items) {
        const id = i.Type === 'Episode' ? i.SeriesId : i.Id;
        if (!id) continue;
        // Marked as watched without a date: nobody can say when, so treat it as just now.
        const at = i.UserData?.LastPlayedDate ? Date.parse(i.UserData.LastPlayedDate) : now;
        if (!((last.get(id) ?? 0) >= at)) last.set(id, Number.isNaN(at) ? now : at);
      }
    }
  }
  return lib.Items.map((i) => ({ type: i.Type as 'Series' | 'Movie', tmdb: i.ProviderIds?.Tmdb, tvdb: i.ProviderIds?.Tvdb, imdb: i.ProviderIds?.Imdb, lastPlayed: last.get(i.Id) }));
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
  path?: string;
  movieFile?: { dateAdded?: string };
  images?: Parameters<typeof coverUrl>[1];
}
interface Series {
  id: number;
  title: string;
  year?: number;
  tmdbId?: number;
  tvdbId?: number;
  imdbId?: string;
  added?: string;
  path?: string;
  statistics?: { sizeOnDisk?: number };
  images?: Parameters<typeof coverUrl>[1];
}

/**
 * Every movie and series with files in Radarr and Sonarr that the media server
 * also has, with when it was last watched. Throws when anything couldn't be
 * read, or when the watch history doesn't reach back to `since`.
 */
export async function verifiedTitles(since: number): Promise<OwnedTitle[]> {
  const blocker = watchStateBlocker();
  if (blocker) throw new WatchStateError(blocker === 'emby' ? 'Emby doesn’t say what everyone has watched' : blocker === 'api_key' ? 'Needs a Jellyfin API key' : 'No media server is set up');
  const p = mainPlex();
  const si = mainSilo();
  let known: Known[];
  if (p || si) {
    const lib = p ? await plex.verifiedLibrary(p) : await silo.verifiedLibrary(si!, since);
    if (lib.since > since) throw new WatchStateError('The server’s watch history doesn’t go back far enough. Pick a shorter time.');
    known = lib.items;
  } else known = await jellyfinLibrary();
  if (!known.length) throw new WatchStateError('The media server’s library came back empty');

  const last = new Map<string, number>();
  const has = new Set<string>();
  /** Older Sonarr versions only know TVDB ids; the media server often has the TMDB one. */
  const tmdbOf = new Map<string, number>();
  for (const i of known) {
    for (const k of idKeys(i)) {
      const id = `${i.type}:${k}`;
      has.add(id);
      if (Number(i.tmdb)) tmdbOf.set(id, Number(i.tmdb));
      if (i.lastPlayed) last.set(id, Math.max(last.get(id) ?? 0, i.lastPlayed));
    }
  }
  const recorded = recordedPlays();
  const lookup = (type: Known['type'], ids: Parameters<typeof idKeys>[0], title: string) => {
    const keys = idKeys(ids).map((k) => `${type}:${k}`);
    if (!keys.some((k) => has.has(k))) return undefined;
    return { tmdb: keys.map((k) => tmdbOf.get(k)).find(Boolean), at: Math.max(0, ...keys.map((k) => last.get(k) ?? 0), recorded.get(title.toLowerCase()) ?? 0) || undefined };
  };
  const time = (...dates: (string | undefined)[]) => Math.max(0, ...dates.map((d) => (d ? Date.parse(d) || 0 : 0))) || undefined;

  const lists = await Promise.all(
    arrInstances().map(async (inst: ArrInstance): Promise<OwnedTitle[]> => {
      if (inst.kind === 'radarr') {
        const movies = await inst.client.get<Movie[]>('/api/v3/movie');
        return movies.flatMap((m) => {
          if (!m.hasFile || !m.sizeOnDisk) return [];
          const w = lookup('Movie', { tmdb: m.tmdbId, imdb: m.imdbId }, m.title);
          return w ? [{ key: `${inst.id}:movie:${m.id}`, kind: 'movie' as const, instance: inst.id, arrId: m.id, tmdbId: m.tmdbId || w.tmdb, path: m.path, title: m.title, year: m.year, size: m.sizeOnDisk, added: time(m.added, m.movieFile?.dateAdded), poster: coverUrl(inst, m.images), lastWatched: w.at }] : [];
        });
      }
      const series = await inst.client.get<Series[]>('/api/v3/series');
      const owned = series.flatMap((s) => {
        const size = s.statistics?.sizeOnDisk;
        if (!size) return [];
        const w = lookup('Series', { tvdb: s.tvdbId, tmdb: s.tmdbId, imdb: s.imdbId }, s.title);
        return w ? [{ key: `${inst.id}:series:${s.id}`, kind: 'series' as const, instance: inst.id, arrId: s.id, tmdbId: s.tmdbId || w.tmdb, path: s.path, title: s.title, year: s.year, size, added: time(s.added), poster: coverUrl(inst, s.images), lastWatched: w.at }] : [];
      });
      // A show added years ago can have got a new season yesterday. Only worth asking for shows that look old enough to go.
      return pool(owned, 4, async (t) => {
        if (!t.added || t.added > since || (t.lastWatched ?? 0) > since) return t;
        const files = await inst.client.get<{ dateAdded?: string }[]>('/api/v3/episodefile', { seriesId: t.arrId });
        return { ...t, added: Math.max(t.added, ...files.map((f) => time(f.dateAdded) ?? 0)) };
      });
    }),
  );
  return lists.flat();
}
