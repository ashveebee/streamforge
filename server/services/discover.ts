import { cache } from '../lib/cache.js';
import { readPref, writePref } from '../lib/db.js';
import { HttpError } from '../lib/handle.js';
import { arrInstances } from './instances.js';
import { allLibraryItems } from './mainServer.js';
import type { JfCtx } from './jellyfin.js';
import { seerr } from './seerr.js';
import { watchHistory } from './history.js';
import { blockedKeys, openRequestKeys, recentRequestsOf } from './requests.js';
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
  /** When it arrived (recently added). */
  addedAt?: number;
  /** For personal picks: the title someone watched that led here. */
  reason?: string;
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
export function titleStatuses(ctx: JfCtx) {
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

/* --------------------------- hiding what you have -------------------------- */

/*
 * Each person can hide titles that are already in the library (and, if they
 * like, ones already requested) from Discover's lists. Series that are only
 * partly there stay, since a missing season is still worth asking for. An
 * admin picks the default; a person's own choice wins.
 */
export const HIDE_MODES = ['none', 'available', 'requested'] as const;
export type HideMode = (typeof HIDE_MODES)[number];
const HIDE_DEFAULT = 'discoverHideDefault';
const hideKey = (userId: string) => `discoverHide:${userId}`;
const isHideMode = (x: unknown): x is HideMode => (HIDE_MODES as readonly unknown[]).includes(x);

export const hideDefault = (): HideMode => {
  const v = readPref<unknown>(HIDE_DEFAULT, 'none');
  return isHideMode(v) ? v : 'none';
};
export function setHideDefault(mode: HideMode) {
  writePref(HIDE_DEFAULT, mode);
}
/** This person's own choice, if they've made one. */
export const ownHide = (userId: string): HideMode | undefined => {
  const v = readPref<unknown>(hideKey(userId), null);
  return isHideMode(v) ? v : undefined;
};
/** `null` goes back to the admin's default. */
export function setOwnHide(userId: string, mode: HideMode | null) {
  writePref(hideKey(userId), mode);
}
export const hideFor = (userId: string) => ownHide(userId) ?? hideDefault();
export const discoverPrefs = (userId: string) => ({ hide: hideFor(userId), own: ownHide(userId) ?? null, default: hideDefault() });

const isHidden = (mode: HideMode, s: Status) => (mode === 'available' ? s === 'available' : mode === 'requested' ? s === 'available' || s === 'requested' : false);

/** Marks each title as in the library, requested and so on; drops blocked titles and, unless `keepAll`, the ones this person hides. */
async function annotate(ctx: JfCtx, items: DiscoverItem[], opts: { keepAll?: boolean } = {}) {
  const have = await titleStatuses(ctx).catch(() => new Map<string, Status>());
  // Titles an admin has blocked from requests aren't shown at all.
  const blocked = blockedKeys();
  const hide = opts.keepAll ? 'none' : hideFor(ctx.userId);
  return items
    .filter((i) => !blocked.has(`${i.type}:${i.tmdbId}`))
    .map((i) => {
      const s = have.get(`${i.type}:${i.tmdbId}`);
      return s && s !== 'none' && (i.status === 'none' || s === 'available') ? { ...i, status: s } : i;
    })
    .filter((i) => !isHidden(hide, i.status));
}

interface RawPage {
  page: number;
  totalPages: number;
  items: DiscoverItem[];
}

/** Fewer titles than this after hiding, and the next page is fetched too. */
const MIN_PAGE = 12;
const itemKey = (i: DiscoverItem) => `${i.type}:${i.tmdbId}`;

/**
 * One page of a list, annotated. Hiding what's already here can leave a page
 * thin, so it's topped up from the following pages (a few at most); `page`
 * is then the last page used, so "load more" carries on after it.
 */
async function filled(ctx: JfCtx, page: number, fetch: (p: number) => Promise<RawPage>) {
  let res = await fetch(page);
  let items = await annotate(ctx, res.items);
  const hiding = hideFor(ctx.userId) !== 'none';
  for (let n = 0; hiding && items.length < MIN_PAGE && res.page < res.totalPages && n < 3; n++) {
    res = await fetch(res.page + 1);
    const seen = new Set(items.map(itemKey));
    items = [...items, ...(await annotate(ctx, res.items)).filter((i) => !seen.has(itemKey(i)))];
  }
  return { page: res.page, totalPages: res.totalPages, items };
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
    return {
      id,
      ...(await filled(ctx, page, async (p) => {
        const res = await cached(`row:${def.path}:${p}:${region ?? ''}`, 30 * 60_000, () => tmdb<TmdbPage>(def.path, { page: p, region }));
        return { page: res.page, totalPages: Math.min(res.total_pages, 500), items: res.results.map((r) => fromTmdb(r, def.type)).filter((x): x is DiscoverItem => !!x) };
      })),
    };
  }
  const def = SEERR_ROWS[id];
  if (!def) return { id, page, totalPages: 0, items: [] };
  return {
    id,
    ...(await filled(ctx, page, async (p) => {
      const res = await seerrPage(def.path, p, def.type);
      return { ...res, items: type ? res.items.filter((i) => i.type === type) : res.items };
    })),
  };
}

const tmdbPage = (res: TmdbPage, type: MediaType): RawPage => ({ page: res.page, totalPages: Math.min(res.total_pages, 500), items: res.results.map((r) => fromTmdb(r, type)).filter((x): x is DiscoverItem => !!x) });

/** Titles of a genre, most popular first. */
export async function genrePage(ctx: JfCtx, type: MediaType, genreId: number, page = 1) {
  const source = await need();
  if (source === 'tmdb')
    return filled(ctx, page, async (p) => tmdbPage(await cached(`genre:${type}:${genreId}:${p}`, 30 * 60_000, () => tmdb<TmdbPage>(`/discover/${type}`, { with_genres: genreId, sort_by: 'popularity.desc', page: p, 'vote_count.gte': 50 })), type));
  return filled(ctx, page, (p) => seerrPage(type === 'movie' ? '/api/v1/discover/movies' : '/api/v1/discover/tv', p, type, { genre: genreId }));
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

/* ------------------------ picked from your watch history ------------------------ */

/*
 * Personal suggestions from what someone has actually watched. Their recent
 * plays (with a TMDB id, so they can be matched) become "seeds": a movie
 * counts once, a series more the more episodes were watched (up to a point),
 * and recent plays count more than old ones. Each seed's TMDB
 * recommendations are pooled, so a title suggested by several things you
 * watched comes first. Titles already in the library or requested are left
 * out: these rows are for finding something to ask for.
 */

interface Seed {
  type: MediaType;
  tmdbId: number;
  title: string;
  weight: number;
}

const SEEDS = 8;
/** How fast an old play stops counting: a play this many days ago counts about a third. */
const DECAY_DAYS = 45;
/** Episodes of one series that add weight; more than this says little more. */
const MAX_EPISODES = 8;

async function watchSeeds(ctx: JfCtx, userName: string) {
  const h = await watchHistory(ctx, { days: 365, user: userName });
  const now = Date.now();
  const by = new Map<string, Seed & { episodes: number }>();
  for (const r of h.rows) {
    const m = r.link?.match(/^\/media\/(movie|tv)\/(\d+)$/);
    if (!m) continue;
    const type = m[1] as MediaType;
    const tmdbId = Number(m[2]);
    const k = `${type}:${tmdbId}`;
    const recency = Math.exp(-Math.max(0, now - Date.parse(r.at)) / 86_400_000 / DECAY_DAYS);
    const s = by.get(k) ?? { type, tmdbId, title: r.title, weight: 0, episodes: 0 };
    if (type === 'movie') s.weight += recency;
    else if (s.episodes < MAX_EPISODES) {
      s.weight += recency * 0.3;
      s.episodes++;
    }
    by.set(k, s);
  }
  return { seeds: [...by.values()].sort((a, b) => b.weight - a.weight).slice(0, SEEDS), watched: new Set(by.keys()) };
}

/** Raw picks for one person (before library status), cached for an hour. */
function rawPicks(ctx: JfCtx, userName: string) {
  return cache.get(`discover:picks:${ctx.userId}`, 60 * 60_000, async () => {
    const { seeds, watched } = await watchSeeds(ctx, userName);
    const pool = new Map<string, { item: DiscoverItem; score: number; from: Seed }>();
    const bySeed = await Promise.all(
      seeds.map(async (seed) => {
        const d = await titleDetails(seed.type, seed.tmdbId).catch(() => undefined);
        const recs = (d?.recommendations ?? []).map((r) => fromTmdb(r, seed.type)).filter((x): x is DiscoverItem => !!x && !watched.has(itemKey(x)));
        recs.forEach((item, rank) => {
          const k = itemKey(item);
          const gain = seed.weight * (1 - rank / (recs.length + 5));
          const cur = pool.get(k);
          if (cur) {
            cur.score += gain;
            if (seed.weight > cur.from.weight) cur.from = seed;
          } else pool.set(k, { item, score: gain, from: seed });
        });
        return { seed: { title: seed.title, type: seed.type, tmdbId: seed.tmdbId }, items: recs };
      }),
    );
    return {
      picked: [...pool.values()].sort((a, b) => b.score - a.score).map((e) => ({ ...e.item, reason: e.from.title })),
      bySeed,
    };
  });
}

/** Only what can still be asked for: not in the library, not already requested. */
const askable = (i: DiscoverItem) => i.status === 'none' || i.status === 'partial';

/** "Picked for you" and up to two "Because you watched …" rows (TMDB only). */
export async function personalPicks(ctx: JfCtx, userName: string, type?: MediaType) {
  const empty = { picked: [] as DiscoverItem[], watched: [] as { title: string; type: MediaType; tmdbId: number; items: DiscoverItem[] }[] };
  if ((await discoverySource()) !== 'tmdb' || !userName) return empty;
  const raw = await rawPicks(ctx, userName).catch((err: Error) => {
    console.warn(`[discover] picks: ${err.message}`);
    return undefined;
  });
  if (!raw) return empty;
  const fresh = async (items: DiscoverItem[]) => (await annotate(ctx, items.filter((i) => !type || i.type === type), { keepAll: true })).filter(askable);
  const picked = (await fresh(raw.picked)).slice(0, 20);
  // Seeds' own rows, skipping ones that would mostly repeat "Picked for you"'s first titles.
  const shown = new Set(picked.slice(0, 10).map(itemKey));
  const watched: typeof empty.watched = [];
  for (const s of raw.bySeed) {
    if (watched.length >= 2) break;
    if (type && s.seed.type !== type) continue;
    const items = (await fresh(s.items)).slice(0, 20);
    if (items.length < 6 || items.filter((i) => shown.has(itemKey(i))).length > items.length / 2) continue;
    watched.push({ ...s.seed, items });
    for (const i of items.slice(0, 10)) shown.add(itemKey(i));
  }
  return { picked: picked.length >= 6 ? picked : [], watched };
}

/** The discovery page: the first page of every row, personal picks, "because you asked for …", and the genres. */
export async function discoverHome(ctx: JfCtx, type?: MediaType, userName = '') {
  const source = await need();
  const [rows, picks] = await Promise.all([
    Promise.all(
      ROWS.map((id) =>
        row(ctx, id, 1, type).catch((err: Error) => {
          console.warn(`[discover] ${id}: ${err.message}`);
          return { id, page: 1, totalPages: 0, items: [] as DiscoverItem[] };
        }),
      ),
    ),
    personalPicks(ctx, userName, type),
  ]);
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
  // Admins' own rows (TMDB), then what's arrived lately.
  const custom = source === 'tmdb'
    ? await Promise.all(
        customRows()
          .filter((c) => !type || c.type === type)
          .map(async (c) => ({ id: c.id, name: c.name, type: c.type, filters: c.filters, items: (await browse(ctx, c.type, c.filters, 1).catch(() => ({ items: [] as DiscoverItem[] }))).items })),
      )
    : [];
  const recent = (await recentlyAdded().catch(() => [] as DiscoverItem[])).filter((i) => !type || i.type === type);
  return {
    source,
    rows: rows.filter((r) => r.items.length),
    picked: picks.picked,
    watched: picks.watched,
    because: because?.items.length ? because : undefined,
    custom: custom.filter((c) => c.items.length),
    recent,
    prefs: discoverPrefs(ctx.userId),
    genres: await genreList(),
    studios: await studioList(),
  };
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
    return filled(ctx, page, async (p) => tmdbPage(await cached(`studio:${kind}:${id}:${p}`, 30 * 60_000, () => tmdb<TmdbPage>(`/discover/${type}`, { ...query, sort_by: 'popularity.desc', page: p })), type));
  }
  return filled(ctx, page, (p) => seerrPage(kind === 'company' ? `/api/v1/discover/movies/studio/${id}` : `/api/v1/discover/tv/network/${id}`, p, type));
}

/** Finds any movie studio by name (TMDB only; TMDB can't search networks). */
export async function searchStudios(q: string): Promise<Studio[]> {
  if ((await discoverySource()) !== 'tmdb') return [];
  const query = q.trim().slice(0, 80);
  if (query.length < 2) return [];
  const res = await cached(`studios:search:${query.toLowerCase()}`, 24 * 3600_000, () => tmdb<{ results: { id: number; name: string; logo_path?: string | null }[] }>('/search/company', { query }));
  return res.results.slice(0, 12).map((c) => ({ kind: 'company' as const, id: c.id, name: c.name, logo: img(c.logo_path, 'w185') }));
}

/* -------------------------------- collections ------------------------------- */

interface TmdbCollection {
  id: number;
  name: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  parts: TmdbListItem[];
}

/** A film series (e.g. every Toy Story), oldest first, each marked as in the library, requested or not. */
export async function collection(ctx: JfCtx, id: number) {
  const source = await need();
  if (source === 'tmdb') {
    const c = await cached(`collection:${id}`, 24 * 3600_000, () => tmdb<TmdbCollection>(`/collection/${id}`));
    const parts = [...c.parts].sort((a, b) => (a.release_date ?? '9999').localeCompare(b.release_date ?? '9999'));
    return { id: c.id, name: c.name, overview: c.overview, poster: img(c.poster_path, 'w342'), backdrop: img(c.backdrop_path, 'w1280'), items: await annotate(ctx, parts.map((p) => fromTmdb(p, 'movie')).filter((x): x is DiscoverItem => !!x), { keepAll: true }) };
  }
  const c = await cache.get(`discover:seerr:collection:${id}`, 24 * 3600_000, () =>
    seerr()!.get<{ id: number; name: string; overview?: string; posterPath?: string; backdropPath?: string; parts: SeerrItem[] }>(`/api/v1/collection/${id}`),
  );
  const parts = [...c.parts].sort((a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999'));
  return { id: c.id, name: c.name, overview: c.overview, poster: img(c.posterPath, 'w342'), backdrop: img(c.backdropPath, 'w1280'), items: await annotate(ctx, parts.map((p) => fromSeerr(p, 'movie')).filter((x): x is DiscoverItem => !!x), { keepAll: true }) };
}

/* --------------------------------- people --------------------------------- */

interface TmdbPerson {
  id: number;
  name: string;
  biography?: string;
  birthday?: string | null;
  deathday?: string | null;
  place_of_birth?: string | null;
  profile_path?: string | null;
  known_for_department?: string;
  combined_credits?: { cast?: (TmdbListItem & { character?: string; popularity?: number })[]; crew?: (TmdbListItem & { job?: string; popularity?: number })[] };
}

/** An actor's (or director's) page: who they are and what they're in, most popular first. */
export async function person(ctx: JfCtx, id: number) {
  const source = await need();
  let base: { id: number; name: string; biography?: string; birthday?: string; deathday?: string; placeOfBirth?: string; photo?: string; department?: string };
  let credits: (DiscoverItem & { role?: string; popularity: number })[] = [];
  if (source === 'tmdb') {
    const p = await cached(`person:${id}`, 24 * 3600_000, () => tmdb<TmdbPerson>(`/person/${id}`, { append_to_response: 'combined_credits' }));
    base = { id: p.id, name: p.name, biography: p.biography || undefined, birthday: p.birthday ?? undefined, deathday: p.deathday ?? undefined, placeOfBirth: p.place_of_birth ?? undefined, photo: img(p.profile_path, 'w342'), department: p.known_for_department };
    const cast = (p.combined_credits?.cast ?? []).map((c) => ({ c, role: c.character }));
    const crew = (p.combined_credits?.crew ?? []).filter((c) => c.job === 'Director' || c.job === 'Creator').map((c) => ({ c, role: c.job }));
    for (const { c, role } of [...cast, ...crew]) {
      const item = fromTmdb(c);
      if (item) credits.push({ ...item, role, popularity: c.popularity ?? 0 });
    }
  } else {
    const p = await cache.get(`discover:seerr:person:${id}`, 24 * 3600_000, () =>
      seerr()!.get<{ id: number; name: string; biography?: string; birthday?: string; deathday?: string; placeOfBirth?: string; profilePath?: string; knownForDepartment?: string }>(`/api/v1/person/${id}`),
    );
    const cc = await cache
      .get(`discover:seerr:person:${id}:credits`, 24 * 3600_000, () => seerr()!.get<{ cast?: (SeerrItem & { character?: string; popularity?: number })[] }>(`/api/v1/person/${id}/combined_credits`))
      .catch(() => ({ cast: [] as (SeerrItem & { character?: string; popularity?: number })[] }));
    base = { id: p.id, name: p.name, biography: p.biography, birthday: p.birthday, deathday: p.deathday, placeOfBirth: p.placeOfBirth, photo: img(p.profilePath, 'w342'), department: p.knownForDepartment };
    for (const c of cc.cast ?? []) {
      const item = fromSeerr(c);
      if (item) credits.push({ ...item, role: c.character, popularity: c.popularity ?? 0 });
    }
  }
  // One entry per title, most popular first.
  const seen = new Set<string>();
  credits = credits.sort((a, b) => b.popularity - a.popularity).filter((c) => !seen.has(`${c.type}:${c.tmdbId}`) && seen.add(`${c.type}:${c.tmdbId}`));
  const annotated = await annotate(ctx, credits.slice(0, 120), { keepAll: true });
  const roles = new Map(credits.map((c) => [`${c.type}:${c.tmdbId}`, c.role]));
  return { ...base, credits: annotated.map((i) => ({ ...i, role: roles.get(`${i.type}:${i.tmdbId}`) })) };
}

/* ------------------------------ browse with filters ----------------------------- */

export interface BrowseFilters {
  genre?: number;
  company?: number;
  network?: number;
  keyword?: number;
  yearFrom?: number;
  yearTo?: number;
  language?: string;
  minRating?: number;
  sort?: 'popular' | 'rating' | 'newest';
}

const SORT: Record<NonNullable<BrowseFilters['sort']>, (t: MediaType) => string> = {
  popular: () => 'popularity.desc',
  rating: () => 'vote_average.desc',
  newest: (t) => (t === 'movie' ? 'primary_release_date.desc' : 'first_air_date.desc'),
};

/** Movies or series by any mix of genre, studio, network, keyword, years, language and rating (TMDB). */
export async function browse(ctx: JfCtx, type: MediaType, f: BrowseFilters, page = 1) {
  const source = await need();
  if (source !== 'tmdb') {
    // Seerr: genre or studio/network lists, without the extra filters.
    if (f.company || f.network) return studioPage(ctx, f.company ? 'company' : 'network', (f.company ?? f.network)!, page);
    if (f.genre) return genrePage(ctx, type, f.genre, page);
    return row(ctx, type === 'movie' ? 'popular-movies' : 'popular-tv', page);
  }
  const date = type === 'movie' ? 'primary_release_date' : 'first_air_date';
  const q = (p: number): Record<string, string | number | undefined> => ({
    page: p,
    sort_by: SORT[f.sort ?? 'popular'](type),
    with_genres: f.genre,
    with_companies: type === 'movie' ? f.company : undefined,
    with_networks: type === 'tv' ? f.network : undefined,
    with_keywords: f.keyword,
    with_original_language: f.language,
    'vote_average.gte': f.minRating,
    // Ratings from a handful of votes aren't worth much.
    'vote_count.gte': f.sort === 'rating' || f.minRating ? 100 : undefined,
    [`${date}.gte`]: f.yearFrom ? `${f.yearFrom}-01-01` : undefined,
    [`${date}.lte`]: f.yearTo ? `${f.yearTo}-12-31` : f.sort === 'newest' ? new Date().toISOString().slice(0, 10) : undefined,
  });
  return filled(ctx, page, async (p) => tmdbPage(await cached(`browse:${type}:${JSON.stringify(q(p))}`, 30 * 60_000, () => tmdb<TmdbPage>(`/discover/${type}`, q(p))), type));
}

/** TMDB keywords by name, for custom rows. */
export async function searchKeywords(q: string) {
  if ((await discoverySource()) !== 'tmdb' || q.trim().length < 2) return [];
  const r = await cached(`keywords:${q.trim().toLowerCase()}`, 24 * 3600_000, () => tmdb<{ results: { id: number; name: string }[] }>('/search/keyword', { query: q.trim().slice(0, 80) }));
  return r.results.slice(0, 15);
}

/* ------------------------------ custom rows ----------------------------- */

export interface CustomRow {
  id: string;
  name: string;
  type: MediaType;
  filters: BrowseFilters;
  /** The keyword's name, for the settings list. */
  keywordName?: string;
}

const ROWS_PREF = 'discoverRows';
export const customRows = () => readPref<CustomRow[]>(ROWS_PREF, []);
export function saveCustomRows(rows: CustomRow[]) {
  writePref(ROWS_PREF, rows.slice(0, 20));
  return customRows();
}

/* ------------------------------ recently added ----------------------------- */

interface RecentMovie {
  tmdbId?: number;
  title: string;
  year?: number;
  hasFile?: boolean;
  movieFile?: { dateAdded?: string };
  images?: { coverType: string; remoteUrl?: string }[];
}
interface HistoryRecord {
  date: string;
  series?: { tmdbId?: number; title: string; year?: number; images?: { coverType: string; remoteUrl?: string }[] };
}

/** What arrived lately, from Radarr's files and Sonarr's imports. */
export async function recentlyAdded(): Promise<DiscoverItem[]> {
  return cache.get('discover:recent', 10 * 60_000, async () => {
    const out: (DiscoverItem & { at: number })[] = [];
    const poster = (imgs?: { coverType: string; remoteUrl?: string }[]) => imgs?.find((i) => i.coverType === 'poster')?.remoteUrl;
    await Promise.all(
      arrInstances().map(async (inst) => {
        if (inst.kind === 'radarr') {
          const list = await cache.get(`${inst.id}:movies`, 60_000, () => inst.client.get<RecentMovie[]>('/api/v3/movie')).catch(() => [] as RecentMovie[]);
          for (const m of list) if (m.hasFile && m.tmdbId && m.movieFile?.dateAdded) out.push({ type: 'movie', tmdbId: m.tmdbId, title: m.title, year: m.year, poster: poster(m.images), status: 'available', at: Date.parse(m.movieFile.dateAdded) });
        } else {
          const h = await inst.client
            .get<{ records: HistoryRecord[] }>('/api/v3/history', { eventType: 3, pageSize: 100, sortKey: 'date', sortDirection: 'descending', includeSeries: true })
            .catch(() => ({ records: [] as HistoryRecord[] }));
          for (const r of h.records) if (r.series?.tmdbId) out.push({ type: 'tv', tmdbId: r.series.tmdbId, title: r.series.title, year: r.series.year, poster: poster(r.series.images), status: 'available', at: Date.parse(r.date) });
        }
      }),
    );
    const seen = new Set<string>();
    return out
      .sort((a, b) => b.at - a.at)
      .filter((i) => !seen.has(`${i.type}:${i.tmdbId}`) && seen.add(`${i.type}:${i.tmdbId}`))
      .slice(0, 20)
      .map(({ at, ...i }) => ({ ...i, addedAt: at }));
  });
}
