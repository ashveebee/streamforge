import { cache } from '../lib/cache.js';
import { HttpError } from '../lib/handle.js';
import { arrInstances } from './instances.js';
import { allLibraryItems } from './mainServer.js';
import type { JfCtx } from './jellyfin.js';
import { seerr } from './seerr.js';
import { openRequestKeys, recentRequestsOf } from './requests.js';
import { cached, genres, img, titleDetails, tmdb, tmdbReady, tmdbSettings, type TmdbListItem, type TmdbPage } from './tmdb.js';

/*
 * Discovery: what's trending, popular, coming soon and top rated, by genre,
 * and "because you asked for …", each title marked with whether it's
 * already in the library, being downloaded, requested, or can be requested.
 *
 * Titles come from TMDB when a key is set, otherwise from Seerr when it's
 * connected. Without either, discovery is off.
 */

export type MediaType = 'movie' | 'tv';
export type Status = 'available' | 'partial' | 'requested' | 'none';

export interface DiscoverItem {
  type: MediaType;
  tmdbId: number;
  title: string;
  year?: number;
  poster?: string;
  backdrop?: string;
  overview?: string;
  rating?: number;
  status: Status;
}

export const ROWS = ['trending', 'popular-movies', 'popular-tv', 'upcoming-movies', 'airing-tv', 'top-movies', 'top-tv'] as const;
export type RowId = (typeof ROWS)[number];

export async function discoverySource(): Promise<'tmdb' | 'seerr' | undefined> {
  if (tmdbReady()) return 'tmdb';
  if (seerr()) return 'seerr';
  return undefined;
}

/* --------------------------------- status --------------------------------- */

interface ArrMovie {
  tmdbId?: number;
  hasFile?: boolean;
  monitored?: boolean;
}
interface ArrSeries {
  tmdbId?: number;
  monitored?: boolean;
  statistics?: { episodeFileCount: number; episodeCount: number };
}

/** What the household already has or has asked for, by `movie:123` / `tv:456`. */
function statuses(ctx: JfCtx) {
  return cache.get(`discover:status:${ctx.userId}`, 60_000, async () => {
    const out = new Map<string, Status>();
    const rank: Record<Status, number> = { none: 0, requested: 1, partial: 2, available: 3 };
    const set = (k: string, s: Status) => {
      if (rank[s] > rank[out.get(k) ?? 'none']) out.set(k, s);
    };
    for (const k of openRequestKeys()) set(k, 'requested');
    await Promise.all(
      arrInstances().map(async (inst) => {
        if (inst.kind === 'radarr') {
          const list = await cache.get(`${inst.id}:movies`, 60_000, () => inst.client.get<ArrMovie[]>('/api/v3/movie')).catch(() => [] as ArrMovie[]);
          for (const m of list) if (m.tmdbId) set(`movie:${m.tmdbId}`, m.hasFile ? 'available' : m.monitored ? 'requested' : 'none');
        } else {
          const list = await cache.get(`${inst.id}:series`, 60_000, () => inst.client.get<ArrSeries[]>('/api/v3/series')).catch(() => [] as ArrSeries[]);
          for (const s of list) {
            if (!s.tmdbId) continue;
            const st = s.statistics;
            set(`tv:${s.tmdbId}`, st && st.episodeCount > 0 && st.episodeFileCount >= st.episodeCount ? 'available' : st && st.episodeFileCount > 0 ? 'partial' : s.monitored ? 'requested' : 'none');
          }
        }
      }),
    );
    const lib = await allLibraryItems(ctx).catch(() => undefined);
    for (const i of lib?.items ?? []) if (i.tmdb && /^\d+$/.test(i.tmdb)) set(`${i.type === 'Movie' ? 'movie' : 'tv'}:${i.tmdb}`, 'available');
    return out;
  });
}

/* ---------------------------------- TMDB ---------------------------------- */

function fromTmdb(r: TmdbListItem, fallback?: MediaType): DiscoverItem | undefined {
  const type: MediaType | undefined = r.media_type === 'movie' || r.media_type === 'tv' ? r.media_type : fallback;
  if (!type) return undefined;
  const date = r.release_date ?? r.first_air_date;
  return {
    type,
    tmdbId: r.id,
    title: r.title ?? r.name ?? 'Untitled',
    year: date ? Number(date.slice(0, 4)) || undefined : undefined,
    poster: img(r.poster_path, 'w342'),
    backdrop: img(r.backdrop_path, 'w1280'),
    overview: r.overview?.slice(0, 400),
    rating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : undefined,
    status: 'none',
  };
}

const TMDB_ROWS: Record<RowId, { path: string; type?: MediaType; region?: boolean }> = {
  trending: { path: '/trending/all/week' },
  'popular-movies': { path: '/movie/popular', type: 'movie', region: true },
  'popular-tv': { path: '/tv/popular', type: 'tv' },
  'upcoming-movies': { path: '/movie/upcoming', type: 'movie', region: true },
  'airing-tv': { path: '/tv/on_the_air', type: 'tv' },
  'top-movies': { path: '/movie/top_rated', type: 'movie', region: true },
  'top-tv': { path: '/tv/top_rated', type: 'tv' },
};

/* ---------------------------------- Seerr --------------------------------- */

interface SeerrItem {
  id: number;
  mediaType?: string;
  title?: string;
  name?: string;
  releaseDate?: string;
  firstAirDate?: string;
  posterPath?: string;
  backdropPath?: string;
  overview?: string;
  voteAverage?: number;
  mediaInfo?: { status?: number };
}

const SEERR_ROWS: Partial<Record<RowId, { path: string; type?: MediaType }>> = {
  trending: { path: '/api/v1/discover/trending' },
  'popular-movies': { path: '/api/v1/discover/movies', type: 'movie' },
  'popular-tv': { path: '/api/v1/discover/tv', type: 'tv' },
  'upcoming-movies': { path: '/api/v1/discover/movies/upcoming', type: 'movie' },
  'airing-tv': { path: '/api/v1/discover/tv/upcoming', type: 'tv' },
};

function fromSeerr(r: SeerrItem, fallback?: MediaType): DiscoverItem | undefined {
  const type: MediaType | undefined = r.mediaType === 'movie' || r.mediaType === 'tv' ? r.mediaType : fallback;
  if (!type) return undefined;
  const date = r.releaseDate ?? r.firstAirDate;
  const st = r.mediaInfo?.status ?? 0;
  return {
    type,
    tmdbId: r.id,
    title: r.title ?? r.name ?? 'Untitled',
    year: date ? Number(date.slice(0, 4)) || undefined : undefined,
    poster: img(r.posterPath, 'w342'),
    backdrop: img(r.backdropPath, 'w1280'),
    overview: r.overview?.slice(0, 400),
    rating: r.voteAverage ? Math.round(r.voteAverage * 10) / 10 : undefined,
    status: st === 5 ? 'available' : st === 4 ? 'partial' : st === 2 || st === 3 ? 'requested' : 'none',
  };
}

async function seerrPage(path: string, page: number, fallback?: MediaType, query: Record<string, string | number> = {}) {
  const res = await cache.get(`discover:seerr:${path}:${page}:${JSON.stringify(query)}`, 10 * 60_000, () =>
    seerr()!.get<{ page: number; totalPages: number; results: SeerrItem[] }>(path, { page, ...query }),
  );
  return { page: res.page, totalPages: res.totalPages, items: res.results.map((r) => fromSeerr(r, fallback)).filter((x): x is DiscoverItem => !!x) };
}

/* ---------------------------------- rows ---------------------------------- */

async function annotate(ctx: JfCtx, items: DiscoverItem[]) {
  const have = await statuses(ctx).catch(() => new Map<string, Status>());
  return items.map((i) => {
    const s = have.get(`${i.type}:${i.tmdbId}`);
    return s && s !== 'none' && (i.status === 'none' || s === 'available') ? { ...i, status: s } : i;
  });
}

async function need() {
  const source = await discoverySource();
  if (!source) throw new HttpError(404, 'Discovery needs a TMDB API key (Settings → Requests) or Seerr.', 'not_configured');
  return source;
}

/** One page of one row; `type` keeps only movies or only series. */
export async function row(ctx: JfCtx, id: RowId, page = 1, type?: MediaType) {
  const source = await need();
  if (type && TMDB_ROWS[id].type && TMDB_ROWS[id].type !== type) return { id, page, totalPages: 0, items: [] as DiscoverItem[] };
  if (source === 'tmdb') {
    // Trending can be asked for one kind directly.
    const def = id === 'trending' && type ? { path: `/trending/${type}/week`, type, region: false } : TMDB_ROWS[id];
    const region = def.region ? tmdbSettings().region : undefined;
    const res = await cached(`row:${def.path}:${page}:${region ?? ''}`, 30 * 60_000, () => tmdb<TmdbPage>(def.path, { page, region }));
    const items = res.results.map((r) => fromTmdb(r, def.type)).filter((x): x is DiscoverItem => !!x);
    return { id, page: res.page, totalPages: Math.min(res.total_pages, 500), items: await annotate(ctx, items) };
  }
  const def = SEERR_ROWS[id];
  if (!def) return { id, page, totalPages: 0, items: [] };
  const res = await seerrPage(def.path, page, def.type);
  const items = type ? res.items.filter((i) => i.type === type) : res.items;
  return { id, ...res, items: await annotate(ctx, items) };
}

/** Titles of a genre, most popular first. */
export async function genrePage(ctx: JfCtx, type: MediaType, genreId: number, page = 1) {
  const source = await need();
  if (source === 'tmdb') {
    const res = await cached(`genre:${type}:${genreId}:${page}`, 30 * 60_000, () => tmdb<TmdbPage>(`/discover/${type}`, { with_genres: genreId, sort_by: 'popularity.desc', page, 'vote_count.gte': 50 }));
    return { page: res.page, totalPages: Math.min(res.total_pages, 500), items: await annotate(ctx, res.results.map((r) => fromTmdb(r, type)).filter((x): x is DiscoverItem => !!x)) };
  }
  const res = await seerrPage(type === 'movie' ? '/api/v1/discover/movies' : '/api/v1/discover/tv', page, type, { genre: genreId });
  return { ...res, items: await annotate(ctx, res.items) };
}

export async function genreList() {
  const source = await discoverySource();
  if (source === 'tmdb') return { movie: await genres('movie').catch(() => []), tv: await genres('tv').catch(() => []) };
  if (source === 'seerr') {
    const get = (t: string) => cache.get(`discover:seerr:genres:${t}`, 24 * 3600_000, () => seerr()!.get<{ id: number; name: string }[]>(`/api/v1/genres/${t}`)).catch(() => []);
    return { movie: await get('movie'), tv: await get('tv') };
  }
  return { movie: [], tv: [] };
}

/** The discovery page: the first page of every row, "because you asked for …", and the genres. */
export async function discoverHome(ctx: JfCtx, type?: MediaType) {
  const source = await need();
  const rows = await Promise.all(
    ROWS.map((id) =>
      row(ctx, id, 1, type).catch((err: Error) => {
        console.warn(`[discover] ${id}: ${err.message}`);
        return { id, page: 1, totalPages: 0, items: [] as DiscoverItem[] };
      }),
    ),
  );
  // Recommendations from the last thing this person asked for (TMDB only).
  let because: { title: string; type: MediaType; tmdbId: number; items: DiscoverItem[] } | undefined;
  if (source === 'tmdb') {
    const last = recentRequestsOf(ctx.userId).find((r) => r.status !== 'declined' && (!type || r.type === type));
    if (last) {
      const d = await titleDetails(last.type, last.tmdbId).catch(() => undefined);
      const items = (d?.recommendations ?? []).map((r) => fromTmdb(r, last.type)).filter((x): x is DiscoverItem => !!x);
      if (items.length) because = { title: last.title, type: last.type, tmdbId: last.tmdbId, items: await annotate(ctx, items.slice(0, 20)) };
    }
  }
  return { source, rows: rows.filter((r) => r.items.length), because, genres: await genreList(), studios: await studioList() };
}

/* --------------------------- studios and networks -------------------------- */

/*
 * Well-known movie studios (TMDB companies) and TV networks/streamers (TMDB
 * networks). Names and logos are fetched from TMDB (or Seerr) so they're
 * always the real ones; the names here are only a fallback.
 */
const STUDIOS: [number, string][] = [
  [420, 'Marvel Studios'],
  [2, 'Walt Disney Pictures'],
  [3, 'Pixar'],
  [1, 'Lucasfilm'],
  [174, 'Warner Bros. Pictures'],
  [33, 'Universal Pictures'],
  [4, 'Paramount'],
  [5, 'Columbia Pictures'],
  [25, '20th Century Fox'],
  [1632, 'Lionsgate'],
  [41077, 'A24'],
  [521, 'DreamWorks Animation'],
  [10342, 'Studio Ghibli'],
  [923, 'Legendary Pictures'],
  [3172, 'Blumhouse Productions'],
  [12, 'New Line Cinema'],
];
const NETWORKS: [number, string][] = [
  [213, 'Netflix'],
  [49, 'HBO'],
  [2739, 'Disney+'],
  [2552, 'Apple TV+'],
  [1024, 'Prime Video'],
  [453, 'Hulu'],
  [4330, 'Paramount+'],
  [3353, 'Peacock'],
  [4, 'BBC One'],
  [174, 'AMC'],
  [88, 'FX'],
  [67, 'Showtime'],
  [318, 'Starz'],
  [6, 'NBC'],
  [16, 'CBS'],
  [2, 'ABC'],
];

export type StudioKind = 'company' | 'network';
export interface Studio {
  kind: StudioKind;
  id: number;
  name: string;
  logo?: string;
}

async function describeStudio(kind: StudioKind, id: number, fallback: string): Promise<Studio> {
  const source = await discoverySource();
  try {
    if (source === 'tmdb') {
      const d = await cached(`${kind}:${id}`, 7 * 86_400_000, () => tmdb<{ name: string; logo_path?: string | null }>(`/${kind}/${id}`));
      return { kind, id, name: d.name || fallback, logo: img(d.logo_path, 'w185') };
    }
    if (source === 'seerr') {
      const d = await cache.get(`discover:seerr:${kind}:${id}`, 7 * 86_400_000, () => seerr()!.get<{ name: string; logoPath?: string }>(`/api/v1/${kind === 'company' ? 'studio' : 'network'}/${id}`));
      return { kind, id, name: d.name || fallback, logo: img(d.logoPath, 'w185') };
    }
  } catch {
    /* fall back to the name we know */
  }
  return { kind, id, name: fallback };
}

export async function studioList() {
  if (!(await discoverySource())) return { movie: [] as Studio[], tv: [] as Studio[] };
  const [movie, tv] = await Promise.all([
    Promise.all(STUDIOS.map(([id, name]) => describeStudio('company', id, name))),
    Promise.all(NETWORKS.map(([id, name]) => describeStudio('network', id, name))),
  ]);
  return { movie, tv };
}

/** A studio's movies or a network's series, most popular first. */
export async function studioPage(ctx: JfCtx, kind: StudioKind, id: number, page = 1) {
  const source = await need();
  const type: MediaType = kind === 'company' ? 'movie' : 'tv';
  if (source === 'tmdb') {
    const query = kind === 'company' ? { with_companies: id } : { with_networks: id };
    const res = await cached(`studio:${kind}:${id}:${page}`, 30 * 60_000, () => tmdb<TmdbPage>(`/discover/${type}`, { ...query, sort_by: 'popularity.desc', page }));
    return { page: res.page, totalPages: Math.min(res.total_pages, 500), items: await annotate(ctx, res.results.map((r) => fromTmdb(r, type)).filter((x): x is DiscoverItem => !!x)) };
  }
  const res = await seerrPage(kind === 'company' ? `/api/v1/discover/movies/studio/${id}` : `/api/v1/discover/tv/network/${id}`, page, type);
  return { ...res, items: await annotate(ctx, res.items) };
}

/** Finds any movie studio by name (TMDB only; TMDB can't search networks). */
export async function searchStudios(q: string): Promise<Studio[]> {
  if ((await discoverySource()) !== 'tmdb') return [];
  const query = q.trim().slice(0, 80);
  if (query.length < 2) return [];
  const res = await cached(`studios:search:${query.toLowerCase()}`, 24 * 3600_000, () => tmdb<{ results: { id: number; name: string; logo_path?: string | null }[] }>('/search/company', { query }));
  return res.results.slice(0, 12).map((c) => ({ kind: 'company' as const, id: c.id, name: c.name, logo: img(c.logo_path, 'w185') }));
}
