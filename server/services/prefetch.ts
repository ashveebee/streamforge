import { audit } from '../lib/audit.js';
import { db, readPref, writePref } from '../lib/db.js';
import { arrInstances, type ArrInstance } from './instances.js';
import { plainTitle as plain } from './wrappedStats.js';
import { canWatchInBackground, mainNowPlaying } from './mainServer.js';

/*
 * Smart pre-fetch: when someone is close to the end of a season, search for
 * the next one, so it's there when they need it. Off until switched on.
 *
 * It looks at what's playing every couple of minutes. A season is only ever
 * searched for once, and only for episodes that have already aired.
 */

export const PREFETCH_LEFT = [0, 1, 2, 3, 5] as const;

export interface PrefetchSettings {
  enabled: boolean;
  /** Search once this many episodes of the season are left after the one playing. */
  episodesLeft: number;
}

const PREF = 'prefetch';
const DEFAULTS: PrefetchSettings = { enabled: false, episodesLeft: 2 };
const EVERY_MS = 2 * 60_000;

export const prefetchSettings = (): PrefetchSettings => ({ ...DEFAULTS, ...readPref<Partial<PrefetchSettings>>(PREF, {}) });

interface Season {
  seasonNumber: number;
  monitored: boolean;
}
interface Series {
  id: number;
  title: string;
  year?: number;
  monitored: boolean;
  seasons?: Season[];
  alternateTitles?: { title?: string }[];
}
export interface Episode {
  id: number;
  seasonNumber: number;
  episodeNumber: number;
  hasFile: boolean;
  monitored: boolean;
  airDateUtc?: string;
}

/**
 * What to search for, given where someone is: the next season's aired
 * episodes that aren't there yet, once few enough are left in this one.
 */
export function nextSeason(episodes: Episode[], at: { season: number; episode: number }, episodesLeft: number, now = Date.now()) {
  // Specials aren't watched in order.
  if (at.season < 1) return undefined;
  const left = episodes.filter((e) => e.seasonNumber === at.season && e.episodeNumber > at.episode).length;
  if (left > episodesLeft) return undefined;
  const aired = episodes.filter((e) => e.seasonNumber === at.season + 1 && e.airDateUtc && Date.parse(e.airDateUtc) <= now);
  const missing = aired.filter((e) => !e.hasFile);
  return missing.length ? { season: at.season + 1, episodes: missing, left } : undefined;
}

/** The one series a name can mean. Two with the same name (a remake) is a guess, so neither. */
export function matchSeries<T extends Series>(list: T[], name: string): T | undefined {
  const n = plain(name);
  if (!n) return undefined;
  const exact = list.filter((s) => plain(s.title) === n || (s.year && plain(`${s.title} ${s.year}`) === n));
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const other = list.filter((s) => s.alternateTitles?.some((a) => plain(a.title ?? '') === n));
  return other.length === 1 ? other[0] : undefined;
}

const seen = new Set<string>();
const known = (inst: string, series: number, season: number) => !!db.prepare('SELECT 1 FROM prefetch WHERE instance = ? AND series_id = ? AND season = ?').get(inst, series, season);

async function searchNext(inst: ArrInstance, s: Series, next: NonNullable<ReturnType<typeof nextSeason>>) {
  const full = await inst.client.get<Series & Record<string, unknown>>(`/api/v3/series/${s.id}`);
  // Sonarr's season search skips anything it isn't monitoring.
  const off = full.seasons?.some((x) => x.seasonNumber === next.season && !x.monitored);
  if (off) await inst.client.put(`/api/v3/series/${s.id}`, { ...full, seasons: full.seasons?.map((x) => (x.seasonNumber === next.season ? { ...x, monitored: true } : x)) });
  await inst.client.put('/api/v3/episode/monitor', { episodeIds: next.episodes.map((e) => e.id), monitored: true });
  await inst.client.post('/api/v3/command', { name: 'SeasonSearch', seriesId: s.id, seasonNumber: next.season });
}

let running = false;
export async function runPrefetch() {
  const s = prefetchSettings();
  if (!s.enabled || running) return;
  running = true;
  try {
    const streams = (await mainNowPlaying().catch(() => undefined)) ?? [];
    for (const n of streams) {
      const { seriesName, seasonNumber, episodeNumber } = n.item;
      if (n.item.type !== 'Episode' || !seriesName || seasonNumber === undefined || episodeNumber === undefined) continue;
      const at = `${seriesName}:${seasonNumber}:${episodeNumber}`;
      // The same episode is seen every couple of minutes while it plays.
      if (seen.has(at)) continue;
      let ok = true;
      for (const inst of arrInstances('sonarr')) {
        try {
          const series = matchSeries(await inst.client.get<Series[]>('/api/v3/series'), seriesName);
          // An admin stopped following it. Turning it back on would also start on its other seasons.
          if (!series?.monitored) continue;
          const episodes = await inst.client.get<Episode[]>('/api/v3/episode', { seriesId: series.id });
          const next = nextSeason(episodes, { season: seasonNumber, episode: episodeNumber }, s.episodesLeft);
          if (!next || known(inst.id, series.id, next.season)) continue;
          await searchNext(inst, series, next);
          db.prepare('INSERT OR IGNORE INTO prefetch (instance, series_id, season, title, at, missing) VALUES (?, ?, ?, ?, ?, ?)').run(inst.id, series.id, next.season, series.title, Date.now(), next.episodes.length);
          audit(null, `[prefetch] searching for “${series.title}” season ${next.season} in ${inst.name}: someone is near the end of season ${seasonNumber}`);
        } catch (err) {
          ok = false;
          console.warn(`[prefetch] ${inst.name}: ${(err as Error).message}`);
        }
      }
      if (ok) seen.add(at);
      if (seen.size > 2000) seen.clear();
    }
  } finally {
    running = false;
  }
}

export function prefetchStatus() {
  const log = db.prepare('SELECT title, season, at, missing FROM prefetch ORDER BY at DESC LIMIT 20').all() as { title: string; season: number; at: number; missing: number }[];
  return { settings: prefetchSettings(), ready: canWatchInBackground() && arrInstances('sonarr').length > 0, log: log.map((l) => ({ ...l, at: new Date(l.at).toISOString() })) };
}

export function updatePrefetch(patch: Partial<PrefetchSettings>) {
  writePref(PREF, { ...prefetchSettings(), ...patch });
  // A new threshold may count for an episode that was already looked at.
  seen.clear();
  return prefetchStatus();
}

let timer: NodeJS.Timeout | undefined;
export function startPrefetch() {
  if (timer) return;
  timer = setInterval(() => void runPrefetch(), EVERY_MS);
  timer.unref();
}
