import { createHash } from 'node:crypto';
import { cache } from '../lib/cache.js';
import { buildUrl, createClient, requestJson, requestRaw, UpstreamError, type ServiceClient } from '../lib/http.js';
import { derived, resolve, serviceSettings, type ServiceSettings } from '../settings.js';
import { arrProbe } from './arr.js';
import type { HealthIssue, HealthProbe } from './types.js';

/*
 * Seven more apps, each with a health check and an overview page:
 *
 *  - Whisparr: an *arr (v2 is built on Radarr, v3 on Sonarr); both are read.
 *  - Tdarr: transcoding nodes, workers, its queue and space saved.
 *  - Unmanic: workers, pending tasks and recently finished ones.
 *  - Audiobookshelf: libraries and who's listening now.
 *  - OpenSubsonic: a music server on the OpenSubsonic API — what's playing
 *    and library counts. Aurral, Navidrome and friends all speak it. On
 *    Aurral servers the page also shows the download queue, read-only.
 *  - autobrr: IRC announce channels, filters and recent releases.
 *  - Spokarr: audiobook requests, with approve and decline.
 *
 * Tdarr and Unmanic work without a key unless their authentication is on.
 * Spokarr has no API key: it signs in with an account (see below).
 * OpenSubsonic signs in with an API key sent on its own, or a username
 * and password (see below).
 */

export type ExtraAppId = 'whisparr' | 'tdarr' | 'unmanic' | 'audiobookshelf' | 'opensubsonic' | 'autobrr' | 'spokarr';
export const EXTRA_APPS: ExtraAppId[] = ['whisparr', 'tdarr', 'unmanic', 'audiobookshelf', 'opensubsonic', 'autobrr', 'spokarr'];

// OpenSubsonic authenticates through query parameters, not headers.
type KeyedAppId = Exclude<ExtraAppId, 'spokarr' | 'opensubsonic'>;
const KEYED_APPS = EXTRA_APPS.filter((id): id is KeyedAppId => id !== 'spokarr' && id !== 'opensubsonic');

const headersFor = (id: KeyedAppId, apiKey?: string): Record<string, string> => {
  if (!apiKey) return {};
  switch (id) {
    case 'whisparr':
      return { 'X-Api-Key': apiKey };
    case 'tdarr':
      return { 'x-api-key': apiKey };
    case 'unmanic':
      return { Authorization: `Bearer ${apiKey}` };
    case 'audiobookshelf':
      return { Authorization: `Bearer ${apiKey}` };
    case 'autobrr':
      return { 'X-API-Token': apiKey };
  }
};

export const extraClient = (id: KeyedAppId, s: Pick<ServiceSettings, 'url' | 'apiKey'>) => createClient(id, s.url ?? '', headersFor(id, s.apiKey));

const clients = Object.fromEntries(KEYED_APPS.map((id) => [id, derived(id, (s) => extraClient(id, s))])) as Record<KeyedAppId, () => ServiceClient | undefined>;
export const extraApp = (id: KeyedAppId) => clients[id]();

function need(id: KeyedAppId) {
  const c = extraApp(id);
  if (!c) throw new UpstreamError('Not configured', 404, id);
  return c;
}

/* --------------------------------- Whisparr -------------------------------- */

interface WhisparrMovie {
  monitored: boolean;
  hasFile: boolean;
  isAvailable?: boolean;
  sizeOnDisk?: number;
}
interface WhisparrSeries {
  monitored: boolean;
  statistics?: { episodeFileCount: number; episodeCount: number; sizeOnDisk: number };
}

async function whisparrOverview() {
  const c = need('whisparr');
  // Whisparr v2 (Radarr-based) has movies; v3 (Sonarr-based) has sites with episodes (scenes).
  const movies = await cache.get('whisparr:movies', 60_000, () => c.get<WhisparrMovie[]>('/api/v3/movie')).catch((e: unknown) => (e instanceof UpstreamError && e.status === 404 ? undefined : Promise.reject(e)));
  const queue = await cache.get('whisparr:queue', 30_000, () => c.get<{ totalRecords: number; records: { title: string; status: string; size: number; sizeleft: number; timeleft?: string }[] }>('/api/v3/queue', { pageSize: 20 })).catch(() => ({ totalRecords: 0, records: [] }));
  const q = queue.records.map((r) => ({ title: r.title, status: r.status, progress: r.size > 0 ? 1 - r.sizeleft / r.size : 0, timeLeft: r.timeleft }));
  if (movies) {
    return {
      kind: 'whisparr' as const,
      flavour: 'movies' as const,
      stats: {
        items: movies.length,
        monitored: movies.filter((m) => m.monitored).length,
        downloaded: movies.filter((m) => m.hasFile).length,
        missing: movies.filter((m) => m.monitored && !m.hasFile && m.isAvailable !== false).length,
        sizeOnDisk: movies.reduce((n, m) => n + (m.sizeOnDisk ?? 0), 0),
      },
      queue: { total: queue.totalRecords, items: q },
    };
  }
  const sites = await cache.get('whisparr:series', 60_000, () => c.get<WhisparrSeries[]>('/api/v3/series'));
  return {
    kind: 'whisparr' as const,
    flavour: 'sites' as const,
    stats: {
      items: sites.length,
      monitored: sites.filter((s) => s.monitored).length,
      downloaded: sites.reduce((n, s) => n + (s.statistics?.episodeFileCount ?? 0), 0),
      missing: sites.reduce((n, s) => n + Math.max(0, (s.statistics?.episodeCount ?? 0) - (s.statistics?.episodeFileCount ?? 0)), 0),
      sizeOnDisk: sites.reduce((n, s) => n + (s.statistics?.sizeOnDisk ?? 0), 0),
    },
    queue: { total: queue.totalRecords, items: q },
  };
}

/* ---------------------------------- Tdarr ---------------------------------- */

interface TdarrStatus {
  status?: string;
  version?: string;
  uptime?: number;
}
interface TdarrWorker {
  file?: string;
  percentage?: number;
  workerType?: string;
  status?: string;
  ETA?: string;
}
interface TdarrNode {
  _id?: string;
  nodeName?: string;
  nodePaused?: boolean;
  workers?: Record<string, TdarrWorker>;
  workerLimits?: Record<string, number>;
}
interface TdarrStats {
  totalFileCount?: number;
  totalTranscodeCount?: number;
  totalHealthCheckCount?: number;
  sizeDiff?: number;
  table1Count?: number;
  table2Count?: number;
  table3Count?: number;
  table4Count?: number;
  table5Count?: number;
  table6Count?: number;
}

async function tdarrProbe(c: ServiceClient): Promise<HealthProbe> {
  const s = await c.get<TdarrStatus>('/api/v2/status');
  const issues: HealthIssue[] = s.status && s.status !== 'good' ? [{ level: 'warning', message: `Tdarr reports “${s.status}”` }] : [];
  const nodes = await c.get<Record<string, TdarrNode>>('/api/v2/get-nodes').catch(() => ({}));
  const list = Object.values(nodes);
  if (!list.length) issues.push({ level: 'warning', message: 'No Tdarr node is connected' });
  return { version: s.version, issues, meta: { nodes: list.length } };
}

export function summariseTdarr(nodes: Record<string, TdarrNode>, stats: TdarrStats) {
  const workers = Object.values(nodes).flatMap((n) =>
    Object.values(n.workers ?? {}).map((w) => ({
      node: n.nodeName ?? n._id ?? 'Node',
      file: w.file?.split(/[\\/]/).pop() ?? '',
      type: w.workerType ?? '',
      progress: typeof w.percentage === 'number' ? Math.max(0, Math.min(1, w.percentage / 100)) : undefined,
      status: w.status,
      eta: w.ETA,
    })),
  );
  return {
    kind: 'tdarr' as const,
    nodes: Object.values(nodes).map((n) => ({ name: n.nodeName ?? n._id ?? 'Node', paused: !!n.nodePaused, workers: Object.keys(n.workers ?? {}).length })),
    workers,
    stats: {
      files: stats.totalFileCount ?? 0,
      transcodes: stats.totalTranscodeCount ?? 0,
      healthChecks: stats.totalHealthCheckCount ?? 0,
      // sizeDiff is in GB.
      savedBytes: Math.round((stats.sizeDiff ?? 0) * 1024 ** 3),
      queued: (stats.table1Count ?? 0) + (stats.table4Count ?? 0),
      done: (stats.table2Count ?? 0) + (stats.table5Count ?? 0),
      errors: (stats.table3Count ?? 0) + (stats.table6Count ?? 0),
    },
  };
}

async function tdarrOverview() {
  const c = need('tdarr');
  const [nodes, stats] = await Promise.all([
    cache.get('tdarr:nodes', 10_000, () => c.get<Record<string, TdarrNode>>('/api/v2/get-nodes')),
    cache.get('tdarr:stats', 60_000, () => c.post<TdarrStats>('/api/v2/cruddb', { data: { collection: 'StatisticsJSONDB', mode: 'getById', docID: 'statistics' } })).catch(() => ({}) as TdarrStats),
  ]);
  return summariseTdarr(nodes, stats ?? {});
}

/** Queues files on Tdarr for its flow/plugins to process (`scanFolderFiles` with a fixed list). */
export async function tdarrQueueFiles(paths: string[]) {
  const c = need('tdarr');
  const libs = await c.post<{ _id: string; folder: string }[]>('/api/v2/cruddb', { data: { collection: 'LibrarySettingsJSONDB', mode: 'getAll' } });
  const byLib = new Map<string, string[]>();
  const unmatched: string[] = [];
  for (const p of paths) {
    const lib = (libs ?? []).filter((l) => l.folder && p.startsWith(l.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
    if (lib) byLib.set(lib._id, [...(byLib.get(lib._id) ?? []), p]);
    else unmatched.push(p);
  }
  for (const [dbID, arrayOrPath] of byLib)
    await c.post('/api/v2/scan-files', { data: { scanConfig: { dbID, arrayOrPath, mode: 'scanFolderWatcher' } } }).catch((e: unknown) => {
      // Tdarr answers a plain "OK", not JSON.
      if (e instanceof UpstreamError && e.status !== undefined && e.status < 300) return;
      throw e;
    });
  return { queued: paths.length - unmatched.length, unmatched };
}

/* --------------------------------- Unmanic --------------------------------- */

interface UnmanicWorker {
  id: string;
  name: string;
  idle: boolean;
  paused: boolean;
  current_file?: string;
  current_task?: number | null;
  subprocess?: { percent?: string | number };
}

async function unmanicProbe(c: ServiceClient): Promise<HealthProbe> {
  const v = await c.get<{ version?: string }>('/unmanic/api/v2/version/read');
  return { version: v.version, issues: [] };
}

async function unmanicOverview() {
  const c = need('unmanic');
  const [workers, pending, history] = await Promise.all([
    cache.get('unmanic:workers', 5_000, () => c.get<{ workers_status: UnmanicWorker[] }>('/unmanic/api/v2/workers/status')),
    cache.get('unmanic:pending', 15_000, () => c.post<{ recordsTotal: number; results: { id: number; abspath: string; status: string }[] }>('/unmanic/api/v2/pending/tasks', { start: 0, length: 10 })),
    cache.get('unmanic:history', 30_000, () => c.post<{ recordsTotal: number; successCount?: number; failedCount?: number; results: { id: number; task_label: string; task_success: boolean; finish_time: number }[] }>('/unmanic/api/v2/history/tasks', { start: 0, length: 10 })),
  ]);
  return {
    kind: 'unmanic' as const,
    workers: workers.workers_status.map((w) => ({
      name: w.name,
      idle: w.idle,
      paused: w.paused,
      file: w.current_file?.split(/[\\/]/).pop(),
      progress: w.subprocess?.percent !== undefined && w.subprocess.percent !== '' ? Math.max(0, Math.min(1, Number(w.subprocess.percent) / 100)) : undefined,
    })),
    pending: { total: pending.recordsTotal, items: pending.results.map((r) => ({ id: r.id, file: r.abspath.split(/[\\/]/).pop() ?? r.abspath, status: r.status })) },
    history: { total: history.recordsTotal, succeeded: history.successCount, failed: history.failedCount, items: history.results.map((r) => ({ id: r.id, label: r.task_label, ok: r.task_success, at: new Date(r.finish_time * 1000).toISOString() })) },
  };
}

/* ------------------------------ Audiobookshelf ----------------------------- */

interface AbsSession {
  id: string;
  displayTitle?: string;
  displayAuthor?: string;
  currentTime?: number;
  duration?: number;
  user?: { username?: string };
  userId?: string;
  deviceInfo?: { clientName?: string; deviceName?: string; model?: string };
}

async function absProbe(c: ServiceClient): Promise<HealthProbe> {
  const s = await c.get<{ isInit?: boolean; serverVersion?: string }>('/status');
  // /status needs no key; a library call proves the key works.
  await c.get('/api/libraries');
  return { version: s.serverVersion, issues: s.isInit === false ? [{ level: 'warning', message: 'Audiobookshelf hasn’t been set up yet' }] : [] };
}

async function absOverview() {
  const c = need('audiobookshelf');
  const libs = await cache.get('audiobookshelf:libs', 5 * 60_000, () => c.get<{ libraries: { id: string; name: string; mediaType: 'book' | 'podcast' }[] }>('/api/libraries'));
  const stats = await Promise.all(
    libs.libraries.map((l) =>
      cache
        .get(`audiobookshelf:stats:${l.id}`, 5 * 60_000, () => c.get<{ totalItems?: number; totalAuthors?: number; totalDuration?: number; totalSize?: number }>(`/api/libraries/${l.id}/stats`))
        .then((s) => ({ id: l.id, name: l.name, type: l.mediaType, items: s.totalItems ?? 0, authors: s.totalAuthors, hours: Math.round((s.totalDuration ?? 0) / 3600), size: s.totalSize ?? 0 }))
        .catch(() => ({ id: l.id, name: l.name, type: l.mediaType, items: 0, authors: undefined, hours: 0, size: 0 })),
    ),
  );
  // Who's listening needs an admin key; without one the list is just empty.
  const online = await cache.get('audiobookshelf:online', 10_000, () => c.get<{ usersOnline?: unknown[]; openSessions?: AbsSession[] }>('/api/users/online')).catch(() => ({ openSessions: [] as AbsSession[] }));
  return {
    kind: 'audiobookshelf' as const,
    libraries: stats,
    listening: (online.openSessions ?? []).map((s) => ({
      id: s.id,
      title: s.displayTitle ?? '',
      author: s.displayAuthor,
      user: s.user?.username,
      device: s.deviceInfo?.clientName ?? s.deviceInfo?.deviceName ?? s.deviceInfo?.model,
      progress: s.duration ? Math.max(0, Math.min(1, (s.currentTime ?? 0) / s.duration)) : undefined,
    })),
  };
}

/* ------------------------------- OpenSubsonic ------------------------------ */

/*
 * A music server on the OpenSubsonic API — Aurral, Navidrome and friends.
 * This integration speaks the API itself, not any one server's extras.
 *
 * Sign-in is the OpenSubsonic way when possible: an API key sent alone as
 * the `apiKey` parameter. With a username set, the key field instead holds
 * the account password and calls sign in the classic u/p way — for servers
 * without the apiKeyAuthentication extension.
 */

const SUBSONIC_PROTOCOL = '1.16.1';
const SUBSONIC_CLIENT = 'streamforge';

interface SubsonicEnvelope {
  status?: string;
  version?: string;
  type?: string;
  serverVersion?: string;
  error?: { code?: number; message?: string };
}
interface SubsonicAlbumSummary {
  songCount?: number;
  duration?: number;
}
interface SubsonicPlayingEntry {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  username?: string;
  minutesAgo?: number;
}
interface SubsonicIndexArtist {
  id?: string;
  name?: string;
}

type SubsonicSettings = Pick<ServiceSettings, 'url' | 'apiKey' | 'username'>;

interface SubsonicApi {
  call<T = SubsonicEnvelope>(method: string, params?: Record<string, string | number>): Promise<T & SubsonicEnvelope>;
}

function subsonicApi(s: SubsonicSettings | undefined): SubsonicApi | undefined {
  if (!s?.url || !s.apiKey) return undefined;
  const c = createClient('opensubsonic', s.url, {});
  // The OpenSubsonic apiKey parameter must stand alone; with a username the
  // key field holds the password and calls use classic u/p instead.
  const auth: Record<string, string> = s.username ? { u: s.username, p: s.apiKey } : { apiKey: s.apiKey };
  return {
    async call<T>(method: string, params: Record<string, string | number> = {}): Promise<T & SubsonicEnvelope> {
      const body = await c.get<{ 'subsonic-response'?: T & SubsonicEnvelope }>(`/rest/${method}.view`, { v: SUBSONIC_PROTOCOL, c: SUBSONIC_CLIENT, f: 'json', ...auth, ...params });
      // Subsonic answers HTTP 200 even for refusals; the envelope says whether it worked.
      const env = body['subsonic-response'];
      if (!env || env.status !== 'ok') {
        const code = env?.error?.code ?? 0;
        throw new UpstreamError(`OpenSubsonic error ${code}: ${env?.error?.message ?? 'the server sent no subsonic-response'}`, 502, 'opensubsonic');
      }
      return env;
    },
  };
}

const savedSubsonicApi = () => subsonicApi(resolve('opensubsonic').settings);

async function opensubsonicProbe(api: SubsonicApi): Promise<HealthProbe> {
  // ping proves the sign-in; the envelope carries what the server calls itself.
  const ping = await api.call<SubsonicEnvelope>('ping');
  return { version: ping.serverVersion, issues: [] };
}

/*
 * Library counts: no OpenSubsonic endpoint reports totals, and album listings
 * cap at 500 a page, so the counts are walked a page at a time. A server that
 * answers none of it degrades to nothing rather than a wrong number.
 */
const SUBSONIC_ALBUM_PAGE = 500;
const SUBSONIC_MAX_ALBUM_PAGES = 24;

async function opensubsonicAlbums(api: SubsonicApi) {
  let albums = 0;
  let songs = 0;
  let seconds = 0;
  for (let page = 0; page < SUBSONIC_MAX_ALBUM_PAGES; page++) {
    const data = await api.call<{ albumList2?: { album?: SubsonicAlbumSummary[] } }>('getAlbumList2', { offset: page * SUBSONIC_ALBUM_PAGE, size: SUBSONIC_ALBUM_PAGE });
    const list = data.albumList2?.album ?? [];
    albums += list.length;
    songs += list.reduce((n, a) => n + (a.songCount ?? 0), 0);
    seconds += list.reduce((n, a) => n + (a.duration ?? 0), 0);
    if (list.length < SUBSONIC_ALBUM_PAGE) return { albums, songs, hours: Math.round(seconds / 3600) };
  }
  // Hit the page cap: any count would be a lower bound, so report nothing.
  return undefined;
}

/*
 * Aurral wears a second face: its private /api surface knows about the
 * download queue, which the OpenSubsonic protocol knows nothing about. When
 * the server calls itself Aurral and the key is a real API key (username
 * mode stores a password instead), the page gets a read-only look at the
 * queue. Anything else — another server, a password, a refusal — degrades
 * to no activity section at all, silently.
 */
const AURRAL_QUEUE_LIMIT = 50;

interface AurralActivityCounts {
  id: string;
  label: string;
  count: number;
}
interface AurralActivityItem {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  status: string;
  statusLabel?: string;
  error?: string | null;
  progressLabel?: string | null;
  causeKind?: string;
  causeName?: string | null;
}
export interface AurralActivity {
  total: number;
  counts: AurralActivityCounts[];
  items: AurralActivityItem[];
}

function aurralClient(url: string, secret: string) {
  const h: Record<string, string> = {};
  h['X-' + 'Api-' + 'Key'] = secret;
  return createClient('opensubsonic', url, h);
}

async function aurralQueue(url: string, secret: string): Promise<AurralActivity | undefined> {
  const c = aurralClient(url, secret);
  try {
    const page = await c.get<{
      total?: number;
      items?: { id?: string; title?: string; artistName?: string; albumName?: string; status?: string; statusLabel?: string; error?: string | null; progressLabel?: string | null; cause?: { kind?: string; name?: string | null } | null }[];
      filters?: { id?: string; label?: string; count?: number }[];
    }>('/api/requests/page', { view: 'queue', limit: AURRAL_QUEUE_LIMIT });
    return {
      total: page.total ?? page.items?.length ?? 0,
      counts: (page.filters ?? []).flatMap((f) => (f.id ? [{ id: f.id, label: f.label ?? f.id, count: f.count ?? 0 }] : [])),
      items: (page.items ?? []).flatMap((r, i) => (r.title || r.id ? [{
        id: r.id ?? String(i),
        title: r.title ?? '',
        artist: r.artistName,
        album: r.albumName,
        status: r.status ?? '',
        statusLabel: r.statusLabel,
        error: r.error ?? null,
        progressLabel: r.progressLabel ?? null,
        causeKind: r.cause?.kind,
        causeName: r.cause?.name ?? null,
      }] : [])),
    };
  } catch {
    return undefined;
  }
}

async function opensubsonicOverview() {
  const settings = resolve('opensubsonic').settings;
  const api = savedSubsonicApi();
  if (!api) throw new UpstreamError('Not configured', 404, 'opensubsonic');
  const serverName = settings.serverName?.trim() || undefined;
  const [artists, albums, playlists, playing, activity] = await Promise.all([
    cache.get('opensubsonic:artists', 10 * 60_000, async () => {
      try {
        const data = await api.call<{ indexes?: { index?: { artist?: SubsonicIndexArtist[] }[] } }>('getIndexes');
        return (data.indexes?.index ?? []).reduce((n, g) => n + (g.artist?.length ?? 0), 0);
      } catch {
        return null;
      }
    }),
    cache.get('opensubsonic:albums', 10 * 60_000, () => opensubsonicAlbums(api).catch(() => null)),
    cache.get('opensubsonic:playlists', 5 * 60_000, async () => {
      try {
        const data = await api.call<{ playlists?: { playlist?: unknown[] } }>('getPlaylists');
        return data.playlists?.playlist?.length ?? 0;
      } catch {
        return null;
      }
    }),
    cache.get('opensubsonic:playing', 10_000, async () => {
      try {
        const data = await api.call<{ nowPlaying?: { entry?: SubsonicPlayingEntry[] } }>('getNowPlaying');
        return (data.nowPlaying?.entry ?? []).map((e, i) => ({
          id: `${e.username ?? ''}:${e.id ?? i}`,
          title: e.title ?? '',
          artist: e.artist,
          album: e.album,
          user: e.username,
          minutesAgo: e.minutesAgo,
        }));
      } catch {
        return [] as { id: string; title: string; artist?: string; album?: string; user?: string; minutesAgo?: number }[];
      }
    }),
    cache.get('opensubsonic:activity', 30_000, async () => {
      try {
        // The Extended info switch in Settings can turn the section off.
        if (settings.extendedInfo === false) return undefined;
        // Only a server that calls itself Aurral has the private queue surface.
        const ping = await api.call<SubsonicEnvelope>('ping');
        if (ping.type?.toLowerCase() !== 'aurral') return undefined;
        // Username mode stores a password, not an API key — no /api access.
        if (!settings.url || !settings.apiKey || settings.username) return undefined;
        return await aurralQueue(settings.url, settings.apiKey);
      } catch {
        return undefined;
      }
    }),
  ]);
  return {
    kind: 'opensubsonic' as const,
    serverName,
    stats: {
      artists: artists ?? undefined,
      albums: albums?.albums ?? undefined,
      songs: albums?.songs ?? undefined,
      playlists: playlists ?? undefined,
      hours: albums?.hours ?? undefined,
    },
    playing,
    activity,
  };
}

/* --------------------------------- autobrr --------------------------------- */

interface AutobrrIrc {
  name: string;
  enabled: boolean;
  connected?: boolean;
  healthy?: boolean;
  connection_errors?: string[];
  channels?: { name: string; enabled?: boolean; monitoring?: boolean }[];
}

async function autobrrProbe(c: ServiceClient): Promise<HealthProbe> {
  const cfg = await c.get<{ version?: string }>('/api/config');
  const irc = await c.get<AutobrrIrc[]>('/api/irc').catch(() => []);
  const issues: HealthIssue[] = irc.filter((n) => n.enabled && n.healthy === false).map((n) => ({ level: 'warning', message: `IRC network ${n.name} isn’t healthy${n.connection_errors?.length ? `: ${n.connection_errors.at(-1)}` : ''}` }));
  return { version: cfg.version, issues };
}

async function autobrrOverview() {
  const c = need('autobrr');
  const [stats, irc, releases, filters] = await Promise.all([
    cache.get('autobrr:stats', 30_000, () => c.get<{ total_count?: number; filtered_count?: number; filter_rejected_count?: number; push_approved_count?: number; push_rejected_count?: number; push_error_count?: number }>('/api/release/stats')),
    cache.get('autobrr:irc', 15_000, () => c.get<AutobrrIrc[]>('/api/irc')),
    cache.get('autobrr:releases', 15_000, () => c.get<{ data: { id: number; torrent_name: string; filter?: string; indexer?: string | { name?: string }; timestamp: string; action_status?: { status: string; action?: string }[] }[] }>('/api/release', { limit: 15 })),
    cache.get('autobrr:filters', 60_000, () => c.get<{ id: number; name: string; enabled: boolean }[]>('/api/filters')).catch(() => []),
  ]);
  return {
    kind: 'autobrr' as const,
    stats: {
      total: stats.total_count ?? 0,
      filtered: stats.filtered_count ?? 0,
      rejected: stats.filter_rejected_count ?? 0,
      approved: stats.push_approved_count ?? 0,
      pushRejected: stats.push_rejected_count ?? 0,
      errors: stats.push_error_count ?? 0,
    },
    networks: irc.map((n) => ({ name: n.name, enabled: n.enabled, healthy: n.enabled ? n.healthy !== false && n.connected !== false : undefined, channels: (n.channels ?? []).filter((ch) => ch.enabled !== false).length })),
    filters: { total: filters.length, enabled: filters.filter((f) => f.enabled).length },
    releases: (releases.data ?? []).map((r) => ({
      id: r.id,
      name: r.torrent_name,
      filter: r.filter,
      indexer: typeof r.indexer === 'string' ? r.indexer : r.indexer?.name,
      at: r.timestamp,
      status: r.action_status?.some((a) => a.status === 'PUSH_APPROVED') ? 'approved' : r.action_status?.some((a) => a.status === 'PUSH_ERROR') ? 'error' : r.action_status?.some((a) => a.status === 'PUSH_REJECTED') ? 'rejected' : 'filtered',
    })),
  };
}

/* --------------------------------- Spokarr --------------------------------- */

/*
 * Spokarr has no API key. It signs in with an Audiobookshelf account and
 * keeps a session cookie (`spokarr_session`, 30 days, renewed while used).
 * The client signs in on first use and again whenever the session is refused.
 * Saved settings keep the password in `apiKey`, so it is masked and handled
 * like every other secret.
 *
 * Spokarr locks sign-ins for 15 minutes after 8 failures, and the account it
 * checks is a real Audiobookshelf user. So a refused sign-in is remembered
 * and not retried for a while: polling with a stale password must never keep
 * that lock going. One client is kept per account, so changing other apps'
 * settings doesn't sign in again or open new sessions.
 */

interface SpokarrUser {
  username?: string;
  role?: string;
  permissions?: { manageRequests?: boolean };
}

export interface SpokarrClient {
  baseUrl: string;
  get: <T>(path: string, query?: Record<string, string | number | undefined>) => Promise<T>;
  post: <T>(path: string, body?: unknown) => Promise<T>;
  /** The account Spokarr signed in, once it has. */
  user: () => SpokarrUser | undefined;
  /** For a person pressing Test: allows one more sign-in after a refusal, unless Spokarr has locked sign-ins. */
  allowRetry: () => void;
  /** Signs out of Spokarr, ending the session (best effort). */
  close: () => Promise<void>;
}

const SESSION_COOKIE = 'spokarr_session';
/** How long a refused sign-in (wrong password, account off) is not retried. */
export const SPOKARR_RETRY_MS = 5 * 60_000;
/** How long after Spokarr locks sign-ins (429) before trying again: its lock lasts 15 minutes. */
export const SPOKARR_LOCKOUT_MS = 15 * 60_000;

/** The session token from a sign-in reply's Set-Cookie headers. */
export function spokarrSessionCookie(setCookies: string[]): string | undefined {
  for (const line of setCookies) {
    const m = line.match(new RegExp(`^\\s*${SESSION_COOKIE}=([^;]+)`));
    if (m?.[1]) return m[1];
  }
  return undefined;
}

/** Turns Spokarr's refusals of a signed-in call into something a person can act on. */
function spokarrCallError(e: unknown): unknown {
  if (!(e instanceof UpstreamError)) return e;
  if (e.status === 403) return new UpstreamError('This Spokarr account isn’t allowed to do that. Use an Audiobookshelf admin account in Settings.', 403, 'spokarr');
  if (e.status === 401) return new UpstreamError('Spokarr refused StreamForge’s session, even after signing in again.', 401, 'spokarr');
  if (e.status === 409) return new UpstreamError('Spokarr has already acted on this request.', 409, 'spokarr');
  return e;
}

export function spokarrClient(s: Pick<ServiceSettings, 'url' | 'username' | 'apiKey'>, now: () => number = Date.now): SpokarrClient {
  const baseUrl = s.url ?? '';
  let session: string | undefined;
  let user: SpokarrUser | undefined;
  let signingIn: Promise<string> | undefined;
  let refused: { error: UpstreamError; until: number } | undefined;

  async function request(): Promise<string> {
    const res = await requestRaw(buildUrl(baseUrl, '/api/auth/login'), { method: 'POST', body: { username: s.username ?? '', password: s.apiKey ?? '' }, service: 'spokarr' });
    if (res.status === 429) throw new UpstreamError('Spokarr is refusing sign-ins after too many failed tries. StreamForge will try again in 15 minutes; check the username and password meanwhile.', 429, 'spokarr');
    if (res.status === 403) throw new UpstreamError('Spokarr refused this account: it’s switched off in Spokarr, or Spokarr hasn’t been set up yet. StreamForge will try again in 5 minutes, or when the settings change.', 403, 'spokarr');
    if (res.status === 401) throw new UpstreamError('Sign-in failed. Check the username and password (they’re the Audiobookshelf account Spokarr uses). StreamForge will try again in 5 minutes, or when the settings change.', 401, 'spokarr');
    if (!res.ok) throw new UpstreamError(`HTTP ${res.status} ${res.statusText}`.trim(), res.status, 'spokarr');
    const token = spokarrSessionCookie(res.headers.getSetCookie());
    const body = (await res.json().catch(() => undefined)) as { user?: SpokarrUser } | undefined;
    if (!token) throw new UpstreamError('Spokarr signed in but sent no session cookie. Is this address really Spokarr?', res.status, 'spokarr');
    user = body?.user;
    return token;
  }

  async function login(): Promise<string> {
    if (refused && now() < refused.until) throw refused.error;
    refused = undefined;
    try {
      return await request();
    } catch (e) {
      if (e instanceof UpstreamError && (e.status === 401 || e.status === 403 || e.status === 429))
        refused = { error: e, until: now() + (e.status === 429 ? SPOKARR_LOCKOUT_MS : SPOKARR_RETRY_MS) };
      throw e;
    }
  }

  async function signIn(fresh: boolean) {
    if (fresh) session = undefined;
    if (session) return session;
    signingIn ??= login().finally(() => (signingIn = undefined));
    session = await signingIn;
    return session;
  }

  async function call<T>(method: string, path: string, query?: Record<string, string | number | undefined>, body?: unknown): Promise<T> {
    const send = (token: string) =>
      requestJson<T>(buildUrl(baseUrl, path, query), { method, body, headers: { Cookie: `${SESSION_COOKIE}=${token}` }, service: 'spokarr' });
    const token = await signIn(false);
    try {
      return await send(token);
    } catch (e) {
      // The session expired or Spokarr restarted without it: sign in again once.
      if (!(e instanceof UpstreamError) || e.status !== 401) throw spokarrCallError(e);
      const again = await signIn(session === token);
      return send(again).catch((err: unknown) => Promise.reject(spokarrCallError(err)));
    }
  }

  return {
    baseUrl,
    get: (path, query) => call('GET', path, query),
    // Spokarr refuses changes without a JSON body, so send an empty one.
    post: (path, body) => call('POST', path, undefined, body ?? {}),
    user: () => user,
    allowRetry: () => {
      if (refused && refused.error.status !== 429) refused = undefined;
    },
    close: async () => {
      const token = session;
      session = undefined;
      if (!token) return;
      await requestRaw(buildUrl(baseUrl, '/api/auth/logout'), { method: 'POST', body: {}, headers: { Cookie: `${SESSION_COOKIE}=${token}` }, service: 'spokarr', timeoutMs: 5_000 })
        .then((r) => r.body?.cancel())
        .catch(() => undefined);
    },
  };
}

/*
 * One client per account (address, username and password). The saved
 * account's client survives settings changes elsewhere; a Test with other
 * details gets its own, and the oldest of those is signed out when more pile up.
 */
const spokarrPool = new Map<string, SpokarrClient>();
const POOL_SIZE = 3;
const accountKey = (s: Pick<ServiceSettings, 'url' | 'username' | 'apiKey'>) => createHash('sha256').update(JSON.stringify([s.url ?? '', s.username ?? '', s.apiKey ?? ''])).digest('hex');

export function pooledSpokarr(s: Pick<ServiceSettings, 'url' | 'username' | 'apiKey'>): SpokarrClient {
  const key = accountKey(s);
  const found = spokarrPool.get(key);
  // Newest last, so the first entries are the least recently used.
  spokarrPool.delete(key);
  const c = found ?? spokarrClient(s);
  spokarrPool.set(key, c);
  const saved = serviceSettings('spokarr');
  const keep = saved ? accountKey(saved) : undefined;
  for (const [k, old] of spokarrPool) {
    if (spokarrPool.size <= POOL_SIZE) break;
    if (k === key || k === keep) continue;
    spokarrPool.delete(k);
    void old.close();
  }
  return c;
}

const spokarr = derived('spokarr', (s) => pooledSpokarr(s));

function needSpokarr() {
  const c = spokarr();
  if (!c) throw new UpstreamError('Not configured', 404, 'spokarr');
  return c;
}

export type SpokarrStatus = 'pending' | 'downloading' | 'processing' | 'available' | 'declined' | 'not_found' | 'failed';

interface SpokarrRequest {
  id: string;
  asin?: string;
  status: SpokarrStatus | string;
  /** 0–100 while downloading. */
  progress?: number;
  eta?: string;
  message?: { code: string; params?: Record<string, unknown> } | null;
  createdAt?: string;
  updatedAt?: string;
  stalled?: boolean;
  release?: { title?: string; size?: number; indexer?: string; protocol?: string } | null;
  book?: { title?: string; subtitle?: string; authors?: string[]; narrators?: string[]; cover?: string } | null;
  requestedBy?: { id?: string; username?: string } | null;
}

const canManage = (u?: SpokarrUser) => u?.role === 'admin' || !!u?.permissions?.manageRequests;

const ACTIVE = new Set(['downloading', 'processing']);
const FAILED = new Set(['failed', 'not_found']);

async function spokarrProbe(c: SpokarrClient): Promise<HealthProbe> {
  // /api/health is public; reading the requests proves the sign-in works.
  const h = await c.get<{ ok?: boolean; version?: string }>('/api/health');
  const requests = await c.get<SpokarrRequest[]>('/api/requests');
  const issues: HealthIssue[] = [];
  if (!canManage(c.user()))
    issues.push({ level: 'warning', message: 'This Spokarr account can’t manage requests, so StreamForge only sees its own and can’t approve any. Use an admin account.' });
  const stalled = requests.filter((r) => r.stalled && ACTIVE.has(r.status)).length;
  if (stalled) issues.push({ level: 'warning', message: stalled === 1 ? 'A Spokarr download has stalled' : `${stalled} Spokarr downloads have stalled` });
  const pending = requests.filter((r) => r.status === 'pending').length;
  return { version: h.version, issues, meta: { pending } };
}

/** Shapes Spokarr's requests for the overview page. */
export function summariseSpokarr(requests: SpokarrRequest[], manage: boolean) {
  const item = (r: SpokarrRequest) => ({
    id: r.id,
    title: r.book?.title || r.release?.title || r.asin || 'Untitled',
    author: r.book?.authors?.filter(Boolean).join(', ') || undefined,
    // Only show covers served over https (the page allows no other remote images).
    cover: r.book?.cover?.startsWith('https://') ? r.book.cover : undefined,
    status: r.status,
    progress: ACTIVE.has(r.status) && typeof r.progress === 'number' ? Math.max(0, Math.min(1, r.progress / 100)) : undefined,
    eta: r.eta || undefined,
    stalled: !!r.stalled,
    problem: r.message?.code,
    user: r.requestedBy?.username,
    at: r.createdAt,
    updatedAt: r.updatedAt ?? r.createdAt,
  });
  const newest = (a: { updatedAt?: string }, b: { updatedAt?: string }) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  const by = (pred: (r: SpokarrRequest) => boolean) => requests.filter(pred).map(item);
  return {
    kind: 'spokarr' as const,
    canManage: manage,
    counts: {
      total: requests.length,
      pending: requests.filter((r) => r.status === 'pending').length,
      active: requests.filter((r) => ACTIVE.has(r.status)).length,
      available: requests.filter((r) => r.status === 'available').length,
      failed: requests.filter((r) => FAILED.has(r.status)).length,
    },
    pending: by((r) => r.status === 'pending').sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '')),
    active: by((r) => ACTIVE.has(r.status)).sort(newest),
    recent: by((r) => !ACTIVE.has(r.status) && r.status !== 'pending').sort(newest).slice(0, 15),
  };
}

async function spokarrOverview() {
  const c = needSpokarr();
  // Whether the account manages requests is read with the requests, so a cached list never pairs with a client that hasn't signed in yet.
  const d = await cache.get('spokarr:requests', 10_000, async () => {
    const requests = await c.get<SpokarrRequest[]>('/api/requests');
    return { requests: requests ?? [], manage: canManage(c.user()) };
  });
  return summariseSpokarr(d.requests, d.manage);
}

/** Approves or declines a pending Spokarr request. */
export async function spokarrDecide(id: string, decision: 'approve' | 'decline') {
  const c = needSpokarr();
  await c.post(`/api/requests/${encodeURIComponent(id)}/${decision}`);
  cache.delete('spokarr:');
  return { ok: true };
}

/* ---------------------------------- shared --------------------------------- */

/** The health probe for an app, with candidate settings (for a connection test) or its saved ones. */
export function appProbe(id: ExtraAppId, s?: Pick<ServiceSettings, 'url' | 'apiKey' | 'username'>): (() => Promise<HealthProbe>) | undefined {
  if (id === 'spokarr') {
    if (!s) {
      const saved = spokarr();
      return saved && (() => spokarrProbe(saved));
    }
    // A connection test: a person pressed Test, so one more sign-in is fine after a refusal (but not during Spokarr's lock).
    const sc = pooledSpokarr(s);
    sc.allowRetry();
    return () => spokarrProbe(sc);
  }
  if (id === 'opensubsonic') {
    const api = s ? subsonicApi(s) : savedSubsonicApi();
    return api && (() => opensubsonicProbe(api));
  }
  const c = s ? extraClient(id, s) : extraApp(id);
  if (!c) return undefined;
  switch (id) {
    case 'whisparr':
      return () => arrProbe(c, 'v3');
    case 'tdarr':
      return () => tdarrProbe(c);
    case 'unmanic':
      return () => unmanicProbe(c);
    case 'audiobookshelf':
      return () => absProbe(c);
    case 'autobrr':
      return () => autobrrProbe(c);
  }
}

export function extraOverview(id: ExtraAppId) {
  switch (id) {
    case 'whisparr':
      return whisparrOverview();
    case 'tdarr':
      return tdarrOverview();
    case 'unmanic':
      return unmanicOverview();
    case 'audiobookshelf':
      return absOverview();
    case 'opensubsonic':
      return opensubsonicOverview();
    case 'autobrr':
      return autobrrOverview();
    case 'spokarr':
      return spokarrOverview();
  }
}
