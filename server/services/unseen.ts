import { cache } from '../lib/cache.js';
import { db } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { pool } from '../lib/pool.js';
import { jf, remote, serverApiKey } from './jellyfin.js';
import { mainEmby, mainLibraryItems, mainPlex, mainSilo, type LibraryEntry } from './mainServer.js';
import { plexHistoryPlays } from './plexUsers.js';
import * as silo from './silo.js';
import { titleDetails, tmdbReady } from './tmdb.js';
import { plainTitle as norm } from './wrappedStats.js';

/*
 * Movies someone hasn't seen yet, for movie nights and Ask StreamForge.
 *
 * Jellyfin and Emby are asked as that person, so a child's account only ever
 * brings titles they're allowed to see. Plex and Silo don't offer that; there
 * the library is matched against the server's watch history by name.
 */

export interface MovieCard {
  id: string;
  title: string;
  year?: number;
  overview?: string;
  minutes?: number;
  rating?: number;
  certificate?: string;
  genres: string[];
  tmdbId?: number;
  poster?: { itemId: string; server?: string; tag?: string };
  link?: string;
}

export interface Viewer {
  id: string;
  name: string;
}

interface JfMovie {
  Id: string;
  Name: string;
  ProductionYear?: number;
  Overview?: string;
  RunTimeTicks?: number;
  CommunityRating?: number;
  OfficialRating?: string;
  Genres?: string[];
  ProviderIds?: Record<string, string>;
}

const usesJellyfinApi = () => !mainPlex() && !mainSilo();

function ask<T>(path: string, query?: Record<string, string | number | boolean | undefined>) {
  const e = mainEmby();
  if (e) return remote<T>(e, path, query);
  const key = serverApiKey();
  if (!key) throw new HttpError(409, 'Add a Jellyfin API key in Settings first, so StreamForge can see what each person has watched.', 'needs_api_key');
  return jf<T>(path, key, 'streamforge-server', query);
}

/** What StreamForge itself has seen someone watch most of a film's worth of. */
function recordedSeen(v: Viewer) {
  const rows = db
    .prepare('SELECT title, SUM(watched_ms) AS ms FROM plays WHERE series IS NULL AND (user_id = ? OR lower(user_name) = lower(?)) GROUP BY title')
    .all(v.id, v.name) as { title: string; ms: number }[];
  // Ten minutes in and switched off isn't "seen".
  return new Set(rows.filter((r) => r.ms >= 40 * 60_000).map((r) => norm(r.title)));
}

/** Movies one person hasn't watched and may see. */
export async function unseenMovies(v: Viewer): Promise<MovieCard[]> {
  const seen = recordedSeen(v);
  if (usesJellyfinApi()) {
    const e = mainEmby();
    const res = await cache.get(`unseen:${v.id}`, 5 * 60_000, () =>
      ask<{ Items: JfMovie[] }>('/Items', {
        UserId: v.id,
        IncludeItemTypes: 'Movie',
        Recursive: true,
        Filters: 'IsUnplayed',
        Fields: 'Overview,Genres,ProviderIds',
        EnableImages: false,
        EnableUserData: false,
        EnableTotalRecordCount: false,
      }),
    );
    return (res.Items ?? [])
      .filter((i) => !seen.has(norm(i.Name)))
      .map((i) => ({
        id: i.Id,
        title: i.Name,
        year: i.ProductionYear,
        overview: i.Overview,
        minutes: i.RunTimeTicks ? Math.round(i.RunTimeTicks / 600_000_000) : undefined,
        rating: i.CommunityRating,
        certificate: i.OfficialRating,
        genres: i.Genres ?? [],
        tmdbId: Number(i.ProviderIds?.Tmdb) || undefined,
        poster: { itemId: i.Id, server: e?.id },
        link: Number(i.ProviderIds?.Tmdb) ? `/media/movie/${Number(i.ProviderIds!.Tmdb)}` : e ? undefined : `/media/jellyfin/${i.Id}`,
      }));
  }
  const p = mainPlex();
  const si = mainSilo();
  // All of it: a film someone saw years ago is still one they've seen.
  const history = p ? await plexHistoryPlays(p, 0, true) : await silo.playsSince(si!, 0, 200_000);
  for (const h of history) if (h.userId === v.id || h.user.toLowerCase() === v.name.toLowerCase()) seen.add(norm(h.title));
  const server = (p ?? si)!.id;
  const items: Omit<LibraryEntry, 'server'>[] = await mainLibraryItems({ token: '', deviceId: 'streamforge-server', userId: '' });
  return items
    .filter((i) => i.type === 'Movie' && !seen.has(norm(i.name)))
    .map((i) => ({ id: i.id, title: i.name, year: i.year, minutes: i.minutes, rating: i.rating, certificate: i.certificate, genres: i.genres ?? [], overview: i.overview, tmdbId: Number(i.tmdb) || undefined, poster: { itemId: i.id, server, tag: i.tag }, link: Number(i.tmdb) ? `/media/movie/${Number(i.tmdb)}` : undefined }));
}

/** Movies none of these people have seen, that all of them may see. */
export async function unseenByAll(people: Viewer[]) {
  const lists = await Promise.all(
    people.map((v) =>
      unseenMovies(v).catch((err: Error) => {
        throw err instanceof HttpError ? err : new HttpError(502, `Couldn’t read what ${v.name} has watched: ${err.message}`);
      }),
    ),
  );
  const [first = [], ...rest] = lists;
  const others = rest.map((l) => new Set(l.map((m) => m.id)));
  return first.filter((m) => others.every((s) => s.has(m.id)));
}

/** Fills in what Plex's and Silo's library lists leave out, from TMDB when there's a key. */
export async function withDetails(movies: MovieCard[]) {
  if (!tmdbReady()) return movies;
  return pool(movies, 10, async (m) => {
    if (!m.tmdbId || (m.overview && m.minutes && m.genres.length)) return m;
    const d = await titleDetails('movie', m.tmdbId).catch(() => undefined);
    return d ? { ...m, overview: m.overview ?? d.overview, minutes: m.minutes ?? (d.runtime || undefined), rating: m.rating ?? d.voteAverage, genres: m.genres.length ? m.genres : (d.genres?.map((g) => g.name) ?? []) } : m;
  });
}

/** Whoever has an account on the media server, to pick from. */
export async function viewers(): Promise<Viewer[]> {
  if (usesJellyfinApi()) {
    const users = await cache.get('unseen:people', 5 * 60_000, () => ask<{ Id: string; Name: string; Policy?: { IsDisabled?: boolean } }[]>('/Users'));
    return users.filter((u) => !u.Policy?.IsDisabled).map((u) => ({ id: u.Id, name: u.Name }));
  }
  const rows = db.prepare('SELECT user_id AS id, MAX(user_name) AS name FROM plays WHERE user_id IS NOT NULL AND user_name IS NOT NULL AND server IS NULL GROUP BY user_id').all() as unknown as Viewer[];
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
