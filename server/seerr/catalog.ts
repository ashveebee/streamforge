import { Router } from 'express';
import { cache } from '../lib/cache.js';
import { HttpError } from '../lib/handle.js';
import { canSee } from '../access.js';
import { titleStatuses } from '../services/discover.js';
import { mediaDetails } from '../services/media.js';
import { tmdb, tmdbReady, tmdbSettings } from '../services/tmdb.js';
import { listWatchlist, inWatchlist } from '../services/watchlist.js';
import { h, int, need, settingsOf, type SeerrReq } from './core.js';
import { mediaInfo, type Kind, type SfStatus } from './media.js';

/*
 * Everything Seerr gets from TMDB: discover lists, search, title, season,
 * person and collection pages, and the lookup lists (genres, languages,
 * regions, certifications, streaming services). Results keep Seerr's shapes
 * (camelCase, TMDB image paths) and carry mediaInfo from StreamForge.
 */

/* ---------------------------------- TMDB ---------------------------------- */

type Q = Record<string, string | number | undefined>;
type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function needTmdb() {
  if (!tmdbReady()) throw new HttpError(503, 'Add a TMDB API key in StreamForge (Settings → Services → Requests → Discovery) to use this.');
}

/** A TMDB call, cached (shared with everyone; responses don't depend on who asks). */
async function t<T = Raw>(path: string, q: Q = {}, ttl = 30 * 60_000): Promise<T> {
  needTmdb();
  const clean = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== '' && v !== 'undefined')) as Q;
  return cache.get(`seerr:tmdb:${path}:${JSON.stringify(clean)}`, ttl, () => tmdb<T>(path, clean));
}

/** The language for TMDB text: ?language=, the person's own setting, then StreamForge's. */
const lang = (req: SeerrReq) => (typeof req.query.language === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(req.query.language) ? req.query.language : (req.su && settingsOf(req.su.row).locale) || tmdbSettings().language);
const region = (req: SeerrReq) => (req.su && settingsOf(req.su.row).discoverRegion) || tmdbSettings().region || undefined;
const pageOf = (req: SeerrReq) => Math.max(1, Math.min(500, Number(req.query.page) || 1));
const str = (v: unknown) => (typeof v === 'string' && v.length <= 300 ? v : undefined);

/* --------------------------------- mappers --------------------------------- */

async function statusMap(req: SeerrReq) {
  return titleStatuses(req.su!.ctx).catch(() => new Map<string, string>());
}
const sfOf = (m: Map<string, string>, type: Kind, id: number) => (m.get(`${type}:${id}`) ?? 'none') as SfStatus;

export function movieResult(r: Raw, m?: Map<string, string>) {
  return {
    id: r.id,
    mediaType: 'movie' as const,
    adult: r.adult ?? false,
    genreIds: r.genre_ids ?? (r.genres ?? []).map((g: Raw) => g.id),
    originalLanguage: r.original_language,
    originalTitle: r.original_title,
    overview: r.overview ?? '',
    popularity: r.popularity,
    releaseDate: r.release_date,
    title: r.title,
    video: r.video ?? false,
    voteAverage: r.vote_average,
    voteCount: r.vote_count,
    backdropPath: r.backdrop_path ?? undefined,
    posterPath: r.poster_path ?? undefined,
    mediaInfo: m ? mediaInfo('movie', r.id, { sf: sfOf(m, 'movie', r.id) }) : undefined,
  };
}

export function tvResult(r: Raw, m?: Map<string, string>) {
  return {
    id: r.id,
    mediaType: 'tv' as const,
    firstAirDate: r.first_air_date,
    genreIds: r.genre_ids ?? (r.genres ?? []).map((g: Raw) => g.id),
    name: r.name,
    originCountry: r.origin_country ?? [],
    originalLanguage: r.original_language,
    originalName: r.original_name,
    overview: r.overview ?? '',
    popularity: r.popularity,
    voteAverage: r.vote_average,
    voteCount: r.vote_count,
    backdropPath: r.backdrop_path ?? undefined,
    posterPath: r.poster_path ?? undefined,
    mediaInfo: m ? mediaInfo('tv', r.id, { sf: sfOf(m, 'tv', r.id) }) : undefined,
  };
}

const personResult = (r: Raw) => ({
  id: r.id,
  name: r.name,
  popularity: r.popularity,
  adult: r.adult ?? false,
  mediaType: 'person' as const,
  profilePath: r.profile_path ?? undefined,
  knownFor: (r.known_for ?? []).map((k: Raw) => (k.media_type === 'movie' ? movieResult(k) : tvResult(k))),
});

const collectionResult = (r: Raw) => ({
  id: r.id,
  mediaType: 'collection' as const,
  adult: r.adult ?? false,
  originalLanguage: r.original_language,
  originalTitle: r.original_title ?? r.original_name,
  title: r.title ?? r.name,
  overview: r.overview ?? '',
  backdropPath: r.backdrop_path ?? undefined,
  posterPath: r.poster_path ?? undefined,
});

function anyResult(r: Raw, m: Map<string, string>, fallback?: Kind) {
  const type = r.media_type ?? fallback;
  if (type === 'movie') return movieResult(r, m);
  if (type === 'tv') return tvResult(r, m);
  if (type === 'collection') return collectionResult(r);
  return personResult(r);
}

/** A TMDB page as Seerr's { page, totalPages, totalResults, results }. */
async function pageOut(req: SeerrReq, data: Raw, fallback?: Kind, extra: Raw = {}) {
  const m = await statusMap(req);
  return { page: data.page, totalPages: Math.min(data.total_pages ?? 1, 500), totalResults: data.total_results ?? data.results?.length ?? 0, ...extra, results: (data.results ?? []).filter((r: Raw) => Number.isInteger(r?.id)).map((r: Raw) => anyResult(r, m, fallback)) };
}

const company = (c: Raw) => ({ id: c.id, name: c.name, originCountry: c.origin_country, description: c.description, headquarters: c.headquarters, homepage: c.homepage, logoPath: c.logo_path ?? undefined });
const network = (n: Raw) => ({ id: n.id, name: n.name, originCountry: n.origin_country, headquarters: n.headquarters, homepage: n.homepage, logoPath: n.logo_path ?? undefined });
const cast = (p: Raw) => ({ castId: p.cast_id, character: p.character ?? p.roles?.[0]?.character, creditId: p.credit_id ?? p.roles?.[0]?.credit_id, id: p.id, name: p.name, order: p.order, gender: p.gender, profilePath: p.profile_path ?? undefined });
const crew = (p: Raw) => ({ creditId: p.credit_id, department: p.department, id: p.id, job: p.job, name: p.name, gender: p.gender, profilePath: p.profile_path ?? undefined });
const externalIds = (e: Raw = {}) => ({ facebookId: e.facebook_id, freebaseId: e.freebase_id, freebaseMid: e.freebase_mid, imdbId: e.imdb_id, instagramId: e.instagram_id, tvdbId: e.tvdb_id, tvrageId: e.tvrage_id, twitterId: e.twitter_id });
const videos = (v: Raw = {}) => (v.results ?? []).map((x: Raw) => ({ site: x.site, key: x.key, name: x.name, size: x.size, type: x.type, url: x.site === 'YouTube' ? `https://www.youtube.com/watch?v=${x.key}` : undefined }));
const providerDetails = (list: Raw[] = []) => list.map((p) => ({ displayPriority: p.display_priority, logoPath: p.logo_path, id: p.provider_id, name: p.provider_name }));
const watchProviders = (w: Raw = {}) => Object.entries(w).map(([iso_3166_1, p]) => ({ iso_3166_1, link: (p as Raw).link, buy: providerDetails((p as Raw).buy), flatrate: providerDetails((p as Raw).flatrate) }));
const episode = (e: Raw) => ({ id: e.id, airDate: e.air_date, episodeNumber: e.episode_number, name: e.name, overview: e.overview, productionCode: e.production_code, seasonNumber: e.season_number, showId: e.show_id, voteAverage: e.vote_average, voteCount: e.vote_count, stillPath: e.still_path ?? undefined });

/** StreamForge's own view of one title (library, Sonarr/Radarr, seasons), for mediaInfo on its page. */
async function detailInfo(req: SeerrReq, type: Kind, id: number, ids: { tvdbId?: number; imdbId?: string }) {
  const d = await mediaDetails(req.su!.ctx, type, id, { isAdmin: req.su!.requester.isAdmin, can: (a) => canSee(req, a as never) }).catch(() => undefined);
  return mediaInfo(type, id, {
    sf: (d?.availability ?? 'none') as SfStatus,
    seasons: d?.seasons?.map((s) => ({ number: s.number, status: s.status as SfStatus })),
    library: d?.jellyfin ? { itemId: d.jellyfin.itemId, url: d.jellyfin.url } : d?.availableOn?.[0] ? { itemId: d.availableOn[0].itemId, url: d.availableOn[0].url } : undefined,
    arr: d?.arr.map((a) => ({ kind: a.kind, instance: a.instance, id: a.id })),
    tvdbId: ids.tvdbId ?? d?.tvdbId,
    imdbId: ids.imdbId,
  });
}

/* ------------------------------- discover filters ------------------------------- */

const dateOnly = (v?: string) => (v ? new Date(v).toISOString().slice(0, 10) : undefined);

function discoverQuery(req: SeerrReq, type: Kind): Q {
  const q = req.query;
  const movie = type === 'movie';
  return {
    page: pageOf(req),
    language: lang(req),
    region: movie ? region(req) : undefined,
    sort_by: str(q.sortBy) ?? 'popularity.desc',
    with_original_language: str(q.language) && str(q.language) !== 'all' ? str(q.language) : undefined,
    with_genres: str(q.genre),
    with_companies: movie ? str(q.studio) : undefined,
    with_networks: movie ? undefined : str(q.network),
    with_keywords: str(q.keywords),
    without_keywords: str(q.excludeKeywords),
    'primary_release_date.gte': movie ? dateOnly(str(q.primaryReleaseDateGte)) : undefined,
    'primary_release_date.lte': movie ? dateOnly(str(q.primaryReleaseDateLte)) : undefined,
    'first_air_date.gte': movie ? undefined : dateOnly(str(q.firstAirDateGte)),
    'first_air_date.lte': movie ? undefined : dateOnly(str(q.firstAirDateLte)),
    'with_runtime.gte': str(q.withRuntimeGte),
    'with_runtime.lte': str(q.withRuntimeLte),
    'vote_average.gte': str(q.voteAverageGte),
    'vote_average.lte': str(q.voteAverageLte),
    'vote_count.gte': str(q.voteCountGte),
    'vote_count.lte': str(q.voteCountLte),
    with_watch_providers: str(q.watchProviders),
    watch_region: str(q.watchRegion),
    with_status: movie ? undefined : str(q.status),
    certification: str(q.certification),
    'certification.gte': str(q.certificationGte),
    'certification.lte': str(q.certificationLte),
    certification_country: str(q.certificationCountry),
  };
}

async function keywordInfo(ids?: string) {
  if (!ids) return [];
  const out = await Promise.all(ids.split(/[,|]/).slice(0, 10).map((k) => t(`/keyword/${Number(k)}`, {}, 24 * 3600_000).catch(() => null)));
  return out.filter(Boolean);
}

/* ---------------------------------- routes ---------------------------------- */

export const catalogRoutes = Router();
const r = catalogRoutes;
const today = () => new Date().toISOString().slice(0, 10);

r.get('/discover/movies', need(), h(async (req) => pageOut(req, await t('/discover/movie', discoverQuery(req, 'movie')), 'movie', { keywords: await keywordInfo(str(req.query.keywords)) })));
r.get('/discover/movies/genre/:genreId', need(), h(async (req) => {
  const id = int(req.params.genreId, 'genre');
  const genres = await t<{ genres: Raw[] }>('/genre/movie/list', { language: lang(req) }, 24 * 3600_000);
  const genre = genres.genres.find((g) => g.id === id);
  if (!genre) throw new HttpError(404, 'Genre not found.');
  return pageOut(req, await t('/discover/movie', { page: pageOf(req), language: lang(req), with_genres: id }), 'movie', { genre });
}));
r.get('/discover/movies/language/:language', need(), h(async (req) => {
  const code = String(req.params.language).slice(0, 5);
  const langs = await t<Raw[]>('/configuration/languages', {}, 24 * 3600_000);
  const language = langs.find((l) => l.iso_639_1 === code);
  if (!language) throw new HttpError(404, 'Language not found.');
  return pageOut(req, await t('/discover/movie', { page: pageOf(req), language: lang(req), with_original_language: code }), 'movie', { language });
}));
r.get('/discover/movies/studio/:studioId', need(), h(async (req) => {
  const id = int(req.params.studioId, 'studio');
  const studio = await t(`/company/${id}`, {}, 24 * 3600_000);
  return pageOut(req, await t('/discover/movie', { page: pageOf(req), language: lang(req), with_companies: id }), 'movie', { studio: company(studio) });
}));
r.get('/discover/movies/upcoming', need(), h(async (req) => pageOut(req, await t('/discover/movie', { page: pageOf(req), language: lang(req), region: region(req), 'primary_release_date.gte': today(), sort_by: 'popularity.desc' }), 'movie')));
r.get('/discover/movies/top', need(), h(async (req) => pageOut(req, await t('/movie/top_rated', { page: pageOf(req), language: lang(req), region: region(req) }), 'movie')));
r.get('/discover/tv', need(), h(async (req) => pageOut(req, await t('/discover/tv', discoverQuery(req, 'tv')), 'tv', { keywords: await keywordInfo(str(req.query.keywords)) })));
r.get('/discover/tv/language/:language', need(), h(async (req) => {
  const code = String(req.params.language).slice(0, 5);
  const langs = await t<Raw[]>('/configuration/languages', {}, 24 * 3600_000);
  const language = langs.find((l) => l.iso_639_1 === code);
  if (!language) throw new HttpError(404, 'Language not found.');
  return pageOut(req, await t('/discover/tv', { page: pageOf(req), language: lang(req), with_original_language: code }), 'tv', { language });
}));
r.get('/discover/tv/genre/:genreId', need(), h(async (req) => {
  const id = int(req.params.genreId, 'genre');
  const genres = await t<{ genres: Raw[] }>('/genre/tv/list', { language: lang(req) }, 24 * 3600_000);
  const genre = genres.genres.find((g) => g.id === id);
  if (!genre) throw new HttpError(404, 'Genre not found.');
  return pageOut(req, await t('/discover/tv', { page: pageOf(req), language: lang(req), with_genres: id }), 'tv', { genre });
}));
r.get('/discover/tv/network/:networkId', need(), h(async (req) => {
  const id = int(req.params.networkId, 'network');
  const net = await t(`/network/${id}`, {}, 24 * 3600_000);
  return pageOut(req, await t('/discover/tv', { page: pageOf(req), language: lang(req), with_networks: id }), 'tv', { network: network(net) });
}));
r.get('/discover/tv/upcoming', need(), h(async (req) => pageOut(req, await t('/discover/tv', { page: pageOf(req), language: lang(req), 'first_air_date.gte': today(), sort_by: 'popularity.desc' }), 'tv')));
r.get('/discover/tv/top', need(), h(async (req) => pageOut(req, await t('/tv/top_rated', { page: pageOf(req), language: lang(req) }), 'tv')));
r.get('/discover/trending', need(), h(async (req) => {
  const type = req.query.mediaType === 'movie' || req.query.mediaType === 'tv' ? req.query.mediaType : 'all';
  const window = req.query.timeWindow === 'week' ? 'week' : 'day';
  return pageOut(req, await t(`/trending/${type}/${window}`, { page: pageOf(req), language: lang(req) }, 10 * 60_000), type === 'all' ? undefined : type);
}));
r.get('/discover/keyword/:keywordId/movies', need(), h(async (req) => {
  const id = int(req.params.keywordId, 'keyword');
  return pageOut(req, await t('/discover/movie', { page: pageOf(req), language: lang(req), with_keywords: id }), 'movie');
}));
for (const type of ['movie', 'tv'] as const) {
  r.get(`/discover/genreslider/${type}`, need(), h(async (req) => {
    const genres = await t<{ genres: Raw[] }>(`/genre/${type}/list`, { language: lang(req) }, 24 * 3600_000);
    const out = await Promise.all(
      genres.genres.map(async (g) => {
        const d = await t<{ results: Raw[] }>(`/discover/${type}`, { with_genres: g.id }, 6 * 3600_000).catch(() => ({ results: [] }));
        return { id: g.id, name: g.name, backdrops: d.results.filter((x) => x.backdrop_path).map((x) => x.backdrop_path as string) };
      }),
    );
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }));
}
r.get('/discover/watchlist', need(), h((req) => {
  const all = listWatchlist(req.su!.row.sf_id);
  const page = pageOf(req);
  const items = all.slice((page - 1) * 20, page * 20);
  return { page, totalPages: Math.max(1, Math.ceil(all.length / 20)), totalResults: all.length, results: items.map((i) => ({ id: i.tmdbId, ratingKey: `${i.type}:${i.tmdbId}`, title: i.title, mediaType: i.type, tmdbId: i.tmdbId })) };
}));

/* ---------------------------------- search ---------------------------------- */

r.get('/search', need(), h(async (req) => {
  const query = str(req.query.query)?.trim() ?? '';
  if (!query) throw new HttpError(400, 'A query is required.');
  // Seerr's shortcuts: tmdb:123, imdb:tt…, tvdb:123, and "… y:2020".
  const id = /^(tmdb|imdb|tvdb):(\S+)$/i.exec(query);
  if (id) {
    const [, kind, value] = id;
    const m = await statusMap(req);
    if (kind!.toLowerCase() === 'tmdb' && /^\d+$/.test(value!)) {
      const [mv, tv] = await Promise.all([t(`/movie/${value}`, { language: lang(req) }).catch(() => null), t(`/tv/${value}`, { language: lang(req) }).catch(() => null)]);
      const results = [...(mv?.id ? [movieResult(mv, m)] : []), ...(tv?.id ? [tvResult(tv, m)] : [])];
      return { page: 1, totalPages: 1, totalResults: results.length, results };
    }
    const found = await t<Raw>(`/find/${encodeURIComponent(value!)}`, { external_source: kind!.toLowerCase() === 'imdb' ? 'imdb_id' : 'tvdb_id', language: lang(req) });
    const results = [...(found.movie_results ?? []).map((x: Raw) => movieResult(x, m)), ...(found.tv_results ?? []).map((x: Raw) => tvResult(x, m)), ...(found.person_results ?? []).map(personResult)];
    return { page: 1, totalPages: 1, totalResults: results.length, results };
  }
  const year = /\s+y(?:ear)?:(\d{4})$/i.exec(query);
  const text = year ? query.slice(0, year.index) : query;
  return pageOut(req, await t('/search/multi', { query: text, page: pageOf(req), language: lang(req), year: year?.[1], include_adult: 'false' }, 10 * 60_000));
}));
r.get('/search/keyword', need(), h(async (req) => {
  const query = str(req.query.query) ?? '';
  return t('/search/keyword', { query, page: pageOf(req) }, 6 * 3600_000);
}));
r.get('/search/company', need(), h(async (req) => {
  const query = str(req.query.query) ?? '';
  return t('/search/company', { query, page: pageOf(req) }, 6 * 3600_000);
}));

/* --------------------------------- movies --------------------------------- */

r.get('/movie/:movieId', need(), h(async (req) => {
  const id = int(req.params.movieId, 'movie');
  const m = await t(`/movie/${id}`, { language: lang(req), append_to_response: 'credits,external_ids,videos,keywords,release_dates,watch/providers' }, 6 * 3600_000).catch(() => {
    throw new HttpError(404, 'Movie not found.');
  });
  return {
    id: m.id,
    adult: m.adult,
    budget: m.budget,
    genres: m.genres,
    relatedVideos: videos(m.videos),
    originalLanguage: m.original_language,
    originalTitle: m.original_title,
    popularity: m.popularity,
    productionCompanies: (m.production_companies ?? []).map(company),
    productionCountries: m.production_countries,
    releaseDate: m.release_date,
    releases: m.release_dates,
    revenue: m.revenue,
    spokenLanguages: m.spoken_languages,
    status: m.status,
    title: m.title,
    video: m.video,
    voteAverage: m.vote_average,
    voteCount: m.vote_count,
    backdropPath: m.backdrop_path ?? undefined,
    homepage: m.homepage,
    imdbId: m.imdb_id,
    overview: m.overview,
    posterPath: m.poster_path ?? undefined,
    runtime: m.runtime,
    tagline: m.tagline,
    credits: { cast: (m.credits?.cast ?? []).map(cast), crew: (m.credits?.crew ?? []).map(crew) },
    collection: m.belongs_to_collection ? { id: m.belongs_to_collection.id, name: m.belongs_to_collection.name, posterPath: m.belongs_to_collection.poster_path, backdropPath: m.belongs_to_collection.backdrop_path } : undefined,
    externalIds: externalIds(m.external_ids),
    mediaInfo: await detailInfo(req, 'movie', id, { imdbId: m.imdb_id }),
    watchProviders: watchProviders(m['watch/providers']?.results),
    keywords: (m.keywords?.keywords ?? []).map((k: Raw) => ({ id: k.id, name: k.name })),
    onUserWatchlist: inWatchlist(req.su!.row.sf_id, 'movie', id),
  };
}));
for (const kind of ['recommendations', 'similar'] as const) {
  r.get(`/movie/:movieId/${kind}`, need(), h(async (req) => pageOut(req, await t(`/movie/${int(req.params.movieId, 'movie')}/${kind}`, { page: pageOf(req), language: lang(req) }), 'movie')));
  r.get(`/tv/:tvId/${kind}`, need(), h(async (req) => pageOut(req, await t(`/tv/${int(req.params.tvId, 'series')}/${kind}`, { page: pageOf(req), language: lang(req) }), 'tv')));
}

/*
 * Ratings: StreamForge doesn't scrape Rotten Tomatoes or IMDb. When the title
 * is in the library, the media server's critic and community ratings are
 * used (that's where Jellyfin, Emby and Plex get them from); otherwise Seerr's
 * own "not found" answer.
 */
async function libraryRatings(req: SeerrReq, type: Kind, id: number) {
  const d = await mediaDetails(req.su!.ctx, type, id, { isAdmin: req.su!.requester.isAdmin, can: (a) => canSee(req, a as never) }).catch(() => undefined);
  const lib = d?.library as { criticRating?: number; communityRating?: number; links?: { label: string; url: string }[] } | undefined;
  if (!d || (!lib?.criticRating && !lib?.communityRating)) return undefined;
  return { title: d.title, year: d.year, critic: lib.criticRating, community: lib.communityRating, imdb: lib.links?.find((l) => /imdb/i.test(l.label))?.url };
}
const rt = (x: NonNullable<Awaited<ReturnType<typeof libraryRatings>>>) =>
  x.critic ? { title: x.title, year: x.year, url: `https://www.rottentomatoes.com/search?search=${encodeURIComponent(x.title)}`, criticsScore: Math.round(x.critic), criticsRating: x.critic >= 60 ? 'Fresh' : 'Rotten', audienceScore: x.community ? Math.round(x.community * 10) : undefined } : undefined;
r.get('/movie/:movieId/ratings', need(), h(async (req) => {
  const x = await libraryRatings(req, 'movie', int(req.params.movieId, 'movie'));
  const out = x && rt(x);
  if (!out) throw new HttpError(404, 'Rotten Tomatoes ratings not found.');
  return out;
}));
r.get('/movie/:movieId/ratingscombined', need(), h(async (req) => {
  const x = await libraryRatings(req, 'movie', int(req.params.movieId, 'movie'));
  if (!x) throw new HttpError(404, 'Ratings not found.');
  return { rt: rt(x), imdb: x.community ? { title: x.title, url: x.imdb ?? `https://www.imdb.com/find/?q=${encodeURIComponent(x.title)}`, criticsScore: x.community } : undefined };
}));
r.get('/tv/:tvId/ratings', need(), h(async (req) => {
  const x = await libraryRatings(req, 'tv', int(req.params.tvId, 'series'));
  const out = x && rt(x);
  if (!out) throw new HttpError(404, 'Rotten Tomatoes ratings not found.');
  return out;
}));

/* ---------------------------------- series ---------------------------------- */

async function tvDetails(req: SeerrReq, id: number) {
  const s = await t(`/tv/${id}`, { language: lang(req), append_to_response: 'aggregate_credits,credits,external_ids,keywords,videos,content_ratings,watch/providers' }, 6 * 3600_000).catch(() => {
    throw new HttpError(404, 'Series not found.');
  });
  return {
    createdBy: s.created_by,
    episodeRunTime: s.episode_run_time,
    firstAirDate: s.first_air_date,
    genres: (s.genres ?? []).map((g: Raw) => ({ id: g.id, name: g.name })),
    relatedVideos: videos(s.videos),
    homepage: s.homepage,
    id: s.id,
    inProduction: s.in_production,
    languages: s.languages,
    lastAirDate: s.last_air_date,
    name: s.name,
    networks: (s.networks ?? []).map(network),
    numberOfEpisodes: s.number_of_episodes,
    numberOfSeasons: s.number_of_seasons,
    originCountry: s.origin_country,
    originalLanguage: s.original_language,
    originalName: s.original_name,
    tagline: s.tagline,
    overview: s.overview,
    popularity: s.popularity,
    productionCompanies: (s.production_companies ?? []).map((c: Raw) => ({ id: c.id, name: c.name, originCountry: c.origin_country, logoPath: c.logo_path ?? undefined })),
    productionCountries: s.production_countries,
    contentRatings: s.content_ratings,
    spokenLanguages: (s.spoken_languages ?? []).map((l: Raw) => ({ englishName: l.english_name, iso_639_1: l.iso_639_1, name: l.name })),
    seasons: (s.seasons ?? []).map((x: Raw) => ({ airDate: x.air_date, episodeCount: x.episode_count, id: x.id, name: x.name, overview: x.overview, seasonNumber: x.season_number, posterPath: x.poster_path ?? undefined })),
    status: s.status,
    type: s.type,
    voteAverage: s.vote_average,
    voteCount: s.vote_count,
    backdropPath: s.backdrop_path ?? undefined,
    lastEpisodeToAir: s.last_episode_to_air ? episode(s.last_episode_to_air) : undefined,
    nextEpisodeToAir: s.next_episode_to_air ? episode(s.next_episode_to_air) : undefined,
    posterPath: s.poster_path ?? undefined,
    credits: { cast: (s.aggregate_credits?.cast ?? s.credits?.cast ?? []).map(cast), crew: (s.credits?.crew ?? []).map(crew) },
    externalIds: externalIds(s.external_ids),
    keywords: (s.keywords?.results ?? []).map((k: Raw) => ({ id: k.id, name: k.name })),
    mediaInfo: await detailInfo(req, 'tv', id, { tvdbId: s.external_ids?.tvdb_id ?? undefined, imdbId: s.external_ids?.imdb_id ?? undefined }),
    watchProviders: watchProviders(s['watch/providers']?.results),
    onUserWatchlist: inWatchlist(req.su!.row.sf_id, 'tv', id),
  };
}

r.get('/tv/:tvId', need(), h(async (req) => tvDetails(req, int(req.params.tvId, 'series'))));
r.get('/tv/tvdb/:tvdbId', need(), h(async (req) => {
  const found = await t<Raw>(`/find/${int(req.params.tvdbId, 'TVDB id')}`, { external_source: 'tvdb_id' });
  const hit = found.tv_results?.[0];
  if (!hit) throw new HttpError(404, 'Series not found.');
  return tvDetails(req, hit.id);
}));
r.get('/tv/:tvId/season/:seasonNumber', need(), h(async (req) => {
  const id = int(req.params.tvId, 'series');
  const n = Number(req.params.seasonNumber);
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'Invalid season');
  const s = await t(`/tv/${id}/season/${n}`, { language: lang(req), append_to_response: 'external_ids' }, 6 * 3600_000).catch(() => {
    throw new HttpError(404, 'Season not found.');
  });
  return { airDate: s.air_date, episodes: (s.episodes ?? []).map(episode), externalIds: externalIds(s.external_ids), id: s.id, name: s.name, overview: s.overview, seasonNumber: s.season_number, posterPath: s.poster_path ?? undefined };
}));

/* ------------------------------ people, collections ------------------------------ */

r.get('/person/:personId', need(), h(async (req) => {
  const p = await t(`/person/${int(req.params.personId, 'person')}`, { language: lang(req) }, 24 * 3600_000).catch(() => {
    throw new HttpError(404, 'Person not found.');
  });
  return { id: p.id, name: p.name, birthday: p.birthday, deathday: p.deathday, knownForDepartment: p.known_for_department, alsoKnownAs: p.also_known_as, gender: p.gender, biography: p.biography, popularity: p.popularity, placeOfBirth: p.place_of_birth, profilePath: p.profile_path ?? undefined, adult: p.adult, imdbId: p.imdb_id, homepage: p.homepage };
}));
r.get('/person/:personId/combined_credits', need(), h(async (req) => {
  const id = int(req.params.personId, 'person');
  const c = await t(`/person/${id}/combined_credits`, { language: lang(req) }, 24 * 3600_000);
  const m = await statusMap(req);
  const credit = (x: Raw) => {
    const type = x.media_type as Kind;
    return {
      id: x.id,
      originalLanguage: x.original_language,
      episodeCount: x.episode_count,
      overview: x.overview,
      originCountry: x.origin_country,
      originalName: x.original_name,
      voteCount: x.vote_count,
      name: x.name,
      mediaType: x.media_type,
      popularity: x.popularity,
      creditId: x.credit_id,
      backdropPath: x.backdrop_path ?? undefined,
      firstAirDate: x.first_air_date,
      voteAverage: x.vote_average,
      genreIds: x.genre_ids,
      posterPath: x.poster_path ?? undefined,
      originalTitle: x.original_title,
      video: x.video,
      title: x.title,
      adult: x.adult,
      releaseDate: x.release_date,
      ...(x.character !== undefined ? { character: x.character } : { department: x.department, job: x.job }),
      mediaInfo: type === 'movie' || type === 'tv' ? mediaInfo(type, x.id, { sf: sfOf(m, type, x.id) }) : undefined,
    };
  };
  return { cast: (c.cast ?? []).map(credit), crew: (c.crew ?? []).map(credit), id };
}));
r.get('/collection/:collectionId', need(), h(async (req) => {
  const c = await t(`/collection/${int(req.params.collectionId, 'collection')}`, { language: lang(req) }, 24 * 3600_000).catch(() => {
    throw new HttpError(404, 'Collection not found.');
  });
  const m = await statusMap(req);
  const parts = [...(c.parts ?? [])].sort((a: Raw, b: Raw) => String(a.release_date ?? '9999').localeCompare(String(b.release_date ?? '9999')));
  return { id: c.id, name: c.name, overview: c.overview, posterPath: c.poster_path ?? undefined, backdropPath: c.backdrop_path ?? undefined, parts: parts.map((p: Raw) => movieResult(p, m)) };
}));
r.get('/studio/:studioId', need(), h(async (req) => company(await t(`/company/${int(req.params.studioId, 'studio')}`, {}, 24 * 3600_000))));
r.get('/network/:networkId', need(), h(async (req) => network(await t(`/network/${int(req.params.networkId, 'network')}`, {}, 24 * 3600_000))));
r.get('/keyword/:keywordId', h(async (req) => t(`/keyword/${int(req.params.keywordId, 'keyword')}`, {}, 24 * 3600_000).catch(() => null)));

/* ------------------------------- lookup lists ------------------------------- */

r.get('/regions', need(), h(async () => (await t<Raw[]>('/configuration/countries', {}, 24 * 3600_000)).sort((a, b) => String(a.english_name).localeCompare(String(b.english_name)))));
r.get('/languages', need(), h(async () => (await t<Raw[]>('/configuration/languages', {}, 24 * 3600_000)).sort((a, b) => String(a.english_name).localeCompare(String(b.english_name)))));
for (const type of ['movie', 'tv'] as const) {
  r.get(`/genres/${type}`, need(), h(async (req) => (await t<{ genres: Raw[] }>(`/genre/${type}/list`, { language: lang(req) }, 24 * 3600_000)).genres));
  r.get(`/certifications/${type}`, need(), h(async () => t(`/certification/${type}/list`, {}, 24 * 3600_000)));
  r.get(`/watchproviders/${type === 'movie' ? 'movies' : 'tv'}`, h(async (req) => {
    const d = await t<{ results: Raw[] }>(`/watch/providers/${type}`, { watch_region: str(req.query.watchRegion) ?? region(req) ?? 'US', language: lang(req) }, 24 * 3600_000);
    return d.results.map((p) => ({ displayPriority: p.display_priority, logoPath: p.logo_path, id: p.provider_id, name: p.provider_name }));
  }));
}
r.get('/watchproviders/regions', h(async () => (await t<{ results: Raw[] }>('/watch/providers/regions', {}, 24 * 3600_000)).results.map((x) => ({ iso_3166_1: x.iso_3166_1, english_name: x.english_name, native_name: x.native_name }))));
r.get('/backdrops', h(async () => {
  const d = await t<{ results: Raw[] }>('/trending/all/day', {}, 60 * 60_000);
  return d.results.filter((x) => x.backdrop_path).map((x) => x.backdrop_path as string);
}));
