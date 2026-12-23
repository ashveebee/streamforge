import { HttpError } from '../lib/handle.js';
import { arrQueue } from './arr.js';
import { arrInstance, arrInstances, type ArrInstance } from './instances.js';
import { buildJourney, whyRejected, type HistoryEvent, type JourneyFacts } from './journeySteps.js';
import { requestProgress, requestRows, seasonsOfRow, type RequestRow, type RequestType } from './requests.js';

/*
 * A title's journey, from request to ready: StreamForge's own request, then
 * what Radarr or Sonarr have done about it (see journeySteps.ts for how the
 * steps and the "why is it stuck" are worked out).
 */

interface Movie {
  id: number;
  tmdbId?: number;
  added?: string;
  monitored: boolean;
  hasFile: boolean;
  isAvailable?: boolean;
  lastSearchTime?: string;
  digitalRelease?: string;
  physicalRelease?: string;
  inCinemas?: string;
}
interface Series {
  id: number;
  tmdbId?: number;
  tvdbId?: number;
  added?: string;
  monitored: boolean;
}
interface Episode {
  id: number;
  seasonNumber: number;
  hasFile: boolean;
  monitored: boolean;
  airDateUtc?: string;
  lastSearchTime?: string;
}
interface HistoryRecord {
  eventType?: string;
  date?: string;
  sourceTitle?: string;
  episodeId?: number;
  data?: { indexer?: string; message?: string };
}

const time = (d?: string) => (d ? Date.parse(d) || undefined : undefined);
const max = (list: (number | undefined)[]) => list.reduce<number | undefined>((m, x) => (x && x > (m ?? 0) ? x : m), undefined);

function events(records: HistoryRecord[], since = 0): HistoryEvent[] {
  return records.flatMap((h): HistoryEvent[] => {
    const at = time(h.date);
    if (!at || at < since) return [];
    if (h.eventType === 'grabbed') return [{ type: 'grabbed', at, detail: h.sourceTitle }];
    if (h.eventType === 'downloadFolderImported' || h.eventType === 'movieFolderImported' || h.eventType === 'seriesFolderImported') return [{ type: 'imported', at }];
    if (h.eventType === 'downloadFailed') return [{ type: 'failed', at, detail: h.data?.message }];
    return [];
  });
}

/** How its download is going, from the app's queue. Only the seasons asked for, when there are any. */
async function queueFor(inst: ArrInstance, id: number, seasons: number[] = []) {
  const q = await arrQueue(inst).catch(() => undefined);
  const items = (q?.items ?? []).filter((i) => i.arrId === id && (!seasons.length || i.season === undefined || seasons.includes(i.season)));
  if (!items.length) return undefined;
  const size = items.reduce((n, i) => n + i.size, 0);
  const left = items.reduce((n, i) => n + i.sizeLeft, 0);
  const bad = items.find((i) => i.trackedStatus === 'warning' || i.trackedStatus === 'error');
  const importing = items.every((i) => i.trackedState === 'importPending' || i.trackedState === 'importing' || i.trackedState === 'importBlocked');
  return {
    phase: bad ? (bad.trackedState === 'importBlocked' || bad.trackedState === 'importPending' ? 'import_blocked' : 'stalled') : importing ? 'importing' : items.every((i) => i.status === 'paused') ? 'paused' : 'downloading',
    percent: size ? Math.round(((size - left) / size) * 100) : undefined,
    eta: items.map((i) => i.estimatedCompletion).filter((x): x is string => !!x).sort().at(-1),
    message: bad ? (bad.errorMessage ?? bad.warnings[0]) : undefined,
  };
}

async function movieFacts(inst: ArrInstance, tmdbId: number, since: number): Promise<JourneyFacts['app']> {
  const [m] = await inst.client.get<Movie[]>('/api/v3/movie', { tmdbId });
  if (!m) return null;
  const [history, queue] = await Promise.all([inst.client.get<HistoryRecord[]>('/api/v3/history/movie', { movieId: m.id }).catch(() => [] as HistoryRecord[]), queueFor(inst, m.id)]);
  const now = Date.now();
  // The home release if it has a date, otherwise the cinema one.
  const ahead = (list: (string | undefined)[]) => list.map(time).filter((x): x is number => !!x && x > now);
  const home = ahead([m.digitalRelease, m.physicalRelease]);
  const dates = home.length ? home : ahead([m.inCinemas]);
  return {
    name: inst.name,
    added: time(m.added),
    monitored: m.monitored,
    complete: m.hasFile,
    released: m.isAvailable ?? true,
    releaseDate: dates.sort((a, b) => a - b)[0],
    lastSearch: time(m.lastSearchTime),
    history: events(history, since),
    queue,
  };
}

async function seriesFacts(inst: ArrInstance, find: (s: Series) => boolean, seasons: number[], since: number): Promise<JourneyFacts['app']> {
  const s = (await inst.client.get<Series[]>('/api/v3/series')).find(find);
  if (!s) return null;
  const [all, history, queue] = await Promise.all([
    inst.client.get<Episode[]>('/api/v3/episode', { seriesId: s.id }),
    inst.client.get<HistoryRecord[]>('/api/v3/history/series', { seriesId: s.id }).catch(() => [] as HistoryRecord[]),
    queueFor(inst, s.id, seasons),
  ]);
  const now = Date.now();
  const wanted = all.filter((e) => (seasons.length ? seasons.includes(e.seasonNumber) : e.seasonNumber > 0));
  const aired = wanted.filter((e) => (time(e.airDateUtc) ?? Infinity) <= now);
  const missing = aired.filter((e) => !e.hasFile);
  const ids = new Set(wanted.map((e) => e.id));
  // With some episodes in and some not, only what's missing says where it's at.
  // Files that came in and were deleted again are history: count from after the import.
  const importedAt = new Map<number, number>();
  for (const h of history) if (h.episodeId && (h.eventType === 'downloadFolderImported' || h.eventType === 'seriesFolderImported')) importedAt.set(h.episodeId, Math.max(importedAt.get(h.episodeId) ?? 0, time(h.date) ?? 0));
  const gone = new Set(missing.map((e) => e.id));
  const counts = (h: HistoryRecord) => {
    if (!h.episodeId) return true;
    if (!missing.length) return ids.has(h.episodeId);
    return gone.has(h.episodeId) && (time(h.date) ?? 0) > (importedAt.get(h.episodeId) ?? 0);
  };
  return {
    name: inst.name,
    added: time(s.added),
    monitored: s.monitored && (wanted.some((e) => e.monitored) || !wanted.length),
    complete: aired.length > 0 && !missing.length,
    released: aired.length > 0,
    releaseDate: wanted.map((e) => time(e.airDateUtc)).filter((x): x is number => !!x && x > now).sort((a, b) => a - b)[0],
    lastSearch: max(missing.map((e) => time(e.lastSearchTime))),
    history: events(history.filter(counts), since),
    queue,
  };
}

async function facts(type: RequestType, tmdbId: number, inst: ArrInstance | undefined, row?: RequestRow): Promise<JourneyFacts> {
  // History from before the request belongs to an earlier copy.
  const since = row ? row.created_at - 60_000 : 0;
  const seasons = row ? seasonsOfRow(row) : [];
  let app: JourneyFacts['app'];
  if (inst && row?.status !== 'pending' && row?.status !== 'declined') {
    app = await (type === 'movie' ? movieFacts(inst, tmdbId, since) : seriesFacts(inst, (s) => (row?.arr_id ? s.id === row.arr_id : s.tmdbId === tmdbId || (!!row?.tvdb_id && s.tvdbId === row.tvdb_id)), seasons, since)).catch(() => undefined);
    const waiting = row ? requestProgress(row.id) : undefined;
    // The files are in, but the media server hasn't shown the title yet.
    if (app && !app.queue && waiting?.phase === 'importing') app.complete = true;
  }
  return {
    now: Date.now(),
    app,
    request: row && {
      status: row.status,
      createdAt: row.created_at,
      decidedAt: row.decided_at ?? undefined,
      decidedBy: row.decided_by ?? undefined,
      reason: row.reason ?? undefined,
      error: row.error ?? undefined,
      availableAt: row.available_at ?? undefined,
    },
  };
}

const kindOf = (type: RequestType) => (type === 'movie' ? 'radarr' : 'sonarr') as 'radarr' | 'sonarr';

/**
 * The journeys of a title: one per request, or one per app that has it when
 * nobody asked through StreamForge. `mayRead` picks whose requests to show.
 */
export async function titleJourneys(type: RequestType, tmdbId: number, opts: { mayRead: (r: RequestRow) => boolean; apps: boolean }) {
  const mine = requestRows('WHERE type = ? AND tmdb_id = ? ORDER BY id DESC LIMIT 10', type, tmdbId).filter(opts.mayRead).slice(0, 3);
  if (mine.length) {
    return Promise.all(
      mine.map(async (row) => {
        const inst = row.instance ? arrInstance(kindOf(type), row.instance) : undefined;
        const j = buildJourney(await facts(type, tmdbId, inst, row));
        return { id: `r${row.id}`, requestedBy: row.user_name, is4k: !!row.is4k, seasons: seasonsOfRow(row), instance: row.instance ?? undefined, profile: row.profile_name ?? undefined, ...j };
      }),
    );
  }
  if (!opts.apps) return [];
  const found = await Promise.all(
    arrInstances(kindOf(type)).map(async (inst) => {
      const f = await facts(type, tmdbId, inst);
      // Already here, with nothing on its way: there's no journey to show.
      if (!f.app || (f.app.complete && !f.app.queue) || (!f.app.monitored && !f.app.queue)) return [];
      return [{ id: inst.id, requestedBy: undefined, is4k: false, seasons: [] as number[], instance: inst.id, profile: undefined, ...buildJourney(f) }];
    }),
  );
  return found.flat();
}

/**
 * Asks the indexers right now and says why nothing was taken. Can take a
 * minute; only searches, never downloads.
 */
export async function releaseCheck(type: RequestType, tmdbId: number, instanceId: string, seasons: number[]) {
  const inst = arrInstance(kindOf(type), instanceId);
  if (!inst) throw new HttpError(404, 'Unknown instance', 'not_configured');
  let query: Record<string, number>;
  if (type === 'movie') {
    const [m] = await inst.client.get<Movie[]>('/api/v3/movie', { tmdbId });
    if (!m) throw new HttpError(404, `${inst.name} doesn’t have this movie`);
    query = { movieId: m.id };
  } else {
    // Older Sonarr versions only know the TVDB id.
    const tvdb = new Set(requestRows("WHERE type = 'tv' AND tmdb_id = ?", tmdbId).map((r) => r.tvdb_id));
    const s = (await inst.client.get<Series[]>('/api/v3/series')).find((x) => x.tmdbId === tmdbId || (!!x.tvdbId && tvdb.has(x.tvdbId)));
    if (!s) throw new HttpError(404, `${inst.name} doesn’t have this series`);
    const eps = await inst.client.get<Episode[]>('/api/v3/episode', { seriesId: s.id });
    const now = Date.now();
    const missing = eps.filter((e) => !e.hasFile && (seasons.length ? seasons.includes(e.seasonNumber) : e.seasonNumber > 0) && (time(e.airDateUtc) ?? Infinity) <= now);
    if (!missing.length) throw new HttpError(409, 'Nothing that has aired is missing');
    query = { seriesId: s.id, seasonNumber: Math.min(...missing.map((e) => e.seasonNumber)) };
  }
  const releases = await inst.client.get<{ rejected?: boolean; rejections?: string[] }[]>('/api/v3/release', query, { timeoutMs: 120_000 });
  return { app: inst.name, season: query.seasonNumber, ...whyRejected(releases ?? []) };
}
