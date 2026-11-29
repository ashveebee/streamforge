import { Router } from 'express';
import { canSee } from '../access.js';
import { cache } from '../lib/cache.js';
import { HttpError } from '../lib/handle.js';
import { customRows, titleStatuses } from '../services/discover.js';
import { mediaDetails } from '../services/media.js';
import { tmdb, tmdbReady, tmdbSettings } from '../services/tmdb.js';
import { inWatchlist, listWatchlist } from '../services/watchlist.js';
import { idParam, run, signedIn, type AppReq } from './base.js';
import { titleInfo, type Kind, type Standing } from './titles.js';

/*
 * Browsing and title pages, from TMDB. TMDB's answers are passed on with
 * their keys in camelCase (posterPath, releaseDate, …), and each title gets
 * what StreamForge knows about it (in the library, requested, …).
 */

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Q = Record<string, string | number | undefined>;

/** snake_case keys → camelCase, all the way down. Country and language codes (iso_…) keep their names. */
export function camel(v: unknown): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (Array.isArray(v)) return v.map(camel);
  if (!v || typeof v !== 'object') return v;
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) out[k.startsWith('iso_') ? k : k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase())] = camel(x);
  return out;
}

async function fromTmdb<T = Obj>(path: string, q: Q = {}, ttl = 30 * 60_000): Promise<T> {
  if (!tmdbReady()) throw new HttpError(503, 'Add a TMDB key in StreamForge (Settings → Services → Requests → Discovery).');
  const clean = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== '')) as Q;
  return cache.get(`appapi:tmdb:${path}:${JSON.stringify(clean)}`, ttl, () => tmdb<T>(path, clean));
}

const text = (v: unknown) => (typeof v === 'string' && v.length <= 200 ? v : undefined);
const lang = (req: AppReq) => (typeof req.query.language === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(req.query.language) ? req.query.language : tmdbSettings().language);
const pageNo = (req: AppReq) => Math.max(1, Math.min(500, Number(req.query.page) || 1));
const today = () => new Date().toISOString().slice(0, 10);

/** What StreamForge knows about every title (library, Sonarr/Radarr, requests), for marking lists. */
const knownStatuses = (req: AppReq) => titleStatuses(req.who!.ctx).catch(() => new Map<string, string>());
type Marks = Awaited<ReturnType<typeof knownStatuses>>;

function item(raw: Obj, marks: Marks, fallback?: Kind) {
  const type = raw.media_type ?? fallback;
  const out = { ...camel(raw), mediaType: type ?? 'person' };
  if (type === 'movie' || type === 'tv') out.mediaInfo = titleInfo(type, raw.id, { standing: (marks.get(`${type}:${raw.id}`) ?? 'none') as Standing });
  return out;
}

async function list(req: AppReq, data: Obj, fallback?: Kind) {
  const marks = await knownStatuses(req);
  return { page: data.page ?? 1, totalPages: Math.min(data.total_pages ?? 1, 500), totalResults: data.total_results ?? 0, results: (data.results ?? []).filter((x: Obj) => Number.isInteger(x?.id)).map((x: Obj) => item(x, marks, fallback)) };
}

/** The filters apps pass to the movie and series lists, in TMDB's words. */
const FILTERS: Record<string, string> = { genre: 'with_genres', studio: 'with_companies', network: 'with_networks', keywords: 'with_keywords', language: 'with_original_language', sortBy: 'sort_by' };
function filters(req: AppReq): Q {
  const q: Q = { page: pageNo(req), language: lang(req), sort_by: 'popularity.desc' };
  for (const [ours, theirs] of Object.entries(FILTERS)) if (text(req.query[ours])) q[theirs] = text(req.query[ours]);
  return q;
}

export const browseRoutes = Router();
const r = browseRoutes;
r.use(['/discover', '/search', '/languages', '/movie', '/tv', '/person', '/collection', '/settings/discover'], signedIn());

/* ---------------------------------- lists ---------------------------------- */

r.get('/discover/movies', run(async (req) => list(req, await fromTmdb('/discover/movie', filters(req)), 'movie')));
r.get('/discover/tv', run(async (req) => list(req, await fromTmdb('/discover/tv', filters(req)), 'tv')));
r.get('/discover/movies/upcoming', run(async (req) => list(req, await fromTmdb('/discover/movie', { page: pageNo(req), language: lang(req), region: tmdbSettings().region, 'primary_release_date.gte': today(), sort_by: 'popularity.desc' }), 'movie')));
r.get('/discover/tv/upcoming', run(async (req) => list(req, await fromTmdb('/discover/tv', { page: pageNo(req), language: lang(req), 'first_air_date.gte': today(), sort_by: 'popularity.desc' }), 'tv')));
r.get('/discover/movies/top', run(async (req) => list(req, await fromTmdb('/movie/top_rated', { page: pageNo(req), language: lang(req) }), 'movie')));
r.get('/discover/tv/top', run(async (req) => list(req, await fromTmdb('/tv/top_rated', { page: pageNo(req), language: lang(req) }), 'tv')));
r.get('/discover/trending', run(async (req) => {
  const type = req.query.mediaType === 'movie' || req.query.mediaType === 'tv' ? req.query.mediaType : 'all';
  return list(req, await fromTmdb(`/trending/${type}/${req.query.timeWindow === 'week' ? 'week' : 'day'}`, { page: pageNo(req), language: lang(req) }, 10 * 60_000), type === 'all' ? undefined : type);
}));
for (const type of ['movie', 'tv'] as const) {
  // Genres with a few backdrops each, for genre tiles.
  r.get(`/discover/genreslider/${type}`, run(async (req) => {
    const g = await fromTmdb<{ genres: Obj[] }>(`/genre/${type}/list`, { language: lang(req) }, 24 * 3600_000);
    const tiles = await Promise.all(
      g.genres.map(async (x) => {
        const d = await fromTmdb<{ results: Obj[] }>(`/discover/${type}`, { with_genres: x.id }, 6 * 3600_000).catch(() => ({ results: [] }));
        return { id: x.id, name: x.name, backdrops: d.results.map((t) => t.backdrop_path).filter(Boolean) };
      }),
    );
    return tiles.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }));
}
r.get('/discover/watchlist', run((req) => {
  const all = listWatchlist(req.who!.person.sf_id);
  const page = pageNo(req);
  return { page, totalPages: Math.max(1, Math.ceil(all.length / 20)), totalResults: all.length, results: all.slice((page - 1) * 20, page * 20).map((i) => ({ id: i.tmdbId, tmdbId: i.tmdbId, mediaType: i.type, title: i.title, ratingKey: `${i.type}:${i.tmdbId}` })) };
}));

/** The rows on StreamForge's Discover page, in the order apps lay out their home screen. */
r.get('/settings/discover', run(() => {
  // Built-in rows first (recently added, recent requests, watchlist, trending, popular, …), then StreamForge's own Discover rows.
  const builtIn = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((type, n) => ({ id: n + 1, type, order: n, isBuiltIn: true, enabled: true, title: null, data: null }));
  const KIND: Record<string, number> = { movieKeyword: 13, movieGenre: 14, tvKeyword: 15, tvGenre: 16, movieStudio: 18, tvNetwork: 19 };
  const own = customRows().flatMap((row, n) => {
    const f = row.filters;
    const [kind, data] = f.keyword ? [`${row.type}Keyword`, f.keyword] : f.genre ? [`${row.type}Genre`, f.genre] : f.company ? ['movieStudio', f.company] : f.network ? ['tvNetwork', f.network] : [undefined, undefined];
    return kind && KIND[kind] ? [{ id: 100 + n, type: KIND[kind], order: builtIn.length + n, isBuiltIn: false, enabled: true, title: row.name, data: String(data) }] : [];
  });
  return [...builtIn, ...own];
}));

/* ---------------------------------- search ---------------------------------- */

r.get('/search', run(async (req) => {
  const query = text(req.query.query)?.trim();
  if (!query) throw new HttpError(400, 'Search for something.');
  return list(req, await fromTmdb('/search/multi', { query, page: pageNo(req), language: lang(req), include_adult: 'false' }, 10 * 60_000));
}));
r.get('/languages', run(async () => (await fromTmdb<Obj[]>('/configuration/languages', {}, 24 * 3600_000)).sort((a, b) => String(a.english_name).localeCompare(String(b.english_name)))));

/* ------------------------------- title pages ------------------------------- */

/** StreamForge's view of one title: library, Sonarr/Radarr, seasons. */
async function known(req: AppReq, type: Kind, id: number, tvdbId?: number) {
  const d = await mediaDetails(req.who!.ctx, type, id, { isAdmin: !!req.who!.person.admin, can: (a) => canSee(req, a as never) }).catch(() => undefined);
  return titleInfo(type, id, {
    standing: (d?.availability ?? 'none') as Standing,
    seasons: d?.seasons?.map((s) => ({ number: s.number, standing: s.status as Standing })),
    libraryId: d?.jellyfin?.itemId ?? d?.availableOn?.[0]?.itemId,
    arr: d?.arr.map((a) => ({ kind: a.kind, instance: a.instance, id: a.id })),
    tvdbId: tvdbId ?? d?.tvdbId,
  });
}

/** Shared by movies and series: what apps read beyond TMDB's own fields. */
function extras(raw: Obj) {
  const vids = (raw.videos?.results ?? []) as Obj[];
  const where = (raw['watch/providers']?.results ?? {}) as Record<string, Obj>;
  return {
    relatedVideos: vids.map((v) => ({ ...camel(v), url: v.site === 'YouTube' ? `https://www.youtube.com/watch?v=${v.key}` : undefined })),
    keywords: camel(raw.keywords?.keywords ?? raw.keywords?.results ?? []),
    externalIds: camel(raw.external_ids ?? {}),
    watchProviders: Object.entries(where).map(([iso_3166_1, p]) => ({ iso_3166_1, link: p.link, flatrate: (p.flatrate ?? []).map((x: Obj) => ({ id: x.provider_id, name: x.provider_name, logoPath: x.logo_path })) })),
  };
}
const without = (raw: Obj, ...keys: string[]) => Object.fromEntries(Object.entries(raw).filter(([k]) => !keys.includes(k)));

r.get('/movie/:id', run(async (req) => {
  const id = idParam(req.params.id, 'movie');
  const m = await fromTmdb(`/movie/${id}`, { language: lang(req), append_to_response: 'credits,external_ids,videos,keywords,release_dates,watch/providers' }, 6 * 3600_000).catch(() => {
    throw new HttpError(404, 'Movie not found.');
  });
  return {
    ...camel(without(m, 'videos', 'keywords', 'external_ids', 'watch/providers', 'release_dates', 'belongs_to_collection')),
    mediaType: 'movie',
    ...extras(m),
    releases: m.release_dates,
    collection: m.belongs_to_collection ? camel(m.belongs_to_collection) : undefined,
    mediaInfo: await known(req, 'movie', id),
    onUserWatchlist: inWatchlist(req.who!.person.sf_id, 'movie', id),
  };
}));

async function series(req: AppReq, id: number) {
  const s = await fromTmdb(`/tv/${id}`, { language: lang(req), append_to_response: 'aggregate_credits,credits,external_ids,keywords,videos,content_ratings,watch/providers' }, 6 * 3600_000).catch(() => {
    throw new HttpError(404, 'Series not found.');
  });
  // Series credits: everyone who appeared, with the part they played most.
  const cast = ((s.aggregate_credits?.cast ?? []) as Obj[]).map((p) => ({ ...camel(without(p, 'roles')), character: p.roles?.[0]?.character }));
  return {
    ...camel(without(s, 'videos', 'keywords', 'external_ids', 'watch/providers', 'content_ratings', 'aggregate_credits', 'credits')),
    mediaType: 'tv',
    ...extras(s),
    contentRatings: s.content_ratings,
    credits: { cast, crew: camel(s.credits?.crew ?? []) },
    mediaInfo: await known(req, 'tv', id, s.external_ids?.tvdb_id ?? undefined),
    onUserWatchlist: inWatchlist(req.who!.person.sf_id, 'tv', id),
  };
}
r.get('/tv/:id', run(async (req) => series(req, idParam(req.params.id, 'series'))));
r.get('/tv/tvdb/:tvdbId', run(async (req) => {
  const found = await fromTmdb<Obj>(`/find/${idParam(req.params.tvdbId, 'TVDB id')}`, { external_source: 'tvdb_id' });
  const hit = found.tv_results?.[0];
  if (!hit) throw new HttpError(404, 'Series not found.');
  return series(req, hit.id);
}));
for (const [type, base] of [['movie', '/movie'], ['tv', '/tv']] as const) {
  for (const kind of ['recommendations', 'similar'] as const) {
    r.get(`${base}/:id/${kind}`, run(async (req) => list(req, await fromTmdb(`${base}/${idParam(req.params.id)}/${kind}`, { page: pageNo(req), language: lang(req) }), type)));
  }
}

r.get('/person/:id', run(async (req) => camel(await fromTmdb(`/person/${idParam(req.params.id, 'person')}`, { language: lang(req) }, 24 * 3600_000).catch(() => {
  throw new HttpError(404, 'Person not found.');
}))));
r.get('/person/:id/combined_credits', run(async (req) => {
  const id = idParam(req.params.id, 'person');
  const c = await fromTmdb(`/person/${id}/combined_credits`, { language: lang(req) }, 24 * 3600_000);
  const marks = await knownStatuses(req);
  return { id, cast: (c.cast ?? []).map((x: Obj) => item(x, marks)), crew: (c.crew ?? []).map((x: Obj) => item(x, marks)) };
}));
r.get('/collection/:id', run(async (req) => {
  const c = await fromTmdb(`/collection/${idParam(req.params.id, 'collection')}`, { language: lang(req) }, 24 * 3600_000).catch(() => {
    throw new HttpError(404, 'Collection not found.');
  });
  const marks = await knownStatuses(req);
  const parts = [...(c.parts ?? [])].sort((a: Obj, b: Obj) => String(a.release_date || '9999').localeCompare(String(b.release_date || '9999')));
  return { ...camel(without(c, 'parts')), parts: parts.map((p: Obj) => item(p, marks, 'movie')) };
}));
