import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readPref, writePref } from '../lib/db.js';
import { cache } from '../lib/cache.js';
import { requestJson, buildUrl } from '../lib/http.js';
import { keyHint } from '../settings.js';

/*
 * The Movie Database (TMDB), for discovery pages and richer title pages
 * when there's no Seerr. Uses the admin's own TMDB API key (v3 key or v4 read
 * access token) from Settings → Requests → Discovery; until there is one, the
 * key built into release images (like Seerr's), or TMDB_API_KEY. Results are
 * cached.
 */

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p';

export interface TmdbSettings {
  key?: string;
  /** e.g. en-US: titles and overviews in this language where TMDB has them. */
  language: string;
  /** e.g. GB: release dates and "upcoming" for this country. */
  region?: string;
}

const PREF = 'tmdb';
export const tmdbSettings = (): TmdbSettings => ({ language: 'en-US', ...readPref<Partial<TmdbSettings>>(PREF, {}) });
/**
 * The built-in key: TMDB_API_KEY, or the one release builds bake into
 * dist-server/tmdb.key from a build secret (never in the source).
 */
const builtInKey: string | undefined = (() => {
  const env = process.env.TMDB_API_KEY?.trim();
  if (env) return env;
  try {
    return readFileSync(fileURLToPath(new URL('../tmdb.key', import.meta.url)), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
})();

/** The admin's own key, or the built-in one. */
const activeKey = () => tmdbSettings().key ?? builtInKey;
export const tmdbReady = () => !!activeKey();

export function describeTmdb() {
  const s = tmdbSettings();
  return { keySet: !!s.key, keyHint: s.key ? keyHint(s.key) : undefined, builtIn: !s.key && !!builtInKey, language: s.language, region: s.region };
}

export function updateTmdb(patch: { key?: string | null; language?: string; region?: string | null }) {
  const cur = tmdbSettings();
  const next: TmdbSettings = { ...cur };
  if (patch.key === null) delete next.key;
  else if (patch.key) next.key = patch.key.trim();
  if (patch.language) next.language = patch.language;
  if (patch.region === null || patch.region === '') delete next.region;
  else if (patch.region) next.region = patch.region.toUpperCase();
  writePref(PREF, next);
  cache.delete('tmdb:');
  return describeTmdb();
}

/** A v4 read access token is a long JWT and goes in a header; a v3 key goes in the query. */
function auth(key: string): { headers: Record<string, string>; query: Record<string, string> } {
  return key.startsWith('eyJ') ? { headers: { Authorization: `Bearer ${key}` }, query: {} } : { headers: {}, query: { api_key: key } };
}

export function tmdb<T>(path: string, query: Record<string, string | number | undefined> = {}, key = activeKey()) {
  if (!key) throw new Error('No TMDB API key');
  const s = tmdbSettings();
  const a = auth(key);
  return requestJson<T>(buildUrl(API, path, { language: s.language, ...a.query, ...query }), { headers: a.headers, service: 'tmdb' });
}

/** Checks a key before it's saved. */
export async function testTmdbKey(key: string) {
  await tmdb<{ images?: unknown }>('/configuration', {}, key.trim());
  return { ok: true };
}

/* --------------------------------- shapes --------------------------------- */

export interface TmdbListItem {
  id: number;
  media_type?: 'movie' | 'tv' | 'person';
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string;
  vote_average?: number;
  genre_ids?: number[];
}

export interface TmdbPage {
  page: number;
  total_pages: number;
  results: TmdbListItem[];
}

export const img = (path: string | null | undefined, size: string) => (path ? `${IMG}/${size}${path}` : undefined);

export const cached = <T>(key: string, ttlMs: number, fn: () => Promise<T>) => cache.get(`tmdb:${tmdbSettings().language}:${key}`, ttlMs, fn);

/** The languages TMDB has titles in (like en-US), and its countries, for Settings' dropdowns. */
export async function tmdbOptions(): Promise<{ languages: string[]; countries: { code: string; name: string }[] }> {
  if (!tmdbReady()) return { languages: [], countries: [] };
  return cache.get('tmdb-options', 24 * 3600_000, async () => {
    const [languages, countries] = await Promise.all([
      tmdb<string[]>('/configuration/primary_translations'),
      tmdb<{ iso_3166_1: string; english_name: string }[]>('/configuration/countries'),
    ]);
    return {
      languages: [...new Set(languages.filter((l) => /^[a-z]{2}-[A-Z]{2}$/.test(l)))].sort(),
      countries: countries.map((c) => ({ code: c.iso_3166_1, name: c.english_name })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
}

export function genres(type: 'movie' | 'tv') {
  return cached(`genres:${type}`, 24 * 3600_000, async () => (await tmdb<{ genres: { id: number; name: string }[] }>(`/genre/${type}/list`)).genres);
}

/* ------------------------------ title details ------------------------------ */

/** One season's episodes (titles, overviews, air dates, stills), shaped like Seerr's. */
export async function seasonDetails(tvId: number, season: number) {
  type E = { episode_number: number; name?: string; overview?: string; air_date?: string | null; still_path?: string | null; vote_average?: number };
  const d = await cached(`season:${tvId}:${season}`, 6 * 3600_000, () => tmdb<{ episodes?: E[] }>(`/tv/${tvId}/season/${season}`));
  return {
    episodes: (d.episodes ?? []).map((e) => ({
      episodeNumber: e.episode_number,
      name: e.name,
      overview: e.overview,
      airDate: e.air_date ?? undefined,
      stillPath: e.still_path ?? undefined,
      voteAverage: e.vote_average,
    })),
  };
}

interface TmdbDetails {
  id: number;
  title?: string;
  name?: string;
  tagline?: string;
  overview?: string;
  release_date?: string;
  first_air_date?: string;
  runtime?: number;
  episode_run_time?: number[];
  vote_average?: number;
  genres?: { name: string }[];
  poster_path?: string | null;
  backdrop_path?: string | null;
  status?: string;
  networks?: { name: string }[];
  production_companies?: { name: string }[];
  credits?: { cast?: { id: number; name: string; character?: string; profile_path?: string | null }[] };
  belongs_to_collection?: { id: number; name: string } | null;
  videos?: { results?: { site?: string; key?: string; type?: string; name?: string }[] };
  external_ids?: { tvdb_id?: number | null; imdb_id?: string | null };
  imdb_id?: string;
  seasons?: { season_number: number; episode_count?: number; name?: string; air_date?: string }[];
  recommendations?: TmdbPage;
}

/**
 * A title's details in the same (camel-case) shape Seerr returns, so title
 * pages can use TMDB directly when there's no Seerr. Includes recommendations.
 */
export async function titleDetails(type: 'movie' | 'tv', id: number) {
  const d = await cached(`details:${type}:${id}`, 6 * 3600_000, () =>
    tmdb<TmdbDetails>(`/${type}/${id}`, { append_to_response: 'credits,videos,external_ids,recommendations' }),
  );
  return {
    id: d.id,
    title: d.title,
    name: d.name,
    tagline: d.tagline,
    overview: d.overview,
    releaseDate: d.release_date,
    firstAirDate: d.first_air_date,
    runtime: d.runtime,
    episodeRunTime: d.episode_run_time,
    voteAverage: d.vote_average,
    genres: d.genres,
    posterPath: d.poster_path ?? undefined,
    backdropPath: d.backdrop_path ?? undefined,
    status: d.status,
    networks: d.networks,
    productionCompanies: d.production_companies,
    credits: { cast: d.credits?.cast?.map((c) => ({ id: c.id, name: c.name, character: c.character, profilePath: c.profile_path ?? undefined })) },
    collection: d.belongs_to_collection ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name } : undefined,
    relatedVideos: d.videos?.results?.map((v) => ({ site: v.site, key: v.key, type: v.type, name: v.name })),
    externalIds: { tvdbId: d.external_ids?.tvdb_id ?? undefined, imdbId: d.external_ids?.imdb_id ?? d.imdb_id ?? undefined },
    seasons: d.seasons?.map((s) => ({ seasonNumber: s.season_number, episodeCount: s.episode_count, name: s.name, airDate: s.air_date })),
    recommendations: (d.recommendations?.results ?? []).filter((r) => r.media_type !== 'person'),
  };
}
